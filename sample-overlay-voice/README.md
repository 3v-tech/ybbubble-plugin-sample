# sample-overlay-voice · 语音 HUD

带**侧栏控制面板 + 置顶语音浮层**的样例：浮层为**透明窗口 + 圆角半透明卡片**，订阅本地语音与客户端生命周期事件，显示语音连接状态、当前频道与成员；用 KV 保存显示偏好并在多个 HUD 实例间同步；通过全局热键切换紧凑/展开；可选在语音断开时发送通知。侧栏控制面板可一键打开/聚焦/隐藏浮层。不调用平台 API、不直连网络、不接触 token。

| 项目 | 值 |
|---|---|
| 插件 ID / 版本 | `official.sample-overlay-voice` / `1.1.0` |
| 驻留区 | `sidebar`（id `control`，标题「语音 HUD 控制」）+ `overlay`（id `hud`，标题「语音 HUD」，多开 + 置顶 + 默认点击穿透 + `transparent: true` 透明窗口） |
| 适合学习 | 事件驱动 UI、`events.getContext` + 订阅、KV 多实例同步、热键、点击穿透下的交互降级、透明 HUD 背景、`surface.open/focus/close` 浮层控制、可选通知 |

## 如何打开 HUD（请先读）

安装启用后即可一键打开（插件总开关默认开启；如被关闭可在客户端「设置 → 启用插件功能」打开）：

1. **侧栏控制面板（推荐）**：在插件页点击「语音 HUD」，或在左侧/右侧栏插件入口打开本插件的侧栏「语音 HUD 控制」面板，点击 **「打开 / 显示语音浮层」** 即可在桌面显示 HUD。面板还提供：
   - 「聚焦浮层」（`host.surface.focus`）：overlay 按契约不抢键盘焦点，实际效果为显示并置前；
   - 「隐藏浮层」（`host.surface.close`）：**仅隐藏窗口、不销毁实例**，再次「打开 / 显示」即可恢复；
   - 三个按钮固定控制 `id: "hud"` 的 `instanceId: "1"` 实例，重复点击不会堆叠多个窗口。
2. **客户端详情面板**：在「插件 → 已安装 → 语音 HUD」详情的 **「窗口与浮层」** 控制区，也能对 `hud` 执行打开/显示、隐藏、销毁、置顶开关、重置位置，以及切换 Overlay **「鼠标穿透 ↔ 可交互」**。
3. **为什么不自动弹出**：overlay 打开后需要用户决定何时显示；客户端重启后会在完成登录认证后恢复此前可见的 window/overlay，未登录的启动页不会先弹浮层。

### 入口页分流原理（`entry.js`）

客户端中 `SidebarSurface` 声明项只有 `id` 和 `title`（无独立 `entry` 字段），侧栏 iframe 与原生 overlay 窗口都加载顶层 `manifest.entry`（`ui/index.html`）。本样例在 `index.html` 的 `<head>` 引入同步外部脚本 `ui/entry.js`：当页面处于 iframe（`window.self !== window.top`）时跳转到同目录独立的 `./control.html`（宿主资产路由允许本插件 token 下任意非隐藏 `ui/**` 文件并自动注入桥脚本）；原生 overlay 窗口为顶层页面，继续加载 `./core.js` 与 `./app.js` 渲染 HUD。

## 演示点

