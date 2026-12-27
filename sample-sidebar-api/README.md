# sample-sidebar-api · 账号与角色

仅右侧栏（`sidebar`）的样例插件：展示当前登录账号、只读权限快照、角色清单与角色报告，点选角色查看 ESI 公开档案，手动查询报告汇总，并用 KV 记住显示偏好。所有平台数据都经 `host.platform.request` 只读获取，不接触 token、不直连网络。

| 项目 | 值 |
|---|---|
| 插件 ID / 版本 | `official.sample-sidebar-api` / `1.0.0` |
| 驻留区 | 仅 `sidebar`（id `main`，标题「账号与角色」） |
| 适合学习 | 平台只读调用、401/403/429 处理、KV 偏好、主题/紧凑、自动刷新预算、可选通知 |

## 演示点

- 用 3 个只读 scope 读取 `/me`、`/me/permissions`、`/characters/reports/me`、`/esi/characters/{id}`，并在手动操作时读取 `/characters/reports`（报告汇总，仅橙/黄权限可读）。
- 401 登录失效时暂停自动刷新；403 如实展示权限不足；429 展示倒计时并顺延自动刷新；响应形状异常时不把坏数据当正常数据渲染。
- 用 `host.kv` 保存显示偏好，订阅 `kv.onChange` 同步同插件的其他驻留区；不把平台数据或 token 写入 KV。
- 可选调用 `host.notify.send`（保存后提醒与测试通知），并把 `skipped` 当作正常结果展示。

## manifest 要点

| 字段 | 值 / 说明 |
|---|---|
| `id` / `name` / `version` | `official.sample-sidebar-api` / 侧栏样例 · 账号与角色 / `1.0.0` |
| `surfaces` | `sidebar: [{ id: "main", title: "账号与角色" }]`；无 window / overlay |
| `platformScopes` | `platform.me.read`、`platform.characters.read`、`platform.esi.read`（全部实际使用） |
| `capabilities` | `notify.send`（仅用于可选提醒与测试通知） |
| `origins` / `hotkeys` / `events` | 均为 `[]` |
| `notifications` | `enabled: true`；保存设置后的可选提醒与手动测试通知，受用户通知总开关、勿扰模式、单插件通知开关约束 |
| `settings.schema` | `theme`（`auto` / `light` / `dark`）、`compact`、`refreshSeconds`（`0` 关闭；非 0 为 15–3600 秒，默认 60）、`notifyOnSave`；实际 KV 键：`prefs.v1`、`meta.lastRefreshAt` |

## 目录结构

```text
sample-sidebar-api/
├─ manifest.json
├─ ui/
│  ├─ index.html      # 入口；含 CSP meta，defer 加载 ./core.js、./app.js
│  ├─ core.js         # 纯逻辑：platform.request 编排、响应归一化、错误分类、KV 偏好
│  ├─ app.js          # DOM/交互：渲染、自动刷新、表单、通知
│  ├─ styles.css      # 自包含样式与主题
│  └─ icon.svg        # 纯静态 SVG 图标
├─ tools/
│  ├─ build_zip.py    # 只打包 manifest.json + ui/** → dist/sample-sidebar-api.zip
│  └─ check_static.py # 静态检查 + （--zip）ZIP 结构检查
└─ README.md
```

## 构建与静态检查

在样例目录执行：

```powershell
python tools/build_zip.py
# 产物：dist/sample-sidebar-api.zip（仅 manifest.json + ui/**）

python tools/check_static.py
# 仅源码静态检查

python tools/check_static.py --zip dist/sample-sidebar-api.zip
# 源码 + ZIP：顶层只允许 manifest.json + ui/**，并与源文件逐字节一致
```

检查通过时输出 `RESULT: PASS`。`build_zip.py` 只依赖 Python 3 标准库；可用 `--out <路径>` 自定义输出、`--quiet` 减少输出。

## 本地安装与打开

1. 执行 `python tools/build_zip.py`，得到 `dist/sample-sidebar-api.zip`。
2. YBBubble 客户端 → **插件页 → 已安装 → 安装本地插件**。弹窗默认「本地 ZIP」，选择该 ZIP，点击「下一步」。
3. 选择步骤警告标题为「本地插件为未认证来源」，正文为「无法确认来源与安全性，请仅安装你信任的来源。」。确认步骤标题为「确认安装未认证插件」，不再重复显示未认证警告（风险由选择步骤警告与勾选承担），会展示插件信息与实际权限（简介只显示一行，完整内容可悬停查看）；本地 ZIP 未经过平台签名，来源显示「未认证」，需要勾选强风险确认（风险自行承担）后才能安装。首次安装不显示覆盖提示；已安装同 ID 时会显示「已安装 vX；继续将覆盖为 vY，并保留现有数据。」。请只安装你信任的来源。
4. 启用插件后，右侧栏会出现「账号与角色」。若未出现，请确认插件已启用，并检查当前侧栏位置。
5. 修改代码后重新构建，再次「安装本地插件」覆盖即可；相同插件 ID 覆盖安装会保留 KV 数据。
6. 也可在弹窗顶部切到「远端 URL」或使用本地链接唤起客户端确认（见仓库根 README「本地安装」）；两者仍需未认证强风险确认，不会静默安装。

