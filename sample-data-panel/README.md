# sample-data-panel · 角色数据面板

同一份页面同时适配右侧栏（`sidebar`）与独立窗口（`window`，可多开）的角色数据面板：展示账号、权限快照、角色报告、ESI 公开档案，支持批量名称补全、ID→名称速查、手动报告汇总与收藏/偏好。平台数据全部经 `host.platform.request` 只读获取，不直连网络，不写平台数据。

| 项目 | 值 |
|---|---|
| 插件 ID / 版本 | `official.sample-data-panel` / `1.0.0` |
| 驻留区 | `sidebar`（id `main`，标题「角色数据」）+ `window`（id `main`，标题「角色数据面板」，`multiOpen: true`） |
| 适合学习 | 多驻留区复用同一页面、`surface.open`、多接口数据编排、KV 同步与未保存保护、只读权限边界 |

## 演示点

- 用 `host.getContext()` 识别当前是 `sidebar` 还是 `window`（及实例号），同一页面自适应窄版/宽版布局；通过「在独立窗口打开 / 再开一个窗口 / 在侧栏打开」调用 `host.surface.open`。
- 编排 3 个只读 scope 下的 7 个平台目标：`/me`、`/me/permissions`、`/characters/reports/me`、`/characters/reports`（仅手动）、`/characters/enrich`（语义只读的批量补全）、`/esi/characters/{id}`、`/esi/universe/names`。
- 对每个响应做形状校验与降级处理；区分未登录（401）、无权限（403）、限流（429）、超时/网络错误与 scope 未授权。
- 用 KV 保存偏好、收藏与刷新时间；`kv.onChange` 在侧栏与多个窗口之间同步；表单有未保存修改时不被其他驻留区的写入覆盖。
- 可选调用 `host.notify.send`（保存后提醒与测试通知），并把 `skipped` 当作正常结果。

## manifest 要点

| 字段 | 值 / 说明 |
|---|---|
| `id` / `name` / `version` | `official.sample-data-panel` / 角色数据面板 / `1.0.0` |
| `surfaces` | `sidebar: [{ id: "main", title: "角色数据" }]`；`window: [{ id: "main", title: "角色数据面板", multiOpen: true }]` |
| `platformScopes` | `platform.me.read`、`platform.characters.read`、`platform.esi.read`（全部实际使用） |
| `capabilities` | `notify.send`（可选提醒与测试通知） |
| `origins` / `hotkeys` / `events` | 均为 `[]` |
| `notifications` | `enabled: true`；保存设置后的可选提醒与手动测试通知，受用户通知总开关、勿扰模式、单插件通知开关约束 |
| `settings.schema` | `theme`、`compact`、`hideEmpty`、`refreshSeconds`（`0` 关闭；非 0 为 15–3600 秒，默认 60）、`notifyOnSave`、`favoriteCharacterIds`（最多 100）；实际 KV：`prefs.v1`、`favorites.v1`、`meta.lastRefreshAt` |

## 目录结构

```text
sample-data-panel/
├─ manifest.json
├─ ui/
│  ├─ index.html      # 入口；含 CSP meta，defer 加载 ./core.js、./app.js
│  ├─ core.js         # 纯逻辑：平台调用编排、响应归一化、偏好/收藏清洗、surface.open 封装
│  ├─ app.js          # DOM/交互：多驻留区布局、刷新、收藏、设置、名称工具、通知
│  ├─ styles.css      # 自包含样式与主题（侧栏窄版 / 窗口宽版响应式）
│  └─ icon.svg        # 纯静态 SVG 图标
├─ tools/
│  ├─ build_zip.py    # 只打包 manifest.json + ui/** → dist/sample-data-panel.zip
│  └─ check_static.py # 静态检查 + （--zip）ZIP 结构检查
└─ README.md
```

## 构建与静态检查

在样例目录执行：

```powershell
python tools/build_zip.py
# 产物：dist/sample-data-panel.zip（仅 manifest.json + ui/**）

python tools/check_static.py
# 仅源码静态检查

python tools/check_static.py --zip dist/sample-data-panel.zip
# 源码 + ZIP：顶层只允许 manifest.json + ui/**，并与源文件逐字节一致
```

检查通过时输出 `RESULT: PASS`。该脚本还会核对 7 个平台调用与请求参数：`POST /characters/enrich` 的 body 只含 `character_ids`，query 只用 `limit` / `ids`，不携带 headers/Authorization。

## 本地安装与打开

1. 执行 `python tools/build_zip.py`，得到 `dist/sample-data-panel.zip`。
2. YBBubble 客户端 → **插件页 → 已安装 → 安装本地插件**。弹窗默认「本地 ZIP」，选择该 ZIP，点击「下一步」。
3. 选择步骤警告标题为「本地插件为未认证来源」，正文为「无法确认来源与安全性，请仅安装你信任的来源。」。确认步骤标题为「确认安装未认证插件」，不再重复显示未认证警告（风险由选择步骤警告与勾选承担），会展示插件信息与实际权限（简介只显示一行，完整内容可悬停查看）；本地 ZIP 未经过平台签名，来源显示「未认证」，需要勾选强风险确认（风险自行承担）后才能安装。首次安装不显示覆盖提示；已安装同 ID 时会显示「已安装 vX；继续将覆盖为 vY，并保留现有数据。」。请只安装你信任的来源。
4. 启用后右侧栏出现「角色数据」。在侧栏点击「在独立窗口打开」可打开独立窗口；在独立窗口中可「再开一个窗口」多开，或点击「在侧栏打开」回到侧栏。多个驻留区共享同一插件数据。
5. 修改代码后重新构建，再次「安装本地插件」覆盖即可；相同插件 ID 覆盖安装会保留 KV 与收藏。
6. 也可在弹窗顶部切到「远端 URL」或使用本地链接唤起客户端确认（见仓库根 README「本地安装」）；两者仍需未认证强风险确认，不会静默安装。

