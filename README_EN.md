<div align="center">
  <img src="./logo.png" width="80" height="80" alt="Lycia Player">
  <h1>Lycia Player</h1>
  <p>A local music player for Windows with WebDAV libraries, word-by-word lyrics, and taskbar controls.</p>
  <p>
    <a href="https://lycia.prettyboy.fun/download.html"><strong>Download for Windows</strong></a> ·
    <a href="https://github.com/Billy636/LyciaMusic/releases/latest">GitHub Releases</a> ·
    <a href="https://lycia.prettyboy.fun/docs/">Lyrics guide (Chinese)</a> ·
    <a href="https://github.com/Billy636/LyciaMusic/issues/new/choose">Report an issue</a> ·
    <a href="./README.md">简体中文</a>
  </p>
  <p>
    <a href="https://github.com/Billy636/LyciaMusic/releases/latest"><img src="https://img.shields.io/github/v/release/Billy636/LyciaMusic?style=flat-square&amp;label=Release" alt="Latest release"></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0--only-475569?style=flat-square" alt="AGPL-3.0-only"></a>
    <a href="https://github.com/Billy636/LyciaMusic/stargazers"><img src="https://img.shields.io/github/stars/Billy636/LyciaMusic?style=flat-square&amp;logo=github&amp;label=Stars" alt="GitHub stars"></a>
  </p>
  <img src="./screenshots/immersive-player.webp" width="760" alt="Immersive view with album art on the left, synchronized lyrics on the right, and a background that matches the cover">
</div>

## Download and install

