use super::{draw::Renderer, model::*};
use crate::taskbar::snap::{Bar, Snap};
use crate::{foreground_window::get_foreground_fullscreen_state, taskbar::zorder_guard};
use serde_json::{json, Value};
use std::{
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use windows::{
    core::{w, Result as WinResult},
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTOPRIMARY},
        System::{Com::*, LibraryLoader::GetModuleHandleW},
        UI::{
            HiDpi::{GetDpiForSystem, GetDpiForWindow},
            Input::KeyboardAndMouse::*,
            WindowsAndMessaging::*,
        },
    },
};

const WM_MOUSELEAVE: u32 = 0x02A3;
const WAKE: u32 = WM_APP + 91;
const REFLOW: u32 = WAKE + 1;
const EXIT: u32 = WAKE + 2;
const LOST_CAPTURE: u32 = WAKE + 3;
const DRAG_TIMER: usize = 4;
struct Worker {
    hwnd: isize,
    tx: mpsc::Sender<Command>,
    thread: thread::JoinHandle<()>,
}
static WORKER: Mutex<Option<Worker>> = Mutex::new(None);

pub fn dispatch(app: AppHandle, cmd: Command) -> Result<bool, String> {
    let mut slot = WORKER.lock().map_err(|e| e.to_string())?;
    if slot.as_ref().is_some_and(|w| w.thread.is_finished()) {
        slot.take();
    }
    if matches!(cmd, Command::Open) {
        if slot.is_some() {
            return Ok(true);
        }
        let (ready, wait) = mpsc::sync_channel(0);
        let (tx, rx) = mpsc::channel();
        let thread = thread::Builder::new()
            .name("taskbar-compositor".into())
            .spawn(move || unsafe {
                let result = run(&app, rx, &ready);
                if let Err(e) = result {
                    let err = e.to_string();
                    eprintln!("Taskbar compositor: {err}");
                    if ready.send(Err(err.clone())).is_err() {
                        let _ = app.emit_to("main", "native-taskbar:failed", err);
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        let hwnd = wait.recv().map_err(|e| e.to_string())??;
        drop(wait);
        *slot = Some(Worker { hwnd, tx, thread });
        return Ok(true);
    }
    if let Some(w) = slot.as_ref() {
        let closing = matches!(cmd, Command::Close);
        let result = w.tx.send(cmd).is_ok()
            && unsafe { PostMessageW(Some(HWND(w.hwnd as _)), WAKE, WPARAM(0), LPARAM(0)).is_ok() };
        if closing {
            let w = slot.take().unwrap();
            drop(slot);
            if result {
                let _ = w.thread.join();
            }
        }
        return Ok(result);
    }
    Ok(false)
}
unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as _),
        WM_ERASEBKGND => LRESULT(1),
        WM_CAPTURECHANGED | WM_CANCELMODE => {
            let _ = PostMessageW(Some(hwnd), LOST_CAPTURE, wp, lp);
            LRESULT(0)
        }
        WM_DPICHANGED | WM_DISPLAYCHANGE | WM_SETTINGCHANGE | WM_CLOSE => {
            let _ = PostMessageW(
                Some(hwnd),
                if msg == WM_CLOSE { EXIT } else { REFLOW },
                wp,
                lp,
            );
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wp, lp),
    }
}
struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}
struct OwnedWindow(HWND);
impl Drop for OwnedWindow {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}

unsafe fn create_window() -> WinResult<OwnedWindow> {
    let module = GetModuleHandleW(None)?;
    let class = w!("LyciaNativeTaskbar");
    RegisterClassW(&WNDCLASSW {
        lpfnWndProc: Some(proc),
        hInstance: module.into(),
        lpszClassName: class,
        hCursor: LoadCursorW(None, IDC_ARROW)?,
        ..Default::default()
    });
    let hwnd = CreateWindowExW(
        WS_EX_NOREDIRECTIONBITMAP | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
        class,
        w!("Lycia 铃动窗"),
        WS_POPUP,
        100,
        100,
        280,
        BAR,
        None,
        None,
        Some(module.into()),
        None,
    )?;
    Ok(OwnedWindow(hwnd))
}