- 订阅 4 个本地事件 topic：`voice.connection.changed`、`voice.channel.changed`、`voice.members.changed`、`client.lifecycle`；启动时用 `events.getContext()` 读取初始快照，之后由推送驱动刷新。
- 用纯函数把事件归约为展示状态（未连接 / 等待 / 已连接 / 同步中 / 空态 / 错误态）；断线、登出、切换账号、会话被替换等生命周期事件会清理上一账号的语音显示。
- KV 偏好（`prefs.v1`）在多个 HUD 实例间通过 `kv.onChange` 同步；一个实例切换紧凑/展开后，其他实例幂等对齐。
- 全局热键 `Ctrl+Alt+Shift+H` 切换紧凑/展开；热键注册失败（冲突/被禁用/宿主不支持）时给出说明，不阻塞 HUD 显示。
- **透明窗口 HUD**：manifest 声明 `surfaces.overlay[0].transparent: true`，窗口与 WebView 背景透明；`html, body` 不铺底，HUD 卡片用半透明 `rgba(var(--hud-rgb), var(--hud-alpha))` + 圆角 + 自身边框/阴影，桌面/游戏画面从卡片 alpha 与四周 6px 透明边距透出。「不透明度」设置（60–100）在透明窗口下直接控制透出程度。旧客户端忽略 `transparent`，仍显示为不透明窗口（卡片保持可读）。
- 可选的断开提醒（默认关闭）与手动测试通知；`notify.send` 返回 `skipped` 时按正常结果处理。

## manifest 要点

| 字段 | 值 / 说明 |
|---|---|
| `id` / `name` / `version` | `official.sample-overlay-voice` / 语音 HUD / `1.1.0` |
| `surfaces` | `sidebar: [{ id: "control", title: "语音 HUD 控制" }]`；`overlay: [{ id: "hud", title: "语音 HUD", multiOpen: true, alwaysOnTop: true, transparent: true, defaultMonitor: "primary", interaction: { default: "click-through", userSwitchable: true } }]` |
| `capabilities` | `notify.send`、`hotkey.global`（全部实际使用） |
| `events` | `voice.connection.changed`、`voice.channel.changed`、`voice.members.changed`、`client.lifecycle`（4 个全部订阅） |
| `hotkeys` | `toggle-compact`，默认 `Ctrl+Alt+Shift+H`，切换紧凑/展开（写入共享 KV，多开同步） |
| `platformScopes` / `origins` | 均为 `[]` |
| `notifications` | `enabled: true`；断开提醒（默认关闭，可在 HUD 设置中开启）与手动测试通知，受用户通知总开关、勿扰模式、单插件通知开关约束 |
| `settings.schema` | `compact`、`maxMembers`（3–20，默认 6）、`opacityPercent`（60–100 整数，默认 90）、`theme`（`auto` / `light` / `dark`）、`notifyOnDisconnect`；实际 KV 键：`prefs.v1` |

## 目录结构

```text
sample-overlay-voice/
├─ manifest.json
├─ ui/
│  ├─ index.html      # 顶层 entry；含 CSP meta，同步加载 ./entry.js，defer 加载 ./core.js、./app.js
│  ├─ entry.js        # 分流：侧栏 iframe 跳转到 ./control.html；原生 overlay 留在 HUD 页
│  ├─ control.html    # 侧栏控制面板页面（独立 CSP meta，defer 加载 ./control.js）
│  ├─ control.css     # 侧栏控制面板自包含样式（深/浅色、正常不透明底）
│  ├─ control.js      # 侧栏控制逻辑：surface.open / focus / close、上下文与状态展示
│  ├─ core.js         # HUD 纯逻辑：事件归约、展示派生、偏好校验、KV 同步、通知/热键封装
│  ├─ app.js          # HUD DOM/交互：HUD 渲染、事件推送、KV 同步、设置表单、热键切换（非顶层 iframe 直接返回）
│  ├─ styles.css      # HUD 自包含样式、透明背景 + 圆角卡片、紧凑视图、不透明度与主题
│  └─ icon.svg        # 纯静态 SVG 图标
├─ tools/
│  ├─ build_zip.py    # 只打包 manifest.json + ui/** → dist/sample-overlay-voice.zip
│  └─ check_static.py # 静态检查 + （--zip）ZIP 结构检查
└─ README.md
```

## 构建与静态检查

在样例目录执行：