## 功能与交互

- **顶栏**：当前驻留区徽标、「刷新」、「在独立窗口打开 / 再开一个窗口 / 在侧栏打开」；显示自动刷新状态与上次成功刷新时间。
- **当前账号与只读范围**：`/me` 展示账号身份与用户标签；`/me/permissions` 折叠区展示权限快照与角色；只读范围卡片列出 3 个 scope 的授权状态。
- **角色报告**：`/characters/reports/me` 展示最新扫描摘要与角色列表；可切换「仅看收藏」；展开「历史扫描记录」查看近期记录。点击角色查看下方 ESI 档案。
- **报告汇总**：「查询报告汇总（橙/黄权限）」手动调用 `GET /characters/reports`，仅橙/黄权限可读；其他账号 403 原样提示，不自动调用、不翻页、不绕过、不伪造。
- **ESI 档案**：点选角色后调用 `/esi/characters/{id}` 展示公开档案；「隐藏空字段」开关控制空值显示为 `—` 或隐藏。
- **批量名称补全**：`POST /characters/enrich`，body 仅 `{ character_ids: [...] }`（1–100 个正整数角色 ID）；失败时名称回退为 ID 并提示重试。
- **ID → 名称速查**：输入 1–100 个 EVE ID（逗号或空格分隔），经 `GET /esi/universe/names` 查询；非法输入在页面预校验，不发请求。
- **收藏**：角色列表点星标即时写入 `favorites.v1`（最多 100 个、去重）；「清空收藏」可移除全部；`kv.onChange` 同步其他驻留区，失败时回滚。
- **面板设置**：主题、紧凑模式、隐藏空字段、自动刷新间隔、保存后通知；「保存设置」「重新读取」；未保存修改不会被其他驻留区的 KV 更新覆盖。
- **通知**：发送测试通知；`notify.send` 被跳过时展示原因，属正常结果。

## 使用的 Host Bridge API

| 用途 | 调用 |
|---|---|
| 平台只读代理 | `host.platform.request`（7 个目标见下表） |
| 偏好、收藏、刷新时间 | `host.kv.get` / `host.kv.set` / `host.kv.onChange`（`prefs.v1`、`favorites.v1`、`meta.lastRefreshAt`） |
| 驻留区 | `host.surface.open({ type: "window" \| "sidebar", id: "main" })` |
| 可选通知 | `host.notify.send({ title, body })` |
| 日志与上下文 | `host.log`、`host.getContext` |

平台目标（相对平台 API 前缀）：

| 端点 | 触发方式 | scope | 说明 |
|---|---|---|---|
| `GET /me` | 刷新 | `platform.me.read` | 当前账号 |
| `GET /me/permissions` | 刷新 | `platform.me.read` | 权限快照 |
| `GET /characters/reports/me` | 刷新 | `platform.characters.read` | 本人角色报告 |
| `GET /characters/reports` | 手动按钮 | `platform.characters.read` | 报告汇总；仅橙/黄权限可读 |
| `POST /characters/enrich` | 补全按钮 | `platform.characters.read` | 语义只读的批量名称补全，最多 100 个 ID |
| `GET /esi/characters/{id}` | 点选角色 | `platform.esi.read` | 角色公开档案 |
| `GET /esi/universe/names` | 速查按钮 | `platform.esi.read` | 1–100 个 ID 的名称解析 |

不发送 `Authorization` 或其他自定义 headers；不直连网络；不调用 fs / hotkey / audio / dialog / openExternal / events 能力。

## 已知限制与设计注意

- 平台数据只读；`POST /characters/enrich` 只做名称补全，不写业务数据。scope 是否放行最终由当前账号真实权限决定。
- 报告汇总是可选的手动功能：403 可能来自账号权限不足，不是插件错误；样例不重试循环、不伪装空列表。
- 每个 `platform.request` 都算一次只读调用（60 次/分钟/插件）；自动刷新非零最小 15 秒，默认 60 秒，请按预算调整。
- 多驻留区复用同一页面时，不要假设自己在 `sidebar` 或 `window`；用 `getContext().surface` / `instanceId` 决定布局与行为；`surface.open` 的类型与 id 必须已在 manifest 声明。
- KV 只保存偏好、收藏与最近刷新时间，不保存 token、凭据或平台数据；收藏失败时会回滚，避免界面与 KV 不一致。
- 样例 ID、`author`/`publisher` 与「YBBubble 官方」署名仅用于官方样例；复制改造时请替换身份字段并删除不需要的端点/scope。
- `check_static.py` 只做静态与包结构检查，不能替代真实客户端中的登录、权限、限流与多窗口验证。

## 相关文档

- [官方样例导览](https://3v-tech.github.io/ybbubble-plugin-docs/guide/samples/)
- [Host Bridge API](https://3v-tech.github.io/ybbubble-plugin-docs/reference/host-bridge/)
- [平台只读 API](https://3v-tech.github.io/ybbubble-plugin-docs/reference/platform-api/)
- [界面与驻留区](https://3v-tech.github.io/ybbubble-plugin-docs/guide/surfaces-and-ui/)
- [manifest.json 参考](https://3v-tech.github.io/ybbubble-plugin-docs/guide/manifest/)
- [权限、安全与沙箱](https://3v-tech.github.io/ybbubble-plugin-docs/guide/permissions-and-security/)
- [发布与上下架](https://3v-tech.github.io/ybbubble-plugin-docs/guide/publishing/)
