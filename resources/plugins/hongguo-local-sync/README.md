# 红果本地同步工具

把自己红果账号的收藏和观看历史同步到 `hongguo-open-player`。工具独立运行，直接更新播放器的 `user_data.json`，由播放器的 `reloadDiskStateIfNeeded()` 在下次检查磁盘时重新加载。无需修改播放器源码、安装插件或执行 `npm install`。

需要 Node.js 20 或更高版本。项目使用 CommonJS 和 Node 内置模块，支持 Windows、macOS 和 Linux。

## 快速开始

在本项目目录中执行以下命令。

```powershell
node --version
node src/cli.js status
node src/cli.js login
node src/cli.js pull --dry-run
node src/cli.js pull
```

1. 先核对 `status` 显示的播放器文件路径。多个播放器或便携版用户可用 `--data-file` 指定文件。
2. 用红果短剧 App 扫描本机网页中的二维码并确认。网页显示昵称后会关闭本地服务，可以关闭标签页。
3. `pull --dry-run` 列出本地与云端各项变更数量和剧集编号。确认后运行 `pull`。默认只从云端读取，保留本地独有收藏和较新的播放进度。
4. 要把本地变化同步回账号，先运行 `node src/cli.js sync --dry-run` 检查两边的增删计划，再运行 `node src/cli.js sync`。尤其要核对取消收藏的剧集编号。

也可以使用 `npm start -- status`。项目的 bin 名称为 `hongguo-local-sync`，直接用 Node 启动无需全局安装。

## 命令

| 命令 | 行为 |
| --- | --- |
| `login [--no-open]` | 绑定 `127.0.0.1` 随机端口，打印临时网址，默认尝试打开系统浏览器。`--no-open` 只打印网址。 |
| `status` | 离线显示本地登录状态、可知的过期时间、播放器路径和条数。服务端是否仍接受会话以同步时的资料校验为准。 |
| `logout` | 删除本工具的 `session.json`。设备、快照及播放器数据保留。请先停止正在运行的监听进程。 |
| `pull [--dry-run]` | 合并云端收藏与历史，不向红果提交更改。 |
| `push [--dry-run]` | 只推送相对快照的本地收藏增删和进度更新。播放器文件不变。 |
| `sync [--dry-run]` | 先读取云端，再根据本地、云端及上次基准进行双向合并。可能删除两端的收藏。 |
| `watch [--mode pull\|sync] [--interval 秒] [--debounce 秒]` | 启动时立即同步，以后默认每 300 秒拉取。双向模式还监听播放器文件，默认防抖 2 秒。按 Ctrl+C 停止。 |
| `help` 或 `--help` | 显示帮助。省略命令也显示帮助。 |

`--state-dir <目录>` 指定独立状态目录，登录、查看和同步时应使用同一个目录。`--data-file <路径>` 指定播放器 JSON 文件。相对路径以运行命令的目录为准。

```powershell
node src/cli.js login --no-open --state-dir ".state-main"
node src/cli.js pull --dry-run --state-dir ".state-main" --data-file "D:\Player\data\user_data.json"
node src/cli.js watch --mode sync --interval 600 --debounce 3 --state-dir ".state-main" --data-file "D:\Player\data\user_data.json"
```

预演仍然校验账号，按模式读取需要的云端数据，但不注册设备、不改写任何文件、不提交收藏或进度。监听模式串行执行同步，监听父目录以适应播放器原子替换文件，按文件内容忽略自己的写入。轮询间隔至少 1 秒，防抖时间可为 0。不要同时启动多个实例操作同一份数据。

## 播放器路径

按下列顺序选择第一个已指定的路径。显式提供的路径即使不存在也优先使用。

1. 命令行 `--data-file <路径>`
2. 环境变量 `HONGGUO_USER_DATA`
3. 环境变量 `HONGGUO_DATA_DIR` 下的 `user_data.json`
4. 当前系统的默认位置

| 系统 | 自动探测位置 |
| --- | --- |
| Windows | 依次检查 `%APPDATA%\hongguo-open-player\data\user_data.json` 和 `%APPDATA%\红果开源播放器\data\user_data.json` |
| macOS | `~/Library/Application Support/hongguo-open-player/data/user_data.json` |
| Linux | `~/.config/hongguo-open-player/data/user_data.json` |

