# sample-capabilities · 系统能力演示

一个同时声明 `sidebar` 与 `window` 的能力查词典样例：集中演示 5 项系统能力（通知、全局热键、打开外链、只读选择文件、本地音频），并附带默认开放的专属目录读写、KV 状态与驻留区打开。不调用平台 API、不直连网络、不接触 token。

| 项目 | 值 |
|---|---|
| 插件 ID / 版本 | `official.sample-capabilities` / `1.0.0` |
| 驻留区 | `sidebar`（id `main`，标题「能力演示」）+ `window`（id `main`，标题「系统能力演示」，`multiOpen: true`） |
| 适合学习 | 5 项 `host.*` 能力的调用与错误映射、热键归属、专属目录、本地音频、宿主缺失降级 |

## 演示点

- **通知** `notify.send`：标题/正文校验、发送结果、`skipped`（受通知偏好影响）与失败提示。
- **全局热键** `hotkey.global`：manifest 只做声明，运行时显式 `hotkey.register`；演示冲突/被禁用/后端不可用等状态，以及多开时的「热键归属」。
- **打开外链** `external.open`：只接受 `https://`，由宿主校验后交给系统默认浏览器；页面本身不发起网络请求。
- **只读选择文件** `file.pickRead`：`dialog.openFiles` 读取文件内容到内存，只展示前缀预览，不暴露真实路径、不写回、不上传。
- **本地音频** `audio.play` / `audio.stop`：播放包内 WAV（`plugin-asset`）或专属目录中的 WAV（`plugin-data`）；单实例播放，状态经 KV 在侧栏/窗口间同步。
- **专属目录与 KV**：`host.fs.*` 读写插件自己的数据目录；`host.kv` 保存偏好与共享音频状态；`host.surface.open` 打开侧栏或独立窗口。
- 宿主缺失（浏览器静态预览）时禁用能力并诚实说明，不伪造成功。

## manifest 要点

| 字段 | 值 / 说明 |
|---|---|
| `id` / `name` / `version` | `official.sample-capabilities` / 系统能力演示 / `1.0.0` |
| `surfaces` | `sidebar: [{ id: "main", title: "能力演示" }]`；`window: [{ id: "main", title: "系统能力演示", multiOpen: true }]` |
| `capabilities` | `notify.send`、`hotkey.global`、`external.open`、`file.pickRead`、`audio.play`（全部实际使用） |
| `platformScopes` / `events` / `origins` | 均为 `[]`（不调用平台、不订阅事件、无外部直连） |
| `hotkeys` | `notify-demo`（默认 `Ctrl+Shift+F10`，发送演示通知）；`toggle-play`（默认 `Ctrl+Shift+F9`，播放/停止内置演示音频） |
| `notifications` | `enabled: true`；通知与热键触发的提醒受用户通知总开关、勿扰模式、单插件通知开关约束 |
| `settings.schema` | `theme`（`auto` / `light` / `dark`）、`sound`（`chime` / `beep`）；实际 KV 键：`prefs.v1`、`runtime.audio` |

## 目录结构

```text
sample-capabilities/
├─ manifest.json
├─ ui/
│  ├─ index.html          # 入口；含 CSP meta，defer 加载 ./core.js、./app.js
│  ├─ core.js             # 纯逻辑：能力校验、错误归一化、文件前缀预览、WAV 合成、KV 状态
│  ├─ app.js              # DOM/交互：5 项能力、专属目录、日志、热键归属
│  ├─ styles.css          # 自包含样式与主题
│  ├─ icon.svg            # 纯静态 SVG 图标
│  └─ assets/
│     ├─ chime.wav        # 内置提示音（上行双音，640 ms）
│     └─ beep.wav         # 内置提示音（短促提示音，280 ms）
├─ tools/
│  ├─ build_zip.py        # 只打包 manifest.json + ui/** → dist/sample-capabilities.zip
│  ├─ check_static.py     # 静态检查 + HTML/JS/CSS 扫描 + WAV 校验 + ZIP 结构检查
│  └─ gen_audio.py        # 确定性重建 / 校验 ui/assets 下的 WAV
└─ README.md
```

## 构建与静态检查

在样例目录执行：

```powershell
python tools/build_zip.py
# 产物：dist/sample-capabilities.zip（仅 manifest.json + ui/**，包含 ui/assets/*.wav）

python tools/check_static.py
# 仅源码静态检查

python tools/check_static.py --zip dist/sample-capabilities.zip
# 源码 + ZIP：顶层只允许 manifest.json + ui/**，并与源文件逐字节一致

python tools/gen_audio.py --check   # 可选：校验仓库自带的两个 WAV
python tools/gen_audio.py           # 可选：重新生成（纯正弦波合成，结果确定）
```

检查通过时输出 `RESULT: PASS`。`check_static.py` 还会校验 WAV 文件头（RIFF/WAVE、16-bit PCM、单声道、16 kHz）与 `core.js` 中的时长常量一致。

## 本地安装与打开

