<div align="center">
  <img src="./logo.png" width="80" height="80" alt="Lycia Player">
  <h1>Lycia Player · 铃音播放器</h1>
  <p>Windows 本地音乐播放器，支持 WebDAV 音乐库、逐字歌词和任务栏播控。</p>
  <p>
    <a href="https://lycia.prettyboy.fun/download.html"><strong>下载 Windows 版</strong></a> ·
    <a href="https://github.com/Billy636/LyciaMusic/releases/latest">GitHub Releases</a> ·
    <a href="https://lycia.prettyboy.fun/docs/">歌词指南</a> ·
    <a href="https://github.com/Billy636/LyciaMusic/issues/new/choose">问题反馈</a> ·
    <a href="./README_EN.md">English</a>
  </p>
  <p>
    <a href="https://github.com/Billy636/LyciaMusic/releases/latest"><img src="https://img.shields.io/github/v/release/Billy636/LyciaMusic?style=flat-square&amp;label=Release" alt="最新版本"></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0--only-475569?style=flat-square" alt="AGPL-3.0-only"></a>
    <a href="https://github.com/Billy636/LyciaMusic/stargazers"><img src="https://img.shields.io/github/stars/Billy636/LyciaMusic?style=flat-square&amp;logo=github&amp;label=Stars" alt="GitHub 星标数"></a>
  </p>
  <img src="./screenshots/immersive-player.webp" width="760" alt="沉浸式播放页，左侧显示专辑封面，右侧显示逐字歌词，背景随封面配色变化">
</div>

## 下载与安装

