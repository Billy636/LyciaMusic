//! Keep the last WebView frame over the original client area just while Windows
//! changes placement. The popup never animates or takes focus. The live page
//! handles the motion after the resize, even on systems without Direct3D.
use std::{
    ptr::{null, null_mut},
    time::Duration,
};
use webview2_com::{
    CapturePreviewCompletedHandler,
    Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
};
use windows::{
    core::{w, Result as WinResult},
    Win32::{
        Graphics::Imaging::*,
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_MULTITHREADED, STREAM_SEEK_END, STREAM_SEEK_SET,
        },
        UI::Shell::SHCreateMemStream,
    },
};
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT, SIZE},
    Graphics::{
        Dwm::DwmFlush,
        Gdi::{
            CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject, BITMAPINFO,
            BITMAPINFOHEADER, DIB_RGB_COLORS, HBITMAP, HDC,
        },
    },
    UI::WindowsAndMessaging::*,
};

// Request one WebView frame on its UI thread. Only the compressed bytes
// cross threads. A late callback cannot block the UI or start an animation.
fn snapshot(win: &tauri::Window) -> Option<Vec<u8>> {
    let view = win.webviews().into_iter().find(|v| v.label() == "main")?;
    let (tx, rx) = std::sync::mpsc::channel();
    view.with_webview(move |web| unsafe {
        let Ok(core) = web.controller().CoreWebView2() else {
            return;
        };
        let Some(stream) = SHCreateMemStream(None) else {
            return;
        };
        let reader = stream.clone();
        let done = CapturePreviewCompletedHandler::create(Box::new(move |status| {
            status?;
            let mut size = 0;
            reader.Seek(0, STREAM_SEEK_END, Some(&mut size))?;
            if !(1..=16 * 1024 * 1024).contains(&size) {
                return Ok(());
            }
            reader.Seek(0, STREAM_SEEK_SET, None)?;
            let mut data = vec![0u8; size as usize];
            let mut read = 0;
            reader
                .Read(data.as_mut_ptr().cast(), size as u32, Some(&mut read))
                .ok()?;
            if read as u64 == size {
                let _ = tx.send(data);
            }
            Ok(())
        }));
        let _ = core.CapturePreview(
            COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
            &stream,
            &done,
        );
    })
    .ok()?;
    rx.recv_timeout(Duration::from_millis(180)).ok()
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

struct Bitmap(HBITMAP);
impl Drop for Bitmap {
    fn drop(&mut self) {
        unsafe {
            DeleteObject(self.0);
        }
    }
}

struct MemoryDc(HDC);
impl Drop for MemoryDc {
    fn drop(&mut self) {
        unsafe {
            DeleteDC(self.0);
        }
    }
}

// Decode the cropped region directly into a top-down DIB at screen resolution.
// UpdateLayeredWindow copies it, so neither a GPU device nor the bitmap needs
// to stay alive during the WebView handoff.
unsafe fn paint(hwnd: HWND, at: RECT, bytes: &[u8], crop: Option<[f32; 4]>) -> WinResult<()> {
    let factory: IWICImagingFactory =
        CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
    let stream = factory.CreateStream()?;
    stream.InitializeFromMemory(bytes)?;
    let decoder =
        factory.CreateDecoderFromStream(&stream, null(), WICDecodeMetadataCacheOnDemand)?;
    let frame = decoder.GetFrame(0)?;
    let (mut w, mut h) = (0, 0);
    frame.GetSize(&mut w, &mut h)?;
    let size = SIZE {
        cx: at.right - at.left,
        cy: at.bottom - at.top,
    };
    let (x, y) = crop.map_or((0, 0), |[x, y, _, _]| {
        ((x * w as f32).round() as i32, (y * h as f32).round() as i32)
    });
    // A delayed capture can refer to a different monitor or window size.
    if x < 0
        || y < 0
        || size.cx <= 0
        || size.cy <= 0
        || size.cx > 8192
        || size.cy > 8192
        || x + size.cx > w as i32
        || y + size.cy > h as i32
        || (crop.is_none() && (size.cx != w as i32 || size.cy != h as i32))
    {
        return Err(windows::core::Error::empty());
    }
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: size.cx,
            biHeight: -size.cy,
            biPlanes: 1,
            biBitCount: 32,
            ..std::mem::zeroed()
        },
        ..std::mem::zeroed()
    };
    let mut pixels = null_mut();
    let bitmap = CreateDIBSection(
        null_mut(),
        &info,
        DIB_RGB_COLORS,
        &mut pixels,
        null_mut(),
        0,
    );
    if bitmap.is_null() {
        return Err(windows::core::Error::from_win32());
    }
    let bitmap = Bitmap(bitmap);
    if pixels.is_null() {
        return Err(windows::core::Error::empty());
    }
    let stride = 4 * size.cx as u32;
    let output = std::slice::from_raw_parts_mut(pixels.cast(), stride as usize * size.cy as usize);
    let source = WICConvertBitmapSource(&GUID_WICPixelFormat32bppBGR, &frame)?;
    source.CopyPixels(
        &WICRect {
            X: x,
            Y: y,
            Width: size.cx,
            Height: size.cy,
        },
        stride,
        output,
    )?;
    let dc = CreateCompatibleDC(null_mut());
    if dc.is_null() {
        return Err(windows::core::Error::from_win32());
    }
    let dc = MemoryDc(dc);
    let old = SelectObject(dc.0, bitmap.0);
    if old.is_null() {
        return Err(windows::core::Error::from_win32());
    }
    let ok = UpdateLayeredWindow(
        hwnd,
        null_mut(),
        &POINT {
            x: at.left,
            y: at.top,
        },
        &size,
        dc.0,
        &POINT { x: 0, y: 0 },
        0,
        null(),
        ULW_OPAQUE,
    );
    SelectObject(dc.0, old);
    if ok == 0 {
        return Err(windows::core::Error::from_win32());
    }
    Ok(())
}

pub(super) struct Overlay {
    hwnd: HWND,
    pub(super) at: RECT,
}

impl Drop for Overlay {
    fn drop(&mut self) {
        unsafe {
            DestroyWindow(self.hwnd);
        }
    }
}

impl Overlay {
    pub(super) fn create(
        win: &tauri::Window,
        main: HWND,
        at: RECT,
        crop: Option<[f32; 4]>,
    ) -> Option<Self> {
        let bytes = snapshot(win)?;
        unsafe {
            if GetForegroundWindow() != main
                || IsIconic(main) != 0
                || CoInitializeEx(None, COINIT_MULTITHREADED).is_err()
            {
                return None;
            }
            let _com = Apartment;
            let hwnd = CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT,
                w!("STATIC").as_ptr(),
                w!("Lycia Immersive Transition").as_ptr(),
                WS_POPUP,
                at.left,
                at.top,
                at.right - at.left,
                at.bottom - at.top,
                null_mut(),
                null_mut(),
                null_mut(),
                null(),
            );
            if hwnd.is_null() {
                return None;
            }
            let overlay = Self { hwnd, at };
            paint(hwnd, at, &bytes, crop).ok()?;
            if GetForegroundWindow() != main
                || SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                ) == 0
                || DwmFlush() < 0
            {
                return None;
            }
            Some(overlay)
        }
    }
}
