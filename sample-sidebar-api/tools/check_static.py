#!/usr/bin/env python3
"""sample-sidebar-api 静态检查 + manifest/zip 结构检查（纯标准库，不依赖网络/第三方包）。

检查项（任一项失败 exit 1）：
1. manifest.json：UTF-8 无 BOM、无重复键/浮点；字段与约定（id/version/entry/surfaces/
   platformScopes/capabilities/origins/hotkeys/events/logic/notifications/settings）；scopes 恰为 3 个
   只读域；只有 sidebar；无外部 origins。
2. ui/index.html：CSP meta 与约定 CSP（无 origins）逐项一致；无 inline script；所有 script 外链本地；
   无 inline 事件处理器/javascript: URL/远程资源/iframe/base/style 标签；表单无 action。
3. ui/*.js / styles.css：无 eval / new Function / innerHTML / document.write / fetch / XHR /
   WebSocket / localStorage / postMessage 等；无远程 URL（内联 SVG 命名空间除外）；
   不使用 fs/hotkey/audio/openExternal/dialog/events/surface；只出现允许清单中的平台路径与已声明 scope；
   引用到的 DOM id 都存在于 HTML（动态 retry-countdown 除外）。
4. zip（--zip）：仅 manifest.json + ui/**（README/tools 不在包内）；与源文件逐字节一致；
   无路径穿越/符号链接/可执行扩展名/重复条目；打印 zip SHA-256。

用法（在样例目录执行）：
    python tools/build_zip.py
    python tools/check_static.py --zip dist/sample-sidebar-api.zip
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

EXPECTED_ID = "official.sample-sidebar-api"
EXPECTED_VERSION = "1.0.0"
EXPECTED_ICON = "ui/icon.svg"  # 自定义图标（纯静态 SVG；≤256 KiB）
EXPECTED_SCOPES = {"platform.me.read", "platform.characters.read", "platform.esi.read"}
EXPECTED_CAPABILITIES = {"notify.send"}
EXPECTED_ENDPOINTS = {
    "me": "/me",
    "permissions": "/me/permissions",
    "myReports": "/characters/reports/me",
    "adminReports": "/characters/reports",
    "esiCharacterPrefix": "/esi/characters/",
}
EXPECTED_PREF_KEYS = {"compact", "refreshSeconds", "theme", "notifyOnSave"}
EXPECTED_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; "
    "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; "
    "frame-src 'none'; worker-src 'none'"
)
DYNAMIC_IDS = {"retry-countdown"}  # app.js 在限流警报中动态创建
MAX_SAFE_INTEGER = 2**53 - 1
SVG_NS = "http://www.w3.org/2000/svg"

FORBIDDEN_TAGS = {"iframe", "frame", "frameset", "object", "embed", "base", "applet", "portal"}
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
    (r"\blocalStorage\b", "localStorage（跳过 host.kv）"),
    (r"\bsessionStorage\b", "sessionStorage"),
    (r"\bdocument\.cookie\b", "document.cookie"),
    (r"\bpostMessage\b", "postMessage"),
    (r"\bjavascript\s*:", "javascript: URL"),
    (r"\bBearer\s+[A-Za-z0-9._~+/=-]+", "疑似 Bearer 凭据"),
    (r"\baccess_token\b|\brefresh_token\b", "疑似 token 字段"),
    (r"\bhost\.(fs|hotkey|audio|openExternal|dialog|events|surface)\b", "未声明/未使用的宿主能力"),
    (r"window\.ybbubbleHost\.", "直接调用 window.ybbubbleHost.*（应只经 Core）"),
]
EXECUTABLE_EXTENSIONS = {
    "exe", "dll", "so", "dylib", "com", "msi", "msix", "appx", "bat", "cmd", "ps1",
    "ps1xml", "vbs", "vbe", "wsf", "wsh", "scr", "jar", "sys", "drv", "sh", "bash",
    "zsh", "py", "node",
}


class CheckError(Exception):
    pass


class Report:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.lines: list[str] = []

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
    raise CheckError(f"manifest.json 禁止浮点数：{text}")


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
    # 校验：规范化序列化重新解析后与原对象一致（防止 Python 序列化引入差异）
    if json.loads(normalized) != manifest:
        raise CheckError("manifest 规范化往返不一致")

    def expect(condition: bool, message: str) -> None:
        if not condition:
            report.error(f"manifest: {message}")

    expect(manifest.get("schemaVersion") == "1.0", "schemaVersion 必须为 '1.0'")
    expect(manifest.get("apiVersion") == "1.0", "apiVersion 必须为 '1.0'")
    expect(manifest.get("id") == EXPECTED_ID, f"id 必须为 {EXPECTED_ID}")
    expect(manifest.get("version") == EXPECTED_VERSION, f"version 必须为 {EXPECTED_VERSION}")
    expect(manifest.get("entry") == "ui/index.html", "entry 必须为 ui/index.html")
    expect(manifest.get("icon") == EXPECTED_ICON, f"icon 必须为 {EXPECTED_ICON}（自定义图标）")
    expect(manifest.get("logic") is None, "logic 必须为 null（纯 UI zip）")
    expect(manifest.get("publisher") == {"id": "official"}, "publisher 必须为 {id: 'official'}")
    expect(isinstance(manifest.get("name"), str) and bool(str(manifest.get("name")).strip()), "name 不能为空")
    expect(isinstance(manifest.get("description"), str) and bool(manifest.get("description")), "description 应存在")
    expect(isinstance(manifest.get("author"), str) and bool(manifest.get("author")), "author 应存在")
    expect(isinstance(manifest.get("license"), str) and bool(manifest.get("license")), "license 应存在")
    ui = manifest.get("ui")
    expect(isinstance(ui, dict) and ui.get("dir") in ("ui", "ui/"), "ui.dir 仅允许 'ui' 或 'ui/'")
    surfaces = manifest.get("surfaces")
    expect(isinstance(surfaces, dict) and set(surfaces.keys()) == {"sidebar"}, "surfaces 只声明 sidebar（本题仅侧栏）")
    if isinstance(surfaces, dict):
        sidebar = surfaces.get("sidebar")
        expect(isinstance(sidebar, list) and len(sidebar) == 1, "surfaces.sidebar 必须恰有 1 项")
        if isinstance(sidebar, list) and len(sidebar) == 1 and isinstance(sidebar[0], dict):
            expect(sidebar[0].get("id") == "main", "sidebar id 必须为 'main'")
            expect(isinstance(sidebar[0].get("title"), str) and bool(sidebar[0].get("title")), "sidebar title 不能为空")
    expect(manifest.get("platformScopes") == ["platform.me.read", "platform.characters.read", "platform.esi.read"], "platformScopes 必须恰为 3 个只读域（按序）")
    expect(manifest.get("capabilities") == ["notify.send"], "capabilities 只声明 notify.send（不声明 hotkey/audio/file/external）")
    expect(manifest.get("origins") == [], "origins 必须为空（平台 API 经 host 代理，不直连外部）")
    expect(manifest.get("hotkeys") == [], "hotkeys 必须为空")
    expect(manifest.get("events") == [], "events 必须为空")
    notifications = manifest.get("notifications")
    expect(isinstance(notifications, dict) and notifications.get("enabled") is True, "notifications.enabled 应为 true")
    settings = manifest.get("settings")
    schema = settings.get("schema") if isinstance(settings, dict) else None
    props = schema.get("properties") if isinstance(schema, dict) else None
    expect(isinstance(props, dict) and set(props.keys()) == EXPECTED_PREF_KEYS, "settings.schema.properties 应与 KV 偏好字段一致")
    if isinstance(props, dict):
        refresh = props.get("refreshSeconds", {})
        expect(isinstance(refresh, dict) and refresh.get("type") == "integer" and refresh.get("minimum") == 0 and refresh.get("maximum") == 3600 and refresh.get("default") == 60, "refreshSeconds schema（integer 0..3600 默认 60）不符")
        theme = props.get("theme", {})
        expect(isinstance(theme, dict) and theme.get("enum") == ["auto", "light", "dark"] and theme.get("default") == "auto", "theme schema（enum auto/light/dark 默认 auto）不符")
        compact = props.get("compact", {})
        expect(isinstance(compact, dict) and compact.get("type") == "boolean" and compact.get("default") is False, "compact schema 不符")
        notify = props.get("notifyOnSave", {})
        expect(isinstance(notify, dict) and notify.get("type") == "boolean" and notify.get("default") is False, "notifyOnSave schema 不符")
    allowed_top = {
        "schemaVersion", "apiVersion", "id", "name", "version", "minClientVersion", "description",
        "author", "publisher", "license", "entry", "icon", "ui", "logic", "surfaces", "platformScopes",
        "capabilities", "origins", "hotkeys", "events", "notifications", "settings",
    }
    unknown = set(manifest.keys()) - allowed_top
    expect(not unknown, f"出现预期外顶层字段：{sorted(unknown)}")
    if isinstance(manifest.get("minClientVersion"), str):
        expect(re.fullmatch(r"\d+\.\d+\.\d+", str(manifest["minClientVersion"])) is not None, "minClientVersion 应为 SemVer")
    report.ok(f"manifest 字段/枚举/schema 校验通过（id={manifest.get('id')} v{manifest.get('version')}，仅 sidebar，scopes=3，capabilities=1，origins=0）")
    return manifest, raw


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
            report.ok("CSP meta 与约定 CSP（无 origins）逐项一致")
    if any(m.get("http-equiv", "").lower() == "refresh" for m in parser.metas):
        report.error("不允许 meta refresh")
    # 表单提交：插件页面 CSP 为 form-action 'none'，侧栏 sandbox iframe 也没有 allow-forms。
    # <form> 仅可作为本地布局容器（无 action）；不允许 type="submit" 控件、submit 事件监听或脚本提交，
    # 且所有 <button> 必须显式 type="button"（<form> 内不写 type 的按钮默认就是 submit）。
    js_text = "\n".join(p.read_text(encoding="utf-8") for p in sorted(UI_DIR.glob("*.js")))
    submit_controls = re.findall(r"<\s*(?:button|input)\b[^>]*\btype\s*=\s*(?:\"submit\"|'submit'|submit\b)", html, re.I)
    submit_js = re.findall(r"addEventListener\(\s*['\"]submit['\"]|\.\s*(?:requestSubmit|submit)\s*\(|\bonsubmit\s*=", js_text)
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
            "<form> 仅本地布局、无 action；符合 CSP form-action 'none'）"
        )

    # script / style 引用
    if parser.inline_scripts:
        report.error(f"存在 inline script：{parser.inline_scripts[0][:60]!r}")
    if parser.events:
        report.error(f"存在 inline 事件处理器：{parser.events[:5]}")
    for tag in parser.tags:
        if tag in FORBIDDEN_TAGS:
            report.error(f"不允许的标签：<{tag}>")
    if parser.style_attr_count:
        report.info(f"inline style 属性数量：{parser.style_attr_count}（CSP 允许 style-src 'unsafe-inline'；本样例默认 0）")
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
    if script_srcs != ["./core.js", "./app.js"]:
        report.error(f"script 引用应为 ['./core.js', './app.js']（外部脚本、顺序固定），实际 {script_srcs}")
    else:
        report.ok("脚本均为外部本地文件：./core.js、./app.js（无 inline script / 事件处理器）")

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
            report.error(f"不允许 <a href> 导航（外链仅 host.openExternal；本样例未声明）：{value!r}")
    forms = [t for t in parser.tags if t == "form"]
    if forms:
        for tag, key, value in parser.urls:
            if tag == "form" and key in ("action", "formaction") and value:
                report.error("form 不允许 action")
        report.ok("表单无 action（纯本地交互）")

    # id 引用
    duplicates = [key for key, count in parser.id_counts.items() if count > 1]
    if duplicates:
        report.error(f"HTML id 重复：{duplicates}")
    app_js = (UI_DIR / "app.js").read_text(encoding="utf-8")
    referenced = set(re.findall(r"(?:byId|getElementById)\(\s*['\"]([^'\"]+)['\"]\s*\)", app_js))
    missing = sorted(referenced - set(parser.ids) - DYNAMIC_IDS)
    if missing:
        report.error(f"app.js 引用了 HTML 中不存在的 id：{missing}")
    else:
        report.ok(f"app.js 引用的 {len(referenced - DYNAMIC_IDS)} 个静态 DOM id 全部存在（另有动态 id：{sorted(referenced & DYNAMIC_IDS)}）")
    for tag, key, target in parser.attr_refs:
        if target not in parser.ids:
            report.error(f"<{tag} {key}> 引用了不存在的 id：{target}")
    if manifest.get("id") == EXPECTED_ID:
        report.ok(f"HTML 标题/语言就绪（lang={re.search(r'<html[^>]*lang=\"([^\"]+)\"', html).group(1) if re.search(r'<html[^>]*lang=\"([^\"]+)\"', html) else '?'}）")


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


def strip_svg_namespace(text: str) -> str:
    return text.replace(SVG_NS, "")


def check_ui_code(report: Report, manifest: dict[str, object]) -> None:
    js_files = sorted(UI_DIR.glob("*.js"))
    if [p.name for p in js_files] != ["app.js", "core.js"]:
        report.error(f"ui 下应为 app.js/core.js 两个 JS，实际 {[p.name for p in js_files]}")
    all_js = "\n".join(p.read_text(encoding="utf-8") for p in js_files)
    all_css = "\n".join(p.read_text(encoding="utf-8") for p in UI_DIR.glob("*.css"))
    core_js = (UI_DIR / "core.js").read_text(encoding="utf-8")

    for pattern, label in FORBIDDEN_JS_PATTERNS:
        for path in js_files:
            text = path.read_text(encoding="utf-8")
            match = re.search(pattern, text)
            if match:
                line = text.count("\n", 0, match.start()) + 1
                report.error(f"{path.name}:{line} 命中禁止模式（{label}）：{match.group(0)!r}")
    report.ok("JS 扫描：无 eval / new Function / innerHTML / document.write / fetch / XHR / WebSocket / localStorage / postMessage / javascript: / 凭据字面量")

    # 远程资源
    clean_js = strip_svg_namespace(all_js)
    clean_css = strip_svg_namespace(all_css)
    for label, text in (("JS", clean_js), ("CSS", clean_css)):
        match = re.search(r"https?://[^\s'\")]+", text)
        if match:
            report.error(f"{label} 中出现远程 URL：{match.group(0)}")
    if re.search(r"@import\b", all_css):
        report.error("CSS 不允许 @import")
    for match in re.finditer(r"url\(\s*['\"]?([^)'\"]+)", all_css):
        value = match.group(1)
        if value.startswith("data:"):
            continue
        if value.startswith(("http://", "https://", "//")):
            report.error(f"CSS 中出现远程 url()：{value}")
        else:
            report.error(f"CSS 中出现 url() 引用（本样例应无外部资源）：{value}")
    report.ok("静态资源扫描：无远程 URL / @import / 外部字体；仅内联 SVG 命名空间常量（非网络请求）")

    # 平台端点
    endpoint_match = re.search(r"var PLATFORM_ENDPOINTS = Object\.freeze\(\{(.*?)\}\);", core_js, re.S)
    if not endpoint_match:
        report.error("core.js 未找到 PLATFORM_ENDPOINTS 常量")
    else:
        actual = dict(re.findall(r"(\w+):\s*'([^']*)'", endpoint_match.group(1)))
        if actual != EXPECTED_ENDPOINTS:
            report.error(f"PLATFORM_ENDPOINTS 与预期允许清单端点不一致：{actual}")
        else:
            report.ok("平台端点常量与允许清单一致：/me、/me/permissions、/characters/reports/me、/characters/reports、/esi/characters/{id}（不含 /characters/enrich 等未用端点）")
    literal_paths = set(re.findall(r"['\"](/[A-Za-z0-9_./{}-]*)['\"]", core_js))
    unexpected_paths = sorted(literal_paths - set(EXPECTED_ENDPOINTS.values()))
    if unexpected_paths:
        report.error(f"core.js 出现允许清单外的路径字面量：{unexpected_paths}")
    else:
        report.info(f"core.js 路径字面量均在允许清单：{sorted(literal_paths)}")
    if "platform.request" not in core_js:
        report.error("core.js 未调用 platform.request")

    # scopes（精确匹配 platform.<me|characters|esi>.read，排除 platform.request 等方法名）
    scope_literals = set(re.findall(r"['\"](platform\.(?:me|characters|esi)\.read)['\"]", all_js))
    if scope_literals != EXPECTED_SCOPES:
        report.error(f"UI 代码中的 scope 与 manifest 不一致：{sorted(scope_literals)}")
    else:
        report.ok("UI 代码只引用 3 个已声明 scope：platform.me.read / platform.characters.read / platform.esi.read")
    if set(scope_literals) - set(manifest.get("platformScopes", [])):
        report.error("UI 引用了 manifest 未声明的 scope")

    # 能力使用（只允许 notify.send / kv / platform / log / getContext）
    for capability in ("notify.send", "kv.get", "kv.set", "kv.onChange", "platform.request", "getContext"):
        if capability not in all_js:
            report.error(f"UI 未使用预期桥方法：{capability}")
    for forbidden in ("host.fs", "host.hotkey", "host.audio", "host.openExternal", "host.dialog", "host.events", "host.surface"):
        if forbidden in all_js:
            report.error(f"UI 使用了未声明/未使用的宿主能力：{forbidden}")
    if "host.kv.set" not in all_js or "host.kv.get" not in all_js:
        report.error("KV 设置未同时使用 kv.get / kv.set")
    report.ok("宿主桥使用面：platform.request、kv.get/set/onChange、notify.send、log、getContext（与 manifest 能力/scope 对齐）")

    # 字体/图片
    if re.search(r"<img\b", (UI_DIR / "index.html").read_text(encoding="utf-8")):
        report.info("HTML 使用了 <img>（需确保为本地资源）")

    # 读取 README/tools 存在性
    for rel in ("README.md", "tools/build_zip.py", "tools/check_static.py"):
        if not (SAMPLE_ROOT / rel).is_file():
            report.error(f"缺少样例文件：{rel}")
    if (SAMPLE_ROOT / "README.md").is_file():
        report.ok("样例说明与构建/自检脚本齐全（README.md、tools/）")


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
            report.ok("zip 顶层严格允许清单：仅 manifest.json + ui/**；README/tools 未入包")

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

        # 逐字节与源文件比较
        for name in sorted(expected_names & set(names)):
            source = MANIFEST_PATH if name == "manifest.json" else expected_files[name]
            if zf.read(name) != source.read_bytes():
                report.error(f"zip 条目与源文件不一致：{name}")
        if not extras and not missing:
            report.ok(f"zip 条目与源文件逐字节一致（{len(expected_names)} 个文件）")
        if "manifest.json" in names and zf.read("manifest.json") != manifest_raw:
            report.error("zip 内 manifest.json 与源 manifest.json 不一致")

    report.ok(f"zip sha256：{zip_sha}")
    report.info(f"zip 路径：{zip_path}；大小：{len(data)} bytes")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="sample-sidebar-api 静态检查 + manifest/zip 校验")
    parser.add_argument("--zip", type=Path, default=None, help="同时校验构建出的 zip（建议传 dist/sample-sidebar-api.zip）")
    args = parser.parse_args(argv)
    report = Report()
    report.zip_path = args.zip.resolve() if args.zip else None
    try:
        manifest, manifest_raw = load_manifest(report)
        check_html(report, manifest)
        check_ui_code(report, manifest)
        check_icon(report)
        if report.zip_path is not None:
            if not report.zip_path.is_file():
                report.error(f"--zip 路径不存在：{report.zip_path}")
            else:
                check_zip(report, manifest, manifest_raw)
        else:
            report.info("未传 --zip：仅做源码静态检查（可传 --zip dist/sample-sidebar-api.zip 一并校验 zip）")
    except CheckError as exc:
        report.error(str(exc))
    return report.summary()


if __name__ == "__main__":
    sys.exit(main())
