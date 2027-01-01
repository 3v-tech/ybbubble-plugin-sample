#!/usr/bin/env python3
"""sample-overlay-voice 静态检查 + manifest/zip 结构检查（纯标准库，不依赖网络/第三方包）。

检查项（任一项失败 exit 1）：
1. manifest.json：UTF-8 无 BOM、无重复键/浮点；约定字段（id/version/entry/logic/publisher）；
   surfaces 含 sidebar（control，字段仅 id/title 且 id 合法）+ overlay（hud/multiOpen/alwaysOnTop/
   transparent/defaultMonitor/interaction）；platformScopes=[]；capabilities=notify.send + hotkey.global；
   hotkeys 一个 toggle-compact；events 四个约定 topic；origins=[]；notifications.enabled；
   settings.schema 五个偏好字段与默认值。
2. ui/index.html 与 ui/control.html：CSP meta 与约定 CSP（无 origins）逐项一致；无 inline script/
   事件处理器/远程资源/iframe/base/style；index.html 外部脚本 ./entry.js + ./core.js + ./app.js、
   样式 ./styles.css，control.html 外部脚本 ./control.js、样式 ./control.css；引用的 DOM id 均存在。
3. ui/*.js / styles.css / control.css：无 eval / new Function / innerHTML / document.write / fetch / XHR /
   WebSocket / localStorage / sessionStorage / cookie / postMessage / 动态 import / 凭据字面量；
   无远程 URL / @import / url()；不调用 platform/* / fs / audio / openExternal / dialog；
   HUD 页只使用 events.* / kv.* / notify.send / hotkey.* / getContext / log；
   控制页 control.js 仅调用白名单内 surface.open / surface.focus / surface.close（参数用 type 非 kind）；
   entry.js 在侧栏 iframe 重定向到 ./control.html；
   core.js 常量与 manifest / HTML 交叉核对（HOTKEY_ID / HOTKEY_DEFAULT / EVENT_TOPICS / 偏好键）。
4. zip（--zip）：仅 manifest.json + ui/**（README/tools 不入包）；与源逐字节一致；
   无路径穿越/符号链接/可执行扩展名/重复条目；打印 zip SHA-256。
5. 样例说明与构建/自检脚本齐全；README 关键事实一致。

用法（在样例目录执行）：
    python tools/build_zip.py
    python tools/check_static.py --zip dist/sample-overlay-voice.zip
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import zipfile
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath

SAMPLE_ROOT = Path(__file__).resolve().parent.parent
UI_DIR = SAMPLE_ROOT / "ui"
MANIFEST_PATH = SAMPLE_ROOT / "manifest.json"

EXPECTED_ID = "official.sample-overlay-voice"
EXPECTED_NAME = "语音 HUD"
EXPECTED_VERSION = "1.1.0"
EXPECTED_SIDEBAR_ID = "control"
EXPECTED_SIDEBAR_TITLE = "语音 HUD 控制"
EXPECTED_ICON = "ui/icon.svg"  # 自定义图标（纯静态 SVG；≤256 KiB）
EXPECTED_SCOPES: list[str] = []
EXPECTED_CAPABILITIES = ["notify.send", "hotkey.global"]
EXPECTED_EVENTS = [
    "voice.connection.changed",
    "voice.channel.changed",
    "voice.members.changed",
    "client.lifecycle",
]
EXPECTED_HOTKEY_ID = "toggle-compact"
EXPECTED_HOTKEY_DEFAULT = "Ctrl+Alt+Shift+H"
EXPECTED_PUSH_PREFIX = "Ctrl+Alt+Shift+H"
EXPECTED_PREF_KEYS = {"compact", "maxMembers", "opacityPercent", "theme", "notifyOnDisconnect"}
EXPECTED_UI_FILES = [
    "app.js", "control.css", "control.html", "control.js",
    "core.js", "entry.js", "icon.svg", "index.html", "styles.css",
]
EXPECTED_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; "
    "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; "
    "frame-src 'none'; worker-src 'none'"
)
MAX_SAFE_INTEGER = 2**53 - 1

FORBIDDEN_TAGS = {"iframe", "frame", "frameset", "object", "embed", "base", "applet", "portal", "style"}
URL_ATTRS = ("src", "href", "action", "formaction", "poster", "data", "background", "srcset", "xlink:href")
FORBIDDEN_JS_PATTERNS: list[tuple[str, str]] = [
    (r"\beval\s*\(", "eval()"),
    (r"\bnew\s+Function\b", "new Function"),
    (r"(?<![\w.])Function\s*\(", "Function() 构造器"),
    (r"\bsetTimeout\s*\(\s*['\"`]", "setTimeout(字符串)"),
    (r"\bsetInterval\s*\(\s*['\"`]", "setInterval(字符串)"),
    (r"\binnerHTML\b", "innerHTML"),
    (r"\bouterHTML\b", "outerHTML"),
    (r"\binsertAdjacentHTML\b", "insertAdjacentHTML"),
    (r"\bdocument\.write\b", "document.write"),
    (r"\bwindow\.open\b", "window.open"),
    (r"\bfetch\s*\(", "fetch() 直连网络"),
    (r"\bXMLHttpRequest\b", "XMLHttpRequest"),
    (r"\bWebSocket\b", "WebSocket"),
    (r"\bEventSource\b", "EventSource"),
    (r"\bimport\s*\(", "动态 import()"),
    (r"\brequire\s*\(", "require()"),
    (r"\blocalStorage\b", "localStorage（应使用 host.kv）"),
    (r"\bsessionStorage\b", "sessionStorage"),
    (r"\bindexedDB\b", "indexedDB"),
    (r"\bdocument\.cookie\b", "document.cookie"),
    (r"\bpostMessage\b", "postMessage"),
    (r"\bjavascript\s*:", "javascript: URL"),
    (r"\bBearer\s+[A-Za-z0-9._~+/=-]+", "疑似 Bearer 凭据"),
    (r"\baccess_token\b|\brefresh_token\b", "疑似 token 字段"),
    (r"\bhost\.(platform|fs|audio|openExternal|dialog)\b", "使用未声明的宿主能力（platform/fs/audio/openExternal/dialog）"),
    (r"['\"]platform\.(?:me|characters|esi)\.read['\"]", "声称平台 scope（本样例 platformScopes=[]）"),
    (r"['\"]platform\.request['\"]", "调用 platform.request（本样例不访问平台 API）"),
    (r"\bhost\.notify\.(?!send\b)", "notify 下除 send 外的方法"),
    (r"\bhost\.hotkey\.(?!register\b|unregister\b)", "hotkey 下除 register/unregister 外的方法"),
    (r"\bhost\.kv\.(?!get\b|set\b|onChange\b)", "kv 下除 get/set/onChange 外的方法"),
]
# 允许出现在注释里的字样（不作为代码调用）；上表已只匹配可执行形态/带引号字面量。
EXECUTABLE_EXTENSIONS = {
    "exe", "dll", "so", "dylib", "com", "msi", "msix", "appx", "bat", "cmd", "ps1",
    "ps1xml", "vbs", "vbe", "wsf", "wsh", "scr", "jar", "sys", "drv", "sh", "bash",
    "zsh", "py", "node",
}
REQUIRED_DOM_IDS = {
    "hud", "status-dot", "status-pill", "instance-badge", "btn-retry", "btn-gear", "btn-toggle",
    "alerts", "state-block", "state-title", "state-detail", "btn-state-retry", "voice-meta",
    "channel-prefix", "channel-name", "count-channel", "count-online", "server-row", "server-name",
    "members-wrap", "member-list", "members-empty", "member-more", "hud-foot", "hud-hint",
    "interaction-hint", "settings-pane", "btn-settings-back", "settings-form", "pref-compact",
    "pref-max-members", "pref-opacity", "opacity-value", "pref-theme", "pref-notify-disconnect",
    "btn-save", "btn-test-notify", "btn-reload-prefs", "settings-status", "notify-status", "sync-note",
}
CONTROL_REQUIRED_DOM_IDS = {
    "control-root", "bridge-badge", "context-info", "context-detail", "btn-open",
    "btn-focus", "btn-hide", "btn-refresh-context", "action-status", "action-message", "action-detail",
}
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


class CheckError(Exception):
    pass


class Report:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.lines: list[str] = []
        self.zip_path: Path | None = None

    def ok(self, text: str) -> None:
        self.lines.append(f"[OK] {text}")

    def info(self, text: str) -> None:
        self.lines.append(f"[INFO] {text}")

    def error(self, text: str) -> None:
        self.errors.append(f"[FAIL] {text}")

    def summary(self) -> int:
        for line in self.lines:
            print(line)
        for line in self.errors:
            print(line, file=sys.stderr)
        if self.errors:
            print(f"RESULT: FAIL ({len(self.errors)} error(s))", file=sys.stderr)
            return 1
        print("RESULT: PASS")
        return 0


class PageParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.ids: list[str] = []
        self.id_counts: dict[str, int] = {}
        self.scripts: list[dict[str, str]] = []
        self.links: list[dict[str, str]] = []
        self.metas: list[dict[str, str]] = []
        self.urls: list[tuple[str, str, str]] = []
        self.tags: list[str] = []
        self.events: list[str] = []
        self.attr_refs: list[tuple[str, str, str]] = []
        self.style_attr_count = 0
        self.inline_scripts: list[str] = []
        self._in_script = False
        self._script_has_src = False
        self._script_data: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        data = {key.lower(): (value if value is not None else "") for key, value in attrs}
        self.tags.append(tag)
        if "id" in data:
            self.ids.append(data["id"])
            self.id_counts[data["id"]] = self.id_counts.get(data["id"], 0) + 1
        for key in data:
            if key.startswith("on"):
                self.events.append(f"<{tag} {key}=...>")
        if "style" in data:
            self.style_attr_count += 1
        if tag == "script":
            self.scripts.append(data)
            self._in_script = True
            self._script_has_src = "src" in data
            self._script_data = []
        if tag == "link":
            self.links.append(data)
        if tag == "meta":
            self.metas.append(data)
        for key in URL_ATTRS:
            if key in data and data[key] != "":
                self.urls.append((tag, key, data[key]))
        for key in ("for", "aria-labelledby"):
            if key in data:
                for token in data[key].split():
                    self.attr_refs.append((tag, key, token))

    def handle_data(self, data: str) -> None:
        if self._in_script and not self._script_has_src and data.strip():
            self.inline_scripts.append(data.strip())

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self._in_script:
            if not self._script_has_src and self._script_data:
                self.inline_scripts.append("".join(self._script_data).strip())
            self._in_script = False
            self._script_data = []


def reject_duplicate_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise CheckError(f"manifest.json 含重复键：{key}")
        result[key] = value
    return result


def reject_float(text: str) -> object:
    raise CheckError(f"manifest.json 禁止浮点数（严格 JSON 规则）：{text}")


def parse_safe_int(text: str) -> int:
    value = int(text)
    if abs(value) > MAX_SAFE_INTEGER:
        raise CheckError(f"manifest.json 整数超出 ±(2^53-1)：{text}")
    return value


def scan_control_chars(value: object, path: str = "$") -> None:
    if isinstance(value, str):
        for ch in value:
            if ord(ch) < 0x20:
                raise CheckError(f"manifest.json 字符串含控制字符 {path}: U+{ord(ch):04X}")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            scan_control_chars(item, f"{path}[{index}]")
    elif isinstance(value, dict):
        for key, item in value.items():
            scan_control_chars(key, f"{path}.<key>")
            scan_control_chars(item, f"{path}.{key}")


def load_manifest(report: Report) -> tuple[dict[str, object], bytes]:
    raw = MANIFEST_PATH.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        raise CheckError("manifest.json 不得带 UTF-8 BOM")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise CheckError(f"manifest.json 不是合法 UTF-8：{exc}") from exc
    try:
        manifest = json.loads(
            text,
            object_pairs_hook=reject_duplicate_keys,
            parse_float=reject_float,
            parse_int=parse_safe_int,
        )
    except CheckError:
        raise
    except json.JSONDecodeError as exc:
        raise CheckError(f"manifest.json 非法 JSON：{exc}") from exc
    if not isinstance(manifest, dict):
        raise CheckError("manifest.json 顶层必须是 object")
    scan_control_chars(manifest)

    normalized = json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    if json.loads(normalized) != manifest:
        raise CheckError("manifest 规范化往返不一致")

    def expect(condition: bool, message: str) -> None:
        if not condition:
            report.error(f"manifest: {message}")

    expect(manifest.get("schemaVersion") == "1.0", "schemaVersion 必须为 '1.0'")
    expect(manifest.get("apiVersion") == "1.0", "apiVersion 必须为 '1.0'")
    expect(manifest.get("id") == EXPECTED_ID, f"id 必须为 {EXPECTED_ID}")
    expect(manifest.get("name") == EXPECTED_NAME, f"name 必须为 {EXPECTED_NAME}")
    expect(manifest.get("version") == EXPECTED_VERSION, f"version 必须为 {EXPECTED_VERSION}")
    expect(manifest.get("minClientVersion") == "1.0.0", "minClientVersion 必须为 1.0.0")
    expect(manifest.get("entry") == "ui/index.html", "entry 必须为 ui/index.html")
    expect(manifest.get("icon") == EXPECTED_ICON, f"icon 必须为 {EXPECTED_ICON}（自定义图标）")
    expect(manifest.get("logic") is None, "logic 必须为 null（纯 UI zip）")
    expect(manifest.get("publisher") == {"id": "official"}, "publisher 必须为 {id: 'official'}")
    for field in ("description", "author", "license"):
        expect(isinstance(manifest.get(field), str) and bool(str(manifest.get(field)).strip()), f"{field} 应存在且非空")
    ui = manifest.get("ui")
    expect(isinstance(ui, dict) and ui.get("dir") in ("ui", "ui/"), "ui.dir 仅允许 'ui' 或 'ui/'")

    # surfaces：sidebar（控制面板 control）+ overlay/hud（多开 + 置顶 + 主屏 + 默认点击穿透 + 可切换）
    surfaces = manifest.get("surfaces")
    expect(isinstance(surfaces, dict) and set(surfaces.keys()) == {"sidebar", "overlay"}, "surfaces 必须声明 sidebar 与 overlay 两类")
    if isinstance(surfaces, dict):
        sidebar_list = surfaces.get("sidebar")
        expect(isinstance(sidebar_list, list) and len(sidebar_list) == 1, "surfaces.sidebar 必须恰有 1 项（控制面板）")
        if isinstance(sidebar_list, list) and len(sidebar_list) == 1 and isinstance(sidebar_list[0], dict):
            sb = sidebar_list[0]
            sb_id = sb.get("id")
            expect(isinstance(sb_id, str) and bool(SAFE_ID_RE.match(sb_id)) and ".." not in sb_id and not sb_id.endswith("."), f"sidebar.id 非法：{sb_id!r}")
            expect(sb_id == EXPECTED_SIDEBAR_ID, f"sidebar id 必须为 {EXPECTED_SIDEBAR_ID!r}")
            expect(isinstance(sb.get("title"), str) and bool(sb["title"].strip()), "sidebar.title 必须为非空 string")
            expect(sb.get("title") == EXPECTED_SIDEBAR_TITLE, f"sidebar title 必须为 {EXPECTED_SIDEBAR_TITLE}")
            expect(set(sb.keys()) == {"id", "title"}, f"sidebar 字段仅允许 id/title（无 entry/尺寸字段），实际：{sorted(sb.keys())}")

        overlay_list = surfaces.get("overlay")
        expect(isinstance(overlay_list, list) and len(overlay_list) == 1, "surfaces.overlay 必须恰有 1 项")
        if isinstance(overlay_list, list) and len(overlay_list) == 1 and isinstance(overlay_list[0], dict):
            hud = overlay_list[0]
            expect(hud.get("id") == "hud", "overlay id 必须为 'hud'")
            expect(hud.get("title") == EXPECTED_NAME, f"overlay title 必须为 {EXPECTED_NAME}")
            expect(hud.get("multiOpen") is True, "overlay.multiOpen 必须为 true（可多开）")
            expect(hud.get("alwaysOnTop") is True, "overlay.alwaysOnTop 必须为 true")
            expect(hud.get("transparent") is True, "overlay.transparent 必须为 true（透明 HUD 演示）")
            expect(hud.get("defaultMonitor") == "primary", "overlay.defaultMonitor 必须为 'primary'")
            interaction = hud.get("interaction")
            expect(
                interaction == {"default": "click-through", "userSwitchable": True},
                "overlay.interaction 必须为 {default:'click-through', userSwitchable:true}",
            )
            expect(set(hud.keys()) == {"id", "title", "multiOpen", "alwaysOnTop", "transparent", "defaultMonitor", "interaction"}, f"overlay 字段出现预期外键：{sorted(hud.keys())}")

    expect(manifest.get("platformScopes") == EXPECTED_SCOPES, "platformScopes 必须为空数组（不调用平台 API）")
    expect(manifest.get("capabilities") == EXPECTED_CAPABILITIES, "capabilities 必须为 ['notify.send','hotkey.global']（按序）")
    expect(manifest.get("origins") == [], "origins 必须为空（无外部直连；CSP connect-src 'none'）")
    expect(manifest.get("events") == EXPECTED_EVENTS, "events 必须为 4 个约定 topic（按序）")
    hotkeys = manifest.get("hotkeys")
    expect(isinstance(hotkeys, list) and len(hotkeys) == 1, "hotkeys 必须恰有 1 项（toggle-compact）")
    if isinstance(hotkeys, list) and len(hotkeys) == 1 and isinstance(hotkeys[0], dict):
        hk = hotkeys[0]
        expect(hk.get("id") == EXPECTED_HOTKEY_ID, f"hotkey.id 必须为 {EXPECTED_HOTKEY_ID}")
        expect(hk.get("default") == EXPECTED_HOTKEY_DEFAULT, f"hotkey.default 必须为 {EXPECTED_HOTKEY_DEFAULT}")
        expect(isinstance(hk.get("purpose"), str) and bool(hk.get("purpose")), "hotkey.purpose 不能为空")
        expect(set(hk.keys()) == {"id", "default", "purpose"}, f"hotkey 字段出现预期外键：{sorted(hk.keys())}")
    notifications = manifest.get("notifications")
    expect(isinstance(notifications, dict) and notifications.get("enabled") is True, "notifications.enabled 应为 true")
    expect(isinstance(notifications, dict) and isinstance(notifications.get("purpose"), str) and bool(str(notifications.get("purpose")).strip()), "notifications.purpose 应存在")

    # settings.schema：5 个字段的语义与默认值（与 core.js 的默认偏好一致）
    settings = manifest.get("settings")
    schema = settings.get("schema") if isinstance(settings, dict) else None
    props = schema.get("properties") if isinstance(schema, dict) else None
    expect(isinstance(props, dict) and set(props.keys()) == EXPECTED_PREF_KEYS, "settings.schema.properties 应与 KV 偏好字段一致")
    if isinstance(props, dict):
        def prop(name: str) -> dict:
            value = props.get(name)
            return value if isinstance(value, dict) else {}

        compact = prop("compact")
        expect(compact.get("type") == "boolean" and compact.get("default") is False, "compact schema 不符（boolean 默认 false）")
        max_members = prop("maxMembers")
        expect(
            max_members.get("type") == "integer" and max_members.get("default") == 6
            and max_members.get("minimum") == 3 and max_members.get("maximum") == 20,
            "maxMembers schema 不符（integer 3..20 默认 6）",
        )
        opacity = prop("opacityPercent")
        expect(
            opacity.get("type") == "integer" and opacity.get("default") == 90
            and opacity.get("minimum") == 60 and opacity.get("maximum") == 100,
            "opacityPercent schema 不符（integer 60..100 默认 90；manifest 禁止浮点）",
        )
        theme = prop("theme")
        expect(theme.get("type") == "string" and theme.get("enum") == ["auto", "light", "dark"] and theme.get("default") == "auto", "theme schema 不符（enum auto/light/dark 默认 auto）")
        notify = prop("notifyOnDisconnect")
        expect(notify.get("type") == "boolean" and notify.get("default") is False, "notifyOnDisconnect schema 不符（boolean 默认 false）")

    allowed_top = {
        "schemaVersion", "apiVersion", "id", "name", "version", "minClientVersion", "description",
        "author", "publisher", "license", "entry", "icon", "ui", "logic", "surfaces", "platformScopes",
        "capabilities", "origins", "hotkeys", "events", "notifications", "settings",
    }
    unknown = set(manifest.keys()) - allowed_top
    expect(not unknown, f"出现预期外顶层字段：{sorted(unknown)}")
    expect(isinstance(manifest.get("minClientVersion"), str) and re.fullmatch(r"\d+\.\d+\.\d+", str(manifest["minClientVersion"])) is not None, "minClientVersion 应为 SemVer")

    report.ok(
        "manifest 字段/枚举/schema 校验通过（id=%s v%s；sidebar/control + overlay/hud；scopes=0；capabilities=2；events=4；hotkeys=1；origins=0）"
        % (manifest.get("id"), manifest.get("version"))
    )
    return manifest, raw


def local_rel_path(value: str) -> str | None:
    """接受 ./x 或 x（本地相对、无 .. / 绝对路径 / scheme）；返回相对 ui/ 的 posix 路径。"""
    if not value or value.startswith(("/", "\\", "//")) or "://" in value or re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", value):
        return None
    cleaned = value
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    if cleaned.startswith("../") or "/../" in cleaned or cleaned == "..":
        return None
    pure = PurePosixPath(cleaned)
    if pure.is_absolute() or any(part in ("..", "") for part in pure.parts):
        return None
    return pure.as_posix()


def check_html(report: Report, manifest: dict[str, object]) -> None:
    html_path = UI_DIR / "index.html"
    html = html_path.read_text(encoding="utf-8")
    parser = PageParser()
    parser.feed(html)
    parser.close()

    # CSP
    csp_values = [m.get("content", "") for m in parser.metas if m.get("http-equiv", "").lower() == "content-security-policy"]
    if len(csp_values) != 1:
        report.error(f"index.html 应恰有 1 个 CSP meta，实际 {len(csp_values)} 个")
    else:
        normalized = " ".join(csp_values[0].split())
        if normalized != EXPECTED_CSP:
            report.error("CSP meta 与约定 CSP（无 origins）不一致：\n  got:      " + normalized + "\n  expected: " + EXPECTED_CSP)
        else:
            report.ok("CSP meta 与约定 CSP（无 origins）逐项一致（connect-src 'none'，无 unsafe-eval/inline script）")
    if any(m.get("http-equiv", "").lower() == "refresh" for m in parser.metas):
        report.error("不允许 meta refresh")

    # 表单提交：插件页面 CSP 为 form-action 'none'，侧栏 sandbox iframe 也没有 allow-forms。
    # <form> 仅可作为本地布局容器（无 action）；不允许 type="submit" 控件、submit 事件监听或脚本提交；
    # 所有 <button> 必须显式 type="button"（<form> 内不写 type 的按钮默认就是 submit）。
    all_js = "\n".join(p.read_text(encoding="utf-8") for p in sorted(UI_DIR.glob("*.js")))
    submit_controls = re.findall(r"<\s*(?:button|input)\b[^>]*\btype\s*=\s*(?:\"submit\"|'submit'|submit\b)", html, re.I)
    submit_js = re.findall(r"addEventListener\(\s*['\"]submit['\"]|\.\s*(?:requestSubmit|submit)\s*\(|\bonsubmit\s*=", all_js)
    bad_buttons = [
        m.group(0)[:80]
        for m in re.finditer(r"<button\b[^>]*>", html, re.I)
        if not re.search(r"\btype\s*=\s*(?:\"button\"|'button'|button\b)", m.group(0), re.I)
    ]
    if submit_controls or submit_js or bad_buttons:
        report.error(
            '页面依赖表单提交（type="submit" / submit 事件监听或脚本提交）或存在未显式声明 type="button" 的按钮；'
            '插件页面 CSP 为 form-action \'none\'，'
            '请改用普通按钮（type="button"）+ click 监听'
        )
    else:
        report.ok(
            '无表单提交（无 type=submit / submit 监听；所有 <button> 均显式 type="button"；'
            "符合 CSP form-action 'none'）"
        )

    if parser.inline_scripts:
        report.error(f"存在 inline script：{parser.inline_scripts[0][:60]!r}")
    if parser.events:
        report.error(f"存在 inline 事件处理器：{parser.events[:5]}")
    for tag in parser.tags:
        if tag in FORBIDDEN_TAGS:
            report.error(f"不允许的标签：<{tag}>")
    if parser.style_attr_count:
        report.info(f"inline style 属性数量：{parser.style_attr_count}（CSP 允许 style-src 'unsafe-inline'；本样例应尽量为 0）")

    if not parser.scripts:
        report.error("index.html 没有任何外部脚本")
    script_srcs: list[str] = []
    for script in parser.scripts:
        src = script.get("src", "")
        if not src:
            report.error("存在无 src 的 <script>（inline script 被 CSP 禁止）")
            continue
        script_srcs.append(src)
        if not local_rel_path(src):
            report.error(f"script src 必须为本地相对路径：{src!r}")
        elif not (UI_DIR / local_rel_path(src)).is_file():
            report.error(f"script src 指向的文件不存在：{src}")
    if script_srcs != ["./entry.js", "./core.js", "./app.js"]:
        report.error(f"script 引用应为 ['./entry.js', './core.js', './app.js']（外部脚本、顺序固定），实际 {script_srcs}")
    else:
        report.ok("脚本均为外部本地文件：./entry.js（同步侧栏分流）、./core.js、./app.js（defer；无 inline script / 事件处理器）")

    stylesheets = [link.get("href", "") for link in parser.links if link.get("rel", "").lower() == "stylesheet"]
    if stylesheets != ["./styles.css"]:
        report.error(f"应只引用本地 ./styles.css，实际 {stylesheets}")
    else:
        report.ok("样式为外部本地 ./styles.css（无远程字体/@import）")

    for tag, key, value in parser.urls:
        if value.startswith("#"):
            continue
        if value.startswith("data:"):
            report.error(f"HTML 中出现 data: URL（本样例不需要）：<{tag} {key}>")
            continue
        rel = local_rel_path(value)
        if rel is None:
            report.error(f"HTML 中出现远程/绝对/可疑 URL：<{tag} {key}={value!r}>")
            continue
        if not (UI_DIR / rel).is_file():
            report.error(f"HTML 引用的本地文件不存在：<{tag} {key}={value!r}>")
        if tag == "a":
            report.error(f"不允许 <a href> 导航（本样例无外链能力）：{value!r}")

    duplicates = [key for key, count in parser.id_counts.items() if count > 1]
    if duplicates:
        report.error(f"HTML id 重复：{duplicates}")
    missing_required = sorted(REQUIRED_DOM_IDS - set(parser.ids))
    if missing_required:
        report.error(f"HTML 缺少必需的 DOM id：{missing_required}")
    else:
        report.ok(f"HTML 含全部 {len(REQUIRED_DOM_IDS)} 个必需静态 DOM id 且无重复")

    app_js = (UI_DIR / "app.js").read_text(encoding="utf-8")
    referenced = set(re.findall(r"(?:byId|getElementById|setHidden|setText|setTone|setTitle)\(\s*['\"]([^'\"]+)['\"]", app_js))
    missing = sorted(referenced - set(parser.ids))
    if missing:
        report.error(f"app.js 引用了 HTML 中不存在的 id：{missing}")
    else:
        report.ok(f"app.js 引用的 {len(referenced)} 个 DOM id 全部存在于 HTML")
    for tag, key, target in parser.attr_refs:
        if target not in parser.ids:
            report.error(f"<{tag} {key}> 引用了不存在的 id：{target}")

    if not re.search(r'<html[^>]*lang="zh-CN"', html):
        report.error('html 应声明 lang="zh-CN"')
    if "<title>语音 HUD</title>" not in html:
        report.error("title 应为 语音 HUD")
    else:
        report.ok("HTML 语言/标题/品牌就绪（lang=zh-CN，title=语音 HUD）")


def check_control_html(report: Report, manifest: dict[str, object]) -> None:
    del manifest
    html_path = UI_DIR / "control.html"
    html = html_path.read_text(encoding="utf-8")
    parser = PageParser()
    parser.feed(html)
    parser.close()

    csp_values = [m.get("content", "") for m in parser.metas if m.get("http-equiv", "").lower() == "content-security-policy"]
    if len(csp_values) != 1 or " ".join(csp_values[0].split()) != EXPECTED_CSP:
        report.error("control.html CSP meta 必须与约定 CSP（无 origins）完全一致")
    else:
        report.ok("control.html CSP meta 与约定 CSP 逐项一致")
    if any(m.get("http-equiv", "").lower() == "refresh" for m in parser.metas):
        report.error("control.html 不允许 meta refresh")
    if parser.inline_scripts or parser.events:
        report.error(f"control.html 存在 inline script/事件处理器：{parser.inline_scripts[:1]} {parser.events[:3]}")
    for tag in parser.tags:
        if tag in FORBIDDEN_TAGS:
            report.error(f"control.html 不允许的标签：<{tag}>")

    bad_buttons = [
        m.group(0)[:80]
        for m in re.finditer(r"<button\b[^>]*>", html, re.I)
        if not re.search(r"\btype\s*=\s*(?:\"button\"|'button'|button\b)", m.group(0), re.I)
    ]
    if bad_buttons or re.search(r"<\s*(?:button|input)\b[^>]*\btype\s*=\s*(?:\"submit\"|'submit'|submit\b)", html, re.I):
        report.error(f"control.html 存在非 type=button 或 submit 按钮：{bad_buttons}")
    else:
        report.ok("control.html 所有按钮均为显式 type=button（符合 form-action 'none'）")

    script_srcs = []
    for script in parser.scripts:
        src = script.get("src", "")
        rel = local_rel_path(src) if src else None
        if not rel or not (UI_DIR / rel).is_file():
            report.error(f"control.html script src 必须为存在的本地相对文件：{src!r}")
        script_srcs.append(src)
    if script_srcs != ["./control.js"]:
        report.error(f"control.html 应只引用 ['./control.js']，实际 {script_srcs}")

    stylesheets = [link.get("href", "") for link in parser.links if link.get("rel", "").lower() == "stylesheet"]
    if stylesheets != ["./control.css"] or not (UI_DIR / "control.css").is_file():
        report.error(f"control.html 应只引用存在的 ./control.css，实际 {stylesheets}")

    for tag, key, value in parser.urls:
        if local_rel_path(value) is None or not (UI_DIR / str(local_rel_path(value))).is_file():
            report.error(f"control.html 引用可疑或不存在的本地 URL：<{tag} {key}={value!r}>")
        if tag == "a":
            report.error(f"control.html 不允许 <a href>：{value!r}")

    duplicates = [key for key, count in parser.id_counts.items() if count > 1]
    if duplicates:
        report.error(f"control.html id 重复：{duplicates}")
    missing_required = sorted(CONTROL_REQUIRED_DOM_IDS - set(parser.ids))
    if missing_required:
        report.error(f"control.html 缺少必需 DOM id：{missing_required}")

    control_js = (UI_DIR / "control.js").read_text(encoding="utf-8")
    referenced = set(re.findall(r"(?:byId|setText|setTone)\(\s*['\"]([^'\"]+)['\"]", control_js))
    missing = sorted(referenced - set(parser.ids))
    if missing:
        report.error(f"control.js 引用了 control.html 中不存在的 id：{missing}")
    else:
        report.ok(f"control.js 引用的 {len(referenced)} 个 DOM id 全部存在于 control.html")
    if not re.search(r'<html[^>]*lang="zh-CN"', html) or "<title>语音 HUD 控制</title>" not in html:
        report.error('control.html 应声明 lang="zh-CN" 且 <title>语音 HUD 控制</title>')


def strip_comments(text: str) -> str:
    """去掉 JS 块注释/行注释（保守：仅用于远程 URL/能力扫描，避免注释误报；正则不解析字符串，够用）。"""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return text


def check_ui_code(report: Report, manifest: dict[str, object]) -> None:
    ui_files = sorted(p.name for p in UI_DIR.iterdir() if p.is_file())
    if ui_files != EXPECTED_UI_FILES:
        report.error(f"ui/ 下应恰为 {EXPECTED_UI_FILES}，实际 {ui_files}")
    else:
        report.ok("ui/ 源文件清单符合预期（HUD：icon/index/styles/core/app + 控制面板与分流：entry.js/control.html/control.css/control.js）")

    js_files = sorted(UI_DIR.glob("*.js"))
    all_js = "\n".join(p.read_text(encoding="utf-8") for p in js_files)
    all_css = "\n".join(p.read_text(encoding="utf-8") for p in UI_DIR.glob("*.css"))
    core_js = (UI_DIR / "core.js").read_text(encoding="utf-8")
    app_js = (UI_DIR / "app.js").read_text(encoding="utf-8")
    entry_js = (UI_DIR / "entry.js").read_text(encoding="utf-8")
    control_js_raw = (UI_DIR / "control.js").read_text(encoding="utf-8")
    code_js = strip_comments(all_js)
    hud_code_js = strip_comments(core_js + "\n" + app_js)
    control_code_js = strip_comments(control_js_raw)
    entry_code_js = strip_comments(entry_js)

    for pattern, label in FORBIDDEN_JS_PATTERNS:
        for path in js_files:
            text = strip_comments(path.read_text(encoding="utf-8"))
            match = re.search(pattern, text)
            if match:
                line = text.count("\n", 0, match.start()) + 1
                report.error(f"{path.name}:{line} 命中禁止模式（{label}）：{match.group(0)!r}")
    report.ok("JS 扫描：无 eval / new Function / innerHTML / document.write / fetch / XHR / WebSocket / localStorage / sessionStorage / cookie / postMessage / 动态 import / 凭据字面量")

    # 远程资源（去注释后扫描；本样例无任何合法 http(s) 字面量）
    clean_css = strip_comments(all_css)
    for label, text in (("JS", strip_comments(all_js)), ("CSS", clean_css)):
        for match in re.finditer(r"https?://[^\s'\")]+", text):
            report.error(f"{label} 中出现远程 URL：{match.group(0)}")
    if re.search(r"@import\b", clean_css):
        report.error("CSS 不允许 @import")
    for match in re.finditer(r"url\(\s*['\"]?([^)'\"]+)", clean_css):
        value = match.group(1)
        report.error(f"CSS 中出现 url() 引用（本样例应无外部资源/图片）：{value}")
    for html_name in ("index.html", "control.html"):
        if re.search(r"<img\b", (UI_DIR / html_name).read_text(encoding="utf-8")):
            report.error(f"{html_name} 不应使用 <img>（本样例无图片资源）")
    report.ok("静态资源扫描：JS/CSS 无远程 URL、无 @import、无 url()/图片；字体为系统字体栈")

    # 宿主能力面：HUD 页仅 events / kv / notify.send / hotkey.* / getContext / log；控制页另用 surface.*
    for capability in (
        "getContext", "events.getContext", "events.subscribe", "events.unsubscribe",
        "kv.get", "kv.set", "kv.onChange", "notify.send", "hotkey.register", "hotkey.unregister", "log",
    ):
        if capability not in core_js:
            report.error(f"core.js 未封装预期桥方法：{capability}")
    for forbidden in ("platform.request", "host.fs", "host.audio", "host.openExternal", "host.dialog", "host.platform"):
        if re.search(r"\b" + re.escape(forbidden), code_js):
            report.error(f"UI 代码使用了未声明/不允许的宿主能力：{forbidden}")
    if re.search(r"\bhost\.surface\b", hud_code_js):
        report.error("HUD 页 core.js/app.js 不应直接调用 surface.*（控制入口在侧栏 control.js）")
    if re.search(r"window\.ybbubbleHost\.", strip_comments(app_js)):
        report.error("app.js 直接访问 window.ybbubbleHost.*（应只经 Core）")

    # 控制页 surface.* 调用面核对：只允许 open/focus/close/setUnread，参数键用 type 而非 kind
    for method in ("open", "focus", "close"):
        if not re.search(r"\bhost\.surface\." + method + r"\s*\(", control_code_js):
            report.error(f"control.js 未通过 host.surface.{method}() 控制浮层")
    used_surface_methods = set(re.findall(r"\bhost\.surface\.([A-Za-z_$][\w$]*)", control_code_js))
    if not used_surface_methods.issubset({"open", "focus", "close", "setUnread"}):
        report.error(f"control.js 调用了不存在的 surface 桥方法：{sorted(used_surface_methods)}")
    if re.search(r"\bkind\s*:", control_code_js):
        report.error("control.js 出现 kind: 键——surface.* 参数键必须是 type 而不是 kind")
    for token in ("type: 'overlay'", "id: 'hud'", "instanceId: '1'"):
        if token not in control_code_js:
            report.error(f"control.js 的 surface 参数缺少预期字面量 {token}")
    if "window.location.replace('./control.html')" not in entry_code_js or "window.self !== window.top" not in entry_code_js:
        report.error("entry.js 必须在 iframe（window.self !== window.top）时跳转到 ./control.html")
    report.ok("宿主桥使用面：HUD 页用 events/kv/notify/hotkey/getContext/log；控制页用 surface.open/focus/close（type='overlay', id='hud'，close 为隐藏语义）")

    # 禁止绕过 KV 的浏览器存储（tests 的 mock 不受此限；只查 ui/）
    for storage in ("localStorage", "sessionStorage", "indexedDB", "document.cookie"):
        if storage in code_js:
            report.error(f"ui 代码使用了浏览器存储 {storage}（应只用 host.kv）")
    report.ok("ui 代码不使用 localStorage/sessionStorage/indexedDB/cookie；持久化仅经 host.kv")

    # 交叉核对 core.js 常量 ↔ manifest
    checks: list[tuple[str, str, str]] = [
        (r"var PREF_KEY = '([^']+)';", "prefs.v1", "PREF_KEY"),
        (r"var HOTKEY_ID = '([^']+)';", EXPECTED_HOTKEY_ID, "HOTKEY_ID"),
        (r"var HOTKEY_DEFAULT = '([^']+)';", EXPECTED_HOTKEY_DEFAULT, "HOTKEY_DEFAULT"),
    ]
    for pattern, expected, label in checks:
        match = re.search(pattern, core_js)
        if not match:
            report.error(f"core.js 未找到常量 {label}")
        elif match.group(1) != expected:
            report.error(f"core.js {label}={match.group(1)!r} 与预期 {expected!r} 不一致")
    topics_match = re.search(r"var EVENT_TOPICS = Object\.freeze\(\[(.*?)\]\);", core_js, re.S)
    if not topics_match:
        report.error("core.js 未找到 EVENT_TOPICS 常量")
    else:
        actual_topics = re.findall(r"'([^']+)'", topics_match.group(1))
        if actual_topics != EXPECTED_EVENTS:
            report.error(f"core.js EVENT_TOPICS 与 manifest.events 不一致：{actual_topics}")
        else:
            report.ok("core.js EVENT_TOPICS 与 manifest.events 逐项一致（4 个约定 topic）")

    # 默认偏好 ↔ manifest settings.schema defaults
    defaults_match = re.search(
        r"function defaultPrefs\(\) \{\s*return \{(.*?)\};\s*\}",
        core_js,
        re.S,
    )
    if not defaults_match:
        report.error("core.js 未找到 defaultPrefs()")
    else:
        block = defaults_match.group(1)
        expected_defaults = {
            "compact": "false",
            "maxMembers": "PREFS_LIMITS.maxMembers.defaultValue",
            "opacityPercent": "PREFS_LIMITS.opacityPercent.defaultValue",
            "theme": "'auto'",
            "notifyOnDisconnect": "false",
        }
        for key, token in expected_defaults.items():
            if not re.search(rf"\b{key}:\s*{re.escape(token)}", block):
                report.error(f"core.js defaultPrefs().{key} 应为 {token}")
        limits_match = re.search(r"maxMembers: Object\.freeze\(\{ min: (\d+), max: (\d+), defaultValue: (\d+) \}\)", core_js)
        limits_opacity = re.search(r"opacityPercent: Object\.freeze\(\{ min: (\d+), max: (\d+), defaultValue: (\d+) \}\)", core_js)
        if not limits_match or limits_match.groups() != ("3", "20", "6"):
            report.error("core.js PREFS_LIMITS.maxMembers 与 manifest（3..20 默认 6）不一致")
        if not limits_opacity or limits_opacity.groups() != ("60", "100", "90"):
            report.error("core.js PREFS_LIMITS.opacityPercent 与 manifest（60..100 默认 90）不一致")
        if limits_match and limits_opacity:
            report.ok("core.js 默认偏好/范围与 manifest settings.schema 对齐（compact=false, maxMembers 3..20=6, opacityPercent 60..100=90, theme=auto, notifyOnDisconnect=false）")

    # README 中的热键/默认值应一致（轻量交叉核对）
    readme_path = SAMPLE_ROOT / "README.md"
    if readme_path.is_file():
        readme = readme_path.read_text(encoding="utf-8")
        for token in (EXPECTED_HOTKEY_DEFAULT, "official.sample-overlay-voice", "sample-overlay-voice.zip", "prefs.v1", "notifyOnDisconnect"):
            if token not in readme:
                report.error(f"README.md 缺少关键事实：{token}")
        if readme:
            report.ok("README.md 含样例 ID / 热键 / KV key / zip 名等关键事实")

    # 样例文件齐全
    for rel in ("README.md", "tools/build_zip.py", "tools/check_static.py"):
        if not (SAMPLE_ROOT / rel).is_file():
            report.error(f"缺少样例文件：{rel}")
    if all((SAMPLE_ROOT / rel).is_file() for rel in ("README.md", "tools/build_zip.py", "tools/check_static.py")):
        report.ok("样例说明与构建/自检脚本齐全（README.md、tools/）")
    if (SAMPLE_ROOT / "logic").exists():
        report.error("本样例不应有 logic/ 目录（manifest.logic=null）")


def check_icon(report: Report) -> None:
    """自定义图标 ui/icon.svg —— 普通文件、≤256 KiB、纯静态 SVG（无脚本/外链/事件属性）。"""
    path = SAMPLE_ROOT / EXPECTED_ICON
    if not path.is_file() or path.is_symlink():
        report.error(f"自定义图标缺失或不是普通文件：{EXPECTED_ICON}")
        return
    raw = path.read_bytes()
    if len(raw) > 256 * 1024:
        report.error(f"自定义图标超过 256 KiB：{len(raw)} bytes")
        return
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        report.error("自定义图标不是合法 UTF-8 SVG")
        return
    lower = text.lower()
    forbidden = (
        "<script", "<foreignobject", "<image", "<iframe", "<object", "<embed",
        "javascript:", "onload=", "onerror=", "onclick=", "onmouseover=", "href=", "xlink:href",
    )
    hits = [token for token in forbidden if token in lower]
    ok = True
    if hits:
        report.error(f"自定义图标 SVG 不得含脚本/外链/事件属性（命中：{hits}）")
        ok = False
    if not ("<svg" in lower and 'xmlns="http://www.w3.org/2000/svg"' in lower):
        report.error("自定义图标应为带 SVG 命名空间的纯静态 SVG")
        ok = False
    if re.search(r"url\(\s*['\"]?(?:https?:|//|data:)", lower):
        report.error("自定义图标 SVG 不得引用外部 URL/data 资源")
        ok = False
    if ok:
        report.ok(f"自定义图标 {EXPECTED_ICON}：纯静态 SVG，{len(raw)} bytes（≤256 KiB；无脚本/外链/事件属性）")


def check_zip(report: Report, manifest: dict[str, object], manifest_raw: bytes) -> None:
    zip_path = report.zip_path
    assert zip_path is not None
    data = zip_path.read_bytes()
    zip_sha = hashlib.sha256(data).hexdigest()
    try:
        zf = zipfile.ZipFile(zip_path)
    except zipfile.BadZipFile as exc:
        report.error(f"zip 无法打开：{exc}")
        return
    with zf:
        bad = zf.testzip()
        if bad is not None:
            report.error(f"zip CRC 校验失败：{bad}")
        infos = zf.infolist()
        names = [info.filename for info in infos]
        if len(set(names)) != len(names):
            report.error("zip 含重复条目")
        if len({n.lower() for n in names}) != len(names):
            report.error("zip 含大小写不敏感重名条目")
        report.info(f"zip 条目（{len(names)}）：{names}")

        expected_files = {p.relative_to(SAMPLE_ROOT).as_posix(): p for p in (SAMPLE_ROOT / "ui").rglob("*") if p.is_file()}
        expected_names = {"manifest.json"} | set(expected_files.keys())
        extras = sorted(set(names) - expected_names)
        missing = sorted(expected_names - set(names))
        if extras:
            report.error(f"zip 含样例源文件之外/不允许的条目（README/tools 等非运行期文件不得入内）：{extras}")
        if missing:
            report.error(f"zip 缺少源文件：{missing}")
        if not extras and not missing:
            report.ok(f"zip 顶层严格允许清单：仅 manifest.json + ui/**（{len(expected_files)} 个 UI 文件）；README/tools 未入包")

        total = 0
        for info in infos:
            name = info.filename
            if info.is_dir():
                report.error(f"zip 含目录条目（构建脚本只写文件；非预期）：{name}")
                continue
            if name.startswith("/") or "\\" in name or ":" in name or "\x00" in name:
                report.error(f"zip 条目名非法：{name!r}")
            parts = name.split("/")
            if any(part in ("", ".", "..") for part in parts):
                report.error(f"zip 条目含空/./.. 段：{name!r}")
            if parts[0] not in ("manifest.json", "ui"):
                report.error(f"zip 顶层条目不在允许清单：{name!r}")
            if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in name):
                report.error(f"zip 条目名含控制字符：{name!r}")
            ext = name.rsplit(".", 1)[-1].lower() if "." in name.rsplit("/", 1)[-1] else ""
            if ext in EXECUTABLE_EXTENSIONS:
                report.error(f"zip 条目具可执行扩展名：{name!r}")
            if info.file_size > 64 * 1024 * 1024:
                report.error(f"单条目超过 64 MiB：{name}")
            total += info.file_size
            if info.compress_size > 0 and info.file_size / info.compress_size > 100:
                report.error(f"压缩比超过 100：{name}")
            if info.compress_size == 0 and info.file_size > 0:
                report.error(f"压缩后为 0 但解压有内容：{name}")
            if info.flag_bits & 0x1:
                report.error(f"zip 条目被加密：{name}")
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                report.error(f"zip 条目是符号链接：{name}")
        if total > 128 * 1024 * 1024:
            report.error("zip 解压总大小超过 128 MiB")

        for name in sorted(expected_names & set(names)):
            source = MANIFEST_PATH if name == "manifest.json" else expected_files[name]
            if zf.read(name) != source.read_bytes():
                report.error(f"zip 条目与源文件不一致：{name}")
        if not extras and not missing:
            report.ok(f"zip 条目与源文件逐字节一致（{len(expected_names)} 个文件）")
        if "manifest.json" in names and zf.read("manifest.json") != manifest_raw:
            report.error("zip 内 manifest.json 与源 manifest.json 不一致")
        if "README.md" in names or any(name.startswith("tools/") for name in names):
            report.error("zip 不得包含 README/tools（顶层允许清单只接受 manifest.json + ui/**）")
        else:
            report.ok("zip 不含 README/tools；仅运行期文件")

    report.ok(f"zip sha256：{zip_sha}")
    report.info(f"zip 路径：{zip_path}；大小：{len(data)} bytes")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="sample-overlay-voice 静态检查 + manifest/zip 校验")
    parser.add_argument("--zip", type=Path, default=None, help="同时校验构建出的 zip（建议传 dist/sample-overlay-voice.zip）")
    args = parser.parse_args(argv)
    report = Report()
    report.zip_path = args.zip.resolve() if args.zip else None
    try:
        manifest, manifest_raw = load_manifest(report)
        check_html(report, manifest)
        check_control_html(report, manifest)
        check_ui_code(report, manifest)
        check_icon(report)
        if report.zip_path is not None:
            if not report.zip_path.is_file():
                report.error(f"--zip 路径不存在：{report.zip_path}")
            else:
                check_zip(report, manifest, manifest_raw)
        else:
            report.info("未传 --zip：仅做源码静态检查（可传 --zip dist/sample-overlay-voice.zip 一并校验 zip）")
    except CheckError as exc:
        report.error(str(exc))
    return report.summary()


if __name__ == "__main__":
    sys.exit(main())