Lycia Player runs on **Windows 10 and 11 (x64)**. Download it from the [website](https://lycia.prettyboy.fun/download.html) or [GitHub Releases](https://github.com/Billy636/LyciaMusic/releases/latest). The **standard installer** is recommended for most users.

| Package | Filename suffix | Installation |
| --- | --- | --- |
| Standard | `-setup-standard.exe` | Automatically checks for the WebView2 Runtime. |
| No WebView Check | `-setup-no-webview-check.exe` | Skips the check. WebView2 must already be installed. |
| Portable | `-portable.zip` | Requires WebView2. Extract the ZIP and run the app. By default, data stays in the `data` folder next to the executable. |

## Getting started

1. **Add music.** Open Settings (设置). Select Local Library (本地音乐库) to add a folder, or Remote Library (远程音乐库) to connect to a WebDAV server.
2. **View lyrics.** Play a track and click the cover in the bottom bar. Place `Song.lrc` alongside `Song.flac`. For local tracks, Lycia looks for a matching lyrics file before checking embedded lyrics.
3. **Import a playlist (optional).** In My Playlists (我的歌单), select Import External Playlist (导入外部歌单). Paste a public NetEase Cloud Music or QQ Music playlist link, or choose an M3U, M3U8, TXT, CSV, or JSON file. Lycia matches tracks against your library without downloading audio from those services.

## Features

- **Library.** Browse by artist, album, genre, or folder. Search by pinyin, play individual CUE tracks, and customize how Lycia splits artist names.
- **Audio.** Use WASAPI exclusive output, an equalizer, and ReplayGain volume leveling. In shared mode, you can crossfade between local tracks.
- **Now Playing.** Switch between classic and immersive layouts, hide or resize the cover, and adjust background brightness for one song or your whole library.
- **Lyrics.** Follow word-by-word lyrics and translations, use the desktop overlay, or edit the lyrics source. Local lyrics files can be in LRC, TTML, YRC, QRC, LYS, or TXT format.
- **Floating player.** Press `Ctrl + M` with the app focused to toggle the floating player. Dock it to the taskbar to open the lyrics or queue without moving the controls.
- **File management.** Preview batch renames and undo the last batch before closing the app. Check file contents for duplicates and compare recordings at the same playback position in shared mode.

<details>
<summary>More screenshots</summary>

| Local library | Playlist |
| --- | --- |
| ![Local tracks](./screenshots/首页2.png) | ![Playlist details](./screenshots/歌单页面.png) |
| **Library statistics** | **Listening history** |
| ![Library size and audio quality](./screenshots/统计.png) | ![Listening time and most played songs](./screenshots/统计2.png) |

[Browse all screenshots](./screenshots/)

</details>

## Run from source

On Windows, install Node.js (22.x starting at 22.13, or 24.x), npm, stable Rust with the MSVC toolchain, Microsoft C++ Build Tools, and WebView2. See the [Tauri setup guide](https://v2.tauri.app/start/prerequisites/).

```powershell
git clone --branch dev https://github.com/Billy636/LyciaMusic.git
cd LyciaMusic
npm ci
npm run tauri dev
```

- `npm run dev` starts only the frontend. Desktop audio and file APIs are unavailable in the browser.
- `npm run build:installer` builds the standard installer.
- `npm run build:releases` writes all three packages to `releases/`.

[Architecture notes](./ARCHITECTURE_PERFORMANCE_REVIEW.md) · [Performance measurements](./PERFORMANCE_TEST_RESULTS.md) (both in Chinese)

## Contributors

Thank you to everyone who reports bugs, suggests improvements, tests builds, contributes code, or sponsors Lycia Player.

[Code contributors](https://github.com/Billy636/LyciaMusic/graphs/contributors) · [Issues](https://github.com/Billy636/LyciaMusic/issues) · [Pull requests](https://github.com/Billy636/LyciaMusic/pulls) · [Sponsors](https://lycia.prettyboy.fun/sponsors.html)

I maintain Lycia Player in my spare time and prioritize improvements to existing features. Releases follow no fixed schedule. Use the [issue templates](https://github.com/Billy636/LyciaMusic/issues/new/choose) to share feedback or join QQ group `1085716541`.

Please target `dev` with pull requests and explain why you made the change and how you verified it locally. AI-assisted contributions are welcome. Review the code before submitting it.

## Star history

<a href="https://www.star-history.com/#Billy636/LyciaMusic&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=Billy636/LyciaMusic&amp;type=Date&amp;theme=dark">
    <img src="https://api.star-history.com/svg?repos=Billy636/LyciaMusic&amp;type=Date" alt="GitHub stars for LyciaMusic over time">
  </picture>
</a>

## Legal notice and disclaimer

Lycia Player is developed with AI assistance and some features are still in early access. Renaming, moving, or deleting files affects the originals on disk. Review your selection and back up important files first.

Music, lyrics, and cover art belong to their respective rights holders. Use sources you have permission to access and obtain any required permissions before sharing content.

Users bear sole responsibility for any copyright disputes or other liabilities arising from their distribution, modification, or redistribution of online content. The project developers disclaim liability for these activities.

> **A request from the maintainer**
>
> Please use this repository and its source code only for personal study, technical exchange, and nonprofit testing. Please refrain from using them for commercial gain.
>
> This request does not change the rights granted by the [license](./LICENSE).

## Acknowledgments

- [Apple Music-like Lyrics](https://github.com/amll-dev/applemusic-like-lyrics) powers word-by-word lyrics. See [NOTICE](./NOTICE) for details about the adaptations.
- [Tauri](https://github.com/tauri-apps/tauri) and [Vue](https://github.com/vuejs/core) provide the desktop framework and user interface.
- [Rodio](https://github.com/RustAudio/rodio) and [Symphonia](https://github.com/pdeljanov/Symphonia) handle audio playback and decoding.
- [Lofty](https://github.com/Serial-ATA/lofty-rs) and [rusqlite](https://github.com/rusqlite/rusqlite) support audio tags and library indexing.

Special thanks to [sherkent (VeilCode)](https://github.com/Billy636/LyciaMusic/pull/80) for the track transition animation, [jiha-666](https://github.com/Billy636/LyciaMusic/pull/133) for code and designs for the floating player and settings, and [sandrone-muou](https://github.com/Billy636/LyciaMusic/pull/137) for fixing the display of tracks without cover art.

## License

The source code is licensed under the [GNU Affero General Public License, version 3 only](./LICENSE) (`AGPL-3.0-only`). Bundled third-party dependencies retain their own licenses.

The author retains the rights to the project's original icons, illustrations, and screenshots. Please obtain the author's explicit permission before using these visual assets commercially or redistributing them.
