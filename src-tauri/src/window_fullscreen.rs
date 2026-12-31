use serde::Serialize;

#[cfg(windows)]
mod dissolve;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImmersiveFullscreenState {
    pub is_fullscreen: bool,
    pub was_maximized_before_fullscreen: bool,
}

// The WebView acknowledges a paint at the actual destination size.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportChange {
    width: i32,
    height: i32,
    ready: String,
}

#[tauri::command]
pub async fn set_immersive_fullscreen(
    window: tauri::Window,
    webview: tauri::Webview,
    fullscreen: bool,
    restore_maximized: bool,
    handoff: Option<tauri::ipc::JavaScriptChannelId>,
    backdrop: Option<String>,
) -> Result<ImmersiveFullscreenState, String> {
    #[cfg(windows)]
    {
        if window.label() != "main" {
            return Err("仅主窗口可切换沉浸模式".into());
        }
        let handoff = handoff.map(|id| id.channel_on(webview));
        tauri::async_runtime::spawn_blocking(move || {
            native::transition(&window, fullscreen, restore_maximized, handoff, backdrop)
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
    })
}

#[cfg(windows)]
pub(crate) mod native {
    use super::dissolve::Dissolve;
    use super::*;
    use std::{
        sync::{
            atomic::{AtomicPtr, Ordering},
            Mutex,
        },
        time::Duration,
    };
    use tauri::{Listener, Manager};
    use windows_sys::Win32::{
        Foundation::{HWND, POINT, RECT},
        Graphics::{
            Dwm::{
                DwmFlush, DwmGetWindowAttribute, DwmSetWindowAttribute,
                DWMWA_TRANSITIONS_FORCEDISABLED,
            },
            Gdi::{
                ClientToScreen, GetMonitorInfoW, MonitorFromWindow, MONITORINFO,
                MONITOR_DEFAULTTONEAREST,
            },
        },
        UI::WindowsAndMessaging::*,
    };
    // Only the serialized main-window command can own this guard. The UI
    // thread must never wait on its mutex while processing a window message.
    static RESIZING: AtomicPtr<std::ffi::c_void> = AtomicPtr::new(std::ptr::null_mut());
    pub(crate) fn is_resizing(hwnd: HWND) -> bool {
        RESIZING.load(Ordering::Relaxed) == hwnd
    }

    struct ResizeGuard;
    impl ResizeGuard {
        fn begin(hwnd: HWND) -> Self {
            RESIZING.store(hwnd, Ordering::Relaxed);
            Self
        }
    }
    impl Drop for ResizeGuard {
        fn drop(&mut self) {
            RESIZING.store(std::ptr::null_mut(), Ordering::Relaxed);
        }
    }

    // The WebView occupies the client area. Invisible resize borders are
    // part of GetWindowRect, but not part of the WebView layout.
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
                // Some compositors support setting this flag but not reading it.
                // This window normally uses the system default.
                DwmGetWindowAttribute(hwnd, key, (&mut old as *mut i32).cast(), size);
                if DwmSetWindowAttribute(hwnd, key, (&1i32 as *const i32).cast(), size) < 0 {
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

    fn wait_for_layout(
        win: &tauri::Window,
        hwnd: HWND,
        channel: &tauri::ipc::Channel<ViewportChange>,
    ) {
        let Some(view) = client_rect(hwnd) else {
            return;
        };
        let ready = format!("immersive-ready-{}", channel.id());
        let (tx, rx) = std::sync::mpsc::channel();
        let app = win.app_handle();
        let token = app.once(ready.clone(), move |_| {
            let _ = tx.send(());
        });
        let sent = channel
            .send(ViewportChange {
                width: view.right - view.left,
                height: view.bottom - view.top,
                ready,
            })
            .is_ok();
        if sent {
            let _ = rx.recv_timeout(Duration::from_millis(185));
        }
        app.unlisten(token);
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
            if promote && is_resizing(hwnd) {
                return;
            }
            if !promote && !pin.get() {
                return;
            }
            if !promote && win.is_always_on_top().unwrap_or(false) {
                pin.set(false);
                return;
            }
            let already_pinned = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST != 0;
            if already_pinned == promote {
                if !promote {
                    pin.set(false);
                }
                return;
            }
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
        let (tx, rx) = std::sync::mpsc::channel();
        if win
            .run_on_main_thread(move || {
                sync_layer(&main, true);
                let _ = tx.send(());
            })
            .is_ok()
        {
            // This runs on the blocking command worker, never on the UI thread.
            let _ = rx.recv_timeout(Duration::from_millis(100));
        }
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
        backdrop: Option<String>,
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
            });
        }
        let origin = Placement::capture(hwnd);
        let dissolve = if handoff.is_some() && motion_enabled() {
            origin.as_ref().and_then(|placement| {
                Dissolve::begin(win, hwnd, placement.screen, backdrop.as_deref()?)
            })
        } else {
            None
        };
        if on && handoff.is_some() && !dissolve::in_foreground(hwnd) {
            // Restoring a maximized window can otherwise steal focus back
            // from the app the user selected during the fade.
            return Ok(ImmersiveFullscreenState {
                is_fullscreen: false,
                was_maximized_before_fullscreen: false,
            });
        }
        let _guard = Transitions::pause(hwnd);
        let resize = ResizeGuard::begin(hwnd);
        let result = instant(win, on, restore)?;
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
            drop(resize);
            refresh_layer(win);
            return Err("窗口未完成全屏切换".into());
        }
        if on {
            *previous = origin;
        } else if let Some(p) = previous.take() {
            p.restore_if_needed(hwnd);
        }
        if let (Some(layer), Some(channel)) = (dissolve, handoff) {
            wait_for_layout(win, hwnd, &channel);
            unsafe {
                DwmFlush();
            }
            layer.reveal();
        }
        // Promoting the player while the dissolve is visible can move it
        // above the popup, exposing Windows' intermediate restore surface.
        drop(resize);
        refresh_layer(win);
        Ok(result)
    }
}
