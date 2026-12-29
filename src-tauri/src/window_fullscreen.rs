use serde::Serialize;

#[cfg(windows)]
mod preview;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImmersiveFullscreenState {
    pub is_fullscreen: bool,
    pub was_maximized_before_fullscreen: bool,
    pub motion_ready: bool,
}

// The native cover bridges a single viewport resize. All geometry animation
// runs on the live WebView layers while it has the larger viewport.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportChange {
    source: [f32; 4],
    width: i32,
    height: i32,
    ready: String,
    presenting: bool,
}

#[tauri::command]
pub async fn set_immersive_fullscreen(
    window: tauri::Window,
    webview: tauri::Webview,
    fullscreen: bool,
    restore_maximized: bool,
    handoff: Option<tauri::ipc::JavaScriptChannelId>,
    crop: Option<[f32; 4]>,
) -> Result<ImmersiveFullscreenState, String> {
    #[cfg(windows)]
    {
        if window.label() != "main" {
            return Err("仅主窗口可切换沉浸模式".into());
        }
        let handoff = handoff.map(|id| id.channel_on(webview));
        tauri::async_runtime::spawn_blocking(move || {
            native::transition(&window, fullscreen, restore_maximized, handoff, crop)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    instant(&window, fullscreen, restore_maximized)
}

fn instant(
    window: &tauri::Window,
    fullscreen: bool,
    restore_maximized: bool,
) -> Result<ImmersiveFullscreenState, String> {
    if fullscreen {
        let was_maximized = window.is_maximized().map_err(|error| error.to_string())?;

        if was_maximized {
            window.unmaximize().map_err(|error| error.to_string())?;
        }

        if let Err(error) = window.set_fullscreen(true) {
            if was_maximized {
                let _ = window.maximize();
            }
            return Err(error.to_string());
        }

        return Ok(ImmersiveFullscreenState {
            is_fullscreen: true,
            was_maximized_before_fullscreen: was_maximized,
            motion_ready: false,
        });
    }

    window
        .set_fullscreen(false)
        .map_err(|error| error.to_string())?;

    if restore_maximized {
        window.maximize().map_err(|error| error.to_string())?;
    }

    Ok(ImmersiveFullscreenState {
        is_fullscreen: false,
        was_maximized_before_fullscreen: false,
        motion_ready: false,
    })
}

#[cfg(windows)]
pub(crate) mod native {
    use super::preview::Overlay;
    use super::*;
    use std::{sync::Mutex, time::Duration};
    use tauri::{Listener, Manager};
    use windows_sys::Win32::{
        Foundation::{HWND, POINT, RECT},
        Graphics::{
            Dwm::{
                DwmFlush, DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_CLOAK,
                DWMWA_TRANSITIONS_FORCEDISABLED,
            },
            Gdi::{
                ClientToScreen, CreateRectRgn, DeleteObject, GetMonitorInfoW, GetWindowRgnBox,
                MonitorFromWindow, SetWindowRgn, MONITORINFO, MONITOR_DEFAULTTONEAREST,
            },
        },
        UI::WindowsAndMessaging::*,
    };
    // The WebView occupies the client area. Invisible resize borders are
    // part of GetWindowRect, but not part of either CSS layout or the snapshot.
    fn client_rect(hwnd: HWND) -> Option<RECT> {
        unsafe {
            let mut rect: RECT = std::mem::zeroed();
            let mut origin = POINT { x: 0, y: 0 };
            if GetClientRect(hwnd, &mut rect) == 0
                || ClientToScreen(hwnd, &mut origin) == 0
                || rect.right <= 0
                || rect.bottom <= 0
            {
                return None;
            }
            Some(RECT {
                left: origin.x,
                top: origin.y,
                right: origin.x + rect.right,
                bottom: origin.y + rect.bottom,
            })
        }
    }

    // The first WebView surface after a fullscreen resize can still be at
    // (0,0). While uncloaking, expose only pixels under the stationary cover.
    // Never replace a pre-existing region owned by the window manager.
    struct RevealClip(HWND);
    impl RevealClip {
        fn install(hwnd: HWND, cover: RECT) -> Option<Self> {
            unsafe {
                let mut bounds: RECT = std::mem::zeroed();
                if GetWindowRgnBox(hwnd, &mut bounds) != 0 || GetWindowRect(hwnd, &mut bounds) == 0
                {
                    return None;
                }
                let region = CreateRectRgn(
                    cover.left - bounds.left,
                    cover.top - bounds.top,
                    cover.right - bounds.left,
                    cover.bottom - bounds.top,
                );
                if region.is_null() {
                    return None;
                }
                if SetWindowRgn(hwnd, region, 0) == 0 {
                    DeleteObject(region);
                    return None;
                }
                Some(Self(hwnd))
            }
        }
    }
    impl Drop for RevealClip {
        fn drop(&mut self) {
            unsafe {
                SetWindowRgn(self.0, std::ptr::null_mut(), 1);
            }
        }
    }

    fn monitor_rect(hwnd: HWND) -> Option<RECT> {
        unsafe {
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            if monitor.is_null() {
                return None;
            }
            let mut info: MONITORINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(monitor, &mut info) == 0 {
                return None;
            }
            Some(info.rcMonitor)
        }
    }

    fn motion_enabled() -> bool {
        let mut enabled = 0i32;
        unsafe {
            SystemParametersInfoW(
                SPI_GETCLIENTAREAANIMATION,
                0,
                (&mut enabled as *mut i32).cast(),
                0,
            ) != 0
                && enabled != 0
        }
    }

    struct Transitions(HWND, i32);
    impl Transitions {
        fn pause(hwnd: HWND) -> Option<Self> {
            let mut old = 0i32;
            let size = std::mem::size_of::<i32>() as u32;
            let key = DWMWA_TRANSITIONS_FORCEDISABLED as u32;
            unsafe {
                if DwmGetWindowAttribute(hwnd, key, (&mut old as *mut i32).cast(), size) < 0
                    || DwmSetWindowAttribute(hwnd, key, (&1i32 as *const i32).cast(), size) < 0
                {
                    return None;
                }
            }
            Some(Self(hwnd, old))
        }
    }
    impl Drop for Transitions {
        fn drop(&mut self) {
            unsafe {
                DwmSetWindowAttribute(
                    self.0,
                    DWMWA_TRANSITIONS_FORCEDISABLED as u32,
                    (&self.1 as *const i32).cast(),
                    std::mem::size_of::<i32>() as u32,
                );
            }
        }
    }

    // Hide the old framebuffer while Windows changes the client bounds.
    // Always undo our own cloak, including on errors and renderer timeouts.
    struct Cloak(HWND);
    impl Cloak {
        fn set(hwnd: HWND, enabled: bool) -> bool {
            let value = i32::from(enabled);
            unsafe {
                DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_CLOAK as u32,
                    (&value as *const i32).cast(),
                    std::mem::size_of::<i32>() as u32,
                ) >= 0
            }
        }
    }
    impl Drop for Cloak {
        fn drop(&mut self) {
            Self::set(self.0, false);
        }
    }

    fn prepare(
        win: &tauri::Window,
        hwnd: HWND,
        crop: Option<[f32; 4]>,
    ) -> Option<(Overlay, [f32; 4])> {
        if !motion_enabled() || unsafe { GetForegroundWindow() != hwnd || IsIconic(hwnd) != 0 } {
            return None;
        }
        let from = client_rect(hwnd)?;
        let screen = monitor_rect(hwnd)?;
        let w = (screen.right - screen.left) as f32;
        let h = (screen.bottom - screen.top) as f32;
        let source = [
            (from.left - screen.left) as f32 / w,
            (from.top - screen.top) as f32 / h,
            (from.right - from.left) as f32 / w,
            (from.bottom - from.top) as f32 / h,
        ];
        let [x, y, width, height] = crop.unwrap_or(source);
        if ![x, y, width, height].iter().all(|n| n.is_finite())
            || width <= 0.
            || height <= 0.
            || x < 0.
            || y < 0.
            || x + width > 1.00001
            || y + height > 1.00001
        {
            return None;
        }
        let at = RECT {
            left: screen.left + (x * w).round() as i32,
            top: screen.top + (y * h).round() as i32,
            right: screen.left + ((x + width) * w).round() as i32,
            bottom: screen.top + ((y + height) * h).round() as i32,
        };
        let overlay = Overlay::create(win, hwnd, at, crop)?;
        Some((overlay, source))
    }

    fn wait_for_layout(
        win: &tauri::Window,
        hwnd: HWND,
        channel: &tauri::ipc::Channel<ViewportChange>,
        source: [f32; 4],
        presenting: bool,
    ) -> bool {
        let Some(view) = client_rect(hwnd) else {
            return false;
        };
        let ready = format!("immersive-ready-{}-{}", channel.id(), presenting);
        let (tx, rx) = std::sync::mpsc::channel();
        let app = win.app_handle();
        let token = app.once(ready.clone(), move |event| {
            let _ = tx.send(event.payload() == "true");
        });
        let sent = channel
            .send(ViewportChange {
                source,
                width: view.right - view.left,
                height: view.bottom - view.top,
                ready,
                presenting,
            })
            .is_ok();
        let timeout = if presenting { 90 } else { 210 };
        let acknowledged = sent
            && rx
                .recv_timeout(Duration::from_millis(timeout))
                .unwrap_or(false);
        app.unlisten(token);
        acknowledged
    }

    // The main window is the only immersive window. Both focus events and
    // the end-of-transition handoff run on its UI thread. Only undo a
    // promotion we own, preserving any pre-existing user pin.
    thread_local! {
        static TEMPORARY_PIN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    pub(crate) fn sync_layer(win: &tauri::Window, focused: bool) {
        let Ok(handle) = win.hwnd() else { return };
        let hwnd = handle.0;
        let fullscreen = focused && win.is_fullscreen().unwrap_or(false);
        TEMPORARY_PIN.with(|pin| unsafe {
            let promote = fullscreen && GetForegroundWindow() == hwnd && IsIconic(hwnd) == 0;
            if !promote && !pin.get() {
                return;
            }
            if !promote && win.is_always_on_top().unwrap_or(false) {
                pin.set(false);
                return;
            }
            let already_pinned = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST != 0;
            if SetWindowPos(
                hwnd,
                if promote {
                    HWND_TOPMOST
                } else {
                    HWND_NOTOPMOST
                },
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            ) != 0
            {
                pin.set(promote && (pin.get() || !already_pinned));
            }
        });
    }

    fn refresh_layer(win: &tauri::Window) {
        let main = win.clone();
        let _ = win.run_on_main_thread(move || sync_layer(&main, true));
    }

    // Save the placement before unmaximizing. Tao saves its copy later, after
    // removing the maximized style, which can lose the original snap position.
    struct Placement {
        window: WINDOWPLACEMENT,
        screen: RECT,
        client: RECT,
    }

    fn matches(a: RECT, b: RECT) -> bool {
        a.left.abs_diff(b.left) <= 2
            && a.top.abs_diff(b.top) <= 2
            && a.right.abs_diff(b.right) <= 2
            && a.bottom.abs_diff(b.bottom) <= 2
    }

    impl Placement {
        fn capture(hwnd: HWND) -> Option<Self> {
            let mut window: WINDOWPLACEMENT = unsafe { std::mem::zeroed() };
            window.length = std::mem::size_of::<WINDOWPLACEMENT>() as u32;
            if unsafe { GetWindowPlacement(hwnd, &mut window) } == 0 {
                return None;
            }
            Some(Self {
                window,
                screen: monitor_rect(hwnd)?,
                client: client_rect(hwnd)?,
            })
        }

        fn restore_if_needed(&self, hwnd: HWND) {
            // Windows may have reconfigured the displays during playback. In
            // that case keep the placement the window manager chose instead.
            if unsafe { IsIconic(hwnd) != 0 || IsWindowVisible(hwnd) == 0 }
                || !monitor_rect(hwnd).is_some_and(|m| matches(m, self.screen))
            {
                return;
            }
            let maximized = unsafe { IsZoomed(hwnd) != 0 };
            if maximized != (self.window.showCmd == SW_SHOWMAXIMIZED as u32)
                || !client_rect(hwnd).is_some_and(|r| matches(r, self.client))
            {
                unsafe {
                    SetWindowPlacement(hwnd, &self.window);
                }
            }
        }
    }

    pub fn transition(
        win: &tauri::Window,
        on: bool,
        restore: bool,
        handoff: Option<tauri::ipc::Channel<ViewportChange>>,
        crop: Option<[f32; 4]>,
    ) -> Result<ImmersiveFullscreenState, String> {
        static TRANSITION: Mutex<Option<Placement>> = Mutex::new(None);
        let mut previous = TRANSITION.lock().map_err(|e| e.to_string())?;
        let hwnd = win.hwnd().map_err(|e| e.to_string())?.0;
        let restore = previous
            .as_ref()
            .map_or(restore, |p| p.window.showCmd == SW_SHOWMAXIMIZED as u32);
        if win.is_fullscreen().map_err(|e| e.to_string())? == on {
            refresh_layer(win);
            return Ok(ImmersiveFullscreenState {
                is_fullscreen: on,
                was_maximized_before_fullscreen: on && restore,
                motion_ready: false,
            });
        }
        let origin = Placement::capture(hwnd);
        let overlay = handoff
            .as_ref()
            .and_then(|_| prepare(win, hwnd, if on { None } else { crop }));
        let _guard = Transitions::pause(hwnd);
        let cloak = if overlay.is_some() && Cloak::set(hwnd, true) {
            // Apply the cloak before Windows moves the client origin to (0,0).
            unsafe {
                DwmFlush();
            }
            Some(Cloak(hwnd))
        } else {
            None
        };
        let mut result = instant(win, on, restore)?;
        // The logical fullscreen bit alone does not confirm the Win32 resize.
        let state = win.is_fullscreen().map_err(|e| e.to_string())?;
        let wrong_screen = on
            && origin
                .as_ref()
                .is_some_and(|p| !client_rect(hwnd).is_some_and(|r| matches(r, p.screen)));
        if state != on || wrong_screen {
            if on {
                let _ = instant(win, false, result.was_maximized_before_fullscreen);
                if let Some(p) = origin {
                    p.restore_if_needed(hwnd);
                }
            }
            refresh_layer(win);
            return Err("窗口未完成全屏切换".into());
        }
        if on {
            *previous = origin;
        } else if let Some(p) = previous.take() {
            p.restore_if_needed(hwnd);
        }
        if let (Some((overlay, source)), Some(channel)) = (overlay, handoff) {
            let prepared = wait_for_layout(win, hwnd, &channel, source, false);
            let clip = if on && prepared {
                RevealClip::install(hwnd, overlay.at)
            } else {
                None
            };
            drop(cloak);
            // A cloaked WebView can acknowledge layout without presenting it.
            // Keep the preview through the first visible paint, not a fixed sleep.
            if prepared {
                result.motion_ready = wait_for_layout(win, hwnd, &channel, source, true);
            }
            unsafe {
                DwmFlush();
            }
            drop(clip);
            drop(overlay);
        }
        refresh_layer(win);
        Ok(result)
    }
}
