# YBBubble 插件示例

YBBubble 官方维护的插件示例集合，包含 5 个可直接构建、本地安装、对照学习的**纯 UI 插件**：前 4 个由手写静态 `manifest.json` + `ui/**` 组成，没有前端构建步骤；第 5 个 [`sample-react-sidebar`](sample-react-sidebar/) 用 React + Vite + TypeScript 构建，但最终仍只产出静态 `ui/**`。5 个样例在运行时都没有 Node 或第三方运行时依赖，宿主能力由客户端注入的 `window.ybbubbleHost` 提供。

这些样例是当前插件 API 1.0 的参考实现，不是 SDK：你可以复制、裁剪、改造后作为自己插件的起点。

- 文档站：<https://3v-tech.github.io/ybbubble-plugin-docs/>
- 官方样例导览：<https://3v-tech.github.io/ybbubble-plugin-docs/guide/samples/>
- React/Vite 开发指南：<https://3v-tech.github.io/ybbubble-plugin-docs/guide/react-vite/>
- 本仓库：<https://github.com/3v-tech/ybbubble-plugin-sample>

## 样例一览

| 样例 | 用途 | 驻留区 | capabilities | platformScopes | events |
|---|---|---|---|---|---|
| [`sample-capabilities`](sample-capabilities/) | 系统能力演示：通知、全局热键、打开外链、只读选择文件、专属目录、本地音频 | `sidebar`（能力演示）+ `window`（可多开） | `notify.send`、`hotkey.global`、`external.open`、`file.pickRead`、`audio.play` | 无 | 无 |
| [`sample-sidebar-api`](sample-sidebar-api/) | 侧栏账号与角色：账号、只读权限、角色报告、ESI 档案、报告汇总、KV 偏好、可选通知 | `sidebar` | `notify.send` | `platform.me.read`、`platform.characters.read`、`platform.esi.read` | 无 |
| [`sample-overlay-voice`](sample-overlay-voice/) | 置顶语音 HUD + 侧栏控制面板：**透明窗口圆角卡片**、连接/频道/成员、紧凑/展开、多开 KV 同步、侧栏一键打开/聚焦/隐藏浮层、可选断开通知 | `sidebar`（控制面板）+ `overlay`（置顶、可多开、默认点击穿透、`transparent: true`） | `notify.send`、`hotkey.global` | 无 | `voice.connection.changed`、`voice.channel.changed`、`voice.members.changed`、`client.lifecycle` |
| [`sample-data-panel`](sample-data-panel/) | 角色数据面板：同一页面适配侧栏与独立窗口，角色报告、ESI 档案补全、名称速查、报告汇总、收藏与偏好 | `sidebar` + `window`（可多开） | `notify.send` | `platform.me.read`、`platform.characters.read`、`platform.esi.read` | 无 |
| [`sample-react-sidebar`](sample-react-sidebar/) | **React + Vite + TypeScript** 侧栏便签：读取上下文、`host.kv` 保存便签与紧凑偏好、无宿主降级 | `sidebar` | 无 | 无 | 无 |

