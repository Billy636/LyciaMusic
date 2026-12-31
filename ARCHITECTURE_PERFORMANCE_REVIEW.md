# LyciaMusic 架构与性能优化评审

原始评审 2026-12-29 · `public` 分支 · `a170070` · v1.5.5 · Windows

## 2026-12-30 实施与复测

Windows Release 进程组的实测数据见[资源占用测试报告](PERFORMANCE_TEST_RESULTS.md)，包含普通播放、两种播放页、托盘、桌面歌词和大曲库场景。下方的构建体积与函数耗时仍按原基准口径保留。

后续完成了[大曲库启动内存专项复测](PERFORMANCE_TEST_RESULTS.md#5-万首曲库启动内存专项复测)。在 5 万首合成曲库、空搜索索引和 5 万首恢复队列的场景中，复用标题比较器、减少全库路径副本并按路径恢复当前歌曲后，三轮启动期间私有工作集峰值的中位数从 951.2 MiB 降至 332.5 MiB。

**九项均已在工作区实现。** 最直接的变化是冷启动后从侧栏加歌不再取决于已浏览的歌曲，浏览远程封面不会为了邻曲下载整首音频，调整封面大小也不会重写曲库和队列。原始评审保留在下方，便于追溯优化前的行为、数据口径和验收条件。原始章节的行号对应 `a170070`。

| 顺序 | 现在的行为 | 关键实现 |
| --- | --- | --- |
| 1 | 侧栏和歌单页按展示顺序合并路径，保留首次出现位置，提示实际加入数量。 | [歌单操作](src/features/playback/usePlaylistPlayback.ts) · [队列](src/composables/playerQueue.ts) |
| 2 | 两种播放页共用封面候选。邻曲只读取现有缓存，隐藏封面或低功耗时收窄大图预取。播放与明确的音频预缓存仍可下载，同版本缓存写入共用任务。 | [候选](src/features/playback/coverCandidates.ts) · [封面来源](src-tauri/src/music/covers.rs) · [音频缓存](src-tauri/src/remote/cache.rs) |
| 3 | 日常改动保留未修改的设置分支，只合并写入变更的键。大队列写入失败时继续保存其他字段，失败项留待下次重试。退出保留强制保存。 | [设置](src/features/settings/store.ts) · [持久化](src/composables/playerPersistence.ts) · [分项写入](src/services/storage/playerStorage.ts) |
| 4 | 本地扫描按已提交的新增、更新、删除和排除路径发事件。纯标签更新保留两份路径顺序，集中使封面缓存失效，按需恢复当前曲和已有记录。 | [扫描事件](src-tauri/src/music/scanner/progress.rs) · [批次](src/composables/playerLibraryBatch.ts) · [元数据](src/composables/useScannedMetadata.ts) |
| 5 | 首页出现底栏时可单独显示封面，首次需要 AMLL 时才加载其脚本和 Pixi。保留主窗样式导入，避免 CSS 分包把运行库拉入首屏。 | [分包](vite.config.ts) · [歌词视图](src/components/player/LyricsView.vue) |
| 6 | 随机顺序与播放进度分开保存，兼容旧快照。预缓存与实际切歌共用下一首选择，达到 60% 后按状态变化触发，切歌过程中跳过旧会话。 | [随机顺序](src/features/playback/shuffle.ts) · [预缓存](src/composables/playerLifecycle.ts) |
| 7 | 目录枚举与排序移出数据库锁，宽目录批量统计。WebDAV 按差异写入并在同一事务内更新索引，失败时暂缓删除。全库路径翻页复用有效计数，减少短词和索引未完成时的逐行文本处理。 | [目录](src-tauri/src/music/scanner/folders.rs) · [同步](src-tauri/src/remote/scanner.rs) · [分页](src-tauri/src/music/library.rs) · [搜索](src-tauri/src/music/search.rs) |
| 8 | 暂停后独占线程等待命令，满缓冲解码线程由读端唤醒。播放中跳转在首缓冲就绪后确认，暂停时定位解码器、恢复时再填充，前端只接受最后一次跳转回执。 | [输出线程](src-tauri/src/player/output/wasapi_exclusive.rs) · [播放时钟](src/composables/playerPlayback.ts) |
| 9 | 轻量模式只刷新活动行的逐字进度。原生桌面歌词分开同步文档、外观和时钟，静态无词画面按需绘制。播放页覆盖后暂停主窗背景视频并保留画面。 | [轻量歌词](src/components/player/LightLyricPlayer.vue) · [跨窗同步](src/composables/useDesktopLyricsWindowBridge.ts) · [背景](src/components/layout/GlobalBackground.vue) |

播放器接口按调用点渐进迁移。主窗外壳、全局背景、歌词设置、歌词视图和队列侧栏改用对应的 Store、控制器或主窗接口。按第二节相同口径，调用 `usePlayer()` 的非测试文件从 17 个降至 12 个，其他调用点继续使用兼容入口。

### 可复现的数据

| 场景 | 优化前 | 本轮复测 | 口径 |
| --- | ---: | ---: | --- |
| 已恢复队列，首页和底栏所需 JS | 1,702.0 KiB | 1,334.2 KiB | Vite 生产构建，未压缩，按静态依赖去重。首次打开 AMLL 后累计 1,710.3 KiB |
| 来源和队列各 5 万首，仅修改封面大小 | 8 个键、3,606,230 字符 | 1 个键、6,267 字符 | 内存接收器记录防抖后的写入，未变更音频分支的引用。复测包含工作区现有背景设置 |
| 10 万首，128 条已有歌曲更新标签 | 25.10 ms | 0.19 ms | 优化前为路径补丁，复测为批次处理和缓存失效的同步部分。两份路径顺序未重建，未计可见行取数与渲染 |
| 10 万首随机播放，预热后的播放前处理 | 32.00 ms | 小于 0.01 ms | 仅同步函数中位数，首次建表、延后保存、音频播放均另计。连续调用后写入一次进度，重建队列时下一首与保存前一致 |
| 10 万首，索引未就绪的完整行搜索 P95 | 139.16 ms | 61.11 ms | 本轮修改搜索条件前后分别执行项目已有 SQLite 基准。每轮 20 次，128 行，与 256 条路径翻页测试场景不同 |

内存合成数据、预热与分位数方法见第五节。前四项与原始评审对照，搜索一项使用同轮修改前后数据。原始评审中同一搜索基准为 85.61 ms，跨次运行存在波动。首页脚本延后约 367.8 KiB，全部 JS 从 2,652.8 KiB 到 2,661.1 KiB。首次打开高质量歌词需要加载延后的模块。

### 已验证和仍需实机确认的范围

- 类型检查、改动范围内 ESLint 错误检查、生产构建及 1,279 项前端用例通过。项目自带的合成 TTML 预览验证了 AMLL → 轻量 → AMLL 的切换、逐字推进和旧行清理。为预览补齐背景参数后，打开背景和封面设置正常，缺少参数的 Vue 警告已消失。
- Rust 常规用例按默认并行方式连续运行三轮，每轮 199 项通过、3 项默认忽略。另单独运行其中 2 项 SQLite 基准，均通过。原生歌词的 GDI 检查读取整个进程的句柄数，与另外两个渲染用例并行时可复现断言失败。现在让这项检查独占三个用例共用的渲染资源，保留原断言。单独观察到 10 次创建、缩放和释放后，GDI 句柄计数从 0 回到 0。未新增测试。
- `git diff --check` 通过。对照原分支后，`rustfmt --check` 在五个文件中报告的格式差异均为原有内容，未批量重排。
- 后续已用静音 WAV 走 Windows 共享输出路径，测量应用与 WebView2 的 CPU、GPU 和内存。未接入真实 WebDAV 或用户曲库，未测可听首音、设备切换和整机功耗。服务端仍需枚举目录，缺少可靠版本标识时无法识别所有同路径内容变化。断点续传只在校验条件允许时启用。

---

## 原始评审基线

**建议先修侧栏歌单入队，再限制远程封面预取，随后把设置保存改为按变更项写入。** 第一项能避免漏歌，第二项能避免图片请求意外下载音频，第三项能让改外观的成本与曲库规模脱钩。如果主要使用本地大曲库，建议把第 4 项的标签更新与第 6 项的随机播放保存提前处理。

本次对照使用已提交源码，排除了工作区同期修改。下文的**实测**指构建结果、内存中的 Pinia 调用或项目已有的 SQLite 合成基准。**代码确认**指可沿调用链核实的行为。**待测**指需要桌面应用运行数据才能判断的影响。未取得同版本、同场景的 Release 进程组采样，无法据此给出整机 CPU、内存或 GPU 降幅。

## 一、建议排期

| 顺序 | 优化项 | 主要影响 | 证据 | 改动范围 |
| --- | --- | --- | --- | --- |
| 先做 1 | 侧栏和歌单页统一按路径入队 | 冷启动后漏歌、多选时重复建表 | Store 已复现 | 小，两个前端入口 |
| 先做 2 | 封面预取与 WebDAV 音频下载分开 | 流量、磁盘写入、播放请求竞争 | 代码确认 | 中，封面 API 与远程缓存 |
| 先做 3 | 分域保存，隔离外观与音频设置 | 大库主线程停顿、无关 IPC | 序列化和监听已实测 | 中，设置与持久化 |
| 第二批 4 | 本地扫描区分路径变更和标签更新 | 扫描期内存分配、主线程帧时间 | Store 已实测 | 中，扫描事件与曲库 Store |
| 第二批 5 | 把 AMLL 运行库推迟到实际显示歌词 | 启动脚本解析、恢复队列 | 三组对照构建 | 小，前端依赖边界 |
| 第二批 6 | 简化随机播放保存，统一预测下一首 | 切歌延迟、播放后段 CPU、错误预取 | 队列已实测，预取为代码确认 | 中，队列与播放生命周期 |
| 按场景 7 | 缩短数据库持锁时间，减少重复写入和计数 | 慢盘卡顿、远程同步、大库搜索 | 代码确认，需分场景采样 | 中至大，分三次做 |
| 按场景 8 | 减少暂停唤醒，校正独占模式跳转完成时机 | 后台 CPU、恢复和拖动体验 | 代码确认，线程成本待测 | 中至大，音频线程 |
| 按场景 9 | 收窄歌词更新范围，暂停被遮挡的视频 | 前端 CPU、原生重绘、GPU | 代码确认，帧耗时待测 | 中，按渲染器分别做 |

## 二、架构现状与职责边界

| 链路 | 已有设计 | 建议明确的边界 |
| --- | --- | --- |
| 窗口与界面 | [启动入口](src/main.ts#L84)先初始化存储，[按窗口选择根组件](src/windowBootstrap.ts#L21)，主窗加载路由。Windows [桌面歌词优先走原生层](src/features/desktopLyrics/native.ts#L5) | 窗口负责显示与输入。跨窗分别同步文档、外观和时钟，保留首次连接的完整快照 |
| 播放与队列 | [playerCore](src/composables/playerCore.ts#L585)装配队列、播放、恢复和窗口服务，Rust [播放器线程](src-tauri/src/player/runtime.rs#L774)接收命令 | 队列决定下一首，播放层负责执行，Rust 输出端确认结果。预取和通知消费同一选择 |
| 曲库与收藏 | [启动恢复路径](src/composables/playerLibraryRuntime.ts#L144)，[实体池](src/features/library/store.ts#L287)只持有部分歌曲，另有[加权路径缓存](src/caches/librarySongPathCache.ts#L10) | 路径表达成员与顺序。只有渲染、播放和编辑需要取实体。缓存命中情况不能决定歌单内容 |
| 偏好与持久化 | Pinia 保存设置，生命周期监听变化，[统一写入浏览器存储](src/composables/playerPersistence.ts#L28)。Rust 通过[共享连接](src-tauri/src/database/state.rs#L8)访问曲库 | 偏好按子树更新，持久化层按键合并。文件系统与网络等待放在数据库锁外 |

### 渐进收窄播放器接口

[旧入口](src/composables/player.ts#L3)返回的 [legacyApi](src/composables/playerCore.ts#L984)合并了状态、视图、生命周期、曲库、收藏、播放、窗口与排序。按 `src` 下调用 `usePlayer()` 的非测试文件去重，排除定义，共 **17 个文件**。例如[主窗外壳](src/composables/useAppShell.ts#L28)既负责初始化，又直接更新当前封面。新增功能容易在多个入口重复判断队列、封面或保存规则。

1. 保留 `playerCore` 作为装配入口。先让只读组件从对应 Store 取值，让交互组件通过[播放控制器](src/features/playback/usePlaybackController.ts#L7)和曲库动作执行操作。
2. 从下文第 1、2、6 项提取共享行为。主窗只绑定窗口事件和生命周期，封面请求优先级、队列预测各自只有一个实现。
3. 每迁移一个调用点就检查旧入口引用数和打包依赖图。[控制器仍引用核心](src/features/playback/usePlaybackController.ts#L8)，单纯替换函数名只会改善接口可读性，启动收益需另行测量。

## 三、优先处理的六项

### 1. 侧栏歌单会漏掉尚未载入的歌曲

**实测。** 在空 Pinia 中登记 3 个合成路径，设置相同的曲库顺序和来源顺序，再建一个包含这 3 条路径的歌单。仅恢复路径时，`getSongsFromPlaylist` 返回 0 首。向实体池放入其中 1 首后，返回 1 首。这是 Store 层复现，未操作真实歌单。

[侧栏菜单](src/composables/useSidebarPlaylistContextMenu.ts#L76)逐张调用[歌单转实体](src/features/collections/store.ts#L180)，每次遍历当前 `songList` 建 Map，再过滤未命中项。[实体池映射](src/features/library/store.ts#L287)本身就会过滤未加载项。[歌单页](src/views/Playlists.vue#L85)已经直接使用路径。

**实施与验收。** 让两个入口共用“按展示顺序合并所选歌单路径、保留首次出现位置、一次[按路径入队](src/composables/playerQueue.ts#L253)”的操作。失效路径沿用播放时的解析策略。冷启动未打开歌单、只浏览过部分曲目、多选重叠歌单时，两个入口的有效队列及顺序应一致。提示数量按实际新增条数计算。

### 2. 远程封面预取可能下载整首未播放的音频

**代码确认。** [选取候选](src/composables/playerPlayback.ts#L157)包括临时队首和相邻曲目，随机模式还取最多 5 个额外缩略图候选。[切歌时请求缩略图和大图](src/composables/playerPlayback.ts#L436)，[前端按图片种类和路径合并请求](src/composables/useCoverCache.ts#L335)。Rust 的[缩略图](src-tauri/src/music/covers.rs#L711)和[大图](src-tauri/src/music/covers.rs#L762)命令遇到远程 URI 都先取[本地音频文件](src-tauri/src/remote/cache.rs#L243)。音频缓存未命中时会[下载文件并落盘](src-tauri/src/remote/cache.rs#L191)。这条路径可以在歌曲进度达到 60% 之前发生。

- 给预取增加“仅查缓存”语义。未播放的远程曲目只用现有封面或音频缓存，缺失时显示占位。主动播放和明确的下一首音频预缓存保留下载权限。
- Rust 按规范化 URI 和 ETag 合并进行中的下载。当前同一目标使用同一个 `.download` 路径，两个尺寸同时未命中有竞争风险，尚未复现冲突。
- 原版和沉浸式共用同一套需求判断。隐藏播放页封面时可跳过仅供邻曲展示的大图，继续满足背景、主底栏及[系统媒体控件](src/composables/playerPlayback.ts#L561)对当前曲目的需要。

**验收。** 在可控的冷缓存 WebDAV 曲库中区分播放、主动预缓存和封面请求。由邻曲图片预取发起的整曲下载应为 0，同一版本音频最多一个并发下载。记录首音 P95、传输字节与缓存写入量。检查断网、取消后重试和快速切歌。

### 3. 调整封面尺寸会连带保存曲库和队列

[外观草稿](src/components/player/useLyricsAppearanceDraft.ts#L60)已支持本地预览和 180 ms 延迟提交。[提交外观](src/components/player/LyricsAppearancePanel.vue#L112)后，[通用合并](src/features/settings/store.ts#L369)重建音频等子树。[生命周期监听](src/composables/playerLifecycle.ts#L384)将八类变化交给同一个 [200 ms 防抖](src/composables/playerPersistence.ts#L50)。每次完整保存会[写 8 个键并清理 2 个旧键](src/services/storage/playerStorage.ts#L203)，每个写入都先[同步序列化](src/services/storage/localStore.ts#L36)。开销发生在提交后的保存阶段。

**实测。** 默认设置先完成一次规范化，再仅将 `playerCoverScale` 改为 1.1。来源和队列各放入 N 条等长路径，其余列表为空。使用内存接收器统计 `setItem` 字符串长度，比较现有 `writePlayerState` 和只调用 `writeSettings` 的耗时中位数。

| 每个列表的路径数 | 完整保存总字符数 | 仅设置字符数 | 完整保存 | 仅设置 |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 78,230 | 6,218 | 0.37 ms | 0.27 ms |
| 10,000 | 726,230 | 6,218 | 1.47 ms | 0.17 ms |
| 50,000 | 3,606,230 | 6,218 | 7.25 ms | 0.17 ms |

相同实验中，音频参数值相同，响度和均衡器对象的深度监听各触发 1 次。[均衡器已有签名去重](src/composables/playerLifecycle.ts#L259)，响度仍会[发送命令](src/services/tauri/playbackApi.ts#L61)，开启音量平衡且有曲目信息时还可能[持锁查询响度](src-tauri/src/player/commands.rs#L450)。实验只计监听回调，未向音频设备发送命令。

**实施与验收。** 将全量规范化保留给首次加载、导入和旧版迁移。日常修改只合并涉及的子树，沿用[底栏局部更新的思路](src/features/settings/useFooterSettings.ts#L15)。为每个持久化键记录变更，统一防抖写入，失败保留待写标记，旧键只在迁移成功后清理。保留[退出强制保存](src/composables/playerLifecycle.ts#L579)和独立的进度保存。只调封面时预期仅写设置键，响度和均衡器 IPC 为 0。改完设置立即退出、同时重排队列再重启，两类变更都应保留。

### 4. 标签更新仍会遍历两份完整路径表

[扫描写库](src-tauri/src/music/scanner/repository.rs#L518)对新增和更新都发送 `Vec<Song>`。[前端合并批次](src/composables/playerLibraryBatch.ts#L64)后，主要使用路径和在播歌曲记录。[路径补丁](src/features/library/store.ts#L566)会为全库和来源顺序创建集合、过滤数组、比较内容，最后才能确认顺序没有变化。B 个仅改标签的批次仍会产生约 B 次全库遍历和临时分配。

**实测。** 两份顺序相同，每批送入 128 个已存在的路径，无删除。每组测量中 `libraryDataVersion` 都没有变化。

| 曲库规模 | 单次路径补丁中位数 | P95 |
| ---: | ---: | ---: |
| 1,000 | 0.11 ms | 0.12 ms |
| 10,000 | 1.19 ms | 2.32 ms |
| 50,000 | 9.41 ms | 12.75 ms |
| 100,000 | 25.10 ms | 26.61 ms |

10 万首时仅这个函数的中位数就超过 60 Hz 下约 16.7 ms 的单帧预算。WebView2 实际掉帧仍需用时间线确认。

**实施与验收。** 先给批次区分新增、仅改元数据、删除和排除。仅改标签时跳过路径补丁，单独刷新当前曲、可见行和受影响的排序、搜索缓存。再将事件缩减为路径和必要字段，保留结束时的权威快照。[排除文件要保留收藏及播放引用](src/composables/playerLibraryBatch.ts#L103)。复测同样本，纯标签批次应无全表重建，记录 IPC 总字节、主线程长任务、堆峰值，并核对在播歌曲刚好切换时的显示。

### 5. 主窗与底栏各有一条提前引入 AMLL 的路径

- [主窗根组件](src/components/window/MainWindowRoot.vue#L2)导入 AMLL 样式，结合[手动分包规则](vite.config.ts#L16)，基线产物出现 `MainWindowRoot → vendor-amll → vendor-pixi` 的静态依赖。后两个 JS 文件分别约 101.3 和 261.9 KiB。
- [主窗](src/components/layout/MainShell.vue#L249)在[有队列或当前曲目](src/composables/appShellFooterState.ts#L3)时就挂载 `PlayerDetail`，其中还承载收起时的底栏封面。[详情页](src/components/player/PlayerDetail.vue#L16)静态引入 [LyricsView](src/components/player/LyricsView.vue#L15)，后者静态引入两个歌词渲染器。即便[歌词视图尚未显示](src/components/player/PlayerDetail.vue#L676)，这条依赖也已进入底栏所需的脚本。

**对照构建。** 在内存中改变模块加载方式，按每种场景将入口和对应模块的静态依赖去重相加。单位为 KiB，统计 Vite 生产构建的 JS 文件字节数，未做 gzip 压缩，未计 CSS、图片、动态交互中的其他请求。各列为独立累计值。

| 方案 | 主窗与路由 | 加载首页 | 首页且底栏已出现 | 再打开 AMLL | 全部 JS |
| --- | ---: | ---: | ---: | ---: | ---: |
| 当前版本 | 1,275.1 | 1,564.6 | 1,702.0 | 1,702.0 | 2,652.8 |
| 样式移入 AMLL 组件 | 911.7 | 1,201.3 | 1,701.8 | 1,701.8 | 2,652.7 |
| 同时异步导入 AMLL 组件 | 911.3 | 1,200.8 | 1,328.7 | 1,704.7 | 2,655.6 |

**建议选第三种。** 在恢复队列的首页场景可推迟约 **373.3 KiB** JS，全部 JS 增加约 2.8 KiB。保留底栏封面和过渡结构，在 [AMLL 或竖排分支](src/components/player/LyricsView.vue#L99)首次需要时加载。对比冷启动可操作时间、首开逐字歌词的首帧 P95 和样式闪烁。首开变慢时可在用户明确打开详情时预热。不能将脚本字节直接换算为常驻内存或启动耗时。

### 6. 随机播放在出声前保存大数组，预缓存反复查找下一首

**先处理切歌前的同步工作。** [播放前回调](src/composables/playerPlayback.ts#L410)早于[调用播放命令](src/composables/playerPlayback.ts#L514)。随机模式会[整理成员并记录已播歌曲](src/features/playback/shuffle.ts#L51)，再[同步序列化快照](src/composables/playerQueue.ts#L62)。历史和未来栈各有 256 条上限，但快照还复制完整成员与剩余曲目数组，刚开一轮时两者都接近队列长度。

**实测。** 使用与第 3 项相同的合成路径和内存接收器，设置随机模式，直接调用 [`handleBeforePlay`](src/composables/playerQueue.ts#L94)。不调用音频设备，当前歌曲保持为空以隔离历史栈。记录首次保存的字符数，随后预热 10 次，按不同路径连续调用 50 次。5 万首首次快照为 **3,600,085 个字符**，后续调用中位数 **13.51 ms**，P95 为 **20.75 ms**。10 万首中位数 **32.00 ms**，P95 为 **47.13 ms**。这些耗时包含成员整理、数组复制和序列化，不含真实存储与解码。

建议让队列在成员变化时更新成员索引，普通切歌只推进随机进度。把完整快照移出首音之前的同步调用链，按队列版本保存随机顺序和游标，补记插播、删除与前进后退操作。保留旧快照迁移和退出刷新。对比点击至播放命令发出的 P95、写入字符数和分配峰值，重启后继续同一轮且不重复已播歌曲。

**再处理播放中的预缓存。**

[播放时钟](src/composables/playerPlayback.ts#L68)正常间隔 100 ms，低功耗间隔 1,000 ms。[预缓存监听](src/composables/playerLifecycle.ts#L486)在进度达到 60% 后，每次更新先执行 `queuePaths.indexOf`，之后才判断是否远程、是否已请求。即使纯本地队列也会查找。以 4 分钟歌曲正常连续播放为例，最后 96 秒名义上约 960 次查找，实际次数受定时器和重新校时影响。这个数量只代表查找次数。

预缓存直接取相邻后一项，[实际切歌](src/composables/playerQueue.ts#L166)还处理临时插播、随机历史与队尾回绕。建议监听“正在播放且已过阈值”的布尔变化、播放会话、队列版本、临时队首与播放模式。由队列为同一状态提供可复用的下一首候选。[随机预览会整理成员并可能开启新一轮](src/features/playback/shuffle.ts#L72)，要避免重复抽取或提前消耗历史。

**验收。** 在状态不变的阈值区间只计算一次候选。换歌、拖回阈值以下再越过、临时插曲、重排、随机前进或队尾回绕后，预取目标应与实际下一首一致。下载失败允许有限重试。统计每首查找次数、无效预取字节和命中率。

## 四、按使用场景进一步优化

### 7. 大库、慢盘和 WebDAV 同步

| 场景与代码证据 | 建议 | 验证重点 |
| --- | --- | --- |
| [获取目录树和展开子目录](src-tauri/src/music/library.rs#L2171)持共享连接锁做磁盘枚举及排序。[每个节点](src-tauri/src/music/scanner/orchestrator.rs#L591)查曲目数，非空时再查首曲。慢盘可能拖住[按路径取曲](src-tauri/src/music/library.rs#L448) | 在锁外枚举、排序，锁内按父目录批量取计数和首曲。先测缩短锁时间的效果，再决定是否需要独立读连接 | 冷启动和展开宽目录时，记录锁等待 P95、SQL 次数与并发取曲延迟。保留离线根目录、空目录和首曲排序 |
| [远程扫描](src-tauri/src/remote/scanner.rs#L531)已跳过未变化文件的解析，但仍克隆旧记录，逐文件报进度，随后[整批写入](src-tauri/src/remote/scanner.rs#L577)并[删除重插该源的文件表](src-tauri/src/remote/repository.rs#L282) | 用 URI、ETag、大小及修改时间分出新增、更新和删除。只写差异，合并进度事件。完整扫描成功才确认删除，歌手规则变化和不完整记录单独处理 | 无变化二次同步应只更新必要状态，曲目、文件及歌手关联写入为 0。记录峰值内存、锁时长、写入行数和事件数。服务端目录遍历仍可能是全量 |
| 非自定义排序的全库搜索[每次取 256 个路径](src/features/library/useLibraryCurrentViewSongs.ts#L165)，[翻页](src/features/library/useLibraryCurrentViewSongs.ts#L816)继续调用同一命令。后端[每页先 COUNT 再 LIMIT/OFFSET](src-tauri/src/music/library.rs#L1815) | 先分开记录计数与查询时间。若计数占比高，只在首页返回总数，按筛选条件、曲库与索引版本失效。深页变慢时再用排序键加路径作游标 | 分别测 1 至 2 字、长词、拼音、多歌手，区分索引建立中和完成后。对比首页、连续翻页、搜索中途改标签时的 P95 与漏行、重复行 |

项目已有 [FTS5 和 trigram](src-tauri/src/database/schema.rs#L167)。[索引完整且词长至少 3 个字符](src-tauri/src/music/search.rs#L172)时会走专用分支。优先测实际查询计划，避免重复建索引。现有路径缓存的 16 MiB 常规预算和 8 MiB 低功耗预算只约束该缓存估算权重，无法限制所有路径数组、实体池、图片解码与 WebView 工作集。

### 8. 暂停时的线程唤醒与独占模式拖动

**暂停耗电待测。** [暂停保留音频源](src-tauri/src/player/runtime.rs#L1040)。长曲尚未解码到结尾且缓冲区写不下一块时，[解码线程](src-tauri/src/player/decoder_thread.rs#L324)每 15 ms 超时复查。Windows [独占输出线程](src-tauri/src/player/output/wasapi_exclusive.rs#L508)暂停时每次休眠 20 ms 后检查命令。若两个条件分别持续成立，名义频率约为每秒 67 次和 50 次。频率由定时器推算，不能相加换算为 CPU 占用。

- 先测播放、暂停 60 秒、停止三种状态的逐线程唤醒。优先让独占暂停阻塞等待命令，处理停止与通道断开。解码线程沿用[低水位和销毁唤醒](src-tauri/src/player/decoder_thread.rs#L72)，登记等待后复查容量和退出标记，保留较长超时兜底以防丢失唤醒。
- 修改前后比较恢复至首音 P95、缓冲欠载、爆音和退出耗时。仅在跟踪确认开销显著时，再调整[首段预填最多 50 ms 的让出循环](src-tauri/src/player/decoder_thread.rs#L262)。避免直接降低采样率或增加全局播放延迟。

**拖动的完成事件有两种含义。** 共享路径在[重建音源后确认](src-tauri/src/player/runtime.rs#L748)。独占路径在[发出命令后立即确认](src-tauri/src/player/runtime.rs#L1105)，此时可能尚未[重开音源和写入首缓冲](src-tauri/src/player/output/wasapi_exclusive.rs#L453)。[前端](src/composables/playerPlayback.ts#L718)据此结束跳转并校正时钟，慢解码时可能提前。

建议把请求编号传入输出线程，就绪后回传成功，失败单独上报，忽略被更新请求替代的回执。分别统计入队、首缓冲写入和首个可听样本的时刻。连续拖动只允许最新请求校时，同时验证暂停时拖动不会开始播放。

### 9. 歌词和背景只更新可见、变化的部分

| 场景 | 已确认的工作 | 分步优化与验收 |
| --- | --- | --- |
| 轻量横排逐字歌词 | [进度循环](src/components/player/LightLyricPlayer.vue#L164)在播放且有进度行时约每 33 ms 更新一次。[模板](src/components/player/LightLyricPlayer.vue#L397)遍历整曲，逐行[重新整理单词数组](src/components/player/lightLyricPlayerModel.ts#L108)，活动行直接读取进度。浏览器实际重绘范围待测 | 先按歌词版本缓存词结构，把进度依赖下移到活动行。再按 100 行与 1,000 行文档的脚本耗时 P95、分配量和 DOM 数判断是否需要可视区渲染。保留滚动查词、翻译、罗马音与点击定位 |
| Windows 桌面歌词暂停与恢复 | [周期同步](src/composables/useDesktopLyricsWindowBridge.ts#L516)已有轻量时钟，但播放状态变化同时命中[时钟监听](src/composables/useDesktopLyricsWindowBridge.ts#L702)和[完整状态监听](src/composables/useDesktopLyricsWindowBridge.ts#L725)。后者还会发送[整曲歌词与外观](src/composables/useDesktopLyricsWindowBridge.ts#L344)及另一条时钟消息 | 首次连接或歌词版本变化发送文档，纯暂停和恢复各发一次时钟更新，外观独立合并。保留有序队列与播放会话校验。比较每次操作的 IPC 次数、字节、排队时长与歌词偏移 P95 |
| 原生桌面歌词无歌词或加载中 | [静态回退文本](src-tauri/src/desktop_lyrics/render.rs#L1282)没有逐字时间信息。窗口已跳过隐藏状态，但可见播放时[仍按播放时钟绘制](src-tauri/src/desktop_lyrics/window.rs#L875)，常规目标 60 Hz | 静态画面在内容、尺寸、悬停、透明度等变化时刷新，切换动画和逐字效果保持原策略。比较无词播放的每秒绘制数、CPU 与工具栏响应 |
| 主界面自定义视频被播放页完全遮挡 | [动态背景](src/components/layout/GlobalBackground.vue#L197)已考虑详情页可见性，[视频暂停条件](src/components/layout/GlobalBackground.vue#L284)只含低功耗及预览。浏览器是否仍在解码待测 | 先比较同一视频打开详情前后的解码帧计数、GPU Video Decode 和 CPU。仅在确认完整遮挡且仍解码时，于进入动画结束后暂停并留帧，返回时恢复。验证两种布局的背景过渡和恢复首帧 |

## 五、数据依据与复测方法

### 本次实测的范围

- **前端。** Node.js 22.23.2、Vite 6.4.3。使用 `build({ build: { write: false } })` 和内存加载覆盖进行三组构建，未写入 `dist`。从 HTML 入口、主窗、Router、Pinia 出发，依次并入 Home、PlayerDetail、AmlLyricPlayer。每组只递归 Rollup `chunk.imports`，按文件名去重，对 `chunk.code` 求 UTF-8 字节数。全包统计所有 JS 分块。未自动展开其他动态导入。
- **Store。** 使用 Vite `ssrLoadModule` 加载原模块。路径从 `D:/Music/Artist/Album/000000.flac` 开始，六位编号递增。第 3、4 项每组预热 10 次再计时 50 次，P95 取升序第 48 个值。内存接收器仅取字符串长度，不访问真实存储。字符数不等于磁盘写入字节，Node 耗时不含 WebView2 调度、布局或系统 I/O。
- **Rust。** 运行项目已有的两项[内存 SQLite 基准](src-tauri/src/music/library.rs#L2804)，均通过。使用 Cargo 测试构建和单测试线程，[依赖项沿用项目的优化配置](src-tauri/Cargo.toml#L74)。未使用真实音乐文件或用户数据库。下表的读取耗时不包含随后测量的 JSON 编码时间。

| 5 万首合成库，单轮操作 | 读取耗时 | JSON 字节数 |
| --- | ---: | ---: |
| 启动路径索引 | 8.21 ms | 2,800,001 |
| 全部歌曲实体，对照组 | 141.51 ms | 29,240,279 |
| 128 首完整行首屏 | 5.37 ms | 74,213 |
| 128 个指定路径按序取实体 | 0.89 ms | 74,179 |

这些结果支持保留“先路径、再按需取实体”的设计。首屏路径索引仍随曲库线性增长，遇到内存问题应分别统计路径数组、实体池、图片和 WebView，不宜恢复全曲库对象常驻。

| [搜索与排序基准](src-tauri/src/music/library.rs#L2903)，各 20 轮 | 标题页 P95 | 搜索页 P95 | SQLite 当前 / 高水位，字节 |
| --- | ---: | ---: | ---: |
| 5 万首 | 0.65 ms | 48.15 ms | 14,267,184 / 14,360,704 |
| 10 万首 | 1.04 ms | 85.61 ms | 28,513,424 / 28,606,944 |

这组样本构造了标题索引和空的全文检索表，未建立完整拼音索引，搜索词为 `track 000` 至 `track 009`。它测量[128 首完整行查询](src-tauri/src/music/library.rs#L3006)，与第 7 项实际使用的 256 条路径查询有区别。SQLite 高水位只反映这次基准中 SQLite 分配器的统计。以上数据不代表播放器进程组的内存或用户等待时间。

复跑已有 Rust 基准可在仓库根目录执行以下命令。

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib music::library::tests::benchmark_ -- --ignored --nocapture --test-threads=1
```

### 发布版资源占用应如何验收

建议每次只改一个变量，用同一台机器、同一 Release 构建配置、同一份合成曲库和输出设备对照。冷启动和暖启动分开，固定窗口尺寸、缩放和刷新率。稳定场景预热 30 秒，再采集 60 秒，重复至少 3 轮。启动、跳转和首音等短操作另采足够事件再报告 P95，样本少时保留逐次值。

| 场景 | 必记数据 | 判断依据 |
| --- | --- | --- |
| 空队列启动、恢复 5 万首队列、首次展开歌词 | 首屏可操作、首音、首帧、JS 解析时间 | 启动收益不能以首次打开歌词明显卡顿为代价 |
| 播放、暂停、停止、隐藏托盘 | 进程组 CPU、各线程唤醒、Private Working Set、Private Bytes | 分清常驻开销与暂停后仍活跃的线程，检查恢复延迟及缓冲欠载 |
| 原版与沉浸式、封面开关、两种歌词渲染、桌面歌词、视频背景 | 主线程长任务、帧耗时 P95、GPU 3D 与视频解码、IPC 字节 | 同曲同样式逐项切换，检查滚动、歌词同步、背景和底栏缩略图 |
| 连续开关播放页和辅助窗 20 次、扫描、搜索、远程同步 | 各进程私有内存峰值及稳定值、窗口实例数、锁等待、下载量、写入行数 | 区分缓存预热后趋稳与持续增长。重复进入相同场景时再看对象保留链 |

Windows 采样应覆盖 Rust 主进程及归属该应用的 WebView2 子进程，按父子关系和启动时间确认归属，排除其他应用的同名进程。CPU 统一为整机百分比。私有工作集反映驻留内存，Private Bytes 反映私有提交量，两者分列。没有可靠 GPU 归属时单列系统趋势，避免把整机波动当作应用收益。