unsafe fn run(
    app: &AppHandle,
    rx: mpsc::Receiver<Command>,
    ready: &mpsc::SyncSender<Result<isize, String>>,
) -> WinResult<()> {
    CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
    let _apt = Apartment;
    let owned = create_window()?;
    let hwnd = owned.0;
    let mut view = View {
        hwnd,
        app,
        renderer: Renderer::new(hwnd)?,
        ui: Ui::new(),
        drag: None,
        pointer_inside: false,
        visible: false,
        guard: false,
        fullscreen: get_foreground_fullscreen_state().is_fullscreen,
        pending: None,
    };
    if ready.send(Ok(hwnd.0 as isize)).is_err() {
        return Ok(());
    }
    SetTimer(Some(hwnd), 1, 1000, None);
    let mut m = MSG::default();
    loop {
        let status = GetMessageW(&mut m, None, 0, 0).0;
        if status == 0 {
            break;
        }
        if status < 0 {
            return Err(windows::core::Error::from_win32());
        }
        let redraw = match m.message {
            WAKE => {
                let mut dirty = false;
                while let Ok(cmd) = rx.try_recv() {
                    if matches!(cmd, Command::Close) {
                        return Ok(());
                    }
                    dirty |= view.command(cmd)?;
                }
                dirty
            }
            LOST_CAPTURE if GetCapture() != hwnd => view.cancel_drag()?,
            REFLOW => {
                view.layout()?;
                true
            }
            EXIT => {
                view.action("close");
                false
            }
            WM_TIMER => view.timer(m.wParam.0)?,
            WM_MOUSEMOVE | WM_LBUTTONDOWN | WM_LBUTTONUP | WM_MOUSEWHEEL | WM_MOUSELEAVE => {
                view.mouse(m.message, m.wParam, m.pt)?
            }
            _ => {
                let _ = TranslateMessage(&m);
                DispatchMessageW(&m);
                false
            }
        };
        if redraw && view.visible {
            view.render()?
        }
    }
    Ok(())
}
struct Drag {
    hit: Hit,
    start: POINT,
    last: POINT,
    bar_origin: POINT,
    original: Placement,
    scale: f64,
    snap: Option<Snap>,
    moved: bool,
}
struct View<'a> {
    hwnd: HWND,
    app: &'a AppHandle,
    renderer: Renderer,
    ui: Ui,
    drag: Option<Drag>,
    pointer_inside: bool,
    visible: bool,
    guard: bool,
    fullscreen: bool,
    pending: Option<(Hit, Value)>,
}
impl Drop for View<'_> {
    fn drop(&mut self) {
        self.set_hover(None);
        if self.guard {
            zorder_guard::uninstall()
        }
    }
}
impl View<'_> {
    fn emit(&self, payload: Value) {
        let _ = self.app.emit_to("main", "taskbar-player:action", payload);
    }
    fn action(&self, name: &str) {
        self.emit(json!({"type":name}))
    }
    fn save(&self) {
        let p = &self.ui.state.place;
        let _ = self.app.emit_to(
            "main",
            "native-taskbar:bounds",
            json!({"width":p.width,"offset":p.offset,"position":p.position}),
        );
    }
    unsafe fn command(&mut self, cmd: Command) -> WinResult<bool> {
        match cmd {
            Command::State(mut s) => {
                // A new cover or lyric payload can arrive before the button is released.
                if self.drag.as_ref().is_some_and(|d| d.moved) {
                    let fullscreen = s.place.fullscreen;
                    s.place = self.ui.state.place.clone();
                    s.place.fullscreen = fullscreen;
                }
                self.rotation();
                let changed = self.ui.state.clock.song_path != s.clock.song_path;
                self.ui.state = s;
                self.ui.set_lines();
                if changed {
                    self.renderer.previous = None;
                    self.ui.follow_at = None;
                    self.pending = None;
                    self.ui.rotation = 0.;
                }
                self.layout()?;
            }
            Command::Place(p) => {
                if self.drag.is_some() && self.ui.state.place.fullscreen != p.fullscreen {
                    self.cancel_drag()?;
                }
                if self.drag.as_ref().is_some_and(|d| d.moved) || self.ui.state.place == p {
                    return Ok(false);
                }
                self.ui.state.place = p;
                self.layout()?;
            }
            Command::Clock(c) => {
                let before = &self.ui.state.clock;
                if c.song_path != before.song_path {
                    return Ok(false);
                }
                // A volume echo need not rebuild a hidden slider or restart animations.
                if !self.ui.volume
                    && c.is_playing == before.is_playing
                    && c.audio_delay == before.audio_delay
                    && c.playback_time == before.playback_time
                {
                    self.ui.state.clock = c;
                    return Ok(false);
                }
                self.rotation();
                self.ui.state.clock = c;
            }
            Command::Queue(q) => {
                if self.ui.panel.is_none() {
                    return Ok(false);
                }
                self.ui.queue = q;
                self.ui.scroll = self.ui.scroll.min(self.ui.max_scroll());
                self.renderer.songs.clear();
                self.pending = None;
            }
            _ => return Ok(false),
        }
        Ok(true)
    }
    fn rotation(&mut self) {
        let now = Instant::now();
        if self.ui.state.clock.is_playing && self.ui.state.cover_rotate {
            self.ui.rotation =
                (self.ui.rotation + (now - self.ui.updated).as_secs_f32() * 18.) % 360.;
        }
        self.ui.updated = now;
    }
    fn time(&self) -> f64 {
        let c = &self.ui.state.clock;
        let time = if c.is_playing {
            self.app
                .state::<crate::player::PlayerState>()
                .progress
                .media_seconds()
        } else {
            c.playback_time
        };
        time - c.audio_delay
    }
    unsafe fn render(&mut self) -> WinResult<()> {
        self.rotation();
        self.ui.select(self.time());
        self.renderer.load_queue(self.app, &self.ui);
        let interacting =
            self.pointer_inside || self.drag.is_some() || self.ui.panel.is_some() || self.ui.volume;
        self.renderer.set_background_delay(if interacting {
            0
        } else {
            self.ui.state.background_hide_delay_secs.min(10)
        })?;
        self.renderer.draw(&self.ui)?;
        let _ = KillTimer(Some(self.hwnd), 2);
        if self.ui.timed() && self.ui.next_change.is_finite() {
            let ms = ((self.ui.next_change - self.ui.now) * 1000.)
                .ceil()
                .clamp(12., 60000.) as u32;
            SetTimer(Some(self.hwnd), 2, ms, None);
        }
        Ok(())
    }
    unsafe fn timer(&mut self, id: usize) -> WinResult<bool> {
        match id {
            1 => {
                let full = get_foreground_fullscreen_state().is_fullscreen;
                if self.fullscreen != full {
                    self.fullscreen = full;
                    self.layout()?;
                    return Ok(true);
                }
                if self.ui.follow_at.is_some_and(|t| Instant::now() >= t) {
                    self.ui.follow_at = None;
                    return Ok(true);
                }
                if !self.visible || !self.ui.timed() {
                    return Ok(false);
                }
                let drift = self.time() - (self.ui.now + self.ui.updated.elapsed().as_secs_f64());
                Ok(drift.abs() > 0.12)
            }
            2 => {
                let remaining = self.ui.next_change - self.time();
                if remaining > 0.008 && remaining.is_finite() {
                    SetTimer(
                        Some(self.hwnd),
                        2,
                        (remaining * 1000.).ceil().clamp(12., 1000.) as u32,
                        None,
                    );
                    return Ok(false);
                }
                Ok(true)
            }
            DRAG_TIMER => {
                if self.drag.is_none() {
                    let _ = KillTimer(Some(self.hwnd), DRAG_TIMER);
                    return Ok(false);
                }
                if GetCapture() != self.hwnd || GetAsyncKeyState(VK_ESCAPE.0 as _) < 0 {
                    return self.cancel_drag();
                }
                // A no-activate window may miss a release outside its client area.
                let primary = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
                    VK_RBUTTON
                } else {
                    VK_LBUTTON
                };
                let mut cursor = POINT::default();
                GetCursorPos(&mut cursor)?;
                if GetAsyncKeyState(primary.0 as i32) >= 0 {
                    return self.mouse(WM_LBUTTONUP, WPARAM(0), cursor);
                }
                if self.drag.as_ref().is_some_and(|d| d.last != cursor) {
                    return self.mouse(WM_MOUSEMOVE, WPARAM(0), cursor);
                }
                // Re-evaluate Shift without requiring an extra pixel of mouse travel.
                if let Some(snap) = self.drag.as_mut().and_then(|d| d.snap.as_mut()) {
                    let mut rect = RECT::default();
                    GetWindowRect(self.hwnd, &mut rect)?;
                    snap.update(cursor, rect.left);
                }
                Ok(false)
            }
            3 => {
                let _ = KillTimer(Some(self.hwnd), 3);
                if let Some((_, action)) = self.pending.take() {
                    self.emit(action)
                }
                Ok(false)
            }
            _ => Ok(false),
        }
    }
    unsafe fn layout(&mut self) -> WinResult<()> {
        if self.ui.state.place.width == 0 {
            return Ok(());
        }
        let show = !(self.fullscreen || self.ui.state.place.fullscreen);
        let top = show && self.ui.state.always_on_top;
        if !top && self.guard {
            zorder_guard::uninstall();
            self.guard = false
        }
        if !show {
            if let Some(d) = self.drag.take() {
                let fullscreen = self.ui.state.place.fullscreen;
                self.ui.state.place = d.original;
                self.ui.state.place.fullscreen = fullscreen;
                let _ = KillTimer(Some(self.hwnd), DRAG_TIMER);
                if GetCapture() == self.hwnd {
                    let _ = ReleaseCapture();
                }
            }
            if self.visible {
                self.set_hover(None);
                self.panel(None);
                let _ = KillTimer(Some(self.hwnd), 2);
                let _ = ShowWindow(self.hwnd, SW_HIDE);
                self.pointer_inside = false;
                self.renderer.suspend()?;
                self.visible = false;
            }
            return Ok(());
        }
        let ui = &mut self.ui;
        let primary = GetDpiForSystem() as f32 / 96.;
        let p = &ui.state.place;
        let free = p.position;
        ui.dock_height_px = None;
        let (mut x, mut y) = if let Some(pos) = free {
            let scale = pos.scale_factor.unwrap_or(primary as _);
            (
                (pos.x * scale).round() as i32,
                (pos.y * scale).round() as i32,
            )
        } else {
            let bar = if let Some(bar) = Bar::current() {
                ui.dock_height_px = Some(bar.height_px());
                bar
            } else {
                let bottom = GetSystemMetrics(SM_CYSCREEN);
                Bar {
                    rect: RECT {
                        left: 0,
                        top: bottom - (BAR as f32 * primary).round() as i32,
                        right: GetSystemMetrics(SM_CXSCREEN),
                        bottom,
                    },
                    scale: primary as f64,
                }
            };
            let origin = bar.origin(p.offset);
            (
                origin.x.min(bar.rect.right - (18. * primary) as i32),
                origin.y,
            )
        };
        ui.scale = if free.is_some() {
            GetDpiForWindow(self.hwnd).max(96) as f32 / 96.
        } else {
            primary
        };
        let px = |v: i32| (v as f32 * ui.scale).round() as i32;
        let width = px(ui.width());
        let bar_height = ui.bar_height_px();
        if free.is_some() || ui.panel.is_some() {
            // Measure from the collapsed bar, even when the panel is already
            // open. A docked bar belongs to the primary taskbar even if its
            // horizontal offset deliberately hides part of it off screen.
            let anchor = if free.is_some() {
                POINT {
                    x: x + width / 2,
                    y: y + bar_height / 2,
                }
            } else {
                POINT::default()
            };
            let monitor = MonitorFromPoint(anchor, MONITOR_DEFAULTTOPRIMARY);
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as _,
                ..Default::default()
            };
            let found = GetMonitorInfoW(monitor, &mut info).as_bool();
            if free.is_some() && found {
                let r = info.rcMonitor;
                x = x.clamp(r.left - width + px(24), r.right - px(24));
                y = y.clamp(r.top, (r.bottom - bar_height).max(r.top));
            }
            if ui.panel.is_some() {
                let (top, bottom) = if found {
                    (info.rcWork.top, info.rcWork.bottom)
                } else {
                    (0, GetSystemMetrics(SM_CYSCREEN))
                };
                ui.fit_panel(y - top, bottom - y - bar_height);
            }
        }
        SetWindowPos(
            self.hwnd,
            Some(if top { HWND_TOPMOST } else { HWND_NOTOPMOST }),
            x,
            y - ui.bar_top_px(),
            width,
            bar_height + ui.panel_height_px(),
            SWP_NOACTIVATE
                | SWP_SHOWWINDOW
                | if self.drag.as_ref().is_some_and(|d| d.moved) {
                    SWP_NOZORDER
                } else {
                    Default::default()
                },
        )?;
        self.visible = true;
        if top && !self.guard {
            self.guard = zorder_guard::install(self.hwnd.0 as isize)
        }
        Ok(())
    }
    fn panel(&mut self, p: Option<Panel>) {
        if self.ui.panel == p {
            return;
        }
        if self.ui.panel.is_none() || p.is_none() {
            let _ = self
                .app
                .emit_to("main", "native-taskbar:queue", p.is_some());
        }
        if p.is_none() {
            self.ui.queue = vec![];
            self.renderer.songs.clear()
        }
        self.ui.panel = p;
        self.ui.scroll = 0;
        self.ui.follow_at = None;
        self.pending = None;
        self.set_hover(None);
    }
    fn set_hover(&mut self, h: Option<Hit>) -> bool {
        if h == self.ui.hover && !(h.is_none() && self.ui.volume) {
            return false;
        }
        if matches!(h, Some(Hit::Prev | Hit::Next))
            || matches!(self.ui.hover, Some(Hit::Prev | Hit::Next))
        {
            let direction = match h {
                Some(Hit::Prev) => Some("previous"),
                Some(Hit::Next) => Some("next"),
                _ => None,
            };
            let _ = self.app.emit_to(
                "main",
                "song-notification:hover",
                json!({"source":"taskbar","direction":direction}),
            );
        }
        self.ui.hover = h;
        if h.is_none() {
            self.ui.volume = false;
        }
        true
    }
    fn volume(&mut self, v: i32) -> bool {
        let v = v.clamp(0, 100);
        if self.ui.state.clock.volume == v {
            return false;
        }
        self.ui.state.clock.volume = v;
        self.emit(json!({"type":"set-volume","volume":v}));
        true
    }
    unsafe fn click(&mut self, hit: Hit) -> WinResult<()> {
        match hit {
            Hit::Cover => self.action("toggle-main-window"),
            Hit::Play => self.action("toggle-play"),
            Hit::Prev => self.action("prev-song"),
            Hit::Next => self.action("next-song"),
            Hit::Close => self.action("close"),
            Hit::Volume => self.ui.volume = true,
            Hit::Mute => self.action("toggle-mute"),
            Hit::Panel | Hit::Collapse => {
                self.panel(if self.ui.panel.is_none() {
                    Some(Panel::Queue)
                } else {
                    None
                });
                // The toggle remains under the pointer on both transitions.
                if hit == Hit::Panel {
                    self.set_hover(Some(hit));
                }
                self.layout()?;
            }
            Hit::Tab(tab) => self.panel(Some(tab)),
            Hit::Row(i) => {
                let double = self.pending.take().is_some_and(|(last, _)| last == hit);
                let action = if self.ui.panel == Some(Panel::Lyrics) {
                    let Some(&idx) = self.ui.visible_lines.get(i) else {
                        return Ok(());
                    };
                    let time = self.ui.state.parsed_lyrics[idx].time;
                    if double {
                        self.emit(json!({"type":"seek-play-lyric","time":time}));
                        return Ok(());
                    }
                    json!({"type":"seek-lyric","time":time})
                } else {
                    let Some(path) = self.ui.queue.get(i) else {
                        return Ok(());
                    };
                    let action = json!({"type":"play-queue-path","path":path});
                    if !self.ui.state.double_click_to_pause
                        || Some(path) != self.ui.state.clock.song_path.as_ref()
                    {
                        self.emit(action);
                        return Ok(());
                    }
                    if double {
                        self.action("toggle-play");
                        return Ok(());
                    }
                    action
                };
                self.pending = Some((hit, action));
                SetTimer(Some(self.hwnd), 3, 260, None);
            }
            _ => {}
        }
        Ok(())
    }
    unsafe fn cancel_drag(&mut self) -> WinResult<bool> {
        let Some(d) = self.drag.take() else {
            return Ok(false);
        };
        let _ = KillTimer(Some(self.hwnd), DRAG_TIMER);
        if GetCapture() == self.hwnd {
            let _ = ReleaseCapture();
        }
        self.set_hover(None);
        if d.moved {
            let fullscreen = self.ui.state.place.fullscreen;
            self.ui.state.place = d.original;
            self.ui.state.place.fullscreen = fullscreen;
            self.layout()?;
        }
        Ok(true)
    }
    unsafe fn drag_to(&mut self, pt: POINT) -> WinResult<bool> {
        let Some(d) = self.drag.as_mut() else {
            return Ok(false);
        };
        if !matches!(d.hit, Hit::Body | Hit::Cover | Hit::Left | Hit::Right) {
            return Ok(false);
        }
        let dx = pt.x - d.start.x;
        let dy = pt.y - d.start.y;
        if !d.moved && dx.abs().max(dy.abs()) < (4. * d.scale).round() as i32 {
            return Ok(false);
        }
        let first = !d.moved;
        d.moved = true;
        let scale = self.ui.scale as f64;
        let resized = matches!(d.hit, Hit::Left | Hit::Right);
        let p = &mut self.ui.state.place;
        if resized {
            // A resize keeps the opposite edge fixed and never changes docking mode.
            let delta = (dx as f64 / d.scale).round() as i32;
            p.width = (d.original.width + if d.hit == Hit::Left { -delta } else { delta })
                .clamp(220, 600);
            let shift = if d.hit == Hit::Left {
                d.original.width - p.width
            } else {
                0
            };
            if let Some(pos) = &mut p.position {
                pos.x = d.bar_origin.x as f64 / d.scale + shift as f64;
                pos.y = d.bar_origin.y as f64 / d.scale;
                pos.scale_factor = Some(d.scale);
            } else {
                p.offset = d.original.offset + shift;
            }
        } else {
            // Keep the grab point stable when crossing between different DPIs.
            let grab_x = (d.start.x - d.bar_origin.x) as f64 / d.scale;
            let grab_y = ((d.start.y - d.bar_origin.y) as f64 / d.scale).clamp(0., BAR as f64);
            let left = pt.x - (grab_x * scale).round() as i32;
            p.position = Some(Position {
                x: left as f64 / scale,
                y: pt.y as f64 / scale - grab_y,
                scale_factor: Some(scale),
            });
            let width = p.width.clamp(220, 600);
            let snap = d.snap.get_or_insert_with(|| Snap::new(width));
            snap.update(pt, left);
        }
        let mut redraw = resized;
        if first && !resized {
            redraw |= self.ui.panel.is_some() || self.ui.volume || self.ui.dock_height_px.is_some();
            self.panel(None);
            redraw |= self.set_hover(None);
        }
        self.layout()?;
        Ok(redraw)
    }
    // Hovered controls can be cleared by a drag or a panel change while the
    // pointer is still inside the window. Track the window boundary separately.
    unsafe fn track_pointer(&mut self) -> bool {
        if self.pointer_inside {
            return false;
        }
        self.pointer_inside = TrackMouseEvent(&mut TRACKMOUSEEVENT {
            cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as _,
            dwFlags: TME_LEAVE,
            hwndTrack: self.hwnd,
            ..Default::default()
        })
        .is_ok();
        self.pointer_inside
    }
    unsafe fn mouse(&mut self, msg: u32, wp: WPARAM, pt: POINT) -> WinResult<bool> {
        if !self.visible {
            return Ok(false);
        }
        if msg == WM_MOUSELEAVE {
            let was_inside = std::mem::take(&mut self.pointer_inside);
            return Ok(self.drag.is_none() && (self.set_hover(None) || was_inside));
        }
        let mut rect = RECT::default();
        GetWindowRect(self.hwnd, &mut rect)?;
        let scale = self.ui.scale as f64;
        let (x, y) = (pt.x - rect.left, pt.y - rect.top);
        let hit = self.ui.hit(x, y);
        let bar_x = x as f32 / self.ui.content_scale();
        let slider = ((bar_x - 78.) * 100. / (self.ui.content_width() - 135.)).round() as i32;
        match msg {
            WM_LBUTTONDOWN => {
                let entered = self.track_pointer();
                SetCapture(self.hwnd);
                if matches!(
                    hit,
                    Hit::Body | Hit::Cover | Hit::Left | Hit::Right | Hit::Slider
                ) {
                    SetTimer(Some(self.hwnd), DRAG_TIMER, 24, None);
                }
                self.drag = Some(Drag {
                    hit,
                    start: pt,
                    last: pt,
                    bar_origin: POINT {
                        x: rect.left,
                        y: rect.top + self.ui.bar_top_px(),
                    },
                    original: self.ui.state.place.clone(),
                    scale,
                    snap: None,
                    moved: false,
                });
                return Ok((hit == Hit::Slider && self.volume(slider)) || entered);
            }
            WM_LBUTTONUP => {
                if GetCapture() != self.hwnd || GetAsyncKeyState(VK_ESCAPE.0 as _) < 0 {
                    return self.cancel_drag();
                }
                self.drag_to(pt)?;
                let _ = KillTimer(Some(self.hwnd), DRAG_TIMER);
                let _ = ReleaseCapture();
                if let Some(d) = self.drag.take() {
                    if pt.x < rect.left
                        || pt.x >= rect.right
                        || pt.y < rect.top
                        || pt.y >= rect.bottom
                    {
                        self.set_hover(None);
                    }
                    if d.moved {
                        if let Some(offset) = d.snap.as_ref().and_then(|s| s.offset) {
                            self.ui.state.place.position = None;
                            self.ui.state.place.offset = offset;
                        }
                        drop(d);
                        self.layout()?;
                        self.save()
                    } else if hit == d.hit {
                        self.click(hit)?
                    }
                }
                if WindowFromPoint(pt) == self.hwnd {
                    self.track_pointer();
                } else {
                    self.pointer_inside = false;
                    self.set_hover(None);
                }
                return Ok(true);
            }
            WM_MOUSEWHEEL => {
                let dir = ((wp.0 >> 16) as i16).signum() as i32;
                if self.ui.volume && !self.ui.in_panel(y) {
                    return Ok(self.volume(self.ui.state.clock.volume + dir));
                }
                if self.ui.in_panel(y) {
                    self.ui.scroll = (self.ui.scroll as i32 - dir * 2)
                        .clamp(0, self.ui.max_scroll() as _)
                        as usize;
                    if self.ui.panel == Some(Panel::Lyrics) {
                        self.ui.follow_at = Some(Instant::now() + Duration::from_secs(4))
                    }
                    self.set_hover(Some(self.ui.hit(x, y)));
                    return Ok(true);
                }
                return Ok(false);
            }
            _ => {}
        }
        if let Some(d) = self.drag.as_mut() {
            if GetCapture() != self.hwnd {
                return self.cancel_drag();
            }
            d.last = pt;
            if d.hit == Hit::Slider {
                return Ok(self.volume(slider));
            }
            return self.drag_to(pt);
        }
        if self.ui.in_panel(y) {
            self.ui.volume = false;
        }
        let entered = self.track_pointer();
        let _ = SetCursor(
            LoadCursorW(
                None,
                match hit {
                    Hit::Left | Hit::Right => IDC_SIZEWE,
                    Hit::Body => IDC_SIZEALL,
                    _ => IDC_HAND,
                },
            )
            .ok(),
        );
        Ok(self.set_hover(Some(hit)) || entered)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn playback() -> Ui {
        let Command::State(state)=serde_json::from_value(json!({
            "kind":"state","data":{
                "width":280,"offset":0,"fullscreen":false,"isPlaying":true,
                "volume":65,"audioDelay":0.,"playbackTime":2.,"songPath":"example",
                "coverShape":"circle","coverRotate":true,"contentMode":"adaptive",
                "translationKaraoke":true,"lyricEffect":"karaoke","textColor":"#ffffff",
                "parsedLyrics":[
                    {"time":1.,"endTime":4.,"text":"中文 ABC 🎵","translation":"示例",
                     "words":[{"text":"中文","start":1.,"end":2.},{"text":"ABC","start":2.5,"end":4.}],
                     "translationWords":[{"text":"示例","start":1.,"end":3.}]},
                    {"time":2.,"endTime":3.,"text":"和声","isBG":true},
                    {"time":12.,"endTime":15.,"text":"下一句"}
                ]
            }
        })).unwrap() else {unreachable!()};
        let mut ui = Ui::new();
        ui.state = state;
        ui.set_lines();
        ui
    }
    #[test]
    fn clock_boundaries_and_backward_seek() {
        let mut ui = playback();
        ui.select(2.5);
        assert_eq!(ui.cue, Some(0));
        assert_eq!(ui.next_change, 4.);
        assert_eq!(ui.upcoming, Some(2));
        ui.select(4.);
        assert_eq!(ui.gap, Some((4., 12.)));
        ui.select(12.);
        assert_eq!(ui.cue, Some(2));
        ui.select(2.);
        assert!(ui.gap.is_none());
        assert_eq!(ui.cue, Some(0));
    }

    // Needs an interactive Windows desktop with DirectComposition hardware.
    #[test]
    #[ignore]
    fn compositor_smoke() -> WinResult<()> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            let _apt = Apartment;
            let mut baseline = 0;
            for i in 0..24 {
                let scale = [1., 1.25, 1.5, 2.][i % 4];
                let mut handles = 0;
                use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessHandleCount};
                GetProcessHandleCount(GetCurrentProcess(), &mut handles)?;
                if i == 4 {
                    baseline = handles
                }
                if i > 4 {
                    assert!(
                        handles <= baseline + 40,
                        "handle count grew from {baseline} to {handles}"
                    );
                }
                if i == 4 || i == 23 {
                    println!("cycle {i}: {handles} handles");
                }
                thread::spawn(move || -> WinResult<()> {
                    CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
                    let _apt = Apartment;
                    let window = create_window()?;
                    let mut r = Renderer::new(window.0)?;
                    let mut ui = playback();
                    ui.scale = scale;
                    ui.queue = vec!["example".to_owned(); 30];
                    for panel in [None, Some(Panel::Lyrics), Some(Panel::Queue), None] {
                        ui.panel = panel;
                        for t in [0., 1., 1.5, 2.3, 4., 9., 12., 2.] {
                            ui.select(t);
                            r.draw(&ui)?;
                        }
                    }
                    ui.state.clock.is_playing = false;
                    ui.hover = Some(Hit::Play);
                    r.draw(&ui)?;
                    ui.volume = true;
                    r.draw(&ui)?;
                    Ok(())
                })
                .join()
                .unwrap()?;
                thread::sleep(Duration::from_millis(150));
            }
        }
        Ok(())
    }
}
