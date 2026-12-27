//! Shared by both renderers. Mouse and preview coordinates are physical pixels.
//! Persist only a logical taskbar offset, never the preview's screen coordinates.
use windows::{
    core::{w, Result},
    Win32::{
        Foundation::{COLORREF, HWND, POINT, RECT, SIZE},
        Graphics::Gdi::*,
        UI::{
            HiDpi::GetDpiForSystem,
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_SHIFT},
            WindowsAndMessaging::*,
        },
    },
};

#[derive(Clone, Copy)]
pub(crate) struct Bar {
    pub rect: RECT,
    pub scale: f64,
}
impl Bar {
    pub unsafe fn current() -> Option<Self> {
        let hwnd = FindWindowW(w!("Shell_TrayWnd"), None).ok()?;
        let mut rect = RECT::default();
        GetWindowRect(hwnd, &mut rect).ok()?;
        let scale = GetDpiForSystem() as f64 / 96.;
        let h = rect.bottom - rect.top;
        // Do not offer an invisible target for a hidden or vertical taskbar.
        if h <= 0
            || rect.right - rect.left <= h
            || rect.top >= GetSystemMetrics(SM_CYSCREEN) - 3
            || rect.bottom <= 3
        {
            return None;
        }
        Some(Self { rect, scale })
    }
    pub fn height_px(self) -> i32 {
        self.rect.bottom - self.rect.top
    }
    pub fn origin(self, offset: i32) -> POINT {
        POINT {
            x: self.rect.left + (offset as f64 * self.scale).round() as i32,
            y: self.rect.top,
        }
    }
    fn candidate(self, cursor: POINT, left: i32, width: i32, active: bool) -> Option<i32> {
        let r = self.rect;
        // Separate enter/leave bands prevent flashing at the threshold.
        let margin = (self.scale * if active { 34. } else { 20. }).round() as i32;
        if cursor.x < r.left
            || cursor.x >= r.right
            || cursor.y < r.top - margin
            || cursor.y >= r.bottom + margin
        {
            return None;
        }
        let max = ((r.right - r.left) as f64 / self.scale).floor() as i32 - width;
        Some((((left - r.left) as f64 / self.scale).round() as i32).clamp(0, max.max(0)))
    }
}

pub(crate) struct Snap {
    bar: Option<Bar>,
    width: i32,
    preview: Option<Preview>,
    pub offset: Option<i32>,
}
impl Snap {
    pub unsafe fn new(width: i32) -> Self {
        Self {
            bar: Bar::current(),
            width,
            preview: None,
            offset: None,
        }
    }
    pub unsafe fn update(&mut self, cursor: POINT, left: i32) {
        let Some(bar) = self.bar else { return };
        let next = if GetAsyncKeyState(VK_SHIFT.0 as _) < 0 {
            None
        } else {
            bar.candidate(cursor, left, self.width, self.offset.is_some())
        };
        if next == self.offset {
            return;
        }
        if let Some(offset) = next {
            if self.preview.is_none() {
                self.preview = Preview::new(self.width, bar).ok();
            }
            if let Some(preview) = &self.preview {
                let pos = bar.origin(offset);
                if SetWindowPos(
                    preview.0,
                    Some(HWND_TOPMOST),
                    pos.x,
                    pos.y,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                )
                .is_err()
                {
                    self.preview = None;
                    self.offset = None;
                    self.bar = None;
                    return;
                }
            } else {
                // Leave the player free if the desktop could not show a target.
                self.bar = None;
                return;
            }
        } else if let Some(preview) = &self.preview {
            let _ = ShowWindow(preview.0, SW_HIDE);
        }
        self.offset = next;
    }
}

// A transient click-through layered popup. Upload one small premultiplied
// bitmap per drag, then only move the HWND. No WebView, frame loop or GPU device.
struct Preview(HWND);
impl Drop for Preview {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}
impl Preview {
    unsafe fn new(width: i32, bar: Bar) -> Result<Self> {
        let scale = bar.scale;
        let size = SIZE {
            cx: (width as f64 * scale).round() as i32,
            cy: bar.height_px(),
        };
        let window = Self(CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW,
            w!("STATIC"),
            w!("铃动窗吸附预览"),
            WS_POPUP,
            0,
            0,
            size.cx,
            size.cy,
            None,
            None,
            None,
            None,
        )?);
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            return Err(windows::core::Error::from_win32());
        }
        let result = (|| {
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: size.cx,
                    biHeight: -size.cy,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits = std::ptr::null_mut();
            let bitmap = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0)?;
            let old = SelectObject(dc, bitmap.into());
            let pixels =
                std::slice::from_raw_parts_mut(bits.cast::<u32>(), (size.cx * size.cy) as usize);
            paint(pixels, size, scale as f32);
            let result = UpdateLayeredWindow(
                window.0,
                None,
                None,
                Some(&size),
                Some(dc),
                Some(&POINT::default()),
                COLORREF(0),
                Some(&BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                }),
                ULW_ALPHA,
            );
            SelectObject(dc, old);
            let _ = DeleteObject(bitmap.into());
            result
        })();
        let _ = DeleteDC(dc);
        result?;
        Ok(window)
    }
}

fn paint(pixels: &mut [u32], size: SIZE, scale: f32) {
    // Rounded dashed outline with a contrast edge on light and dark desktops.
    let half_w = size.cx as f32 / (2. * scale);
    let half_h = size.cy as f32 / (2. * scale);
    let radius = 12.;
    for (i, pixel) in pixels.iter_mut().enumerate() {
        let x = ((i as i32 % size.cx) as f32 + 0.5) / scale;
        let y = ((i as i32 / size.cx) as f32 + 0.5) / scale;
        let dx = (x - half_w).abs() - half_w + radius;
        let dy = (y - half_h).abs() - half_h + radius;
        let inset = radius - dx.max(0.).hypot(dy.max(0.)) - dx.max(dy).min(0.);
        let edge = if dx > dy { y } else { x };
        let dash = (dx > 0. && dy > 0.) || edge % 12. < 7.;
        *pixel = if inset < 0.5 {
            0
        } else if dash && inset < 4.5 {
            if (1.5..3.5).contains(&inset) {
                0xffe3f6ff
            } else {
                0xee2065aa
            }
        } else {
            0x32102632
        };
    }
}