支持 **Windows 10 / 11 x64**。可从[官网](https://lycia.prettyboy.fun/download.html)或 [GitHub Releases](https://github.com/Billy636/LyciaMusic/releases/latest) 下载，大多数用户选择**标准版**即可。

| 版本 | 文件名后缀 | 安装方式 |
| --- | --- | --- |
| 标准版 | `-setup-standard.exe` | 自动检测 WebView2 环境。 |
| 免检查版 | `-setup-no-webview-check.exe` | 跳过检测，适合已安装 WebView2 的电脑。 |
| 便携版 | `-portable.zip` | 需要 WebView2。解压后直接运行，数据默认保存在程序目录下的 `data` 文件夹中。 |

## 第一次使用

1. **添加音乐**　在「设置 → 本地音乐库」拖入音乐文件夹，或在「设置 → 远程音乐库」添加 WebDAV 音乐库。
2. **查看歌词**　播放歌曲后，点击底栏封面进入播放页。将 `晴天.lrc` 与 `晴天.flac` 放在同一目录，播放器会优先读取同名歌词文件，再查找内嵌歌词。
3. **导入已有歌单（可选）**　在「我的歌单 → 导入外部歌单」粘贴网易云音乐或 QQ 音乐的公开歌单链接，也可选择 M3U、M3U8、TXT、CSV 或 JSON 文件。导入时只匹配曲库中的歌曲，不下载平台音频。

## 主要功能

- **音乐库**　按歌手、专辑、流派或文件夹浏览，支持拼音搜索、CUE 分轨和自定义歌手分隔规则。
- **播放与音效**　支持 WASAPI 独占输出、均衡器和 ReplayGain 音量平衡。共享模式下可为本地歌曲开启交叉淡化。
- **播放页**　支持原版和沉浸式布局，可隐藏或缩放封面，调节全局背景亮度，也可单独调暗某首歌的背景。
- **歌词**　支持逐字歌词、译文和桌面歌词，可查看和编辑歌词源码。本地支持 LRC、TTML、YRC、QRC、LYS 和 TXT 文件。
- **铃动窗**　在播放器窗口内按 `Ctrl + M` 切换铃动窗。停靠到任务栏后，可展开歌词和播放队列，播控条保持原位。
- **文件整理**　支持预览批量改名结果，关闭播放器前可撤销最近一批改名。查重时可核对文件内容，在共享模式下可从同一位置对比试听不同版本。

<details>
<summary>查看更多界面截图</summary>

| 本地音乐 | 歌单 |
| --- | --- |
| ![本地歌曲列表](./screenshots/首页2.png) | ![歌单详情](./screenshots/歌单页面.png) |
| **曲库统计** | **收听记录** |
| ![曲库容量和音质分布](./screenshots/统计.png) | ![收听时长和常听歌曲](./screenshots/统计2.png) |

[浏览全部截图](./screenshots/)

</details>

## 从源码运行

推荐使用 Node.js 22.13+（22.x）或 24.x，包管理器使用 npm。Windows 开发环境还需安装 Rust 稳定版（MSVC）、Microsoft C++ 生成工具和 WebView2。详见 [Tauri 开发指南](https://v2.tauri.app/start/prerequisites/)。

```powershell
git clone --branch dev https://github.com/Billy636/LyciaMusic.git
cd LyciaMusic
npm ci
npm run tauri dev
```

- `npm run dev` 仅启动前端，浏览器中无法调用桌面端的音频和文件接口。
- `npm run build:installer` 构建标准版安装包。
- `npm run build:releases` 构建三个发行包，输出到 `releases/`。

[架构与优化记录](./ARCHITECTURE_PERFORMANCE_REVIEW.md) · [性能实测](./PERFORMANCE_TEST_RESULTS.md)

## 贡献者

感谢每一位反馈问题、提出建议、参与测试、贡献代码和赞助项目的朋友。

[代码贡献者](https://github.com/Billy636/LyciaMusic/graphs/contributors) · [Issues](https://github.com/Billy636/LyciaMusic/issues) · [Pull Requests](https://github.com/Billy636/LyciaMusic/pulls) · [赞助鸣谢](https://lycia.prettyboy.fun/sponsors.html)

项目由个人在业余时间维护，优先改进已有功能，更新不定期。欢迎通过 [Issue 模板](https://github.com/Billy636/LyciaMusic/issues/new/choose) 反馈问题，或加入 QQ 群 `1085716541` 交流。

提交 Pull Request 时，请以 `dev` 为目标分支，说明改动原因和本地验证结果。欢迎使用 AI 辅助开发，提交前请自行审阅代码。

## Star 历史趋势

<a href="https://www.star-history.com/#Billy636/LyciaMusic&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=Billy636/LyciaMusic&amp;type=Date&amp;theme=dark">
    <img src="https://api.star-history.com/svg?repos=Billy636/LyciaMusic&amp;type=Date" alt="LyciaMusic 在 GitHub 上的 Star 数量随时间的变化">
  </picture>
</a>

## 法律与免责声明

Lycia Player 使用 AI 辅助开发，部分功能仍处于抢先体验阶段。批量改名、移动或删除文件会影响磁盘上的原文件，操作前请核对清单并备份重要数据。

音乐、歌词、专辑封面等内容的权利归各自权利人所有。请使用有权访问的音乐资源，并在分享或转载前取得相应授权。

若因对在线资源的传播、加工或再分发而引发版权纠纷或其他责任，均由使用者自行承担，项目开发者不承担相关责任。

> **维护者倡议**
>
> 本仓库及其源代码仅供个人学习、技术交流与非营利测试使用。请勿将其用于商业盈利用途。
>
> 此倡议不改变 [LICENSE](./LICENSE) 授予的权利。

## 致谢

- [Apple Music-like Lyrics](https://github.com/amll-dev/applemusic-like-lyrics) 提供逐字歌词渲染组件，相关改编说明见 [NOTICE](./NOTICE)。
- [Tauri](https://github.com/tauri-apps/tauri) 和 [Vue](https://github.com/vuejs/core) 用于桌面应用与界面开发。
- [Rodio](https://github.com/RustAudio/rodio) 和 [Symphonia](https://github.com/pdeljanov/Symphonia) 用于音频播放与解码。
- [Lofty](https://github.com/Serial-ATA/lofty-rs) 和 [rusqlite](https://github.com/rusqlite/rusqlite) 用于读写音频标签和建立曲库索引。

感谢 [sherkent（VeilCode）](https://github.com/Billy636/LyciaMusic/pull/80) 贡献播放页切歌动效，[jiha-666](https://github.com/Billy636/LyciaMusic/pull/133) 提供铃动窗和设置界面的代码与设计，以及 [sandrone-muou](https://github.com/Billy636/LyciaMusic/pull/137) 修复无封面歌曲的显示问题。

## 许可证

项目源码采用 [GNU Affero 通用公共许可证第 3 版](./LICENSE)（`AGPL-3.0-only`）。随附的第三方依赖保留各自的许可证。

项目原创的应用图标、插图和截图由原作者保留权利。未经原作者明确授权，请勿将这些视觉素材用于商业用途或二次分发。