## 功能与交互

- **当前账号**：读取 `/me` 展示账号与角色身份；折叠区「权限快照（/me/permissions）」展示角色与 scope；登录失效给出提示并提供重试，自动刷新暂停。
- **角色清单**：读取 `/characters/reports/me`，展示角色报告与历史摘要；点选角色会调用 `/esi/characters/{id}` 在列表下方展示 ESI 公开档案（每次点选消耗一次只读调用额度）。
- **报告汇总**：点击「查询报告汇总（橙/黄权限）」手动调用 `GET /characters/reports?limit=10`。该接口仅橙/黄权限账号可读；其他账号收到 403 时原样展示，不自动调用、不翻页、不绕过、不伪造。
- **侧栏设置**：主题（跟随系统 / 浅色 / 深色）、紧凑模式（也可用顶栏的紧凑切换按钮）、自动刷新（关闭 / 每 15 秒 / 30 秒 / 60 秒默认 / 2 分钟 / 5 分钟）、保存后发送通知。支持「保存设置」「重新读取」；KV 变更会同步到其他驻留区，并在表单有未保存修改时避免覆盖草稿。注意插件页面 CSP 为 `form-action 'none'`（侧栏 iframe 亦无 `allow-forms`），保存按钮使用普通 `<button type="button">` 点击监听，**不要依赖 `<form>` 提交**。
- **通知**：可发送测试通知（标题 ≤100、正文 ≤500 字符）；若被通知偏好跳过，会展示跳过原因而不是报错。
- **状态与限流**：底部状态行显示上次成功刷新时间与宿主连接状态；遇到宿主限流（60 次/分钟/插件）或上游 429 时倒计时并顺延刷新。

## 使用的 Host Bridge API

| 用途 | 调用 |
|---|---|
| 平台只读代理 | `host.platform.request({ method: "GET", path, scope, ... })`，共 5 个目标（见下表） |
| 偏好与刷新时间 | `host.kv.get` / `host.kv.set` / `host.kv.onChange`（键：`prefs.v1`、`meta.lastRefreshAt`） |
| 可选通知 | `host.notify.send({ title, body })` |
| 日志与上下文 | `host.log`、`host.getContext` |

平台只读目标（相对平台 API 前缀）：

| 端点 | 触发方式 | 说明 |
|---|---|---|
| `GET /me` | 自动刷新 / 手动刷新 | 当前账号与角色身份 |
| `GET /me/permissions` | 自动刷新 / 手动刷新 | 权限快照与角色 |
| `GET /characters/reports/me` | 自动刷新 / 手动刷新 | 当前账号的角色报告 |
| `GET /esi/characters/{id}` | 点选角色时 | 角色 ESI 公开档案 |
| `GET /characters/reports?limit=10` | 手动按钮 | 报告汇总；仅橙/黄权限可读，其余账号 403 |

不发送 `Authorization` 或其他自定义 headers；不调用 hotkey / file / audio / external / events / surface 能力。

## 已知限制与设计注意

- 平台数据一律只读，样例不写平台数据；scope 最终以当前账号的真实权限为准，声明 scope 不代表一定成功。
- 报告汇总是可选的手动功能：403 可能来自账号权限不足而非插件错误；样例不会重试循环或伪装空数据。
- 自动刷新非零最小 15 秒，默认 60 秒；请按 60 次/分钟/插件的只读调用预算调整，不要在事件回调中无节流地反复请求。
- KV 只保存显示偏好与最近刷新时间，不保存 token、凭据或平台数据。
- 样例 ID、`author`/`publisher` 与「YBBubble 官方」署名仅用于官方样例；复制改造时请替换为你自己的身份，并移除示例中的演示文案。
- `check_static.py` 只做静态与包结构检查，不能替代真实客户端中的登录、权限、限流与通知验证。

## 相关文档

- [官方样例导览](https://3v-tech.github.io/ybbubble-plugin-docs/guide/samples/)
- [Host Bridge API](https://3v-tech.github.io/ybbubble-plugin-docs/reference/host-bridge/)
- [平台只读 API](https://3v-tech.github.io/ybbubble-plugin-docs/reference/platform-api/)
- [manifest.json 参考](https://3v-tech.github.io/ybbubble-plugin-docs/guide/manifest/)
- [界面与驻留区](https://3v-tech.github.io/ybbubble-plugin-docs/guide/surfaces-and-ui/)
- [权限、安全与沙箱](https://3v-tech.github.io/ybbubble-plugin-docs/guide/permissions-and-security/)
- [发布与上下架](https://3v-tech.github.io/ybbubble-plugin-docs/guide/publishing/)
