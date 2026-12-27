use serde::{Deserialize, Serialize};
use std::time::Instant;

#[derive(Deserialize)]
#[serde(tag = "kind", content = "data", rename_all = "camelCase")]
pub enum Command {
    Open,
    Close,
    State(Box<State>),
    Clock(Clock),
    Place(Placement),
    Queue(Vec<String>),
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub x: f64,
    pub y: f64,
    pub scale_factor: Option<f64>,
}

#[derive(Default, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    pub width: i32,
    pub offset: i32,
    pub position: Option<Position>,
    pub fullscreen: bool,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clock {
    pub song_path: Option<String>,
    pub playback_time: f64,
    pub is_playing: bool,
    pub audio_delay: f64,
    pub volume: i32,
}
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct State {
    #[serde(flatten)]
    pub clock: Clock,
    #[serde(flatten)]
    pub place: Placement,
    pub current_song: Option<Song>,
    pub cover_url: String,
    pub background_mode: String,
    pub background_opacity: f32,
    pub background_hide_delay_secs: u32,
    pub background_color: String,
    pub frame_shape: String,
    pub cover_shape: String,
    pub cover_rotate: bool,
    pub always_on_top: bool,
    pub double_click_to_pause: bool,
    pub content_mode: String,
    pub text_color: String,
    pub lyric_effect: String,
    pub translation_karaoke: bool,
    pub lyric_highlight_color: Option<String>,
    pub parsed_lyrics: Vec<Line>,
    pub lyrics_status: String,
}
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Song {
    pub title: String,
    pub artist: String,
}
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Line {
    pub time: f64,
    pub end_time: f64,
    pub text: String,
    pub translation: String,
    #[serde(rename = "isBG")]
    pub bg: bool,
    pub words: Vec<Word>,
    pub translation_words: Vec<Word>,
}
#[derive(Deserialize)]
pub struct Word {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Panel {
    Queue,
    Lyrics,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Hit {
    Body,
    Left,
    Right,
    Cover,
    Prev,
    Play,
    Next,
    Volume,
    Mute,
    Slider,
    Panel,
    Close,
    Tab(Panel),
    Collapse,
    Row(usize),
}
pub const BAR: i32 = 44;
pub const OPEN: i32 = 364;
pub const ROW: i32 = 44;
pub const ROW_TOP: i32 = 88;

pub struct Ui {
    pub state: Box<State>,
    pub panel: Option<Panel>,
    pub hover: Option<Hit>,
    pub volume: bool,
    pub scroll: usize,
    pub follow_at: Option<Instant>,
    pub queue: Vec<String>,
    pub visible_lines: Vec<usize>,
    pub foreground: Vec<usize>,
    pub now: f64,
    pub cue: Option<usize>,
    pub upcoming: Option<usize>,
    pub gap: Option<(f64, f64)>,
    pub next_change: f64,
    pub scale: f32,
    pub dock_height_px: Option<i32>,
    pub rotation: f32,
    pub updated: Instant,
}
impl Ui {
    pub fn new() -> Self {
        Self {
            state: Box::default(),
            panel: None,
            hover: None,
            volume: false,
            scroll: 0,
            follow_at: None,
            queue: vec![],
            visible_lines: vec![],
            foreground: vec![],
            now: 0.,
            cue: None,
            upcoming: None,
            gap: None,
            next_change: f64::INFINITY,
            scale: 1.,
            dock_height_px: None,
            rotation: 0.,
            updated: Instant::now(),
        }
    }
    pub fn width(&self) -> i32 {
        self.state.place.width.clamp(220, 600)
    }
    pub fn height(&self) -> i32 {
        if self.panel.is_some() {
            OPEN
        } else {
            BAR
        }
    }
    // Keep the desktop layout at 44 DIP. Docked backgrounds use the exact
    // taskbar bounds. Center the same controls, scaling only for small taskbars.
    pub fn height_px(&self) -> i32 {
        self.dock_height_px
            .unwrap_or_else(|| (self.height() as f32 * self.scale).round() as i32)
    }
    pub fn content_scale(&self) -> f32 {
        self.scale.min(self.height_px() as f32 / 40.)
    }
    pub fn content_width(&self) -> f32 {
        (self.width() as f32 * self.scale).round() / self.content_scale()
    }
    pub fn content_top_px(&self) -> f32 {
        ((self.height_px() as f32 - self.height() as f32 * self.content_scale()) * 0.5).round()
    }
    pub fn set_lines(&mut self) {
        let lines = &mut self.state.parsed_lyrics;
        lines.sort_by(|a, b| a.time.total_cmp(&b.time));
        let use_bg = !lines.iter().any(|l| !l.bg && !l.text.trim().is_empty());
        self.foreground = (0..lines.len())
            .filter(|&i| use_bg || !lines[i].bg)
            .collect();
        self.visible_lines = (0..lines.len())
            .filter(|&i| {
                !lines[i].text.trim().is_empty() || !lines[i].translation.trim().is_empty()
            })
            .collect();
    }
    // Change rows only on timed boundaries, including collisions, overlaps and clears.
    pub fn select(&mut self, time: f64) {
        self.now = time;
        let lines = &self.state.parsed_lyrics;
        let mut latest = None;
        let mut singing = None;
        let mut next = None;
        let mut end = 0f64;
        let mut change = f64::INFINITY;
        if self.panel == Some(Panel::Lyrics) {
            if let Some(l) = lines.get(lines.partition_point(|l| l.time <= time)) {
                change = l.time;
            }
        }
        for &i in &self.foreground {
            let l = &lines[i];
            let blank = l.text.trim().is_empty();
            if l.time > time {
                change = change.min(l.time);
                if blank {
                    continue;
                }
                if next.is_some_and(|n: usize| lines[n].time < l.time) {
                    break;
                }
                next = Some(i);
                continue;
            }
            if blank {
                if latest.is_none_or(|n: usize| lines[n].time < l.time) {
                    latest = None;
                    singing = None;
                    end = end.min(l.time)
                }
                continue;
            }
            latest = Some(i);
            end = end.max(l.words.iter().fold(l.end_time, |last, w| last.max(w.end)));
            if l.end_time > time {
                singing = Some(i);
                change = change.min(l.end_time)
            }
        }
        self.gap = next.and_then(|n| {
            let start = lines[n].time;
            (time >= end && start - end >= 6.).then_some((end, start))
        });
        self.cue = singing.or(latest);
        if self.cue.is_none()
            && self.gap.is_none()
            && self
                .foreground
                .first()
                .is_some_and(|&i| lines[i].time > time)
        {
            self.cue = next;
            next = None;
        }
        self.upcoming = next;
        self.next_change = change;
        if self.panel == Some(Panel::Lyrics) && self.follow_at.is_none() {
            self.scroll = self
                .active_row()
                .unwrap_or(0)
                .saturating_sub(2)
                .min(self.max_scroll());
        }
    }
    pub fn active_row(&self) -> Option<usize> {
        self.visible_lines
            .partition_point(|&i| self.state.parsed_lyrics[i].time <= self.now)
            .checked_sub(1)
    }
    pub fn row_count(&self) -> usize {
        if self.panel == Some(Panel::Lyrics) {
            self.visible_lines.len()
        } else {
            self.queue.len()
        }
    }
    pub fn max_scroll(&self) -> usize {
        self.row_count().saturating_sub(6)
    }
    pub fn buttons(&self) -> impl Iterator<Item = (Hit, i32)> {
        let right = self.content_width().round() as i32 - 33;
        [Hit::Panel, Hit::Volume, Hit::Next, Hit::Play, Hit::Prev]
            .into_iter()
            .enumerate()
            .map(move |(i, b)| (b, right - i as i32 * 26))
    }
    pub fn timed(&self) -> bool {
        self.state.clock.is_playing
            && !self.foreground.is_empty()
            && match self.panel {
                Some(Panel::Queue) => false,
                Some(Panel::Lyrics) => true,
                None => !self.controls() && !self.volume,
            }
    }
    pub fn controls(&self) -> bool {
        matches!(
            self.hover,
            Some(Hit::Prev | Hit::Play | Hit::Next | Hit::Volume | Hit::Panel | Hit::Close)
        )
    }
    pub fn hit(&self, x: i32, y: i32) -> Hit {
        let w = self.content_width().round() as i32;
        if x < 5 {
            return Hit::Left;
        }
        if x >= w - 5 {
            return Hit::Right;
        }
        if y >= BAR && self.panel.is_some() {
            if y < ROW_TOP {
                return if x > w - 42 {
                    Hit::Collapse
                } else if x < 64 {
                    Hit::Tab(Panel::Lyrics)
                } else if x < 151 {
                    Hit::Tab(Panel::Queue)
                } else {
                    Hit::Body
                };
            }
            let i = self.scroll + ((y - ROW_TOP) / ROW) as usize;
            return if i < self.row_count() {
                Hit::Row(i)
            } else {
                Hit::Body
            };
        }
        if x <= 43 {
            return Hit::Cover;
        }
        if x >= w - 20 && y <= 21 {
            return Hit::Close;
        }
        if self.volume {
            return if x < 75 { Hit::Mute } else { Hit::Slider };
        }
        self.buttons()
            .find(|(_, cx)| x >= cx - 13 && x < cx + 13)
            .map(|v| v.0)
            .unwrap_or(Hit::Body)
    }
}