Windows 两个候选都不存在时使用第一个。首次 `pull` 可创建目录和新文件。若之前已经同步过收藏，文件或收藏字段突然消失，双向同步会中止，以免整批取消收藏。

## 合并规则

- 首次没有基准时，`sync` 将两边独有的收藏视为新增。`push` 会把现有本地收藏和历史视为待上传项目，可能覆盖云端较新的进度。首次使用建议先预演 `pull` 或 `sync`。
- `pull` 取收藏并集。本地删除但云端仍有的收藏会重新出现。若要将本地取消收藏的动作同步到红果，请在删除后直接预演 `sync` 或 `push`。
- `sync` 中，本地新增会上传，云端新增会写入播放器。基准中有、本地已删除、云端仍在的收藏会在云端取消。云端已删除且本地未改动的收藏会从播放器移除。如果本地也修改过该收藏，则保留并重新提交。
- 历史按 `series_id` 匹配，依次比较 `updated_at`、`episode_index`、`position_sec`，优先使用较新或同一时刻进度较大的记录。两边的 `watched_indexes` 和当前集号合并后按升序去重。不会向红果提交删除历史的请求。
- 云端主接口按参考协议请求最近 50 条进度，空结果或请求失败时才使用历史列表兜底。可见范围取决于红果接口，不能保证获取全部历史。已经同步过的旧记录未出现在本轮列表中，不视为删除。剧名、封面和总集数按每批最多 50 部补充。
- `pull` 不会把仅本地存在的新增和更新标为已上传。收藏操作成功后回读书架确认，进度上报按接口回执更新基准。写入逐项记录结果。多次云端写入间隔至少 300 毫秒，发生错误不自动重试写请求，监听模式也会在写入结果不确定时停止。

## 文件与恢复

默认状态目录为项目内的 `.state/`。建议为每个账号和播放器文件组合使用独立的状态目录。快照会校验账号及目标文件路径，避免把其他账号的删除操作套用到当前账号。

| 文件 | 内容 |
| --- | --- |
| `device.json` | 首次扫码确认时独立注册的设备身份。注册失败使用参考实现的默认设备。不会访问播放器设备文件。 |
| `session.json` | 本地明文会话和过期信息。以 `0o600` 创建，Windows 上还应通过目录访问权限限制其他用户。 |
| `sync_state.json` | 上次已对齐的收藏和播放进度基准，不包含播放器偏好或搜索记录。 |
| 播放器文件旁的 `user_data.json.sync.bak` | 最近一次实际改写之前的完整原文件。指定其他文件名时同样追加 `.sync.bak`。 |

所有文件先写入同目录的唯一 `.tmp` 文件，再原子重命名。遇到文件占用时有限次指数退避。原文件存在时先原子备份，再只替换顶层 `favorites` 与 `history`，保留 `searchHistory`、`preferences` 和其他字段的原始文本。若检测到播放器同时修改了文件，工具会中止覆盖。

恢复时先停止监听并关闭播放器，另存当前文件，再用备份恢复原文件名。恢复只影响本地文件。此前已经确认的云端写入不会回滚，恢复后请先用 `sync --dry-run` 核对差异。

## 账号安全与风控

仅用于自己有权操作的账号。接口来自非官方协议实现，可能随时调整或触发验证、限流。扫码跳转限制在红果官网及其 HTTPS 子域，登录需通过官网和 App 账号资料校验。检测到匿名降级时，请先在官方 App 完成登录，然后重新扫码。遇到空响应、书架不完整、写后未确认或频繁失败时，先停止同步，在官方 App 检查实际状态。

请勿分享扫码页地址、二维码、状态目录、备份或含登录信息的截图。默认忽略本项目内的运行数据，手动指定状态目录时请自行限制访问。程序不会打印会话值或完整签名请求网址。

## 测试与来源

```powershell
node --test test/*.test.js
```

测试使用 Node 内置测试框架、模拟红果接口、本机回环 HTTP 服务和项目内临时目录，不访问红果外网。若受限的 Node 24 环境禁止创建子进程并报 `spawn EPERM`，可用 `node --test --test-isolation=none test/*.test.js`。

协议实现依据提供的 `zfdang/hongguo-open-player` 参考文件移植，沿用 GPL-3.0-only 标识。具体来源和上游归属保留在相关模块头部。运行及测试不依赖参考文件或播放器源码。