- 五个样例的 `origins` 都是 `[]`，都不直连网络、不接触 token；`platformScopes` 非空的样例只通过 `host.platform.request` 读取平台数据。`sample-react-sidebar` 是框架构建类样例，只使用默认的 `host.getContext` / `host.kv`，无额外权限声明。
- 热键：`sample-capabilities` 声明 `notify-demo`（默认 `Ctrl+Shift+F10`）与 `toggle-play`（默认 `Ctrl+Shift+F9`）；`sample-overlay-voice` 声明 `toggle-compact`（默认 `Ctrl+Alt+Shift+H`）。
- 更细的样例说明、推荐阅读顺序与改造建议见文档站[官方样例导览](https://3v-tech.github.io/ybbubble-plugin-docs/guide/samples/)。

## 目录结构

```text
ybbubble-plugin-sample/
├─ README.md
├─ .gitignore
├─ .github/workflows/validate.yml    # CI：对 5 个样例执行构建 + 静态检查（React 样例含 npm ci / typecheck / build）
├─ sample-capabilities/
│  ├─ manifest.json                  # 进入 ZIP
│  ├─ ui/                            # 进入 ZIP：index.html / core.js / app.js / styles.css / icon.svg / assets/*.wav
│  ├─ tools/
│  │  ├─ build_zip.py                # 构建 dist/sample-capabilities.zip（仅 manifest.json + ui/**）
│  │  ├─ check_static.py             # manifest / CSP / 桥使用面 / ZIP 结构等自检
│  │  └─ gen_audio.py                # 重建 / 校验内置 WAV 提示音
│  └─ README.md
├─ sample-sidebar-api/
│  ├─ manifest.json
│  ├─ ui/
│  ├─ tools/{build_zip.py, check_static.py}
│  └─ README.md
├─ sample-data-panel/
│  ├─ manifest.json
│  ├─ ui/
│  ├─ tools/{build_zip.py, check_static.py}
│  └─ README.md
├─ sample-overlay-voice/
│  ├─ manifest.json
│  ├─ ui/
│  ├─ tools/{build_zip.py, check_static.py}
│  └─ README.md
└─ sample-react-sidebar/           # React + Vite + TypeScript 构建类样例
   ├─ manifest.json
   ├─ index.html / vite.config.ts / tsconfig.json / package.json / package-lock.json
   ├─ public/icon.svg
   ├─ src/{main.tsx, App.tsx, host.ts, state.ts, styles.css}
   ├─ tools/{build_zip.py, check_static.py}
   └─ README.md                   # 构建产物 dist/ui → ZIP 内 ui/**
```

- 进入 ZIP 的永远只有 `manifest.json` 与 `ui/**`；`tools/`、`README.md`、`dist/` 不进入 ZIP。
- 前 4 个样例的 `ui/` 为手写纯静态 HTML/CSS/JS，无构建步骤；`core.js` 是纯逻辑层，`app.js` 是 DOM/交互层。`sample-overlay-voice` 额外含 `entry.js`（侧栏 iframe 分流）与 `control.html` / `control.css` / `control.js`（侧栏控制面板）。
- `sample-react-sidebar` 的 `ui/**` 由 `npm run build` 从 `src/**` 构建到 `dist/ui/**` 后再映射进 ZIP；源码、`node_modules/`、`package.json`、`vite.config.ts`、`tools/` 均不进入 ZIP。开发方式见文档站 [React/Vite 开发指南](https://3v-tech.github.io/ybbubble-plugin-docs/guide/react-vite/)。
- `dist/`、`__pycache__/` 等产物已在 `.gitignore` 中忽略。

## 环境要求

- **Python 3**（构建、静态检查与音频生成脚本只用标准库，无需 `pip install`；本仓库在 Python 3.12 上验证）。
- 前 4 个样例**不需要** Node.js、npm 或其他编译/构建工具链，也不需要网络；`sample-react-sidebar` 需要 **Node.js ≥ 22.12 + npm**（仅构建期需要，运行期仍是纯静态 `ui/**`；`npm ci` 首次安装依赖需要网络）。
- **YBBubble 桌面客户端**：用于真实安装与运行；浏览器直接打开 `ui/index.html` 只能看到「未检测到宿主」的降级提示，不会显示假数据。

## 构建与静态检查

在对应样例目录执行（Windows / macOS / Linux 相同；若 `python` 不可用，可改用 `py -3` 或你的 Python 3 可执行文件）：

```powershell
cd sample-sidebar-api

# 1) 构建 ZIP → dist/sample-sidebar-api.zip（只含 manifest.json + ui/**）
python tools/build_zip.py

# 2) 静态检查：源码 + 构建出的 ZIP（不传 --zip 时只做源码检查）
python tools/check_static.py --zip dist/sample-sidebar-api.zip
```

各样例的常用命令：

| 样例目录 | 构建命令 | 产物 | 静态检查（含 ZIP） |
|---|---|---|---|
| `sample-sidebar-api` | `python tools/build_zip.py` | `dist/sample-sidebar-api.zip` | `python tools/check_static.py --zip dist/sample-sidebar-api.zip` |
| `sample-capabilities` | `python tools/build_zip.py` | `dist/sample-capabilities.zip` | `python tools/check_static.py --zip dist/sample-capabilities.zip` |
| `sample-data-panel` | `python tools/build_zip.py` | `dist/sample-data-panel.zip` | `python tools/check_static.py --zip dist/sample-data-panel.zip` |
| `sample-overlay-voice` | `python tools/build_zip.py` | `dist/sample-overlay-voice.zip` | `python tools/check_static.py --zip dist/sample-overlay-voice.zip` |
| `sample-react-sidebar` | `npm ci && npm run build && python tools/build_zip.py` | `dist/sample-react-sidebar.zip` | `python tools/check_static.py --zip dist/sample-react-sidebar.zip` |

- `build_zip.py` 输出 ZIP 路径、大小、SHA-256 与条目清单；同一内容重复构建得到相同字节。支持 `--out <路径>` 自定义输出、`--quiet` 只写文件不打印条目。
- `check_static.py` 通过时打印 `RESULT: PASS`；前 4 个样例检查 manifest、CSP、无内联脚本/远程资源、宿主桥使用面、ZIP 顶层允许清单以及与源文件逐字节一致等。`sample-react-sidebar` 的 `check_static.py` 检查源码、`dist/ui/**` 构建产物（CSP/相对资源引用/高危调用）与 ZIP（与 `dist/ui/**` 逐字节一致）；它必须先 `npm run build`，且同样不能替代真实客户端验证。
- 仅 `sample-capabilities` 需要重建音频时：

```powershell
cd sample-capabilities
python tools/gen_audio.py --check   # 只校验现有 WAV
python tools/gen_audio.py           # 重新生成 ui/assets/chime.wav、beep.wav（结果确定）
```

## 编写交互的注意事项

- **保存/提交类交互不要依赖表单提交**：插件页面（`window` / `overlay` 独立 WebView、`sidebar` 同层 sandbox iframe）的响应带冻结 CSP `form-action 'none'`，侧栏 iframe 的 `sandbox` 也不含 `allow-forms`，因此 `<form>` 提交、`<button type="submit">` 与 `submit` 事件监听都不可用（表现为点了「保存」没反应、状态一直「未保存」、KV 没有写入）。请用普通 `<button type="button">` + 点击监听，输入框/下拉框/复选框的值由 JS/React 受控状态读取；不要指望按 Enter 提交。五个样例的 `tools/check_static.py` 都会拦截对表单提交的依赖（并要求每个 `<button>` 显式 `type="button"`），写法可参考 `sample-sidebar-api` 的「保存设置」与 `sample-react-sidebar` 的「保存便签」。

## 开箱运行与 Releases 预构建包

- **插件默认开启**：客户端全局「设置 → 启用插件功能」开关默认开启（重启保持）；运维也可通过进程环境变量 `YBBUBBLE_PLUGINS_ENABLED` 显式强制覆盖。
- **GitHub Releases**：<https://github.com/3v-tech/ybbubble-plugin-sample/releases> 提供预构建的 5 个插件 ZIP 与 `sha256sums.txt` 校验清单，可直接下载后按下面「本地安装」导入（本地安装包来源显示「未认证」，需按提示确认风险；正式发布到官方市场的包才显示平台认证）。
- `minClientVersion` 在安装与更新时按 SemVer **强制比较**：客户端版本低于插件要求会被拒绝安装/更新，预览与错误提示会说明所需版本。

## 本地安装

1. 在样例目录执行 `python tools/build_zip.py`，得到 `dist/<sample>.zip`（`sample-react-sidebar` 请先执行 `npm ci && npm run build`）。
2. 打开 YBBubble 客户端 → **插件页 → 已安装 → 安装本地插件**。弹窗默认「本地 ZIP」，选择该 ZIP 并点击「下一步」（选择步骤顶部还可切换「远端 URL」，见第 6 步）。
3. 选择步骤警告标题为「本地插件为未认证来源」，正文为「无法确认来源与安全性，请仅安装你信任的来源。」。确认步骤标题为「确认安装未认证插件」，不再重复显示未认证警告（风险由选择步骤警告与勾选承担），会展示名称、版本、发布者、简介（只显示一行，完整内容可悬停查看）与实际声明的权限；本地安装的 ZIP **未经过平台签名**，来源为**未认证**；必须勾选强风险确认（风险由你自行承担）后才能继续安装。首次安装不显示覆盖提示；已安装同 ID 时会显示「已安装 vX；继续将覆盖为 vY，并保留现有数据。」。请只安装你信任的来源。
4. 安装后插件默认启用：`sidebar` 样例会出现在右侧栏（`sample-overlay-voice` 的侧栏为控制面板，点「打开 / 显示语音浮层」即可显示 HUD）；`window` 可由插件界面内的按钮或 rail 右键菜单打开；`overlay` 可由插件调用 `host.surface.open({ type: 'overlay', id: ... })` 打开，也可在客户端「插件 → 已安装 → 该插件 → **窗口与浮层**」面板打开/隐藏/销毁实例、切换鼠标穿透 ↔ 可交互、置顶与重置位置。侧栏切到聊天或折叠右栏只隐藏 iframe 不销毁；登出/切号会清理浮层与热键，重启后则在登录完成后恢复此前可见的浮层。详见 [`sample-overlay-voice`](sample-overlay-voice/) 的说明。
5. 修改代码后重新构建，再次「安装本地插件」覆盖即可。相同插件 ID 覆盖安装会保留 KV 与专属目录数据；权限或驻留区声明变化后，以新的 `manifest.json` 为准重新确认。
6. 也支持其他安装入口：弹窗顶部可切到「远端 URL」填写 `https://` 下载地址（本机联调可用回环 `http://`）；在本机也可用 `GET http://127.0.0.1:60731/plugins/install?url=<URL 编码后的地址>` 唤起客户端确认。远端下载的包与本地 ZIP 同等对待（未签名、来源徽标「未认证」、必须勾选风险确认、不进入官方市场）；本地链接只发起请求，用户点「继续安装」前不会下载或安装。详见文档站[从远端 URL 导入](https://3v-tech.github.io/ybbubble-plugin-docs/guide/local-development/#remote-url)与[用本地链接唤起安装确认](https://3v-tech.github.io/ybbubble-plugin-docs/guide/local-development/#install-link)。

## 发布政策（作者视角）

- **除本地安装外没有自助发布入口。** 当前外部作者可用的分发方式是本地安装：把 ZIP 交给用户在客户端安装，或提供 HTTPS 下载地址让用户在弹窗切到「远端 URL」导入。本地包未签名、来源徽标显示「未认证」，用户需自行确认风险；不会出现在官方市场。
- **官方市场只由 YBBubble 官方团队上传与管理。** 外部作者不能自助上架，也没有个人上传或认证申请入口；如需上架，请联系 YBBubble 官方团队并提交 ZIP 与发布材料。
- 不要通过伪造官方署名、发布者或认证信息来暗示官方身份；复制样例改造时请替换 `official.*` 插件 ID、名称、`author` 等身份字段。
- 完整政策、版本规则与交付物见文档站[发布与上下架](https://3v-tech.github.io/ybbubble-plugin-docs/guide/publishing/)。

## 安全与隐私

- 五个样例都**不接触登录凭据或 token**，都声明 `origins: []`、不直连网络（CSP `connect-src 'none'`），也不使用 `localStorage` / `sessionStorage` / `IndexedDB`（侧栏 iframe 为 `sandbox="allow-scripts"` 的 opaque origin 沙箱，Web Storage 与 IndexedDB 不可用，存储一律走宿主 `host.kv`）。`sample-react-sidebar` 只通过 `host.getContext` 展示上下文、通过 `host.kv` 保存便签与偏好；React/Vite 仅在构建期使用。
- 平台数据只经 `host.platform.request` 读取，是否放行由宿主按 `manifest` 的 `platformScopes` 与当前账号的真实权限决定；样例不绕过 403/429，也不伪造数据。
- 偏好与收藏只保存在 `host.kv`；文件选择只在内存中做前缀预览，不落盘、不上传；音频只播放包内或插件专属目录中的本地文件；外链只通过 `host.openExternal` 打开 `https://` 地址。
- 安装入口支持本地 ZIP、远端 URL 与本机回环链接：远端下载的包同样按未签名本地包处理；本地链接只发起请求，必须由用户在客户端弹窗确认，**不会静默安装**；请勿在链接中放入敏感 token。
- 样例是本地安装、未经平台审核的参考实现；安装任何本地插件前请确认来源可信。演示数据与文案仅用于演示，不要直接当作生产数据。
- 样例的 `manifest.json` 保留源样例的 `license`、`author`、`publisher` 等声明；本仓库未额外添加 `LICENSE` 文件。复制改造时请替换为你自己的插件身份与署名。

## 文档站

- [快速开始：5 分钟写出第一个插件](https://3v-tech.github.io/ybbubble-plugin-docs/guide/getting-started/)
- [官方样例导览](https://3v-tech.github.io/ybbubble-plugin-docs/guide/samples/)
- [React/Vite 开发指南](https://3v-tech.github.io/ybbubble-plugin-docs/guide/react-vite/)
- [manifest.json 参考](https://3v-tech.github.io/ybbubble-plugin-docs/guide/manifest/)
- [Host Bridge API（`window.ybbubbleHost`）](https://3v-tech.github.io/ybbubble-plugin-docs/reference/host-bridge/)
- [界面与驻留区（sidebar / window / overlay）](https://3v-tech.github.io/ybbubble-plugin-docs/guide/surfaces-and-ui/)
- [平台只读 API](https://3v-tech.github.io/ybbubble-plugin-docs/reference/platform-api/)
- [构建、校验与测试](https://3v-tech.github.io/ybbubble-plugin-docs/guide/testing/) 与 [本地开发与安装](https://3v-tech.github.io/ybbubble-plugin-docs/guide/local-development/)
- [发布与上下架](https://3v-tech.github.io/ybbubble-plugin-docs/guide/publishing/)
- [权限、安全与沙箱](https://3v-tech.github.io/ybbubble-plugin-docs/guide/permissions-and-security/)
