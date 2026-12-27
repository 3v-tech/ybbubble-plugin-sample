#!/usr/bin/env python3
"""sample-capabilities 静态检查（纯标准库）。

检查项：
  A. manifest：字段 / 五项能力 / 两个 surface / 两个热键 / notifications / settings；
     安全默认（无 origins、无 platformScopes、无 events、logic=null）；严格 JSON；
     与 ui/core.js 的 HOTKEYS / 音频资源常量对齐；
  B. index.html：CSP 与约定逐项一致；仅外部本地脚本/样式；无 inline script / 事件属性 /
     javascript: / 远程资源 / 表单 action / iframe；静态 DOM id 与 app.js 的 byId 引用一致；
  C. ui/*.js：无 eval / new Function / innerHTML / document.write / fetch / XHR / WebSocket /
     localStorage / postMessage / window.open；无远程 URL（仅允许示例链接与 SVG 命名空间）；
     宿主桥只使用声明的 5 项能力 + fs / surface / kv / log / getContext；
  D. 音频：ui/assets/*.wav 为合法 RIFF/WAVE、16-bit PCM、单声道、16 kHz，时长与 core.js 常量一致；
  E. 源码 / 构建 / 自检 / 音频生成脚本齐全；
  F. zip（--zip）：顶层严格允许清单、仅 manifest.json + ui/**、与源逐字节一致、无目录/符号链接、
     无 README/tools、打印 zip SHA-256。

用法（在样例目录执行）：
    python tools/build_zip.py
    python tools/check_static.py --zip dist/sample-capabilities.zip
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import struct
import sys
import zipfile
from html.parser import HTMLParser
from pathlib import Path

SAMPLE_ROOT = Path(__file__).resolve().parent.parent
UI_DIR = SAMPLE_ROOT / "ui"
MANIFEST_PATH = SAMPLE_ROOT / "manifest.json"

EXPECTED_ID = "official.sample-capabilities"
EXPECTED_NAME = "系统能力演示"
EXPECTED_VERSION = "1.0.0"
EXPECTED_ICON = "ui/icon.svg"  # 自定义图标（纯静态 SVG；≤256 KiB）
EXPECTED_CAPABILITIES = ["notify.send", "hotkey.global", "external.open", "file.pickRead", "audio.play"]
EXPECTED_HOTKEYS = [
    ("notify-demo", "Ctrl+Shift+F10"),
    ("toggle-play", "Ctrl+Shift+F9"),
]
EXPECTED_FILES = {
    "manifest.json",
    "ui/index.html",
    "ui/styles.css",
    "ui/core.js",
    "ui/app.js",
    "ui/icon.svg",
    "ui/assets/chime.wav",
    "ui/assets/beep.wav",
}
EXPECTED_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; "
    "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; "
    "frame-src 'none'; worker-src 'none'"
)
SVG_NS = "http://www.w3.org/2000/svg"
ALLOWED_EXTERNAL_URLS = {"https://www.eveonline.com", "https://esi.evetech.net/ui/"}
ALLOWED_SCRIPT_SRC = ["./core.js", "./app.js"]
ALLOWED_LINK_HREF = ["./styles.css"]
FORBIDDEN_TAGS = {"iframe", "frame", "frameset", "object", "embed", "base", "applet", "portal", "form", "audio", "video", "source"}
URL_ATTRS = ("src", "href", "action", "formaction", "poster", "data", "background", "srcset", "xlink:href")
# 插件包禁止的可执行 / 脚本载体扩展名（UI 的 .js 是 Web 资源，不在此列；.exe/.dll/.bat/.ps1 等禁止）。
EXECUTABLE_EXTENSIONS = {
    "exe", "dll", "bat", "cmd", "com", "msi", "scr", "ps1", "psm1", "vbs", "vbe", "jse", "wsf", "wsh", "hta",
    "jar", "so", "dylib", "app", "sh", "bash", "zsh", "py", "pyw", "lnk", "reg", "cpl", "pif", "gadget", "msc",
}


class CheckError(Exception):
    pass


class Report:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.infos: list[str] = []

    def ok(self, message: str) -> None:
        print(f"[OK] {message}")

    def info(self, message: str) -> None:
        self.infos.append(message)
        print(f"[INFO] {message}")

    def fail(self, message: str) -> None:
        self.errors.append(message)
        print(f"[FAIL] {message}")

    def expect(self, condition: bool, message: str) -> None:
        if condition:
            self.ok(message)
        else:
            self.fail(message)


# ── manifest 解析（严格：无重复键 / 无浮点 / 无控制字符） ─────────────────────────
def reject_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise CheckError(f"manifest 重复键：{key}")
        result[key] = value
    return result


def reject_float(text: str):
    raise CheckError(f"manifest 不允许浮点数：{text}")


def reject_constant(text: str):
    raise CheckError(f"manifest 不允许常量：{text}")


def parse_manifest() -> tuple[dict, bytes]:
    raw = MANIFEST_PATH.read_bytes()
    text = raw.decode("utf-8")
    if raw.startswith(b"\xef\xbb\xbf"):
        raise CheckError("manifest 不允许 BOM")
    obj = json.loads(text, object_pairs_hook=reject_duplicate_keys, parse_float=reject_float, parse_constant=reject_constant)
    if not isinstance(obj, dict):
        raise CheckError("manifest 顶层必须是 object")
    return obj, raw


def check_manifest(report: Report) -> tuple[dict, bytes]:
    manifest, raw = parse_manifest()
    report.ok("manifest 严格 JSON 解析通过（无重复键/浮点/控制字符）")

    expected_scalars = {
        "schemaVersion": "1.0",
        "apiVersion": "1.0",
        "id": EXPECTED_ID,
        "name": EXPECTED_NAME,
        "version": EXPECTED_VERSION,
        "entry": "ui/index.html",
        "logic": None,
    }
    for key, want in expected_scalars.items():
        report.expect(manifest.get(key) == want, f"manifest.{key} == {want!r}（实际 {manifest.get(key)!r}）")
    report.expect(manifest.get("icon") == EXPECTED_ICON, f"manifest.icon == {EXPECTED_ICON!r}（自定义图标）")
    report.expect(manifest.get("publisher") == {"id": "official"}, "manifest.publisher.id == 'official'")
    report.expect(bool(manifest.get("author")), "manifest.author 非空")
    report.expect(manifest.get("license") == "Proprietary", "manifest.license == 'Proprietary'")
    report.expect(manifest.get("ui") == {"dir": "ui/"}, "manifest.ui.dir == 'ui/'")
    report.expect(manifest.get("capabilities") == EXPECTED_CAPABILITIES, "manifest.capabilities 全 5 项且顺序符合预期")
    report.expect(manifest.get("platformScopes") == [], "manifest.platformScopes == []（纯 UI，不申请平台 scope）")
    report.expect(manifest.get("origins") == [], "manifest.origins == []（无直连网络）")
    report.expect(manifest.get("events") == [], "manifest.events == []（不订阅本地事件）")

    surfaces = manifest.get("surfaces", {})
    sidebar = surfaces.get("sidebar", [])
    window = surfaces.get("window", [])
    overlay = surfaces.get("overlay", [])
    report.expect(
        sidebar == [{"id": "main", "title": "能力演示"}],
        f"surfaces.sidebar == [{{id:'main', title:'能力演示'}}]（实际 {sidebar!r}）",
    )
    report.expect(
        window == [{"id": "main", "title": "系统能力演示", "multiOpen": True}],
        f"surfaces.window == [{{id:'main', title:'系统能力演示', multiOpen:true}}]（实际 {window!r}）",
    )
    report.expect(overlay == [], "surfaces.overlay == []")

    hotkeys = manifest.get("hotkeys", [])
    actual_hotkeys = [(item.get("id"), item.get("default")) for item in hotkeys]
    report.expect(actual_hotkeys == EXPECTED_HOTKEYS, f"hotkeys 为 2 个声明：{EXPECTED_HOTKEYS}（实际 {actual_hotkeys}）")
    for item in hotkeys:
        purpose = item.get("purpose", "")
        report.expect(isinstance(purpose, str) and 0 < len(purpose) <= 200, f"hotkey {item.get('id')} purpose 非空且 ≤200 字符")
        chord = item.get("default", "")
        report.expect(
            bool(re.match(r"^(Ctrl|Alt|Shift|Win)(\+(Ctrl|Alt|Shift|Win))*\+[A-Za-z0-9]+$", chord)),
            f"hotkey {item.get('id')} 默认键 {chord!r} 为 修饰键+主键 形式",
        )
        reserved = {
            "Alt+F4", "Alt+Tab", "Alt+Shift+Tab", "Alt+Esc", "Alt+Space", "Ctrl+Alt+Delete", "Ctrl+Shift+Esc", "Ctrl+Esc", "Ctrl+Alt+Tab",
            "Win+L", "Win+D", "Win+E", "Win+R", "Win+I", "Win+S", "Win+A", "Win+X", "Win+Tab", "Win+Space", "Win+Shift+S", "Ctrl+Win+D",
        }
        report.expect(chord not in reserved, f"hotkey {item.get('id')} 默认键 {chord} 不在系统保留 / 常用键清单")
    report.expect(all(item.get("id") != "notify-demo" or "通知" in item.get("purpose", "") for item in hotkeys), "notify-demo purpose 说明为通知演示")
    report.expect(all(item.get("id") != "toggle-play" or "音频" in item.get("purpose", "") for item in hotkeys), "toggle-play purpose 说明为音频播放/停止")

    notifications = manifest.get("notifications", {})
    report.expect(notifications.get("enabled") is True, "notifications.enabled == true")
    report.expect(isinstance(notifications.get("purpose"), str) and len(notifications.get("purpose", "")) > 0, "notifications.purpose 非空")

    settings = manifest.get("settings", {})
    schema = settings.get("schema", {}) if isinstance(settings, dict) else {}
    props = schema.get("properties", {}) if isinstance(schema, dict) else {}
    report.expect(
        props.get("theme", {}).get("enum") == ["auto", "light", "dark"] and props.get("theme", {}).get("default") == "auto",
        "settings.schema.properties.theme: auto/light/dark，默认 auto",
    )
    report.expect(
        props.get("sound", {}).get("enum") == ["chime", "beep"] and props.get("sound", {}).get("default") == "chime",
        "settings.schema.properties.sound: chime/beep，默认 chime",
    )

    # 未声明未使用能力 / 未使用 scope
    allowed_caps = set(EXPECTED_CAPABILITIES)
    report.expect(set(manifest.get("capabilities", [])) <= allowed_caps, "capabilities 仅允许清单中的 5 项（未知能力被 manifest 校验拒绝）")

    core = (UI_DIR / "core.js").read_text(encoding="utf-8")
    for hotkey_id, default in EXPECTED_HOTKEYS:
        report.expect(
            f"id: '{hotkey_id}'" in core and f"default: '{default}'" in core,
            f"core.js HOTKEYS 与 manifest 对齐：{hotkey_id} → {default}",
        )
    for asset in ("chime", "beep"):
        report.expect(f"path: 'assets/{asset}.wav'" in core, f"core.js AUDIO_ASSETS 引用 ui/assets/{asset}.wav")
    for const, value in (
        ("NOTIFY_TITLE_MAX", "100"),
        ("NOTIFY_BODY_MAX", "500"),
        ("EXTERNAL_URL_MAX", "2048"),
        ("PICK_MAX_FILES", "4"),
        ("PICK_MAX_FILE_BYTES", "16 * 1024 * 1024"),
    ):
        report.expect(re.search(rf"var {const} = {re.escape(value)};", core) is not None, f"core.js {const} == {value}")
    report.expect("AUDIO_DATA_PATH = 'audio/demo-tone.wav'" in core, "core.js plugin-data 音频演示路径 = audio/demo-tone.wav")
    return manifest, raw


# ── HTML 解析 ────────────────────────────────────────────────────────────────
class PageParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tags: list[tuple[str, dict[str, str]]] = []
        self.ids: set[str] = set()
        self.scripts: list[dict] = []
        self.links: list[dict] = []
        self.metas: list[dict] = []
        self.anchors: list[dict] = []
        self.forms: list[dict] = []
        self.styles_inline: list[str] = []
        self._in_script = False
        self._current_script: dict | None = None
        self._in_style = False
        self._current_style: list[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        attr = {key.lower(): (value if value is not None else "") for key, value in attrs}
        self.tags.append((tag.lower(), attr))
        if "id" in attr:
            self.ids.add(attr["id"])
        if tag.lower() == "script":
            self._current_script = attr
            self._in_script = True
        elif tag.lower() == "link":
            self.links.append(attr)
        elif tag.lower() == "meta":
            self.metas.append(attr)
        elif tag.lower() == "a":
            self.anchors.append(attr)
        elif tag.lower() == "form":
            self.forms.append(attr)
        elif tag.lower() == "style":
            self._in_style = True
            self._current_style = []

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "script" and self._in_script:
            self.scripts.append({"attrs": self._current_script or {}, "text": ""})
            self._current_script = None
            self._in_script = False
        elif tag.lower() == "style" and self._in_style:
            self.styles_inline.append("".join(self._current_style))
            self._in_style = False

    def handle_data(self, data: str) -> None:
        if self._in_script and self._current_script is not None:
            # 保留脚本内容，供 inline 检查；允许空白（但 <script> 无内容也应无 src）
            self._current_script.setdefault("_data", "")
            self._current_script["_data"] += data
        elif self._in_style:
            self._current_style.append(data)


def check_html(report: Report, manifest: dict) -> None:
    html_path = UI_DIR / "index.html"
    html = html_path.read_text(encoding="utf-8")
    parser = PageParser()
    parser.feed(html)
    parser.close()

    csp_meta = [meta.get("content", "") for meta in parser.metas if meta.get("http-equiv", "").lower() == "content-security-policy"]
    report.expect(len(csp_meta) == 1, f"index.html 有且仅有 1 个 CSP meta（实际 {len(csp_meta)}）")
    if csp_meta:
        report.expect(csp_meta[0] == EXPECTED_CSP, "CSP meta 与约定（origins 为空）逐字符一致")
        report.expect("connect-src 'none'" in csp_meta[0], "CSP connect-src 'none'（插件页面无直连网络）")
        report.expect("script-src 'self'" in csp_meta[0], "CSP script-src 'self'（无 inline / eval）")

    report.expect(not parser.anchors, f"无 <a> 标签（外链只用按钮 + host.openExternal；实际 {len(parser.anchors)} 个）")
    report.expect(not parser.forms, f"无 <form>（form-action 'none'；实际 {len(parser.forms)} 个）")

    bad_tags = [tag for tag, _ in parser.tags if tag in FORBIDDEN_TAGS]
    report.expect(not bad_tags, f"无 iframe/object/embed/base/form/audio/video 等危险标签（实际 {bad_tags}）")
    report.expect(not parser.styles_inline, "无内联 <style> 块（样式全部在 ./styles.css；CSP 虽允许 inline style）")
    report.expect("meta refresh" not in html.lower() and 'http-equiv="refresh"' not in html.lower(), "无 meta refresh")

    # 脚本：只允许外链本地 ./core.js、./app.js；禁止 inline
    script_srcs = [script["attrs"].get("src", "") for script in parser.scripts]
    report.expect(script_srcs == ALLOWED_SCRIPT_SRC, f"脚本仅外部本地文件 {ALLOWED_SCRIPT_SRC}（实际 {script_srcs}）")
    inline = [script["attrs"].get("_data", "") for script in parser.scripts if not script["attrs"].get("src")]
    report.expect(not inline, "无 inline <script>（含无 src 的空脚本）")
    report.expect(all("defer" in script["attrs"] for script in parser.scripts), "两个外部脚本均带 defer")
    report.expect("type=\"module\"" not in html and "type='module'" not in html, "未使用 ES module / import()")

    link_hrefs = [link.get("href", "") for link in parser.links]
    report.expect(link_hrefs == ALLOWED_LINK_HREF, f"样式仅外部本地 ./styles.css（实际 {link_hrefs}）")
    report.expect(all(link.get("rel") == "stylesheet" for link in parser.links), "link 仅 stylesheet，无 preload/icon/远程字体")

    # 事件处理器属性 / javascript: / 内联 style 属性（允许但不使用）
    inline_handlers = []
    for tag, attrs in parser.tags:
        for name, value in attrs.items():
            if name.startswith("on"):
                inline_handlers.append(f"{tag}[{name}]")
            if "javascript:" in value.lower():
                inline_handlers.append(f"{tag}[{name}=javascript:]")
            if name == "style":
                inline_handlers.append(f"{tag}[style]")
    report.expect(not inline_handlers, f"无 inline 事件属性 / javascript: / style 属性（实际 {inline_handlers}）")

    # 所有 URL 类属性仅允许本地相对资源 + 两个示例外链（data-url）
    allowed_url_attrs = {"styles.css", "core.js", "app.js"}
    bad_urls = []
    for tag, attrs in parser.tags:
        for name in URL_ATTRS:
            if name in attrs and attrs[name]:
                value = attrs[name]
                if value in ALLOWED_EXTERNAL_URLS:
                    continue
                if value.startswith("./") and value[2:] in allowed_url_attrs:
                    continue
                bad_urls.append(f"{tag}[{name}={value}]")
    report.expect(not bad_urls, f"HTML 资源引用仅本地相对路径 / 两个示例链接（实际非法：{bad_urls}）")

    # 外链只通过 data-url + JS 调 openExternal，不直接 href
    data_urls = {attrs.get("data-url") for _, attrs in parser.tags if attrs.get("data-url")}
    report.expect(data_urls == ALLOWED_EXTERNAL_URLS, f"示例外链按钮 data-url 为 {sorted(ALLOWED_EXTERNAL_URLS)}（实际 {sorted(data_urls)}）")

    # 表单控件无 form；按钮默认 type=button
    buttons = [(tag, attrs) for tag, attrs in parser.tags if tag == "button"]
    bad_buttons = [attrs.get("id", "(no id)") for _, attrs in buttons if attrs.get("type") != "button"]
    report.expect(not bad_buttons, f"所有 <button> 均显式 type=\"button\"（否则默认 submit；实际异常 {bad_buttons}）")
    report.expect(len(buttons) >= 20, f"交互按钮数量合理（{len(buttons)} 个）")

    # 静态 id 与 app.js 的 byId 引用
    app = (UI_DIR / "app.js").read_text(encoding="utf-8")
    core = (UI_DIR / "core.js").read_text(encoding="utf-8")
    referenced = set(re.findall(r"byId\('([a-zA-Z0-9_-]+)'\)", app))
    referenced |= set(re.findall(r"getElementById\('([a-zA-Z0-9_-]+)'\)", app))
    missing_ids = sorted(referenced - parser.ids)
    report.expect(not missing_ids, f"app.js 引用的 {len(referenced)} 个 DOM id 全部存在于 index.html（缺失：{missing_ids}）")
    report.expect("alert-icon" in parser.ids, "存在 alert-icon（警报图标）")

    # 表单提交：插件页面 CSP 为 form-action 'none'，侧栏 sandbox iframe 也没有 allow-forms。
    # 本样例不允许 <form>；同时不允许 type="submit" 控件、submit 事件监听或脚本提交（保存/提交用按钮 click）。
    submit_controls = [
        attrs.get("id", "(no id)")
        for tag, attrs in parser.tags
        if tag in ("button", "input") and attrs.get("type", "").lower() == "submit"
    ]
    submit_js = re.findall(
        r"addEventListener\(\s*['\"]submit['\"]|\.\s*(?:requestSubmit|submit)\s*\(|\bonsubmit\s*=",
        app + "\n" + core,
    )
    report.expect(
        not submit_controls and not submit_js,
        f'无表单提交依赖（无 type="submit" 控件 / submit 监听或脚本提交；实际控件 {submit_controls}，脚本命中 {len(submit_js)} 处）',
    )

    # label for / aria-labelledby 引用
    targets = set()
    for _, attrs in parser.tags:
        if attrs.get("for"):
            targets.add(attrs["for"])
        if attrs.get("aria-labelledby"):
            targets.update(attrs["aria-labelledby"].split())
    dangling = sorted(t for t in targets if t not in parser.ids)
    report.expect(not dangling, f"label[for] / aria-labelledby 引用全部存在（悬空：{dangling}）")

    # 关键可访问性 / 语义
    for attr, value in (("aria-live", "polite"), ("role", "status"), ("role", "alert")):
        report.expect(f'{attr}="{value}"' in html, f"index.html 含 {attr}=\"{value}\"（结果/警报可被读屏播报）")
    report.expect("<html lang=\"zh-CN\">" in html, "html lang=zh-CN")
    report.expect('name="viewport"' in html, "含 viewport meta")

    # 关键交互 id
    required_ids = [
        "notify-title-input", "notify-body-input", "notify-title-count", "notify-body-count", "btn-notify-send", "notify-result",
        "hotkey-declared", "hotkey-list", "btn-hotkey-register", "btn-hotkey-refresh", "btn-open-window", "btn-open-sidebar",
        "hotkey-result", "surface-result", "hotkey-trigger-log", "hotkey-trigger-empty",
        "external-url", "btn-external-open", "external-result",
        "pick-multiple", "pick-accept", "btn-pick-files", "pick-result", "pick-files",
        "fs-path", "fs-content", "fs-dir", "btn-fs-write", "btn-fs-read", "btn-fs-delete", "btn-fs-mkdir", "btn-fs-list",
        "fs-result", "fs-entries", "fs-preview", "fs-preview-wrap", "fs-preview-meta", "fs-output",
        "audio-asset", "btn-audio-play", "btn-audio-stop", "btn-audio-data-demo", "audio-state", "audio-result",
        "log-list", "log-empty", "btn-log-clear", "status-line", "alerts", "host-context", "theme-select",
    ]
    missing_required = [rid for rid in required_ids if rid not in parser.ids]
    report.expect(not missing_required, f"关键交互 DOM id 齐全（缺失：{missing_required}）")

    # 说明性文案（验证点：如实说明限制）
    for phrase in (
        "不限频", "勿扰", "单插件", "默认键", "冲突仲裁", "改绑", "仅支持", "https://", "只读", "16 MiB", "不暴露真实路径",
        "专属目录", "卸载默认保留", "WAV / MP3 / OGG", "单实例", "无", "真实听感", "base64 全文",
    ):
        report.expect(phrase in html, f"页面含说明要点：{phrase!r}")


# ── JS / 资源扫描 ────────────────────────────────────────────────────────────
FORBIDDEN_JS_PATTERNS = [
    (r"\beval\s*\(", "eval("),
    (r"\bnew\s+Function\b", "new Function"),
    (r"\bFunction\s*\(", "Function("),
    (r"\.innerHTML\b", "innerHTML"),
    (r"\.outerHTML\b", "outerHTML"),
    (r"\binsertAdjacentHTML\b", "insertAdjacentHTML"),
    (r"\bdocument\.write\b", "document.write"),
    (r"\bdocument\.writeln\b", "document.writeln"),
    (r"\bfetch\s*\(", "fetch("),
    (r"\bXMLHttpRequest\b", "XMLHttpRequest"),
    (r"\bWebSocket\b", "WebSocket"),
    (r"\bEventSource\b", "EventSource"),
    (r"\blocalStorage\b", "localStorage"),
    (r"\bsessionStorage\b", "sessionStorage"),
    (r"\bdocument\.cookie\b", "document.cookie"),
    (r"\bpostMessage\b", "postMessage"),
    (r"\bwindow\.open\s*\(", "window.open("),
    (r"\bwindow\.location\b", "window.location"),
    (r"\blocation\.href\b", "location.href"),
    (r"\bimport\s*\(", "import("),
    (r"\brequire\s*\(", "require("),
    (r"\bindexedDB\b", "indexedDB"),
    (r"\bjavascript:", "javascript:"),
    (r"\bdata:text/html", "data:text/html"),
    (r"\bnew\s+Worker\b", "new Worker"),
    (r"\bServiceWorker\b", "ServiceWorker"),
    (r"\bWebAssembly\b", "WebAssembly"),
    (r"\.src\s*=\s*['\"]https?:", "赋值远程 src"),
    (r"<script", "<script 字符串"),
    (r"<iframe", "<iframe 字符串"),
]


def strip_svg_namespace(text: str) -> str:
    return text.replace(SVG_NS, "")


def check_js(report: Report) -> None:
    core = (UI_DIR / "core.js").read_text(encoding="utf-8")
    app = (UI_DIR / "app.js").read_text(encoding="utf-8")
    css = (UI_DIR / "styles.css").read_text(encoding="utf-8")

    for name, source in (("core.js", core), ("app.js", app)):
        hits = [label for pattern, label in FORBIDDEN_JS_PATTERNS if re.search(pattern, source)]
        report.expect(not hits, f"{name} 无危险/越界 API（eval/new Function/innerHTML/fetch/XHR/WebSocket/localStorage/postMessage/window.open/远程 src 等；命中：{hits}）")
        report.expect("module.exports" in source or name == "app.js", f"{name} 暴露方式符合 UMD / IIFE 约定")

    # 唯一模块导出：core.js 的 UMD；app.js 无 require
    report.expect(len(re.findall(r"module\.exports\s*=\s*factory\(\)", core)) == 1, "core.js 仅 1 处 module.exports 赋值（UMD 导出）")

    # 远程 URL 扫描：只允许 SVG 命名空间 + 两个示例链接；不得出现 http:// 资源
    for name, source in (("core.js", core), ("app.js", app)):
        cleaned = strip_svg_namespace(source)
        urls = set(re.findall(r"https?://[^\s'\"`)<>]+", cleaned))
        bad = sorted(u for u in urls if u not in ALLOWED_EXTERNAL_URLS)
        report.expect(not bad, f"{name} 无远程资源 URL（仅示例链接 / SVG 命名空间；越界：{bad}）")
        report.expect("http://" not in cleaned, f"{name} 无 http:// 明文（除 SVG 命名空间）")
    ext_urls = set(re.findall(r"https?://[^\s'\"`)<>]+", strip_svg_namespace(app)))
    report.expect(not ext_urls, f"app.js 无任何 https 链接字面量（示例链接由 HTML data-url 提供；实际 {sorted(ext_urls)}）")
    core_urls = set(re.findall(r"https?://[^\s'\"`)<>]+", strip_svg_namespace(core)))
    report.expect(core_urls == ALLOWED_EXTERNAL_URLS, f"core.js 仅含两个示例 https 链接（实际 {sorted(core_urls)}）")

    report.expect(re.search(r"\bhttp://www\.w3\.org/2000/svg\b", app) is not None, "app.js 仅用 SVG 命名空间（内联图标，无图标字体/图片请求）")
    report.expect("createElementNS(SVG_NS" in app and "textContent" in app, "app.js 使用 DOM API + textContent 构建界面")

    # CSS：无远程资源 / @import / url() / 字体文件
    css_clean = re.sub(r"/\*[\s\S]*?\*/", "", css)
    report.expect("@import" not in css_clean, "styles.css 无 @import")
    report.expect("url(" not in css_clean, "styles.css 无 url()（无背景图 / 远程字体）")
    report.expect("@font-face" not in css_clean, "styles.css 无 @font-face（纯系统字体栈）")
    report.expect("https://" not in css_clean and "http://" not in css_clean, "styles.css 无 http(s) 链接")
    report.expect("--ybb-bg" in css and ":root[data-theme=\"light\"]" in css and "prefers-color-scheme: light" in css, "styles.css 包含深/浅色 token 与 auto 主题兜底")
    report.expect("prefers-reduced-motion" in css, "styles.css 尊重 prefers-reduced-motion")
    report.expect(":focus-visible" in css, "styles.css 提供键盘焦点样式")

    # 宿主桥使用面：收集 host.<...> 访问，只允许预期方法（命名空间探测如 host.fs 仅用于能力检测）
    used = set()
    for source in (core, app):
        for match in re.finditer(r"(?<![\w.])host\.([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)", source):
            used.add(match.group(1))
    allowed_methods = {
        "notify.send", "hotkey.register", "hotkey.unregister", "hotkey.list",
        "openExternal", "dialog.openFiles",
        "fs.readFile", "fs.writeFile", "fs.list", "fs.delete", "fs.mkdir",
        "audio.play", "audio.stop", "surface.open",
        "kv.get", "kv.set", "kv.onChange", "log", "getContext",
    }
    namespace_probes = {"notify", "hotkey", "dialog", "fs", "audio", "surface", "kv"}
    unexpected = sorted(m for m in used if m not in allowed_methods and m not in namespace_probes)
    report.expect(not unexpected, f"宿主桥仅访问预期方法 / 命名空间（越界：{unexpected}）")
    for expected in ("notify.send", "hotkey.register", "hotkey.list", "openExternal", "dialog.openFiles", "fs.readFile", "fs.writeFile", "fs.list", "fs.delete", "fs.mkdir", "audio.play", "audio.stop", "surface.open", "kv.get", "kv.set", "kv.onChange", "log", "getContext"):
        report.expect(expected in used, f"实际使用 host.{expected}（与 manifest 声明的能力 / 本样例演示范围对齐）")
    report.expect("platform.request" not in core and "platform.request" not in app, "未使用 platform.request（platformScopes=[]）")
    report.expect("events.subscribe" not in core and "events.subscribe" not in app, "未使用 events.subscribe（events=[]）")
    report.expect(re.search(r"\.unregister\s*\(", core + app) is None, "未主动调用 hotkey.unregister（隐藏/关闭时保留热键；由宿主在停用/卸载/更新时释放）")

    # 关键实现点扫描
    report.expect("host.openExternal" in core or "host.openExternal" in app, "外链走 host.openExternal")
    report.expect("host.dialog.openFiles" in core or "host.dialog.openFiles" in app, "文件选择走 host.dialog.openFiles")
    report.expect("host.audio.play" in core or "host.audio.play" in app, "音频走 host.audio.play")
    report.expect("host.audio.stop" in core or "host.audio.stop" in app, "停止走 host.audio.stop")
    report.expect("host.surface.open" in core or "host.surface.open" in app, "窗口 / 侧栏打开走 host.surface.open")
    report.expect("notify-demo" in core and "toggle-play" in core, "两个热键 id 在 core.js 中定义")
    report.expect("hotkey.trigger" in app or "hotkey.trigger" in core or "hotkey.trigger" in (UI_DIR / "index.html").read_text(encoding="utf-8"), "页面/逻辑说明并处理 hotkey.trigger 推送（handler 经 register 本地登记）")
    report.expect(re.search(r"window\.__[A-Za-z0-9_$]+\s*\(", core + app) is None, "页面不直接调用 window 上的非公开推送函数（回调只经 register / subscribe 的 handler 接收）")
    report.expect("ybbubbleHost" in core and "ybbubbleHost" in app, "通过 window.ybbubbleHost 访问宿主")
    report.expect("host.log" in core or "host.log" in app, "使用 host.log 记录脱敏摘要")
    report.expect("base64PrefixBytes" in core and "PREVIEW_MAX_LINES" in core, "base64 仅按前缀解码预览（不整段展示）")
    report.expect("innerText" not in app and "textContent" in app, "app.js 仅用 textContent 写文本")
    report.expect("innerHTML" not in core and "innerHTML" not in app, "UI 脚本源码中完全不出现 innerHTML（含注释）")
    report.expect("document.createElement" in app and "createElementNS" in app, "app.js 通过 DOM API 创建节点")


def check_audio(report: Report) -> None:
    expected_duration_ms = {"chime": 640, "beep": 280}
    for name, duration in expected_duration_ms.items():
        path = UI_DIR / "assets" / f"{name}.wav"
        if not path.is_file():
            report.fail(f"缺少内置音频 ui/assets/{name}.wav（运行 python tools/gen_audio.py）")
            continue
        data = path.read_bytes()
        riff, riff_size, wave, fmt, fmt_size, audio_format, channels, sample_rate, byte_rate, block_align, bits, data_tag, data_size = struct.unpack("<4sI4s4sIHHIIHH4sI", data[:44])
        ok = riff == b"RIFF" and wave == b"WAVE" and fmt == b"fmt " and fmt_size == 16 and audio_format == 1 and channels == 1 and sample_rate == 16000 and bits == 16 and data_tag == b"data" and block_align == 2 and byte_rate == 32000 and data_size == len(data) - 44 and riff_size == len(data) - 8
        report.expect(ok, f"ui/assets/{name}.wav 为合法 RIFF/WAVE PCM 16-bit 单声道 16 kHz（{len(data)} bytes，data={data_size}）")
        actual_ms = round(data_size / (sample_rate * channels * bits // 8) * 1000)
        core = (UI_DIR / "core.js").read_text(encoding="utf-8")
        report.expect(actual_ms == duration and f"durationMs: {duration}" in core, f"ui/assets/{name}.wav 时长 {actual_ms} ms 与 core.js durationMs={duration} 一致")
        report.expect(data_size > 4000 and len(data) < 60000, f"ui/assets/{name}.wav 体积小且非空（{len(data)} bytes）")
    report.expect(Path(SAMPLE_ROOT / "tools" / "gen_audio.py").is_file(), "tools/gen_audio.py 可确定性重建音频资源")


def check_files(report: Report) -> None:
    actual = {p.relative_to(SAMPLE_ROOT).as_posix() for p in SAMPLE_ROOT.rglob("*") if p.is_file()}
    ignored_parts = {".artifacts", "dist", "__pycache__", "target", "node_modules", ".git"}
    actual = {p for p in actual if not any(part in ignored_parts for part in p.split("/"))}
    missing = sorted(EXPECTED_FILES - actual)
    report.expect(not missing, f"样例 UI / manifest 源文件齐全（缺失：{missing}）")
    expected_extras = {
        "README.md",
        "tools/build_zip.py", "tools/check_static.py", "tools/gen_audio.py",
    }
    missing_extras = sorted(expected_extras - actual)
    report.expect(not missing_extras, f"说明 / 构建 / 自检 / 音频生成脚本齐全（缺失：{missing_extras}）")
    unexpected = sorted(p for p in actual if p.startswith("ui/") and p not in EXPECTED_FILES)
    report.expect(not unexpected, f"ui/ 下无多余文件（实际多余：{unexpected}）")
    report.expect(not (SAMPLE_ROOT / "ui" / "assets" / "README.md").exists(), "assets 下无说明文件混入（仅 WAV）")


def check_icon(report: Report) -> None:
    """自定义图标 ui/icon.svg —— 普通文件、≤256 KiB、纯静态 SVG（无脚本/外链/事件属性）。"""
    path = SAMPLE_ROOT / EXPECTED_ICON
    if not path.is_file() or path.is_symlink():
        report.fail(f"自定义图标缺失或不是普通文件：{EXPECTED_ICON}")
        return
    raw = path.read_bytes()
    report.expect(len(raw) <= 256 * 1024, f"自定义图标 ≤256 KiB（实际 {len(raw)} bytes）")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        report.fail("自定义图标不是合法 UTF-8 SVG")
        return
    lower = text.lower()
    forbidden = (
        "<script", "<foreignobject", "<image", "<iframe", "<object", "<embed",
        "javascript:", "onload=", "onerror=", "onclick=", "onmouseover=", "href=", "xlink:href",
    )
    hits = [token for token in forbidden if token in lower]
    report.expect(not hits, f"自定义图标 SVG 不含脚本/外链/事件属性（命中：{hits}）")
    report.expect("<svg" in lower and 'xmlns="http://www.w3.org/2000/svg"' in lower, "自定义图标为带 SVG 命名空间的纯静态 SVG")
    report.expect(not re.search(r"url\(\s*['\"]?(?:https?:|//|data:)", lower), "自定义图标 SVG 不引用外部 URL/data 资源")
    report.ok(f"自定义图标 {EXPECTED_ICON}：纯静态 SVG，{len(raw)} bytes（≤256 KiB；无脚本/外链/事件属性）")


def check_zip(report: Report, manifest_raw: bytes, zip_path: Path) -> None:
    if not zip_path.is_file():
        report.fail(f"zip 不存在：{zip_path}")
        return
    data = zip_path.read_bytes()
    zip_sha = hashlib.sha256(data).hexdigest()
    report.info(f"zip: {zip_path}（{len(data)} bytes；sha256={zip_sha}）")
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        infos = zf.infolist()
        names = [info.filename for info in infos]
        report.expect(all(not info.is_dir() for info in infos), "zip 无目录条目（仅文件）")
        report.expect(all(info.filename in EXPECTED_FILES for info in infos), f"zip 顶层严格允许清单：仅 manifest.json + ui/**（实际 {names}）")
        report.expect(sorted(names) == sorted(EXPECTED_FILES), f"zip 条目 == 8 个预期源文件（实际 {len(names)} 个：{sorted(names)}）")
        report.expect(all((info.flag_bits & 0x1) == 0 for info in infos), "zip 无加密条目")
        report.expect(all(info.compress_type == zipfile.ZIP_DEFLATED for info in infos), "zip 全部 DEFLATE")
        report.expect(all((info.external_attr >> 16) == 0o100644 for info in infos), "zip 条目均为普通文件 0o100644（无 symlink / 可执行位）")
        report.expect(len(set(n.lower() for n in names)) == len(names), "zip 无大小写重名条目")
        for info in infos:
            ext = info.filename.rsplit(".", 1)[-1].lower() if "." in info.filename else ""
            report.expect(ext not in EXECUTABLE_EXTENSIONS, f"zip 条目无禁止的可执行扩展名：{info.filename}")
            source = SAMPLE_ROOT / info.filename
            report.expect(source.is_file() and zf.read(info.filename) == source.read_bytes(), f"zip 条目与源逐字节一致：{info.filename}（{info.file_size} bytes）")
        manifest_in_zip = zf.read("manifest.json")
        report.expect(manifest_in_zip == manifest_raw, "zip 内 manifest.json 与源 manifest 字节一致")
        for asset in ("ui/assets/chime.wav", "ui/assets/beep.wav"):
            report.expect(asset in names, f"内置音频进入 zip：{asset}")
        report.expect("README.md" not in names and not any(n.startswith("tools/") for n in names), "README / tools 未入包")
    report.info(f"zip sha256：{zip_sha}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="sample-capabilities 静态检查")
    parser.add_argument("--zip", type=Path, default=None, help="待校验的 plugin zip（可选）")
    args = parser.parse_args(argv)
    report = Report()
    try:
        manifest, manifest_raw = check_manifest(report)
        check_html(report, manifest)
        check_js(report)
        check_audio(report)
        check_files(report)
        check_icon(report)
        if args.zip is not None:
            check_zip(report, manifest_raw, args.zip)
        else:
            report.info("未传 --zip：跳过 zip 检查（建议：python tools/check_static.py --zip <zip>）")
    except CheckError as error:
        report.fail(f"致命检查错误：{error}")
    print(f"RESULT: {'PASS' if not report.errors else 'FAIL'}（{len(report.errors)} 项失败）")
    return 0 if not report.errors else 1


if __name__ == "__main__":
    sys.exit(main())