```powershell
python tools/build_zip.py
# 产物：dist/sample-overlay-voice.zip（仅 manifest.json + ui/**）

python tools/check_static.py
# 仅源码静态检查

python tools/check_static.py --zip dist/sample-overlay-voice.zip
# 源码 + ZIP：顶层只允许 manifest.json + ui/**，并与源文件逐字节一致
```

检查通过时输出 `RESULT: PASS`。`check_static.py` 还会核对 manifest 的 4 个事件 topic、热键与偏好字段，与 `core.js` 常量及 README 关键事实一致。

## 本地安装

1. 执行 `python tools/build_zip.py`，得到 `dist/sample-overlay-voice.zip`。
2. YBBubble 客户端 → **插件页 → 已安装 → 安装本地插件**。弹窗默认「本地 ZIP」，选择该 ZIP，点击「下一步」。
3. 选择步骤警告标题为「本地插件为未认证来源」，正文为「无法确认来源与安全性，请仅安装你信任的来源。」。确认步骤标题为「确认安装未认证插件」，不再重复显示未认证警告（风险由选择步骤警告与勾选承担），会展示插件信息与实际权限（通知、全局热键；简介只显示一行，完整内容可悬停查看）；本地 ZIP 未经过平台签名，来源显示「未认证」，需要勾选强风险确认（风险自行承担）后才能安装。首次安装不显示覆盖提示；已安装同 ID 时会显示「已安装 vX；继续将覆盖为 vY，并保留现有数据。」。请只安装你信任的来源。
4. 启用后，打开侧栏「语音 HUD 控制」面板点击「打开 / 显示语音浮层」，或到详情「窗口与浮层」面板打开 HUD；浮层不会未经操作自动弹出。
5. 修改代码后重新构建，再次「安装本地插件」覆盖即可；相同插件 ID 覆盖安装会保留 KV 数据。
6. 也可在弹窗顶部切到「远端 URL」或使用本地链接唤起客户端确认（见仓库根 README「本地安装」）；两者仍需未认证强风险确认，不会静默安装。

## 功能与交互

- **HUD 卡片**：状态指示与文案、当前频道、频道人数/在线人数、服务器名、成员列表（展开视图，最多显示 `maxMembers` 人，自己优先）、底部热键提示。没有语音数据时展示空态，不伪造成员。
- **紧凑 / 展开**：紧凑视图精简为状态/频道/人数概览，隐藏成员列表与设置入口；可通过全局热键 `Ctrl+Alt+Shift+H` 或 HUD 上的「紧凑 / 展开」按钮切换。切换会写入共享 KV，多开实例经 `kv.onChange` 同步；设置面板打开时不响应热键/按钮切换，避免覆盖未保存表单。
- **设置面板**：紧凑模式、成员显示上限、不透明度、主题、断开时通知；「保存」「测试通知」「重新读取」。其他实例更新 KV 时，未保存的草稿不会被覆盖；保存以当前表单为准。
- **断开提醒**：默认关闭；开启后仅在 `client.lifecycle` 的 `disconnect` 事件上尝试发送通知（登出/切换账号等不会误报为语音断开），受通知偏好约束，`skipped` 不算失败。
- **点击穿透与可交互切换**：overlay 默认 `click-through`，页面收不到鼠标/键盘输入，HUD 上的按钮「存在但点不到」。页面无法读取当前交互模式，只根据最近是否收到指针事件显示「可交互 · 点击有效」或「点击穿透中」的近似提示；`userSwitchable: true` 允许用户在客户端「插件 → 已安装 → 语音 HUD → 窗口与浮层」面板随时切换「鼠标穿透 ↔ 可交互」。
- **无宿主时**：浏览器静态预览下不连接宿主、不写 KV、不伪造语音数据，仅展示降级提示。

## 使用的 Host Bridge API

