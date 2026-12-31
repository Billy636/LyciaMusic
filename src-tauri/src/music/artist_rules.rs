use super::types::Song;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SlashMode {
    All,
    Spaced,
    Off,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistRules {
    pub slash: SlashMode,
    pub separators: Vec<String>,
    pub exceptions: Vec<String>,
    #[serde(default)]
    pub split_tagged_names: bool,
}

impl Default for ArtistRules {
    fn default() -> Self {
        Self {
            slash: SlashMode::All,
            separators: [";", "；", "、", "feat.", "ft."].map(String::from).into(),
            exceptions: ["AC/DC", "W & W", "W&W"].map(String::from).into(),
            split_tagged_names: false,
        }
    }
}

pub(super) fn normalize_artist_names<'a>(parts: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut seen = HashSet::new();
    parts
        .into_iter()
        .map(str::trim)
        .filter(|name| !name.is_empty() && seen.insert(name.to_lowercase()))
        .map(ToOwned::to_owned)
        .collect()
}

impl ArtistRules {
    pub fn normalize(&mut self) {
        self.separators = normalize_artist_names(self.separators.iter().map(String::as_str));
        self.exceptions = normalize_artist_names(self.exceptions.iter().map(String::as_str));
    }

    pub(crate) fn compile(&self) -> Result<ArtistSplitter, String> {
        let mut patterns = Vec::new();
        match self.slash {
            SlashMode::All => patterns.push("/".to_owned()),
            SlashMode::Spaced => patterns.push(r"\s+/\s+".to_owned()),
            SlashMode::Off => {}
        }
        let mut separators: Vec<_> = self.separators.iter().map(|s| s.trim()).collect();
        separators.sort_by_key(|s| std::cmp::Reverse(s.len()));
        for separator in separators {
            match separator {
                "" => continue,
                "/" => return Err("请在斜杠选项中设置 / 的拆分方式".into()),
                "feat." => patterns.push(r"\s+feat\.?\s+".to_owned()),
                "ft." => patterns.push(r"\s+ft\.?\s+".to_owned()),
                word if word.chars().all(|c| c.is_ascii_alphabetic()) => {
                    patterns.push(format!(r"\s+{}\s+", regex::escape(word)));
                }
                literal => patterns.push(regex::escape(literal)),
            }
        }
        let separator = if patterns.is_empty() {
            None
        } else {
            Some(
                Regex::new(&format!("(?i){}", patterns.join("|")))
                    .map_err(|_| "歌手分隔符过多，请精简后重试".to_owned())?,
            )
        };
        let mut exceptions = HashSet::new();
        let mut max_breaks = 0;
        if let Some(regex) = &separator {
            for name in &self.exceptions {
                let breaks = regex.find_iter(name.trim()).count();
                if breaks > 0 {
                    max_breaks = max_breaks.max(breaks);
                    exceptions.insert(name.trim().to_lowercase());
                }
            }
        }
        Ok(ArtistSplitter {
            separator,
            exceptions,
            max_breaks,
            split_tagged_names: self.split_tagged_names,
        })
    }
}

pub(crate) struct ArtistSplitter {
    separator: Option<Regex>,
    exceptions: HashSet<String>,
    max_breaks: usize,
    split_tagged_names: bool,
}

impl ArtistSplitter {
    pub(crate) fn resolve(&self, song: &Song) -> Vec<String> {
        if let Some(names) = &song.artist_credit_override {
            return names.clone();
        }
        if let Some(names) = song
            .tagged_artist_names
            .as_ref()
            .filter(|names| !names.is_empty())
        {
            if !self.split_tagged_names {
                return names.clone();
            }
            // Never merge separate native tag values, even when all separators are off.
            let parts: Vec<_> = names.iter().flat_map(|name| self.split(name)).collect();
            return normalize_artist_names(parts.iter().map(String::as_str));
        }
        self.split(&song.artist)
    }

    pub(crate) fn apply_remote(&self, song: &mut Song) {
        song.artist_names = self.resolve(song);
        if !song.collapse_artist_credits {
            song.effective_artist_names.clone_from(&song.artist_names);
        }
    }

    pub(crate) fn split(&self, artist: &str) -> Vec<String> {
        let artist = artist.trim();
        if artist.is_empty() {
            return Vec::new();
        }
        let Some(regex) = &self.separator else {
            return vec![artist.to_owned()];
        };
        let breaks: Vec<_> = regex.find_iter(artist).collect();
        if breaks.is_empty() {
            return vec![artist.to_owned()];
        }
        // Match only whole credits, longest first, including inside "Guest/AC/DC".
        let mut parts = Vec::new();
        let mut start = 0;
        let mut i = 0;
        while i <= breaks.len() {
            let end = |n: usize| breaks.get(n).map_or(artist.len(), |m| m.start());
            let last = (i + self.max_breaks).min(breaks.len());
            let next = (i + 1..=last)
                .rev()
                .find(|&j| {
                    self.exceptions
                        .contains(&artist[start..end(j)].trim().to_lowercase())
                })
                .unwrap_or(i);
            parts.push(&artist[start..end(next)]);
            let Some(separator) = breaks.get(next) else {
                break;
            };
            start = separator.end();
            i = next + 1;
        }
        let names = normalize_artist_names(parts);
        if names.is_empty() {
            vec![artist.to_owned()]
        } else {
            names
        }
    }
}

#[tauri::command]
pub fn preview_artist_rules(mut rules: ArtistRules, artist: String) -> Result<Vec<String>, String> {
    rules.normalize();
    Ok(rules.compile()?.split(&artist))
}