1. 执行 `python tools/build_zip.py`，得到 `dist/sample-capabilities.zip`。
2. YBBubble 客户端 → **插件页 → 已安装 → 安装本地插件**。弹窗默认「本地 ZIP」，选择该 ZIP，点击「下一步」。
3. 选择步骤警告标题为「本地插件为未认证来源」，正文为「无法确认来源与安全性，请仅安装你信任的来源。」。确认步骤标题为「确认安装未认证插件」，不再重复显示未认证警告（风险由选择步骤警告与勾选承担），会展示插件信息与实际声明的 5 项能力（简介只显示一行，完整内容可悬停查看）；本地 ZIP 未经过平台签名，来源显示「未认证」，需要勾选强风险确认（风险自行承担）后才能安装。首次安装不显示覆盖提示；已安装同 ID 时会显示「已安装 vX；继续将覆盖为 vY，并保留现有数据。」。请只安装你信任的来源。
4. 启用后右侧栏出现「能力演示」。在侧栏点击「打开独立窗口」可打开可多开的独立窗口；独立窗口中可点击「打开侧栏并启用热键」回到侧栏。
5. 修改代码后重新构建，再次「安装本地插件」覆盖即可；相同插件 ID 覆盖安装会保留 KV 与专属目录数据。
6. 也可在弹窗顶部切到「远端 URL」或使用本地链接唤起客户端确认（见仓库根 README「本地安装」）；两者仍需未认证强风险确认，不会静默安装。

## 功能与交互

- **顶栏**：宿主检测状态、当前驻留区标识（`sidebar` / `window` + 实例号）、「重新检测宿主」。
- **通知**：编辑标题/正文后「发送示例通知」；展示已发送、被跳过或失败的原因；通知标题 ≤100、正文 ≤500 字符。
- **全局热键**：展示 manifest 声明的两个热键与当前绑定状态；「注册 / 重试热键」「刷新状态」；「最近热键触发」记录每次触发。侧栏是单实例，负责注册热键并承载回调；独立窗口只展示共享状态、不重复注册，避免多开时同一触发被执行多次。
- **打开外链**：输入 `https://` 地址，或用预置示例（EVE Online 官网、ESI API 文档）；调用 `host.openExternal`，非法地址在页面侧预校验。
- **只读选择文件**：一次最多选择 4 个文件、单文件 ≤16 MiB；展示名称/大小/MIME 与前缀预览（文本前 8 行、二进制前 32 字节摘要），不展示完整 base64。`accept` 只是系统对话框过滤器，不是安全边界。
- **专属目录**：按相对 POSIX 路径执行写入、读取、删除、创建目录、列出目录；默认演示路径为 `notes/demo.txt`。`audio/demo-tone.wav` 可由页面合成并写入，用于 `plugin-data` 音频演示。单次读写传输上限 64 MiB；越界/非法路径由宿主拒绝。
- **本地音频**：选择 `chime` / `beep` 播放或停止；也可「写入 WAV 到专属目录并播放」。同一插件同时只播放一个本地音频，新播放替换旧播放。当前宿主没有「播放结束」事件，页面按内置时长估算结束状态。
- **操作日志**：每次操作写入页面日志并调用 `host.log` 记录脱敏摘要。

## 使用的 Host Bridge API

| 能力 / 命名空间 | 调用 |
|---|---|
| 通知 | `host.notify.send({ title, body })` |
| 全局热键 | `host.hotkey.register`、`host.hotkey.list`（不在代码中主动 `unregister`；热键在至少一个 surface 存活时有效，在关闭最后一个 surface、停用/卸载/更新或登出/切号时由宿主释放） |
| 外链 | `host.openExternal(url)` |
| 文件选择 | `host.dialog.openFiles(options)` |
| 专属目录 | `host.fs.readFile`、`host.fs.writeFile`、`host.fs.list`、`host.fs.delete`、`host.fs.mkdir` |
| 本地音频 | `host.audio.play`、`host.audio.stop` |
| 驻留区 | `host.surface.open({ type, id })` |
| 状态与上下文 | `host.kv.get` / `host.kv.set` / `host.kv.onChange`、`host.log`、`host.getContext` |

不调用 `host.platform.request`，不订阅 `events.*`，不使用 `localStorage` / `sessionStorage` / cookie / `fetch` / `WebSocket`。

## 已知限制与设计注意

- 音频只播放本地文件（包内 `assets/*.wav` 或专属目录内文件）；当前宿主不支持 URL 播放、麦克风/系统音频采集、音量/设备控制，也没有「播放结束」事件。
- 通知被跳过（如总开关关闭、勿扰模式、单插件通知关闭）属于正常结果，不是错误；样例如实展示，不重试。
- 专属目录不是仓库或工作区；数据目录位于客户端管理的插件数据区（Windows 下如 `%APPDATA%/YBBubble/plugins/official.sample-capabilities/data`，以宿主实际返回为准）。卸载默认保留数据，可在客户端插件页清理。
- 热键由单实例侧栏承载是样例约定，不是宿主强制；若改为多实例注册，请让处理保持幂等。与客户端语音 PTT 键冲突时宿主拒绝注册/改绑（`HOTKEY_CONFLICT`，`details.reason="PTT_CONFLICT"`）。热键注册失败不阻塞页面上的通知、音频等按钮操作。
- 样例 ID、`author`/`publisher` 与「YBBubble 官方」署名仅用于官方样例；复制改造时请替换身份字段并删掉不需要的能力声明。
- `check_static.py` 只做静态与包结构检查，不能替代真实客户端中的系统权限、通知偏好、热键冲突与音频设备验证。

## 相关文档

- [官方样例导览](https://3v-tech.github.io/ybbubble-plugin-docs/guide/samples/)
- [Host Bridge API](https://3v-tech.github.io/ybbubble-plugin-docs/reference/host-bridge/)
- [界面与驻留区](https://3v-tech.github.io/ybbubble-plugin-docs/guide/surfaces-and-ui/)
- [权限、安全与沙箱](https://3v-tech.github.io/ybbubble-plugin-docs/guide/permissions-and-security/)
- [manifest.json 参考](https://3v-tech.github.io/ybbubble-plugin-docs/guide/manifest/)
- [发布与上下架](https://3v-tech.github.io/ybbubble-plugin-docs/guide/publishing/)
