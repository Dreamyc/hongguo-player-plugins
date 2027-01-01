# 红果开源播放器 · 零侵入增强插件套件 (`hongguo-player-plugins`)

为 [zfdang/hongguo-open-player](https://github.com/zfdang/hongguo-open-player)（测试基于 `v1.19.0-win-x64`）打造的**零侵入模块化插件套件**。

无需修改官方 `红果开源播放器.exe` 或解包 `app.asar`，运行官方主程序即可自动加载全部增强功能，并支持一键切回纯净原版。

---

## ✨ 功能总览

### 1. 插件引导器（`resources/app/`）
- **零侵入自动挂载**：将原版 `resources/app.asar` 重命名为 `resources/app.orig.asar` 后，Electron 优先执行 `resources/app/loader.js`，自动扫描并注册 `resources/plugins/*/plugin-loader.js`，再无缝启动官方原版主进程。
- **统一 CSP 兼容层**：集中放行本地插件 UI 所需的 `127.0.0.1` loopback 通信，避免多插件冲突。
- **一键启停**：内置 `resources/plugins/切换插件启用状态.bat`，双击即可在「启用插件」与「纯净原版」间自由切换。

### 2. 云端账号同步插件（`resources/plugins/hongguo-local-sync/`）
- **收藏 & 观看历史双向同步**：基于三方合并引擎（`.state/sync_state.json`）实现 `pull` / `push` / `sync` 与 `--dry-run` 预演，完整保留本地 `searchHistory` 与 `preferences` 不被覆盖，写入前自动备份 `user_data.json.sync.bak`。
- **双登录方式**：
  - 红果官网扫码登录（`hongguoduanju.com`）
  - 手机号 + 短信验证码登录（`security.snssdk.com`）
- **Apple 风格内嵌管理界面**：自动注入播放器右上角菜单顶部（`☁️ 云端账号同步`），随主界面浅色 / 深色主题自动切换。
- **退出自动后台同步**：退出播放器时自动拉起独立后台同步进程，无感同步最新追剧进度与收藏（可在面板中开关）。
- **零第三方依赖**：纯 Node.js 原生实现（内置 SM3 / Argus / Ladon / Gorgon 签名与 19 位 BigInt ID 保护），自带 36 项单元测试全部通过。

### 3. 界面重制与播放增强插件（`resources/plugins/hongguo-ui-enhance/`）
- **Antigravity 极简视觉主题引擎**：
  - 内置 3 套主题：**反重力极简浅色（默认）**、**反重力暗夜深色**、**原版暗黑**
  - 全面覆盖 1.19.0 全部 225 条视觉规则（顶栏、剧目卡片、剧星榜、剧场侧边栏、弹幕/倍速浮层、5 类弹窗、骨架屏等），并同步适配 Windows 原生 `titleBarOverlay` 配色。
- **窗口置顶与更小尺寸缩放**：
  - 置顶功能默认关闭，支持顶栏按钮、小窗右上角置顶按钮或快捷键 `Alt+T` 随时切换。
  - 突破原版最小窗口限制：常规模式可缩至 `300×420`，小窗模式可缩至 `200×140`。
- **小窗播放模式（Mini Window Mode）**：
  - 位于播放器底部右侧控件栏（快捷键 `M` 进入/退出，`Esc` 退出），自动隐藏外层导航与侧栏，视频 100% 铺满并记住竖屏 / 横屏各自位置与尺寸。
  - **全区域悬停浮现控件**：鼠标移至小窗任意区域（含上半部分、顶栏与下半部分）立即浮现控件，移出窗口立即隐藏。
  - **小窗右上角置顶开关**：浮现的顶部控件栏右上角紧邻系统按钮处内置独立置顶开关。
  - **四边四角自由拖拽缩放**：内置 8 方向缩放热区，可任意拖动边角调整小窗大小。
  - **视觉细节修正**：几何居中暂停播放按钮（消除字体基线偏移）；切集提示「第 X 集」位置上移避免遮挡画面。
- **浏览体验增强**：
  - **翻页自动回顶**：点击「下一页 / 上一页」加载完成后自动平滑滚动到顶部第一行。
  - **顶栏栏目自由定制**：可在外观气泡（或右键顶栏导航）中自由开关 7 个顶栏频道（热门榜单、剧星榜、真人短剧、精品漫剧、AI 短剧、观影历史、我的收藏）的显示与隐藏。

---

## 📦 目录结构

```text
hongguo-player-plugins/
├── resources/
│   ├── app/
│   │   ├── loader.js                 # 插件引导器（统一 CSP + 扫描插件 + 启动原版）
│   │   └── package.json
│   └── plugins/
│       ├── 切换插件启用状态.bat         # 一键切换插件启用 / 纯净原版
│       ├── hongguo-local-sync/       # 云端账号同步插件（含 Apple UI 与 36 项单测）
│       └── hongguo-ui-enhance/       # Antigravity 主题、小窗播放与交互增强插件
└── README.md
```

---

## 🚀 安装与使用（Windows 便携版）

1. 下载官方 [hongguo-open-player](https://github.com/zfdang/hongguo-open-player/releases) Windows 便携版（如 `hongguo-open-player-1.19.0-win-x64`）并解压。
2. 将本仓库中的 `resources/` 文件夹复制到播放器根目录合并。
3. 将播放器 `resources/` 目录下的官方 `app.asar` 重命名为 `app.orig.asar`（或者直接双击 `resources\plugins\切换插件启用状态.bat` 自动完成切换）。
4. 正常双击运行 `红果开源播放器.exe` 即可自动加载全部插件。

### 快捷键一览
- `Alt + T`：切换窗口置顶
- `M`：在剧场播放页进入 / 退出小窗播放模式
- `Esc`：关闭外观气泡或退出小窗模式

### 运行单元测试（同步插件）
```bash
cd resources/plugins/hongguo-local-sync
node --test test/*.test.js
```

---

## 🔒 隐私与安全说明
- 本仓库**不包含**任何个人账号 Cookie、Token、手机号、观看记录或官方二进制文件。
- 所有账号凭据仅保存在用户本机 `%APPDATA%\hongguo-open-player\data\hongguo-local-sync\.state\`（权限 `0600`），仅直连红果官方接口，不经过任何第三方服务器。