| 能力 / 命名空间 | 调用 |
|---|---|
| 上下文 | `host.getContext()`（含 `surface` / `instanceId`） |
| 本地事件 | `host.events.getContext()`、`host.events.subscribe(topics, handler)`、可选 `host.events.unsubscribe` |
| 偏好同步 | `host.kv.get` / `host.kv.set` / `host.kv.onChange`（`prefs.v1`） |
| 通知 | `host.notify.send({ title, body })` |
| 全局热键 | `host.hotkey.register({ id, default, purpose, handler })`、可选 `host.hotkey.unregister` |
| 日志与上下文 | `host.log`、`host.getContext`（新版客户端另返回可选 `surfaceId`） |
| 浮层控制（仅 `control.js`） | `host.surface.open({ type: "overlay", id: "hud", instanceId: "1" })`、`host.surface.focus({ type: "overlay", id: "hud", instanceId: "1" })`、`host.surface.close({ type: "overlay", id: "hud", instanceId: "1" })` |

不调用 `host.platform.request`，不使用 fs / audio / openExternal / dialog；不读 `localStorage` / `sessionStorage` / IndexedDB（侧栏 iframe 为 `sandbox="allow-scripts"` opaque origin，浏览器禁用 Web Storage），不发起网络请求。参数键一律用 `type`（不是 `kind`），且只使用桥白名单内的 `surface.open / focus / close`（桥不支持 `setInteractionMode` 之类方法）。

## 已知限制与设计注意

- **侧栏与浮层加载同一个 `manifest.entry`**：如需像本样例这样让侧栏展示控制面板、overlay 展示 HUD，可用入口分流脚本（`entry.js`）或按 `getContext().surface` 分支渲染；`SidebarSurface` 本身只声明 `id`/`title`。
- **默认点击穿透**：核心操作不能依赖鼠标；样例把紧凑/展开放在全局热键与侧栏控制面板入口上，HUD 持续响应事件与 KV 同步。若你的插件需要按钮默认可点，可在 manifest 把 `interaction.default` 设为 `interactive` 并重新安装（或告知用户到「窗口与浮层」面板切换），不要依赖桥方法切换模式。
- **热键生命周期与 PTT 冲突**：`Ctrl+Alt+Shift+H` 在至少一个 surface（侧栏或浮层）存活时注册生效；关闭最后一个 surface、登出/切换账号后释放。与语音 PTT 键冲突时 `hotkey.register` 返回 `HOTKEY_CONFLICT`（`details.reason="PTT_CONFLICT"`），页面已有降级提示。登出/切号/会话失效后旧桥调用返回 `SESSION_CHANGED`。
- 事件处理是防御式的：字段缺失、重复事件、频道切换后旧成员列表不匹配、登出/切换账号都会清理或降级展示，不把旧成员挂到新频道。
- 多开时热键回调应保持幂等：样例让每个实例都写入同一个共享目标值（切换 `compact`），最终一致；若你的逻辑不幂等，请只在单实例注册。
- 断开通知默认关闭，且受用户通知偏好约束；不保证一定送达。
- 样例 ID、`author`/`publisher` 与「YBBubble 官方」署名仅用于官方样例；复制改造时请替换身份字段。
- `check_static.py` 只做静态与包结构检查，不能替代真实客户端中的事件、热键冲突、浮层交互与通知验证。

## 相关文档

- [官方样例导览](https://3v-tech.github.io/ybbubble-plugin-docs/guide/samples/)
- [界面与驻留区](https://3v-tech.github.io/ybbubble-plugin-docs/guide/surfaces-and-ui/)
- [Host Bridge API](https://3v-tech.github.io/ybbubble-plugin-docs/reference/host-bridge/)
- [manifest.json 参考](https://3v-tech.github.io/ybbubble-plugin-docs/guide/manifest/)
- [权限、安全与沙箱](https://3v-tech.github.io/ybbubble-plugin-docs/guide/permissions-and-security/)
- [发布与上下架](https://3v-tech.github.io/ybbubble-plugin-docs/guide/publishing/)
