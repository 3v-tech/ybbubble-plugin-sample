# sample-react-sidebar · React 侧栏便签

用 **React 19 + Vite 7 + TypeScript** 构建的右侧栏样例插件：展示当前驻留区上下文，把便签文本与「紧凑模式」偏好保存到 `host.kv`，重新打开后自动回填。它演示了框架类插件如何把运行时打进 `ui/**`，并满足 YBBubble 的静态包规则与冻结 CSP。

| 项目 | 值 |
|---|---|
| 插件 ID / 版本 | `official.sample-react-sidebar` / `1.0.0` |
| 驻留区 | 仅 `sidebar`（id `main`，标题「侧栏便签」） |
| 适合学习 | React/Vite 工程结构、`base: './'` 相对资源、`host.getContext` / `host.kv`、无宿主降级、不依赖表单提交的保存按钮、CSP 友好的打包 |
| 运行依赖 | 客户端内无 Node / npm / 构建服务器；只运行构建后的静态 `ui/**` |

> 对应文档站指南：[React/Vite 开发指南](https://3v-tech.github.io/ybbubble-plugin-docs/guide/react-vite/)；全部样例见[官方样例导览](https://3v-tech.github.io/ybbubble-plugin-docs/guide/samples/)。

## 演示点

- **React + TypeScript**：函数组件 + Hooks（`useState` / `useEffect` / `useMemo` / `useCallback`）实现受控输入、异步加载、保存中/保存成功/失败/未保存状态、空态与加载失败重试。
- **仅使用最小宿主能力**：`host.getContext()` 读取当前驻留区与实例；`host.kv.get` / `host.kv.set` 读取与保存 `note.state.v1`（`{ note, compact }`）。不调用平台数据、不声明任何 `capabilities` / `platformScopes` / `origins` / `events` / `hotkeys`。
- **不依赖表单提交**：保存按钮是 `<button type="button">` + `onClick`，通过 `host.kv.set` 写入；不使用 `<form>`、`type="submit"`、`onSubmit`。侧栏 iframe 的 `sandbox` 没有 `allow-forms`，冻结 CSP 也有 `form-action 'none'`。
- **诚实降级**：普通浏览器静态预览没有 `window.ybbubbleHost`，页面会显示「未检测到插件宿主」并禁用保存，不伪造数据；宿主提供 `kv` 但读取失败时可点「重试读取」。
- **CSP 友好构建**：`base: './'`、`build.outDir: 'dist/ui'`、关闭 sourcemap、关闭 modulepreload polyfill；生产构建只产出外链 `./assets/*.js` / `./assets/*.css`，无内联脚本、无远程资源、无 `fetch` / `eval` / `new Function`。
- **侧栏宽度自适应**：使用流式宽度；约 320px 可用、更宽自然伸展；深/浅色跟随 `prefers-color-scheme`；紧凑模式缩小间距与字号。

## manifest 要点

| 字段 | 值 / 说明 |
|---|---|
| `id` / `name` / `version` | `official.sample-react-sidebar` / React 样例 · 侧栏便签 / `1.0.0` |
| `surfaces` | 仅 `sidebar: [{ id: "main", title: "侧栏便签" }]`；无 `window` / `overlay` |
| `platformScopes` / `capabilities` / `origins` / `hotkeys` / `events` | 均为 `[]`（只使用默认可用的 `getContext` 与 `kv`；CSP `connect-src 'none'`） |
| `settings.schema` | 仅声明语义：`note`（string，≤ 500 字）与 `compact`（boolean）；实际 KV 键：`note.state.v1` |

## 目录结构

```text
sample-react-sidebar/
├─ manifest.json            # 最终 ZIP 根（不进构建）
├─ index.html               # Vite 入口（含与冻结 CSP 一致的 meta；构建为 ui/index.html）
├─ package.json             # typecheck / build 脚本与固定版本依赖
├─ package-lock.json        # 锁定依赖（CI 用 npm ci）
├─ tsconfig.json
├─ vite.config.ts           # base './'、outDir 'dist/ui'、无 sourcemap
├─ public/
│  └─ icon.svg              # 构建时复制到 ui/icon.svg（manifest.icon）
├─ src/
│  ├─ main.tsx              # React 挂载入口
│  ├─ App.tsx               # 页面：受控输入、保存、紧凑模式、状态与降级
│  ├─ host.ts               # Host Bridge 最小 TypeScript 类型 + getHost()
│  ├─ state.ts              # 数据归一化 / 脏检查 / 错误文案（纯函数）
│  └─ styles.css            # 自包含深/浅色样式（流式宽度）
├─ tools/
│  ├─ build_zip.py          # 只打包 manifest.json + dist/ui/** → dist/sample-react-sidebar.zip
│  └─ check_static.py       # 源码 + 构建产物 + zip 检查（纯标准库）
├─ dist/                    # 构建产物（.gitignore 忽略，不进仓库）
│  ├─ ui/                   # Vite 输出：index.html + assets/** + icon.svg
│  └─ sample-react-sidebar.zip
└─ README.md
```

进入插件 ZIP 的永远只有 `manifest.json` 与 `ui/**`（本样例由 `dist/ui/**` 映射为 `ui/**`）；`src/`、`node_modules/`、`package.json`、`vite.config.ts`、`tools/`、`README.md` 都不进入 ZIP。

## 环境要求

- **Node.js ≥ 22.12**（样例 `package.json` 的 `engines` 约束与 CI 版本；Vite 7 本身还支持 Node 20.19+）与 npm。
- **Python 3**（`tools/build_zip.py` / `tools/check_static.py` 只用标准库，无需 `pip install`）。
- **YBBubble 桌面客户端**：用于真实安装与运行；普通浏览器只能验证无宿主降级与静态样式，不能验证真实 `host.kv`。
- 首次构建需要联网安装 npm 依赖（本样例已验证版本：React `19.3.1`、Vite `7.3.8`、`@vitejs/plugin-react` `5.2.0`、TypeScript `5.9.3`）。

## 构建与静态检查

在样例目录（`sample-react-sidebar/`）执行：

```powershell
# 0) 安装锁定依赖（首次/依赖变化时）
npm ci

# 1) 类型检查（不含构建）
npm run typecheck

# 2) 构建静态产物 → dist/ui/**（含 tsc --noEmit）
npm run build

# 3) 打包 ZIP → dist/sample-react-sidebar.zip（只含 manifest.json + ui/**；打印 SHA-256）
python tools/build_zip.py

# 4) 静态检查：源码 + 构建产物 + ZIP（通过时输出 RESULT: PASS）
python tools/check_static.py --zip dist/sample-react-sidebar.zip
```

- `build_zip.py` 支持 `--out <路径>` 自定义输出、`--quiet` 只写文件不打印条目；固定时间戳/权限位，同一 `dist/ui` 产物重复打包得到相同字节。
- `check_static.py` 检查：manifest 字段与严格 JSON；Vite 配置（`base: './'`、`outDir`、无 sourcemap/无隐藏 manifest）；源码禁止项（内联脚本/事件、远程资源、表单提交、危险 DOM API、浏览器存储、弹窗、直连网络等）；构建产物 HTML 的 CSP meta 与相对资源引用、JS/CSS 高危调用；zip 顶层只允许 `manifest.json` + `ui/**` 且与 `dist/ui/**` 逐字节一致。
- 它**不能替代真实客户端验收**；真实宿主注入、KV 读写、账号命名空间、侧栏生命周期仍需在客户端确认。

当前样例在 React `19.3.1` + Vite `7.3.8` + TypeScript `5.9.3` 下已实际验证：`npm ci`、`npm run typecheck`、`npm run build`、`build_zip.py` 与 `check_static.py --zip` 全部通过；构建产物 4 个文件（`index.html` + `assets/*.js` + `assets/*.css` + `icon.svg`），ZIP 5 个条目、约 76 KB，符合官方插件包校验规则。

## 本地安装与打开

1. 完成上面的构建，得到 `dist/sample-react-sidebar.zip`。
2. 打开 YBBubble 客户端 → **插件页 → 已安装 → 安装本地插件**（或点击空态里的同名按钮）。弹窗默认「本地 ZIP」，选择该 ZIP，点击「下一步」。
3. 选择步骤警告标题为「本地插件为未认证来源」，正文为「无法确认来源与安全性，请仅安装你信任的来源。」。确认步骤标题为「确认安装未认证插件」，会展示名称、版本、发布者、简介（单行省略，悬停可看全文）与实际权限（本样例无额外权限声明）；本地 ZIP 未经过平台签名，来源显示「未认证」，需要勾选强风险确认后才能继续。首次安装不显示覆盖提示；已安装同 ID 时会提示「已安装 vX；继续将覆盖为 vY，并保留现有数据。」。请只安装你信任的来源。
4. 启用插件后，右侧栏会出现「侧栏便签」。输入内容 → 点「保存便签」→ 状态显示「已保存」；切换到其他页面再切回侧栏，内容会从 `host.kv` 回填；勾选「紧凑模式」并保存可验证偏好持久化。
5. 修改源码后：`npm run build` → `python tools/build_zip.py` → 再次「安装本地插件」覆盖即可（同一插件 ID 覆盖安装保留 KV 数据）。
6. 也可在安装弹窗顶部切到「远端 URL」或使用本地回环链接唤起确认（见仓库根 README「本地安装」）；两者仍需未认证强风险确认，不会静默安装。

### 浏览器静态预览（无宿主）

```powershell
python -m http.server 8765 --directory dist/ui
# 打开 http://127.0.0.1:8765/
```

普通浏览器没有 `window.ybbubbleHost`：页面会显示「未检测到插件宿主：请在 YBBubble 客户端中打开此页面。」，保存按钮禁用；可以借此检查布局、深/浅色与紧凑样式，但无法验证真实 KV/宿主能力。

## React / Vite 开发要点

- **始终保留 `base: './'`**：侧栏把插件页面挂在 `http://ybplugin.localhost/__iframe/<token>/ui/index.html` 下。新版宿主在 serve HTML/CSS 时已支持把常见根相对 `/assets/...` 重写为相对路径，但显式 `base: './'` 生成的相对脚本/样式与资源引用（`new URL(..., import.meta.url)`）不依赖重写规则，在侧栏、独立窗口、置顶浮层中都最稳。本样例 `vite.config.ts` 已显式配置 `base: './'`。
- **只在构建阶段用框架**：插件运行在沙箱 WebView / iframe 中，没有 Node、SSR、构建服务器或 HMR。`vite dev` 的 WebSocket/本地地址会被冻结 CSP 的 `connect-src` 拦截；请用 `npm run build` 产物 + 重新打包安装迭代（或浏览器静态预览调样式）。
- **不要内联脚本 / 远程资源 / 直连网络**：冻结 CSP 为 `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'`。Vite 生产构建默认只生成外链 `./assets/*.js` / `*.css`，本样例的配置与静态检查会拦截违规写法；不要引入依赖 Worker 的库、远程字体/CDN、`eval` / `new Function`。
- **保存交互**：不要用 `<form>` / `type="submit"` / `onSubmit`；用普通 `<button type="button">` + `onClick` 调用 `host.kv.set`，并更新成功/失败/未保存状态。侧栏 `sandbox` 没有 `allow-forms` 也没有 `allow-modals`，`alert()` / `confirm()` / `prompt()` 在侧栏不可用，请用页面内状态或按钮表达。
- **数据持久化**：用 `host.kv`（按「插件 + 当前账号」隔离）。侧栏 iframe 运行在 `sandbox="allow-scripts"` 的 **opaque origin** 下，`localStorage` / `sessionStorage` / `IndexedDB` 在浏览器沙箱中被禁用（访问会抛 `SecurityError`），插件之间也无法互读 DOM。切到聊天或折叠右栏时宿主只隐藏侧栏 iframe、不销毁；显式关闭侧栏标签、切换到另一插件且无其它存活 surface 时才释放。登出/切换账号会清理插件会话与旧桥上下文（旧页面桥调用返回 `SESSION_CHANGED`）。重要状态仍保存到 KV 后启动时读回。
- **无宿主降级**：先判断 `window.ybbubbleHost` 是否存在，缺失时禁用依赖宿主的功能并显示说明；普通浏览器预览不能验证真实能力。
- **打包边界**：只把 `manifest.json` + `dist/ui/**` 打成 ZIP，映射为 `ui/**`；不要把 `src/`、`node_modules/`、`package.json`、`vite.config.ts`、`tools/`、`README.md` 带进 ZIP；不要开启 `build.manifest`（会生成隐藏的 `.vite/manifest.json`）；图标放 `public/icon.svg`（≤256 KiB，格式仅 `.svg` / `.png` / `.webp` / `.ico`）。
- **版本升级**：升级 React / Vite 后先跑 `npm run build` + `python tools/check_static.py --zip ...`，再在真实客户端安装验证；本样例锁定已验证版本（见 `package.json` / `package-lock.json`）。

## 使用的 Host Bridge API

| 用途 | 调用 | 说明 |
|---|---|---|
| 读取上下文 | `host.getContext()` | 返回 `{ pluginId, version, surface, instanceId }` 及可选 `surfaceId`（当前 surface 声明 id）；用于展示驻留区与实例 |
| 读取便签状态 | `host.kv.get("note.state.v1")` | 缺失或 `null` 时回退默认值 `{ note: "", compact: false }`；异常数据做防御式归一化 |
| 保存便签状态 | `host.kv.set("note.state.v1", { note, compact })` | 受控输入 + 显式「保存便签」按钮；不写 token/平台数据 |

`src/host.ts` 只声明本样例用到的两个方法；完整接口（`kv.delete/list/clear/onChange`、`log`、`notify`、`surface` 等）见文档站 [Host Bridge API](https://3v-tech.github.io/ybbubble-plugin-docs/reference/host-bridge/)。平台当前不提供 npm 类型包，按公开文档自行声明最小类型即可。

## 改造建议

- 复制整个目录作为你的 React 插件起点；修改 `manifest.json` 的 `id`、`name`、`version`、`description`、`author`、`icon`，不要沿用 `official.*` ID 或官方署名。
- 只声明实际用到的 `surfaces` / `capabilities` / `platformScopes` / `origins` / `events` / `hotkeys`；需要平台数据时走 `host.platform.request`，并按文档声明对应只读 scope。
- 保留 `host.ts` 的「先探测再调用」与 `state.ts` 的防御式归一化；把业务数据与 token 隔离，只把偏好/轻量状态放进 `host.kv`。
- 增加代码分割（`React.lazy` / 动态 `import()`）在本样例的 Vite 配置下可用（`modulePreload` 关闭的是旧浏览器 polyfill，不是动态导入本身）；不要引入 Worker / 远程脚本 / 内联脚本。
- 发布前按文档站[构建、校验与测试](https://3v-tech.github.io/ybbubble-plugin-docs/guide/testing/)与[本地开发与安装](https://3v-tech.github.io/ybbubble-plugin-docs/guide/local-development/)在真实客户端验收。

## 延伸阅读

- [React/Vite 开发指南](https://3v-tech.github.io/ybbubble-plugin-docs/guide/react-vite/)
- [官方样例导览](https://3v-tech.github.io/ybbubble-plugin-docs/guide/samples/)
- [插件包结构](https://3v-tech.github.io/ybbubble-plugin-docs/guide/package-format/) 与 [manifest.json 参考](https://3v-tech.github.io/ybbubble-plugin-docs/guide/manifest/)
- [权限、安全与沙箱](https://3v-tech.github.io/ybbubble-plugin-docs/guide/permissions-and-security/)（冻结 CSP、存储边界、隐私）
- [Host Bridge API](https://3v-tech.github.io/ybbubble-plugin-docs/reference/host-bridge/)
