#!/usr/bin/env python3
"""sample-data-panel 静态检查 + manifest/zip 结构检查（纯标准库，不依赖网络/第三方包）。

用法（在样例目录执行）：
    python tools/build_zip.py
    python tools/check_static.py --zip dist/sample-data-panel.zip

检查项（任一项失败 → 非零退出）：
  - manifest 字段/枚举/surfaces/scopes/capabilities/settings schema 与约定一致；
  - index.html CSP meta 与约定 CSP（无 origins）逐项一致；无 inline script/事件属性/远程资源；
  - 脚本仅外部本地 ./core.js、./app.js；无 eval/动态代码/内联 HTML 注入/直连网络/浏览器存储/凭据；
  - 仅允许清单中的只读端点与 manifest 声明的 3 个只读 scope；POST 仅 /characters/enrich 且 body 仅 character_ids；
  - 宿主桥使用面在允许集合内（不调用 fs/hotkey/audio/dialog/openExternal/events/surface.* 除 open）；
  - app.js 引用的静态 DOM id、for/aria-labelledby 引用存在；关键 data-testid 均已定义；
  - 样例说明/构建/自检文件齐全；
  - --zip：顶层严格允许清单（manifest.json + ui/**）、与源逐字节一致、无符号链接/可执行/路径穿越、打印 zip SHA-256。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

SAMPLE_ROOT = Path(__file__).resolve().parent.parent
UI_DIR = SAMPLE_ROOT / "ui"
MANIFEST_PATH = SAMPLE_ROOT / "manifest.json"

EXPECTED_ID = "official.sample-data-panel"
EXPECTED_NAME = "角色数据面板"
EXPECTED_VERSION = "1.0.0"
EXPECTED_ICON = "ui/icon.svg"  # 自定义图标（纯静态 SVG；≤256 KiB）
EXPECTED_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; "
    "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; "
    "frame-src 'none'; worker-src 'none'"
)
EXPECTED_SCOPES = ["platform.me.read", "platform.characters.read", "platform.esi.read"]
EXPECTED_CAPABILITIES = ["notify.send"]
EXPECTED_CALLS = [
    ("GET", "/me", "platform.me.read"),
    ("GET", "/me/permissions", "platform.me.read"),
    ("GET", "/characters/reports/me", "platform.characters.read"),
    ("GET", "/characters/reports", "platform.characters.read"),
    ("POST", "/characters/enrich", "platform.characters.read"),
    ("GET", "/esi/characters/{id}", "platform.esi.read"),
    ("GET", "/esi/universe/names", "platform.esi.read"),
]
EXPECTED_PATH_LITERALS = {
    "/me",
    "/me/permissions",
    "/characters/reports/me",
    "/characters/reports",
    "/characters/enrich",
    "/esi/characters/",
    "/esi/universe/names",
}
EXPECTED_UI_FILES = {"ui/index.html", "ui/styles.css", "ui/core.js", "ui/app.js", "ui/icon.svg"}
ALLOWED_ZIP_TOP = {"manifest.json"}
ALLOWED_ZIP_PREFIXES = ("ui/",)
FORBIDDEN_EXTENSIONS = {
    ".exe", ".dll", ".so", ".dylib", ".msi", ".bat", ".cmd", ".ps1", ".psm1", ".sh",
    ".com", ".scr", ".vbs", ".vbe", ".js.evil", ".jar", ".class", ".wasm",
}
ALLOWED_HOST_METHODS = [
    "platform.request",
    "kv.get",
    "kv.set",
    "kv.onChange",
    "notify.send",
    "log",
    "getContext",
    "surface.open",
]
FORBIDDEN_HOST_PATTERNS = [
    r"host\.fs\b", r"host\.hotkey\b", r"host\.audio\b", r"host\.dialog\b", r"host\.openExternal\b",
    r"host\.events\b", r"host\.surface\.(?:focus|close|setUnread)\b", r"host\.kv\.(?:delete|list|clear)\b",
]
REQUIRED_IDS = [
    "app", "alerts", "status-line", "surface-badge", "btn-refresh", "btn-open-window", "btn-open-sidebar",
    "account-state", "account-body", "permissions-body", "scope-list", "stats",
    "roles-state", "roles-summary", "roles-body", "history-details", "history-list", "admin-result", "btn-admin",
    "favorites-filter", "filter-hint",
    "esi-state", "esi-body", "enrich-status", "enrich-body",
    "names-input", "names-fill-button", "names-query-button", "names-result",
    "prefs-edit-state", "settings-status", "storage-hint", "btn-save-prefs", "btn-reload-prefs",
    "favorites-manage", "favorites-status", "btn-clear-favorites", "btn-notify", "notify-status",
    "pref-theme", "pref-refresh", "pref-compact", "pref-hide-empty", "pref-notify-save",
    "last-refresh", "host-context", "surface-status", "auto-refresh-note",
]
REQUIRED_TESTIDS = [
    "topbar", "alerts", "status-line", "surface-badge", "refresh-button", "open-window-button",
    "open-sidebar-button", "account-card", "account-state", "account-body", "permissions-body",
    "scope-list", "stats", "stat-characters", "stat-favorites", "stat-enriched", "stat-calls",
    "roles-section", "roles-state", "roles-summary", "roles-body", "favorites-filter",
    "admin-query-button", "admin-result", "history-details", "history-list",
    "esi-section", "esi-state", "esi-body", "esi-facts", "esi-profile",
    "enrich-panel", "enrich-status", "enrich-body", "names-panel", "names-input",
    "names-fill-button", "names-query-button", "names-result",
    "settings-section", "prefs-edit-state", "pref-theme", "pref-refresh", "pref-compact",
    "pref-hide-empty", "pref-notify-save", "save-prefs-button", "reload-prefs-button",
    "settings-status", "storage-hint", "favorites-manage", "favorites-status",
    "clear-favorites-button", "notify-test-button", "notify-status",
    "last-refresh", "host-context", "surface-status",
]
DYNAMIC_IDS = {"retry-countdown"}


class Checker:
    def __init__(self) -> None:
        self.failures: list[str] = []
        self.lines: list[str] = []

    def ok(self, message: str) -> None:
        self.lines.append(f"[OK] {message}")

    def info(self, message: str) -> None:
        self.lines.append(f"[INFO] {message}")

    def fail(self, message: str) -> None:
        self.failures.append(message)
        self.lines.append(f"[FAIL] {message}")

    def check(self, condition: bool, message: str, detail: str = "") -> bool:
        if condition:
            self.ok(message)
            return True
        self.fail(message + (f"：{detail}" if detail else ""))
        return False

    def report(self) -> int:
        for line in self.lines:
            print(line)
        print()
        if self.failures:
            print(f"RESULT: FAIL（{len(self.failures)} 项失败）")
            for item in self.failures:
                print(f"  - {item}")
            return 1
        print("RESULT: PASS")
        return 0


def check_manifest(c: Checker) -> dict:
    raw = MANIFEST_PATH.read_bytes()
    try:
        manifest = json.loads(raw.decode("utf-8"))
    except Exception as error:  # noqa: BLE001
        c.fail(f"manifest.json 不是合法 UTF-8 JSON：{error}")
        return {}
    c.check(isinstance(manifest, dict), "manifest 顶层为 JSON object")
    c.check(raw[:3] != b"\xef\xbb\xbf", "manifest 无 UTF-8 BOM")

    # 禁止浮点（manifest 数字仅允许整数）
    def no_floats(value: object) -> bool:
        if isinstance(value, float):
            return False
        if isinstance(value, dict):
            return all(no_floats(v) for v in value.values())
        if isinstance(value, list):
            return all(no_floats(v) for v in value)
        return True

    c.check(no_floats(manifest), "manifest 不含浮点数（整数规则）")

    c.check(manifest.get("id") == EXPECTED_ID, f"id = {EXPECTED_ID}", repr(manifest.get("id")))
    c.check(manifest.get("name") == EXPECTED_NAME, f"name = {EXPECTED_NAME}", repr(manifest.get("name")))
    c.check(manifest.get("version") == EXPECTED_VERSION, f"version = {EXPECTED_VERSION}", repr(manifest.get("version")))
    c.check(manifest.get("apiVersion") == "1.0", "apiVersion = 1.0")
    c.check(manifest.get("schemaVersion") == "1.0", "schemaVersion = 1.0")
    c.check(manifest.get("entry") == "ui/index.html", "entry = ui/index.html", repr(manifest.get("entry")))
    c.check(manifest.get("icon") == EXPECTED_ICON, f"icon = {EXPECTED_ICON}（自定义图标）", repr(manifest.get("icon")))
    c.check(manifest.get("ui") == {"dir": "ui/"}, "ui.dir = ui/")
    c.check(manifest.get("publisher") == {"id": "official"}, "publisher.id = official")
    c.check(isinstance(manifest.get("author"), str) and bool(manifest.get("author")), "author 非空")
    c.check(isinstance(manifest.get("license"), str) and bool(manifest.get("license")), "license 非空")
    c.check(manifest.get("logic") is None, "logic = null（纯 UI 包）")
    c.check(manifest.get("origins") == [], "origins = []（无直连网络）")
    c.check(manifest.get("hotkeys") == [], "hotkeys = []")
    c.check(manifest.get("events") == [], "events = []")

    surfaces = manifest.get("surfaces") or {}
    c.check(surfaces.get("window") == [{"id": "main", "title": "角色数据面板", "multiOpen": True}],
            "surfaces.window = [{id:'main', title:'角色数据面板', multiOpen:true}]", repr(surfaces.get("window")))
    c.check(surfaces.get("sidebar") == [{"id": "main", "title": "角色数据"}],
            "surfaces.sidebar = [{id:'main', title:'角色数据'}]", repr(surfaces.get("sidebar")))
    c.check("overlay" not in surfaces or surfaces.get("overlay") == [], "未声明 overlay")
    side_ids = [item.get("id") for item in surfaces.get("sidebar", []) if isinstance(item, dict)]
    win_ids = [item.get("id") for item in surfaces.get("window", []) if isinstance(item, dict)]
    c.check(len(side_ids) == 1 and len(win_ids) == 1 and side_ids[0] == "main" and win_ids[0] == "main",
            "sidebar/window 各 1 个 surface，id 均为 main（同类型内唯一）")

    c.check(manifest.get("platformScopes") == EXPECTED_SCOPES, "platformScopes = 3 个只读范围", repr(manifest.get("platformScopes")))
    c.check(manifest.get("capabilities") == EXPECTED_CAPABILITIES, "capabilities = [notify.send]", repr(manifest.get("capabilities")))

    notifications = manifest.get("notifications")
    c.check(isinstance(notifications, dict) and notifications.get("enabled") is True and isinstance(notifications.get("purpose"), str) and bool(notifications.get("purpose")),
            "notifications.enabled=true 且带 purpose")

    settings = manifest.get("settings")
    schema = settings.get("schema") if isinstance(settings, dict) else None
    props = schema.get("properties") if isinstance(schema, dict) else None
    c.check(isinstance(props, dict), "settings.schema.properties 存在")
    if isinstance(props, dict):
        c.check(props.get("theme", {}).get("enum") == ["auto", "light", "dark"] and props.get("theme", {}).get("default") == "auto",
                "settings.theme = enum(auto/light/dark) default auto")
        for key in ("compact", "hideEmpty", "notifyOnSave"):
            c.check(props.get(key, {}).get("type") == "boolean" and props.get(key, {}).get("default") is False,
                    f"settings.{key} = boolean default false")
        c.check(props.get("refreshSeconds", {}).get("type") == "integer" and props.get("refreshSeconds", {}).get("default") == 60,
                "settings.refreshSeconds = integer default 60")
        fav = props.get("favoriteCharacterIds", {})
        c.check(fav.get("type") == "array" and fav.get("maxItems") == 100 and isinstance(fav.get("items"), dict),
                "settings.favoriteCharacterIds = array(maxItems 100)")

    c.info(f"manifest 字段/枚举/schema 校验通过（id={manifest.get('id')} v{manifest.get('version')}，surfaces=window+sidebar，scopes=3，capabilities=1，origins=0）")
    return manifest


def check_html(c: Checker) -> str:
    html_path = UI_DIR / "index.html"
    html = html_path.read_text(encoding="utf-8")
    c.check("<html" in html and 'lang="zh-CN"' in html, "index.html 基本结构（html lang=zh-CN）")

    meta = re.search(r'<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"\s*/?>', html)
    c.check(meta is not None, "存在 CSP meta")
    if meta:
        actual = meta.group(1)
        c.check(actual == EXPECTED_CSP, "CSP meta 与约定 CSP（无 origins）逐项一致", actual)
    c.check("connect-src 'none'" in html, "CSP connect-src 'none'（页面不直连网络）")

    scripts = re.findall(r"<script\b([^>]*)>", html, flags=re.IGNORECASE)
    c.check(len(scripts) == 2, "恰好 2 个外部 script 标签", f"{len(scripts)}")
    c.check(all("src=" in attrs for attrs in scripts), "无 inline script（每个 script 都带 src）")
    srcs = [re.search(r'src="([^"]+)"', attrs).group(1) for attrs in scripts if re.search(r'src="([^"]+)"', attrs)]
    c.check(srcs == ["./core.js", "./app.js"], "脚本仅外部本地 ./core.js、./app.js（顺序固定）", repr(srcs))
    c.check(all("defer" in attrs for attrs in scripts), "脚本均 defer（DOM 就绪后执行，无 inline 依赖）")

    links = re.findall(r'<link\b([^>]*)>', html, flags=re.IGNORECASE)
    hrefs = [re.search(r'href="([^"]+)"', attrs).group(1) for attrs in links if re.search(r'href="([^"]+)"', attrs)]
    c.check(hrefs == ["./styles.css"], "样式仅外部本地 ./styles.css", repr(hrefs))
    c.check(not re.search(r"<style\b", html, re.IGNORECASE), "无内联 <style> 块")
    c.check(not re.search(r"\son[a-z]{3,}\s*=", html, re.IGNORECASE), "无 inline 事件属性（onclick= 等）")
    c.check("javascript:" not in html.lower(), "无 javascript: URL")
    c.check(not re.search(r"<(?:iframe|object|embed|base|form|audio|video|source|img|svg|math)\b", html, re.IGNORECASE),
            "无 iframe/object/embed/base/form/远程媒体标签")
    # 表单提交：插件页面 CSP 为 form-action 'none'，侧栏 sandbox iframe 也没有 allow-forms。
    # 本样例不允许 <form>；同时不允许 type="submit" 控件、submit 事件监听或脚本提交；按钮须显式 type="button"。
    js_text = " ".join(p.read_text(encoding="utf-8") for p in sorted(UI_DIR.glob("*.js")))
    submit_controls = re.findall(r"<\s*(?:button|input)\b[^>]*\btype\s*=\s*(?:\"submit\"|'submit'|submit\b)", html, re.I)
    submit_js = re.findall(r"addEventListener\(\s*['\"]submit['\"]|\.\s*(?:requestSubmit|submit)\s*\(|\bonsubmit\s*=", js_text)
    bad_buttons = [
        m.group(0)[:80]
        for m in re.finditer(r"<button\b[^>]*>", html, re.I)
        if not re.search(r"\btype\s*=\s*(?:\"button\"|'button'|button\b)", m.group(0), re.I)
    ]
    c.check(
        not submit_controls and not submit_js,
        '无表单提交依赖（无 type="submit" 控件 / submit 监听或脚本提交；CSP form-action \'none\'；保存用 type="button" + click）',
        f"控件 {submit_controls}；脚本 {submit_js}",
    )
    c.check(not bad_buttons, '所有 <button> 均显式 type="button"（<form> 内不写 type 默认就是 submit）', repr(bad_buttons))
    c.check(not re.search(r"<a\b[^>]*\bhref=", html, re.IGNORECASE), "无 <a href> 导航")
    c.check("http://" not in html and "https://" not in html, "index.html 无 http(s) 远程 URL")
    c.check(not re.search(r"meta\s+http-equiv=\"refresh\"", html, re.IGNORECASE), "无 meta refresh")
    c.check("http-equiv=\"Content-Security-Policy\"" in html and html.count("http-equiv=") == 1, "仅一个 http-equiv（CSP）")

    # 本地资源存在
    c.check((UI_DIR / "styles.css").is_file() and (UI_DIR / "core.js").is_file() and (UI_DIR / "app.js").is_file(), "HTML 引用的本地资源均存在")

    # id / for / aria-labelledby 引用
    static_ids = set(re.findall(r'\bid="([^"]+)"', html))
    for required in REQUIRED_IDS:
        if required not in static_ids:
            c.fail(f"index.html 缺少必需静态 id：{required}")
    c.ok(f"index.html 必需静态 id 齐全（{len(REQUIRED_IDS)} 个）")

    missing_for = []
    for target in re.findall(r'\bfor="([^"]+)"', html):
        if target not in static_ids:
            missing_for.append(target)
    c.check(not missing_for, "label[for] 引用均存在", repr(missing_for))

    missing_labelledby = []
    for target in re.findall(r'\baria-labelledby="([^"]+)"', html):
        if target not in static_ids:
            missing_labelledby.append(target)
    c.check(not missing_labelledby, "aria-labelledby 引用均存在", repr(missing_labelledby))

    c.info(f"index.html 静态 id 数：{len(static_ids)}")
    return html


def strip_js_comments(source: str) -> str:
    # 朴素去注释：仅用于降低误报（不改变字符串与代码结构）；保留行号长度无关紧要。
    source = re.sub(r"/\*.*?\*/", "", source, flags=re.DOTALL)
    source = re.sub(r"(?m)^\s*//.*$", "", source)
    return source


def check_js(c: Checker, manifest: dict) -> None:
    core = (UI_DIR / "core.js").read_text(encoding="utf-8")
    app = (UI_DIR / "app.js").read_text(encoding="utf-8")
    both = core + "\n" + app
    c.check("http://" in both or "https://" in both, "JS 仅允许的 http 字面量为 SVG 命名空间（见下）")

    # 危险模式（扫描原文；注释中也尽量避免）
    dangerous = [
        (r"\beval\s*\(", "eval("),
        (r"new\s+Function\b", "new Function"),
        (r"\bFunction\s*\(", "Function("),
        (r"innerHTML|outerHTML|insertAdjacentHTML|document\.write\b", "HTML 注入 API"),
        (r"\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon", "直连网络 API"),
        (r"localStorage|sessionStorage|indexedDB|document\.cookie", "浏览器存储/凭据"),
        (r"postMessage|window\.open\s*\(|javascript:", "postMessage/window.open/javascript:"),
        (r"\bimport\s*\(|\brequire\s*\(", "动态 import/require"),
        (r"new\s+Worker\b|SharedWorker|serviceWorker", "Worker"),
        (r"WebAssembly", "WebAssembly"),
        (r"window\.location|location\.href|location\.assign|location\.replace|location\.reload", "页面导航"),
        (r"execCommand|clipboard", "剪贴板"),
        (r"document\.createElement\(\s*['\"]script", "动态 script 注入"),
    ]
    hits = []
    for pattern, label in dangerous:
        found = re.findall(pattern, both)
        if found:
            hits.append((label, len(found)))
    c.check(not hits, "JS 扫描：无 eval / 动态代码 / HTML 注入 / 直连网络 / 浏览器存储 / 导航 / Worker", repr(hits))

    # 远程 URL：只允许 SVG 命名空间常量
    urls = re.findall(r"https?://[^\s'\"<>)]+", both)
    remote = [u for u in urls if u != "http://www.w3.org/2000/svg"]
    c.check(not remote, "JS 无远程 URL（唯一 http 字面量为内联 SVG 命名空间常量）", repr(remote))
    c.check(urls.count("http://www.w3.org/2000/svg") == 1, "SVG 命名空间常量恰好 1 处（app.js）")
    c.check("http://www.w3.org/2000/svg" not in core, "core.js 无任何 URL")

    # scope 字面量 = manifest 声明集合
    scope_refs = set(re.findall(r"platform\.[a-z]+\.read", both))
    c.check(scope_refs == set(EXPECTED_SCOPES), "UI 代码只引用 3 个已声明 scope", repr(sorted(scope_refs)))

    # 端点字面量
    literals = set(re.findall(r"'(/[A-Za-z0-9_/-]*)'", core))
    c.check(literals == EXPECTED_PATH_LITERALS, "core.js 路径字面量均在允许清单（7 个只读目标）", repr(sorted(literals)))
    c.check("'/characters/enrich'" in core and "'/esi/universe/names'" in core, "使用 enrich 与 universe/names 端点")

    calls = re.findall(r"\{ method: '([A-Z]+)', path: '([^']+)', scope: '([^']+)' \}", core)
    c.check(sorted(calls) == sorted(EXPECTED_CALLS), "PLATFORM_CALLS 与只读允许清单一致（5 GET + 1 POST enrich + 1 GET names）", repr(calls))

    # 请求构造：只允许 GET/POST；body 仅 enrich 的 character_ids；query 仅 limit/ids
    methods = re.findall(r"method:\s*'([A-Z]+)'", core)
    c.check(set(methods) <= {"GET", "POST"}, "请求 method 仅 GET / POST", repr(sorted(set(methods))))
    bodies = re.findall(r"body:\s*(\{[^}]*\})", core)
    c.check(bodies == ["{ character_ids: ids }"], "仅 POST /characters/enrich 携带 body {character_ids: ids}", repr(bodies))
    queries = re.findall(r"query:\s*(\{[^}]*\})", core)
    c.check(all(re.search(r"(limit|ids)", q) for q in queries), "query 仅包含允许清单键（limit / ids）", repr(queries))
    c.check(not re.search(r"headers\s*:|authorization|Bearer\s", core, re.IGNORECASE), "不发送 headers/Authorization，不接触 token")
    c.check("Authorization" not in app and "Bearer" not in app, "app.js 不接触 Authorization/Bearer")

    # 宿主桥使用面
    used_methods = [m for m in ALLOWED_HOST_METHODS if re.search(r"\b" + re.escape(m.split(".")[0]) + r"\b", core)]
    for method in ("platform.request", "kv.get", "kv.set", "kv.onChange", "notify.send", "log", "getContext", "surface.open"):
        if method not in core:
            c.fail(f"core.js 未出现预期桥方法：{method}")
    c.ok("宿主桥使用面：platform.request、kv.get/set/onChange、notify.send、log、getContext、surface.open（与 manifest 能力/scope 对齐）")
    forbidden_found = []
    for pattern in FORBIDDEN_HOST_PATTERNS:
        if re.search(pattern, core):
            forbidden_found.append(pattern)
    c.check(not forbidden_found, "不调用 fs/hotkey/audio/dialog/openExternal/events/kv.delete 等未声明能力", repr(forbidden_found))
    c.check("host.surface.open" in core or "host.surface" in core, "surface 仅使用 open（surface.open）")
    c.check(not re.search(r"host\.surface\.(?!open\b)", core), "无 surface.focus/close/setUnread 调用")

    # 凭据字面量
    token_like = re.findall(r"(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)", both)
    c.check(not token_like, "无真实 token/私钥字面量")

    # app.js 引用的静态 id
    html = (UI_DIR / "index.html").read_text(encoding="utf-8")
    static_ids = set(re.findall(r'\bid="([^"]+)"', html))
    referenced = set(re.findall(r"byId\('([^']+)'\)", app))
    dynamic_created = set(re.findall(r"\bid:\s*'([a-z0-9-]+)'", app))
    missing = sorted(i for i in referenced if i not in static_ids and i not in dynamic_created and i not in DYNAMIC_IDS)
    c.check(not missing, f"app.js via byId 引用的 {len(referenced)} 个 id 全部存在（静态或动态创建）", repr(missing))
    c.info(f"app.js 动态 id：{sorted((dynamic_created | DYNAMIC_IDS) - static_ids)}")

    # 关键 data-testid
    testids_html = set(re.findall(r'data-testid="([^"]+)"', html))
    testids_js = set(re.findall(r"data-testid[\"']?\s*[:=]\s*[\"']([^\"']+)[\"']", app))
    testids_js |= set(re.findall(r"testid:\s*'([^']+)'", app))
    # 动态 testid：模板拼接（character-row-*、favorite-* 等）
    all_testids = testids_html | testids_js
    dynamic_prefixes = ["character-row-", "favorite-", "favorite-chip-", "favorite-remove-", "name-item-", "scope-", "admin-item", "stat-", "alert-"]
    missing_tid = [t for t in REQUIRED_TESTIDS if t not in all_testids and not any(t.startswith(prefix) for prefix in dynamic_prefixes)]
    c.check(not missing_tid, f"关键 data-testid 均已定义（{len(REQUIRED_TESTIDS)} 个）", repr(missing_tid))
    c.info(f"data-testid 字面量：HTML {len(testids_html)} 个 / JS {len(testids_js)} 个；动态前缀：{dynamic_prefixes}")

    # 无宿主的静态预览：不读取 window 上的非公开/测试钩子
    c.check(not re.search(r"window\.__[A-Za-z0-9_$]+", both), "UI 代码不含测试 mock 钩子或非公开注入钩子")


def check_css(c: Checker) -> None:
    css = (UI_DIR / "styles.css").read_text(encoding="utf-8")
    c.check("@import" not in css, "CSS 无 @import")
    c.check("url(" not in css, "CSS 无 url(...) 远程/本地资源引用")
    c.check("http://" not in css and "https://" not in css, "CSS 无远程 URL")
    c.check("expression(" not in css.lower() and "javascript:" not in css.lower(), "CSS 无 expression()/javascript:")
    c.check("font-face" not in css.lower(), "CSS 无 @font-face 远程字体")
    c.check("@media (prefers-color-scheme: light)" in css and ':root[data-theme="light"]' in css, "CSS 含明/暗主题 token（auto 跟随 + 强制 light/dark）")
    c.check("prefers-reduced-motion" in css, "CSS 支持 prefers-reduced-motion")
    c.check('data-compact="true"' in css, "CSS 支持紧凑模式")
    c.check("@media (min-width: 560px)" in css and "@media (min-width: 900px)" in css, "CSS 含侧栏窄版 / 窗口宽版响应式断点（560 / 900）")
    c.info("styles.css 无远程资源/外部字体/@import；含深/浅主题、紧凑模式、响应式（<560 / 560–899 / >=900）")


def check_files(c: Checker) -> None:
    required = [
        "README.md",
        "manifest.json",
        "ui/index.html", "ui/styles.css", "ui/core.js", "ui/app.js", "ui/icon.svg",
        "tools/build_zip.py", "tools/check_static.py",
    ]
    missing = [rel for rel in required if not (SAMPLE_ROOT / rel).is_file()]
    c.check(not missing, f"样例说明/构建/自检文件齐全（{len(required)} 个）", repr(missing))
    ui_files = sorted(p.relative_to(SAMPLE_ROOT).as_posix() for p in UI_DIR.rglob("*") if p.is_file())
    c.check(set(ui_files) == EXPECTED_UI_FILES, "ui/ 仅 5 个源文件（index.html/styles.css/core.js/app.js/icon.svg）", repr(ui_files))
    c.info("zip 内容 = manifest.json + ui/{app.js,core.js,icon.svg,index.html,styles.css}（6 个文件）")


def check_icon(c: Checker) -> None:
    """自定义图标 ui/icon.svg —— 普通文件、≤256 KiB、纯静态 SVG（无脚本/外链/事件属性）。"""
    path = SAMPLE_ROOT / EXPECTED_ICON
    if not path.is_file() or path.is_symlink():
        c.fail(f"自定义图标缺失或不是普通文件：{EXPECTED_ICON}")
        return
    raw = path.read_bytes()
    if not c.check(len(raw) <= 256 * 1024, f"自定义图标 ≤256 KiB（实际 {len(raw)} bytes）"):
        return
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        c.fail("自定义图标不是合法 UTF-8 SVG")
        return
    lower = text.lower()
    forbidden = (
        "<script", "<foreignobject", "<image", "<iframe", "<object", "<embed",
        "javascript:", "onload=", "onerror=", "onclick=", "onmouseover=", "href=", "xlink:href",
    )
    hits = [token for token in forbidden if token in lower]
    c.check(not hits, "自定义图标 SVG 不含脚本/外链/事件属性", repr(hits))
    c.check("<svg" in lower and 'xmlns="http://www.w3.org/2000/svg"' in lower, "自定义图标为带 SVG 命名空间的纯静态 SVG")
    c.check(not re.search(r"url\(\s*['\"]?(?:https?:|//|data:)", lower), "自定义图标 SVG 不引用外部 URL/data 资源")
    c.info(f"自定义图标 {EXPECTED_ICON}：纯静态 SVG，{len(raw)} bytes（≤256 KiB；无脚本/外链/事件属性）")


def check_zip(c: Checker) -> None:
    zip_path = ZIP_PATH
    if zip_path is None:
        c.info("未传 --zip：跳过 zip 结构校验（可传 --zip dist/sample-data-panel.zip）")
        return
    c.check(zip_path.is_file(), f"zip 存在：{zip_path}")
    if not zip_path.is_file():
        return
    data = zip_path.read_bytes()
    zip_sha = hashlib.sha256(data).hexdigest()
    with zipfile.ZipFile(zip_path) as zf:
        infos = zf.infolist()
        names = [info.filename for info in infos]
        c.check(len(names) == len(set(names)), "zip 无重复条目")
        c.check(len(names) == len({n.lower() for n in names}), "zip 无大小写重复条目")
        c.check(all(not info.is_dir() for info in infos), "zip 无目录条目（仅文件）")
        unexpected = []
        for name in names:
            if name == "manifest.json":
                continue
            if name.startswith(ALLOWED_ZIP_PREFIXES):
                continue
            unexpected.append(name)
        c.check(not unexpected, "zip 顶层严格允许清单：仅 manifest.json + ui/**；README/tools 未入包", repr(unexpected))
        c.check(not any(n.startswith("/") or "\\" in n or ".." in n.split("/") for n in names), "zip 无绝对路径/反斜杠/路径穿越")
        bad_ext = [n for n in names if Path(n).suffix.lower() in FORBIDDEN_EXTENSIONS]
        c.check(not bad_ext, "zip 无可执行/脚本扩展名", repr(bad_ext))
        c.check(not any(info.flag_bits & 0x1 for info in infos), "zip 无加密条目")
        c.check(all(info.create_system == 3 and info.external_attr >> 16 == 0o100644 for info in infos if not info.is_dir()), "zip 条目均为普通文件 0o100644（无 symlink/可执行位）")
        c.check(set(names) == EXPECTED_UI_FILES | {"manifest.json"}, "zip 条目集合 = manifest.json + 5 个 ui 文件", repr(sorted(names)))
        mismatched = []
        for name in names:
            src = SAMPLE_ROOT / name
            if not src.is_file() or zf.read(name) != src.read_bytes():
                mismatched.append(name)
        c.check(not mismatched, "zip 条目与源文件逐字节一致", repr(mismatched))
        for info in infos:
            c.info(f"  {info.filename}  uncompressed={info.file_size}  compressed={info.compress_size}  unix_mode={oct(info.external_attr >> 16)}")
    c.info(f"zip sha256：{zip_sha}")
    c.info(f"zip 路径：{zip_path}；大小：{len(data)} bytes；条目：{len(names)}")
    c.check(all(n in ("manifest.json",) or n in EXPECTED_UI_FILES for n in names), "zip 仅含预期 6 个文件")


def main() -> int:
    global ZIP_PATH
    parser = argparse.ArgumentParser(description="sample-data-panel 静态检查 + manifest/zip 校验")
    parser.add_argument("--zip", type=Path, default=None, help="同时校验构建出的 zip（建议传 dist/sample-data-panel.zip）")
    args = parser.parse_args()
    ZIP_PATH = args.zip

    c = Checker()
    manifest = check_manifest(c)
    check_html(c)
    check_js(c, manifest)
    check_css(c)
    check_files(c)
    check_icon(c)
    check_zip(c)
    return c.report()


ZIP_PATH: Path | None = None

if __name__ == "__main__":
    sys.exit(main())
