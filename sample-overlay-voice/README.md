# sample-overlay-voice · 语音 HUD

仅置顶浮层（`overlay`）的语音 HUD 样例：**透明窗口 + 圆角半透明卡片**，订阅本地语音与客户端生命周期事件，显示语音连接状态、当前频道与成员；用 KV 保存显示偏好并在多个 HUD 实例间同步；通过全局热键切换紧凑/展开；可选在语音断开时发送通知。不调用平台 API、不直连网络、不接触 token。

| 项目 | 值 |
|---|---|
| 插件 ID / 版本 | `official.sample-overlay-voice` / `1.0.0` |
| 驻留区 | 仅 `overlay`（id `hud`，标题「语音 HUD」，多开 + 置顶 + 默认点击穿透 + `transparent: true` 透明窗口） |
| 适合学习 | 事件驱动 UI、`events.getContext` + 订阅、KV 多实例同步、热键、点击穿透下的交互降级、透明 HUD 背景、可选通知 |

## 如何打开 HUD（请先读）

按当前公开客户端行为：

- `overlay` **只能由插件调用 `host.surface.open({ type: "overlay", id: "hud" })` 打开**；当前客户端主界面没有浮层/窗口管理面板，只声明 `overlay` 的插件在主界面没有可点击入口。
- 本样例聚焦事件、KV、热键与 HUD 渲染逻辑，manifest 只声明 `overlay`，页面本身**没有调用 `surface.open`**。因此本地安装后插件可以被启用，但 HUD 不会自动出现——这不是安装失败。
- 想在自己的副本里实际看到 HUD：增加一个入口，例如同时声明 `sidebar`（id 任意、标题自定），在入口页面放一个按钮调用 `host.surface.open({ type: "overlay", id: "hud" })`；改造时注意该入口不属于本样例现有行为，并把新增的 `sidebar` 加进 manifest。完整最小示例见文档站[界面与驻留区](https://3v-tech.github.io/ybbubble-plugin-docs/guide/surfaces-and-ui/)。
- 也可以参考本样例，把事件归约、KV 同步与热键逻辑移植到已有侧栏入口的插件中。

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
| `id` / `name` / `version` | `official.sample-overlay-voice` / 语音 HUD / `1.0.0` |
| `surfaces` | 仅 `overlay: [{ id: "hud", title: "语音 HUD", multiOpen: true, alwaysOnTop: true, transparent: true, defaultMonitor: "primary", interaction: { default: "click-through", userSwitchable: true } }]` |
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
│  ├─ index.html      # 入口；含 CSP meta，defer 加载 ./core.js、./app.js
│  ├─ core.js         # 纯逻辑：事件归约、展示派生、偏好校验、KV 同步、通知/热键封装
│  ├─ app.js          # DOM/交互：HUD 渲染、事件推送、KV 同步、设置表单、热键切换
│  ├─ styles.css      # 自包含样式、透明背景 + 圆角卡片、紧凑视图、不透明度与主题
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
4. 启用后，按上文「如何打开 HUD」处理入口；当前样例不会自动弹出 HUD。
5. 修改代码后重新构建，再次「安装本地插件」覆盖即可；相同插件 ID 覆盖安装会保留 KV 数据。
6. 也可在弹窗顶部切到「远端 URL」或使用本地链接唤起客户端确认（见仓库根 README「本地安装」）；两者仍需未认证强风险确认，不会静默安装。

## 功能与交互

- **HUD 卡片**：状态指示与文案、当前频道、频道人数/在线人数、服务器名、成员列表（展开视图，最多显示 `maxMembers` 人，自己优先）、底部热键提示。没有语音数据时展示空态，不伪造成员。
- **紧凑 / 展开**：紧凑视图精简为状态/频道/人数概览，隐藏成员列表与设置入口；可通过全局热键 `Ctrl+Alt+Shift+H` 或 HUD 上的「紧凑 / 展开」按钮切换。切换会写入共享 KV，多开实例经 `kv.onChange` 同步；设置面板打开时不响应热键/按钮切换，避免覆盖未保存表单。
- **设置面板**：紧凑模式、成员显示上限、不透明度、主题、断开时通知；「保存」「测试通知」「重新读取」。其他实例更新 KV 时，未保存的草稿不会被覆盖；保存以当前表单为准。
- **断开提醒**：默认关闭；开启后仅在 `client.lifecycle` 的 `disconnect` 事件上尝试发送通知（登出/切换账号等不会误报为语音断开），受通知偏好约束，`skipped` 不算失败。
- **点击穿透与可交互提示**：overlay 默认 `click-through`，页面收不到鼠标/键盘输入，HUD 上的按钮「存在但点不到」。页面无法读取当前交互模式，只根据最近是否收到指针事件显示「可交互 · 点击有效」或「点击穿透中」的近似提示；当前主界面没有交互模式切换入口，`userSwitchable` 只是声明字段。
- **无宿主时**：浏览器静态预览下不连接宿主、不写 KV、不伪造语音数据，仅展示降级提示。

## 使用的 Host Bridge API

| 能力 / 命名空间 | 调用 |
|---|---|
| 上下文 | `host.getContext()`（含 `surface` / `instanceId`） |
| 本地事件 | `host.events.getContext()`、`host.events.subscribe(topics, handler)`、可选 `host.events.unsubscribe` |
| 偏好同步 | `host.kv.get` / `host.kv.set` / `host.kv.onChange`（`prefs.v1`） |
| 通知 | `host.notify.send({ title, body })` |
| 全局热键 | `host.hotkey.register({ id, default, purpose, handler })`、可选 `host.hotkey.unregister` |
| 日志与上下文 | `host.log`、`host.getContext` |

不调用 `host.platform.request`，不使用 fs / audio / openExternal / dialog / `host.surface.*`；不读 `localStorage` / `sessionStorage` / cookie，不发起网络请求。

## 已知限制与设计注意

- **只有 `overlay` 没有主界面入口**：当前客户端只能由插件调用 `host.surface.open` 打开浮层；本样例未内置入口。改造时建议同时声明 `sidebar` 作为入口，或把逻辑移植到已有入口的插件。
- **默认点击穿透**：核心操作不能依赖鼠标；样例把紧凑/展开放在全局热键上，HUD 持续响应事件与 KV 同步。若你的插件需要按钮可点，请在 manifest 把 `interaction.default` 设为 `interactive` 并重新安装，而不是依赖 `userSwitchable`。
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
