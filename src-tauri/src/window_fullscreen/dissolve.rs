//! A short dissolve through the player's colors. Paint a tiny blurred backdrop
//! once, then let DWM composite the opacity while the real window resizes once.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    ptr::{null, null_mut},
    sync::mpsc,
    time::{Duration, Instant},
};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::{
            Dwm::{DwmFlush, DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED},
            Gdi::{
                BeginPaint, EndPaint, SetStretchBltMode, StretchDIBits, UpdateWindow, BITMAPINFO,
                BITMAPINFOHEADER, COLORONCOLOR, DIB_RGB_COLORS, PAINTSTRUCT, SRCCOPY,
            },
        },
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::*,
        },
    },
};

const WIDTH: i32 = 64;
const HEIGHT: i32 = 36;
const PIXEL_BYTES: usize = (WIDTH * HEIGHT * 4) as usize;
const PAINT_WIDTH: i32 = WIDTH * 10;
const PAINT_HEIGHT: i32 = HEIGHT * 10;
type Backdrop = image::RgbaImage;

// The UI thread owns both the popup and its pixel buffer. No GDI handles
// are retained. Repainting the layer never samples the desktop or WebView.
unsafe extern "system" fn paint_backdrop(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    match msg {
        // Alt+Tab can arrive while the worker waits for a WebView paint.
        // Release the screen immediately and never reactivate the player.
        WM_ACTIVATEAPP if wp == 0 => {
            ShowWindow(hwnd, SW_HIDE);
        }
        WM_ERASEBKGND => return 1,
        WM_PAINT => {
            let mut paint: PAINTSTRUCT = std::mem::zeroed();
            let dc = BeginPaint(hwnd, &mut paint);
            let mut rect: RECT = std::mem::zeroed();
            if !dc.is_null() && GetClientRect(hwnd, &mut rect) != 0 {
                let info = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: PAINT_WIDTH,
                        biHeight: -PAINT_HEIGHT,
                        biPlanes: 1,
                        biBitCount: 32,
                        ..std::mem::zeroed()
                    },
                    ..std::mem::zeroed()
                };
                SetStretchBltMode(dc, COLORONCOLOR);
                StretchDIBits(
                    dc,
                    0,
                    0,
                    rect.right,
                    rect.bottom,
                    0,
                    0,
                    PAINT_WIDTH,
                    PAINT_HEIGHT,
                    (&*(data as *const Backdrop)).as_ptr().cast(),
                    &info,
                    DIB_RGB_COLORS,
                    SRCCOPY,
                );
            }
            EndPaint(hwnd, &paint);
            return 0;
        }
        WM_NCDESTROY => {
            RemoveWindowSubclass(hwnd, Some(paint_backdrop), id);
            drop(Box::from_raw(data as *mut Backdrop));
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

unsafe fn show(main: HWND, rect: RECT, pixels: Box<Backdrop>) -> Option<HWND> {
    if !in_foreground(main) {
        return None;
    }
    // An owned, non-activating layer stays above the player even when the
    // player gains or releases its temporary fullscreen pin.
    let hwnd = CreateWindowExW(
        WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT,
        w!("STATIC"),
        w!("Lycia Immersive Transition"),
        WS_POPUP,
        rect.left,
        rect.top,
        rect.right - rect.left,
        rect.bottom - rect.top,
        main,
        null_mut(),
        null_mut(),
        null(),
    );
    if hwnd.is_null() {
        return None;
    }
    let data = Box::into_raw(pixels);
    if SetWindowSubclass(hwnd, Some(paint_backdrop), 1, data as usize) == 0 {
        drop(Box::from_raw(data));
        DestroyWindow(hwnd);
        return None;
    }
    DwmSetWindowAttribute(
        hwnd,
        DWMWA_TRANSITIONS_FORCEDISABLED as u32,
        (&1i32 as *const i32).cast(),
        std::mem::size_of::<i32>() as u32,
    );
    // A fully transparent window can defer allocation until the first
    // visible frame. Prime its DWM surface at the lowest nonzero opacity.
    if SetLayeredWindowAttributes(hwnd, 0, 1, LWA_ALPHA) == 0
        || SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
        ) == 0
        || UpdateWindow(hwnd) == 0
    {
        DestroyWindow(hwnd);
        return None;
    }
    Some(hwnd)
}

pub(super) struct Dissolve {
    hwnd: HWND,
    main: HWND,
}

pub(super) fn in_foreground(main: HWND) -> bool {
    unsafe { GetForegroundWindow() == main && IsIconic(main) == 0 && IsWindowVisible(main) != 0 }
}

impl Dissolve {
    pub(super) fn begin(win: &tauri::Window, main: HWND, rect: RECT, image: &str) -> Option<Self> {
        if image.len() != PIXEL_BYTES / 3 * 4 {
            return None;
        }
        let raw = STANDARD.decode(image).ok()?;
        if raw.len() != PIXEL_BYTES {
            return None;
        }
        let sample = Backdrop::from_raw(WIDTH as u32, HEIGHT as u32, raw)?;
        // Interpolate once on the worker. The UI thread only has to blit
        // the result, even when the monitor is 4K.
        let pixels = Box::new(image::imageops::resize(
            &sample,
            PAINT_WIDTH as u32,
            PAINT_HEIGHT as u32,
            image::imageops::FilterType::Triangle,
        ));
        let owner = main as usize;
        let (tx, rx) = mpsc::channel();
        win.run_on_main_thread(move || unsafe {
            if let Some(hwnd) = show(owner as HWND, rect, pixels) {
                if tx.send(hwnd as usize).is_err() {
                    DestroyWindow(hwnd);
                }
            }
        })
        .ok()?;
        let hwnd = rx.recv_timeout(Duration::from_millis(120)).ok()? as HWND;
        let layer = Self { hwnd, main };
        layer.fade(true, 145).then_some(layer)
    }

    pub(super) fn reveal(&self) {
        self.fade(false, 165);
    }

    // DwmFlush paces only the command worker. The UI thread stays available
    // for focus changes, Tauri events, native placement and WebView paints.
    fn fade(&self, entering: bool, duration_ms: u64) -> bool {
        let duration = Duration::from_millis(duration_ms);
        let mut elapsed = Duration::ZERO;
        loop {
            let tick = Instant::now();
            let t = (elapsed.as_secs_f32() / duration.as_secs_f32()).min(1.);
            let eased = t * t * (3. - 2. * t);
            let alpha = if entering {
                1. + 254. * eased
            } else {
                255. * (1. - eased)
            };
            unsafe {
                if !in_foreground(self.main)
                    || IsWindowVisible(self.hwnd) == 0
                    || SetLayeredWindowAttributes(self.hwnd, 0, alpha.round() as u8, LWA_ALPHA) == 0
                    || DwmFlush() < 0
                {
                    return false;
                }
            }
            if t >= 1. {
                return true;
            }
            // The first commit can be slow on a high-DPI monitor. Avoid
            // skipping half the fade to catch up after a single late frame.
            elapsed += tick.elapsed().min(Duration::from_millis(24));
        }
    }
}

impl Drop for Dissolve {
    fn drop(&mut self) {
        unsafe {
            PostMessageW(self.hwnd, WM_CLOSE, 0, 0);
        }
    }
}
