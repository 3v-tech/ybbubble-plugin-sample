#!/usr/bin/env python3
"""sample-react-sidebar 静态检查 + 构建产物/zip 结构检查（纯标准库，不依赖网络/第三方包）。

与纯静态样例不同，本样例的源码在 `src/**` + `index.html`，先由 Vite 构建到 `dist/ui/**`，
再由 `tools/build_zip.py` 打成 `manifest.json + ui/**`。因此检查分四层：

1. manifest.json：严格 JSON + 预期字段（仅 sidebar、无能力/scope/origins/热键/事件）；
2. 源码：Vite 配置（`base: "./"`、`outDir: "dist/ui"`、无 sourcemap、无额外 manifest 文件）、
   `index.html`、`src/**` 不含内联脚本/内联事件/远程资源/表单提交/危险 DOM API/浏览器存储等；
3. 构建产物 `dist/ui/**`：index.html 仅引用 `./assets/**`、无内联脚本/事件、CSP meta 与冻结
   CSP 一致、资源存在；JS/CSS 无 CSP 高危调用（eval/new Function/fetch/WebSocket/...）；
   无隐藏文件/.map/可执行扩展名/符号链接；图标与 public/icon.svg 一致；
4. zip（--zip）：仅 `manifest.json` + `ui/**`，与 `dist/ui/**` 逐字节一致，无多余/缺失条目。

用法（在样例目录执行）：
    npm ci
    npm run build
    python tools/build_zip.py
    python tools/check_static.py --zip dist/sample-react-sidebar.zip

注意：`check_static.py` 不能替代真实客户端验收（宿主注入、能力门禁、KV 真实读写等），
详见文档站「构建、校验与测试」与「React/Vite 开发指南」。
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
MANIFEST_PATH = SAMPLE_ROOT / "manifest.json"
SOURCE_INDEX = SAMPLE_ROOT / "index.html"
SRC_DIR = SAMPLE_ROOT / "src"
PUBLIC_ICON = SAMPLE_ROOT / "public" / "icon.svg"
BUILD_UI_DIR = SAMPLE_ROOT / "dist" / "ui"
BUILD_INDEX = BUILD_UI_DIR / "index.html"

EXPECTED_ID = "official.sample-react-sidebar"
EXPECTED_VERSION = "1.0.0"
EXPECTED_ICON = "ui/icon.svg"
MAX_PACKAGE_BYTES = 32 * 1024 * 1024
MAX_ICON_BYTES = 256 * 1024
MAX_ENTRIES = 2000
MAX_ENTRY_UNCOMPRESSED = 64 * 1024 * 1024
MAX_TOTAL_UNCOMPRESSED = 128 * 1024 * 1024
MAX_SAFE_INTEGER = 2**53 - 1

EXPECTED_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; "
    "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; "
    "frame-src 'none'; worker-src 'none'"
)

FORBIDDEN_TAGS = {"iframe", "frame", "frameset", "object", "embed", "base", "applet", "portal"}
URL_ATTRS = ("src", "href", "action", "formaction", "poster", "data", "background", "srcset", "xlink:href")
EXECUTABLE_EXTENSIONS = {
    "exe", "dll", "so", "dylib", "com", "msi", "msix", "appx", "bat", "cmd", "ps1",
    "ps1xml", "vbs", "vbe", "wsf", "wsh", "scr", "jar", "sys", "drv", "sh", "bash",
    "zsh", "py", "node",
}

# 源码（src/** 与 index.html）禁止项：本项目自身不应出现这些写法。
SOURCE_FORBIDDEN: list[tuple[str, str]] = [
    (r"\beval\s*\(", "eval()"),
    (r"\bnew\s+Function\b", "new Function"),
    (r"(?<![\w.])Function\s*\(", "Function() 构造器"),
    (r"\bsetTimeout\s*\(\s*['\"`]", "setTimeout(字符串)"),
    (r"\bsetInterval\s*\(\s*['\"`]", "setInterval(字符串)"),
    (r"\binnerHTML\b", "innerHTML"),
    (r"\bouterHTML\b", "outerHTML"),
    (r"\binsertAdjacentHTML\b", "insertAdjacentHTML"),
    (r"\bdangerouslySetInnerHTML\b", "dangerouslySetInnerHTML"),
    (r"\bdocument\.write\b", "document.write"),
    (r"\bwindow\.open\b", "window.open"),
    (r"\bfetch\s*\(", "fetch() 直连网络"),
    (r"\bXMLHttpRequest\b", "XMLHttpRequest"),
    (r"\bWebSocket\b", "WebSocket"),
    (r"\bEventSource\b", "EventSource"),
    (r"\bsendBeacon\b", "sendBeacon"),
    (r"\bimportScripts\s*\(", "importScripts"),
    (r"\blocalStorage\b", "localStorage"),
    (r"\bsessionStorage\b", "sessionStorage"),
    (r"\bindexedDB\b", "indexedDB"),
    (r"\bdocument\.cookie\b", "document.cookie"),
    (r"\bpostMessage\b", "postMessage（宿主已注入桥，不要自己写）"),
    (r"\bjavascript\s*:", "javascript: URL"),
    (r"\balert\s*\(", "alert()（侧栏 sandbox 不允许弹窗）"),
    (r"\bconfirm\s*\(", "confirm()（侧栏 sandbox 不允许弹窗）"),
    (r"\bprompt\s*\(", "prompt()（侧栏 sandbox 不允许弹窗）"),
    (r"<\s*form\b", "<form>（CSP form-action 'none'，保存不要用表单提交）"),
    (r"\btype\s*=\s*['\"]submit['\"]", "type=\"submit\""),
    (r"\bonSubmit\s*=", "onSubmit 事件"),
    (r"\bonsubmit\s*=", "onsubmit 事件"),
    (r"\bBearer\s+[A-Za-z0-9._~+/=-]+", "疑似 Bearer 凭据"),
    (r"\baccess_token\b|\brefresh_token\b", "疑似 token 字段"),
    (r"\bhttps?://", "源码中的远程 URL"),
]

# 构建产物 JS 禁止项：若出现将触碰冻结 CSP 或绕过宿主桥（React 运行时自身含 innerHTML/
# postMessage 字符串，故这两项只在源码层检查，不在此扫描）。
BUILT_JS_FORBIDDEN: list[tuple[str, str]] = [
    (r"\beval\s*\(", "eval()"),
    (r"\bnew\s+Function\b", "new Function"),
    (r"\bdocument\.write\s*\(", "document.write"),
    (r"\bfetch\s*\(", "fetch()（CSP connect-src 'none'）"),
    (r"\bXMLHttpRequest\b", "XMLHttpRequest"),
    (r"\bWebSocket\b", "WebSocket"),
    (r"\bEventSource\b", "EventSource"),
    (r"\bsendBeacon\b", "sendBeacon"),
    (r"\blocalStorage\b", "localStorage"),
    (r"\bsessionStorage\b", "sessionStorage"),
    (r"\bindexedDB\b", "indexedDB"),
    (r"\bdocument\.cookie\b", "document.cookie"),
    (r"\bwindow\.open\b", "window.open"),
    (r"\balert\s*\(", "alert()"),
    (r"\bconfirm\s*\(", "confirm()"),
    (r"\bprompt\s*\(", "prompt()"),
    (r"sourceMappingURL", "sourceMappingURL（不应带 .map）"),
    (r"\bimportScripts\s*\(", "importScripts"),
]

BUILT_CSS_FORBIDDEN: list[tuple[str, str]] = [
    (r"https?://", "远程 URL"),
    (r"@import\b", "@import"),
    (r"javascript\s*:", "javascript: URL"),
    (r"sourceMappingURL", "sourceMappingURL"),
]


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
        self.scripts: list[dict[str, str]] = []
        self.links: list[dict[str, str]] = []
        self.metas: list[dict[str, str]] = []
        self.urls: list[tuple[str, str, str]] = []
        self.tags: list[str] = []
        self.events: list[str] = []
        self.inline_scripts: list[str] = []
        self.ids: list[str] = []
        self._in_script = False
        self._script_has_src = False
        self._script_data: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        data = {key.lower(): (value if value is not None else "") for key, value in attrs}
        self.tags.append(tag)
        if "id" in data:
            self.ids.append(data["id"])
        for key in data:
            if key.startswith("on"):
                self.events.append(f"<{tag} {key}=...>")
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

    def handle_data(self, data: str) -> None:
        if self._in_script and not self._script_has_src:
            if data.strip():
                self._script_data.append(data.strip())

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self._in_script:
            if not self._script_has_src and self._script_data:
                self.inline_scripts.append("".join(self._script_data).strip())
            self._in_script = False
            self._script_data = []


def parse_html(path: Path) -> tuple[str, PageParser]:
    text = path.read_text(encoding="utf-8")
    parser = PageParser()
    parser.feed(text)
    parser.close()
    return text, parser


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

    def expect(condition: bool, message: str) -> None:
        if not condition:
            report.error(f"manifest: {message}")

    expect(manifest.get("schemaVersion") == "1.0", "schemaVersion 必须为 '1.0'")
    expect(manifest.get("apiVersion") == "1.0", "apiVersion 必须为 '1.0'")
    expect(manifest.get("id") == EXPECTED_ID, f"id 必须为 {EXPECTED_ID}")
    expect(manifest.get("version") == EXPECTED_VERSION, f"version 必须为 {EXPECTED_VERSION}")
    expect(manifest.get("entry") == "ui/index.html", "entry 必须为 ui/index.html")
    expect(manifest.get("icon") == EXPECTED_ICON, f"icon 必须为 {EXPECTED_ICON}")
    expect(manifest.get("logic") is None, "logic 必须为 null（纯 UI 插件）")
    expect(manifest.get("publisher") == {"id": "official"}, "publisher 必须为 {id: 'official'}")
    expect(isinstance(manifest.get("name"), str) and bool(str(manifest.get("name")).strip()), "name 不能为空")
    expect(isinstance(manifest.get("description"), str) and bool(manifest.get("description")), "description 应存在")
    expect(isinstance(manifest.get("author"), str) and bool(manifest.get("author")), "author 应存在")
    expect(isinstance(manifest.get("license"), str) and bool(manifest.get("license")), "license 应存在")
    expect(manifest.get("minClientVersion") == "1.0.0", "minClientVersion 应为 1.0.0")
    ui = manifest.get("ui")
    expect(isinstance(ui, dict) and ui.get("dir") in ("ui", "ui/"), "ui.dir 仅允许 'ui' 或 'ui/'")
    surfaces = manifest.get("surfaces")
    expect(isinstance(surfaces, dict) and set(surfaces.keys()) == {"sidebar"}, "surfaces 只声明 sidebar")
    if isinstance(surfaces, dict):
        sidebar = surfaces.get("sidebar")
        expect(isinstance(sidebar, list) and len(sidebar) == 1, "surfaces.sidebar 必须恰有 1 项")
        if isinstance(sidebar, list) and len(sidebar) == 1 and isinstance(sidebar[0], dict):
            expect(sidebar[0].get("id") == "main", "sidebar id 必须为 'main'")
            expect(sidebar[0].get("title") == "侧栏便签", "sidebar title 应为 '侧栏便签'")
    expect(manifest.get("platformScopes") == [], "platformScopes 必须为空（不调用平台数据）")
    expect(manifest.get("capabilities") == [], "capabilities 必须为空（只用 getContext/kv）")
    expect(manifest.get("origins") == [], "origins 必须为空（不直连网络）")
    expect(manifest.get("hotkeys") == [], "hotkeys 必须为空")
    expect(manifest.get("events") == [], "events 必须为空")
    settings = manifest.get("settings")
    schema = settings.get("schema") if isinstance(settings, dict) else None
    props = schema.get("properties") if isinstance(schema, dict) else None
    expect(isinstance(props, dict) and set(props.keys()) == {"note", "compact"}, "settings.schema.properties 应为 note + compact")
    if isinstance(props, dict):
        note = props.get("note", {})
        compact = props.get("compact", {})
        expect(
            isinstance(note, dict)
            and note.get("type") == "string"
            and note.get("maxLength") == 500
            and note.get("default") == "",
            "settings.schema.properties.note（string maxLength=500 default=\"\"）不符",
        )
        expect(
            isinstance(compact, dict)
            and compact.get("type") == "boolean"
            and compact.get("default") is False,
            "settings.schema.properties.compact（boolean default=false）不符",
        )
    allowed_top = {
        "schemaVersion", "apiVersion", "id", "name", "version", "minClientVersion", "description",
        "author", "publisher", "license", "entry", "icon", "ui", "logic", "surfaces", "platformScopes",
        "capabilities", "origins", "hotkeys", "events", "notifications", "settings",
    }
    unknown = set(manifest.keys()) - allowed_top
    expect(not unknown, f"出现预期外顶层字段：{sorted(unknown)}")
    report.ok(
        f"manifest 校验通过（id={manifest.get('id')} v{manifest.get('version')}，仅 sidebar，无能力/scope/origins/热键/事件）"
    )
    return manifest, raw


def check_vite_config(report: Report) -> None:
    path = SAMPLE_ROOT / "vite.config.ts"
    if not path.is_file():
        report.error("缺少 vite.config.ts")
        return
    text = path.read_text(encoding="utf-8")
    if re.search(r"\bbase\s*:\s*['\"]\.\/['\"]", text):
        report.ok("vite.config.ts：base 为相对路径 './'")
    else:
        report.error("vite.config.ts：必须设置 base: './'（侧栏 iframe 挂在 /__iframe/<token>/ui/ 下，绝对路径会 404）")
    if re.search(r"\boutDir\s*:\s*['\"]dist\/ui['\"]", text):
        report.ok("vite.config.ts：outDir 为 dist/ui")
    else:
        report.error("vite.config.ts：必须设置 build.outDir: 'dist/ui'")
    if re.search(r"\bsourcemap\s*:\s*false\b", text):
        report.ok("vite.config.ts：关闭 sourcemap")
    else:
        report.error("vite.config.ts：建议/必须设置 build.sourcemap: false（避免 .map 进入插件包）")
    if re.search(r"\bmanifest\s*:\s*true\b", text):
        report.error("vite.config.ts：不要开启 build.manifest（会生成 ui/.vite/manifest.json 隐藏文件）")
    else:
        report.ok("vite.config.ts：未启用 build.manifest（不会生成隐藏的 .vite 目录）")


def source_files() -> list[Path]:
    files: list[Path] = []
    if SRC_DIR.is_dir():
        files.extend(sorted(p for p in SRC_DIR.rglob("*") if p.is_file()))
    return files


def check_source(report: Report) -> None:
    required = [
        SAMPLE_ROOT / "package.json",
        SAMPLE_ROOT / "package-lock.json",
        SAMPLE_ROOT / "tsconfig.json",
        SAMPLE_ROOT / "vite.config.ts",
        SOURCE_INDEX,
        PUBLIC_ICON,
        SRC_DIR / "main.tsx",
        SRC_DIR / "App.tsx",
        SRC_DIR / "host.ts",
        SRC_DIR / "state.ts",
        SRC_DIR / "styles.css",
    ]
    missing = [p.relative_to(SAMPLE_ROOT).as_posix() for p in required if not p.is_file()]
    if missing:
        report.error(f"缺少源文件：{missing}")
    else:
        report.ok("样例源文件齐全（package.json / package-lock.json / tsconfig.json / vite.config.ts / index.html / src / public）")

    check_vite_config(report)

    package_path = SAMPLE_ROOT / "package.json"
    if package_path.is_file():
        try:
            package = json.loads(package_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            report.error(f"package.json 非法 JSON：{exc}")
        else:
            scripts = package.get("scripts", {}) if isinstance(package, dict) else {}
            deps = {}
            if isinstance(package, dict):
                deps.update(package.get("dependencies", {}) or {})
                deps.update(package.get("devDependencies", {}) or {})
            ok = (
                isinstance(scripts, dict)
                and "tsc --noEmit" in str(scripts.get("typecheck", ""))
                and "vite build" in str(scripts.get("build", ""))
                and all(name in deps for name in ("react", "react-dom", "vite", "@vitejs/plugin-react", "typescript"))
            )
            if ok:
                report.ok("package.json：typecheck / build 脚本与依赖声明齐全")
            else:
                report.error("package.json：缺少 typecheck/build 脚本或 react/react-dom/vite/@vitejs/plugin-react/typescript 依赖")

    # 源码 index.html（尚未构建）：只允许引用 ./src/main.tsx，CSP meta 与冻结策略一致。
    if SOURCE_INDEX.is_file():
        _html, parser = parse_html(SOURCE_INDEX)
        csp_values = [m.get("content", "") for m in parser.metas if m.get("http-equiv", "").lower() == "content-security-policy"]
        if len(csp_values) == 1 and " ".join(csp_values[0].split()) == EXPECTED_CSP:
            report.ok("index.html：CSP meta 与冻结 CSP（无 origins）逐项一致")
        else:
            report.error("index.html：CSP meta 缺失或不一致（必须与冻结 CSP 完全一致）")
        if parser.inline_scripts:
            report.error("index.html：禁止内联 <script>")
        else:
            report.ok("index.html：无内联脚本")
        if parser.events:
            report.error(f"index.html：禁止内联事件处理器：{parser.events[:5]}")
        for tag in parser.tags:
            if tag in FORBIDDEN_TAGS:
                report.error(f"index.html：禁止使用 <{tag}>")
        script_srcs = [s.get("src", "") for s in parser.scripts]
        if script_srcs == ["./src/main.tsx"]:
            report.ok("index.html：只引用 ./src/main.tsx（构建后由 Vite 改为 ./assets/**）")
        else:
            report.error(f"index.html：脚本引用应为 ['./src/main.tsx']，实际 {script_srcs}")
        bad_urls = [(t, k, v) for (t, k, v) in parser.urls if not v.startswith("./") or ".." in v]
        if bad_urls:
            report.error(f"index.html：存在非本地相对 URL：{bad_urls}")
        else:
            report.ok("index.html：资源引用均为本地相对路径")

    # 源码扫描
    scan_paths = [SOURCE_INDEX] + source_files()
    scan_paths = [p for p in scan_paths if p.is_file() and p.suffix in {".html", ".ts", ".tsx", ".css"}]
    violations: list[str] = []
    for path in scan_paths:
        text = path.read_text(encoding="utf-8")
        rel = path.relative_to(SAMPLE_ROOT).as_posix()
        for pattern, label in SOURCE_FORBIDDEN:
            for match in re.finditer(pattern, text, re.I):
                line_no = text.count("\n", 0, match.start()) + 1
                # 允许注释里说明 CSP/远程资源等概念的说明文字；这里只报实际代码命中，统一列出便于人工确认。
                violations.append(f"{rel}:{line_no}: {label} -> {match.group(0)[:40]!r}")
    if violations:
        report.error("源码命中禁止写法：\n  " + "\n  ".join(violations[:20]))
    else:
        report.ok("源码扫描：无内联脚本/内联事件/远程资源/表单提交/eval/innerHTML/localStorage/fetch 等禁止写法")

    # 按钮必须显式 type="button"（侧栏 sandbox 无 allow-forms；表单内缺省按钮会变成 submit）。
    app_path = SRC_DIR / "App.tsx"
    if app_path.is_file():
        app_text = app_path.read_text(encoding="utf-8")
        button_tags = re.findall(r"<\s*button\b([^>]*)>", app_text, re.I | re.S)
        bad_buttons = [attrs.strip()[:80] for attrs in button_tags if not re.search(r"\btype\s*=\s*['\"]button['\"]", attrs)]
        if button_tags and not bad_buttons:
            report.ok(f"src/App.tsx：{len(button_tags)} 个 <button> 均显式 type=\"button\"")
        elif bad_buttons:
            report.error(f"src/App.tsx：存在未显式 type=\"button\" 的按钮：{bad_buttons}")
        else:
            report.error("src/App.tsx：未找到预期按钮")

    # 图标：纯静态 SVG，≤256 KiB。
    if PUBLIC_ICON.is_file():
        raw = PUBLIC_ICON.read_bytes()
        if len(raw) > MAX_ICON_BYTES:
            report.error(f"public/icon.svg 过大：{len(raw)} B > {MAX_ICON_BYTES} B")
        icon_text = raw.decode("utf-8", errors="replace")
        if re.search(r"<\s*script\b", icon_text, re.I) or re.search(r"\bon\w+\s*=", icon_text, re.I):
            report.error("public/icon.svg 含脚本或事件属性（图标必须是纯静态 SVG）")
        elif re.search(r"(?:xlink:)?href\s*=\s*['\"]https?://", icon_text, re.I):
            report.error("public/icon.svg 含外链")
        else:
            report.ok(f"public/icon.svg：纯静态 SVG，{len(raw)} B（≤256 KiB）")


def _rel_assets(parser: PageParser) -> tuple[list[str], list[str], list[tuple[str, str, str]]]:
    scripts = [s.get("src", "") for s in parser.scripts if s.get("src")]
    styles = [l.get("href", "") for l in parser.links if l.get("rel", "").lower() == "stylesheet"]
    return scripts, styles, parser.urls


def check_built(report: Report) -> None:
    if not BUILD_UI_DIR.is_dir() or not BUILD_INDEX.is_file():
        report.error("未找到 dist/ui/index.html；请先在样例目录执行 `npm ci && npm run build`")
        return
    files = sorted(p for p in BUILD_UI_DIR.rglob("*") if p.is_file())
    rels = [p.relative_to(BUILD_UI_DIR).as_posix() for p in files]
    total_uncompressed = sum(p.stat().st_size for p in files)
    report.info(f"dist/ui 构建产物：{len(files)} 个文件，{total_uncompressed} B")
    if total_uncompressed > MAX_TOTAL_UNCOMPRESSED:
        report.error(f"dist/ui 解压后总大小超过上限：{total_uncompressed} B")

    for path, rel in zip(files, rels):
        if path.is_symlink():
            report.error(f"dist/ui 中禁止符号链接：{rel}")
        if any(part.startswith(".") for part in rel.split("/")):
            report.error(f"dist/ui 中禁止隐藏文件/目录：{rel}")
        if path.suffix.lower() == ".map":
            report.error(f"dist/ui 中不应包含 sourcemap：{rel}")
        ext = rel.rsplit(".", 1)[-1].lower() if "." in rel else ""
        if ext in EXECUTABLE_EXTENSIONS:
            report.error(f"dist/ui 中包含可执行扩展名：{rel}")
        if path.stat().st_size > MAX_ENTRY_UNCOMPRESSED:
            report.error(f"dist/ui 单文件超过 64 MiB：{rel}")

    html_text, parser = parse_html(BUILD_INDEX)
    csp_values = [m.get("content", "") for m in parser.metas if m.get("http-equiv", "").lower() == "content-security-policy"]
    if len(csp_values) == 1 and " ".join(csp_values[0].split()) == EXPECTED_CSP:
        report.ok("dist/ui/index.html：CSP meta 与冻结 CSP（无 origins）逐项一致")
    else:
        report.error("dist/ui/index.html：CSP meta 缺失或不一致")
    if parser.inline_scripts:
        report.error("dist/ui/index.html：出现内联脚本（构建产物被注入内联脚本或 CSP 会被拦截）")
    else:
        report.ok("dist/ui/index.html：无内联脚本")
    if parser.events:
        report.error(f"dist/ui/index.html：出现内联事件处理器：{parser.events[:5]}")
    if any(tag in FORBIDDEN_TAGS for tag in parser.tags):
        report.error(f"dist/ui/index.html：出现禁用标签：{[t for t in parser.tags if t in FORBIDDEN_TAGS]}")
    if re.search(r"<\s*form\b", html_text, re.I):
        report.error("dist/ui/index.html：出现 <form>（CSP form-action 'none'）")
    if any(m.get("http-equiv", "").lower() == "refresh" for m in parser.metas):
        report.error("dist/ui/index.html：不允许 meta refresh")

    scripts, styles, urls = _rel_assets(parser)
    if len(scripts) == 1 and re.fullmatch(r"\./assets/[A-Za-z0-9._-]+\.js", scripts[0]):
        report.ok(f"dist/ui/index.html：入口脚本为相对路径 {scripts[0]}")
    else:
        report.error(f"dist/ui/index.html：入口脚本应恰为 1 个 ./assets/*.js，实际 {scripts}")
    if len(styles) == 1 and re.fullmatch(r"\./assets/[A-Za-z0-9._-]+\.css", styles[0]):
        report.ok(f"dist/ui/index.html：样式为相对路径 {styles[0]}")
    else:
        report.error(f"dist/ui/index.html：样式应恰为 1 个 ./assets/*.css，实际 {styles}")
    for ref in scripts + styles:
        if ref and not (BUILD_UI_DIR / ref.removeprefix("./")).is_file():
            report.error(f"dist/ui/index.html 引用的资源不存在：{ref}")
    bad_urls = [
        (tag, key, value)
        for (tag, key, value) in urls
        if not (value.startswith("./assets/") or value.startswith("./"))
    ]
    if bad_urls:
        report.error(f"dist/ui/index.html：存在非本地相对路径 URL：{bad_urls}")
    else:
        report.ok("dist/ui/index.html：所有 URL 均为本地相对路径（无远程资源）")

    # 构建产物 JS 扫描
    js_files = [p for p in files if p.suffix.lower() in {".js", ".mjs"}]
    if not js_files:
        report.error("dist/ui 中没有 JS 产物")
    js_violations: list[str] = []
    for path in js_files:
        text = path.read_text(encoding="utf-8")
        rel = path.relative_to(BUILD_UI_DIR).as_posix()
        for pattern, label in BUILT_JS_FORBIDDEN:
            for match in re.finditer(pattern, text):
                line_no = text.count("\n", 0, match.start()) + 1
                js_violations.append(f"{rel}:{line_no}: {label}")
    if js_violations:
        report.error("构建产物 JS 命中 CSP/宿主规范禁止项：\n  " + "\n  ".join(js_violations[:20]))
    else:
        report.ok("构建产物 JS：无 eval/new Function/fetch/WebSocket/localStorage/sourceMappingURL 等高危调用")

    # 构建产物 CSS 扫描
    css_files = [p for p in files if p.suffix.lower() == ".css"]
    css_violations: list[str] = []
    for path in css_files:
        text = path.read_text(encoding="utf-8")
        rel = path.relative_to(BUILD_UI_DIR).as_posix()
        for pattern, label in BUILT_CSS_FORBIDDEN:
            for match in re.finditer(pattern, text, re.I):
                line_no = text.count("\n", 0, match.start()) + 1
                css_violations.append(f"{rel}:{line_no}: {label}")
    if css_violations:
        report.error("构建产物 CSS 命中禁止项：\n  " + "\n  ".join(css_violations[:20]))
    else:
        report.ok("构建产物 CSS：无远程 URL / @import / sourceMappingURL")

    if not (BUILD_UI_DIR / "icon.svg").is_file():
        report.error("dist/ui 缺少 icon.svg（manifest.icon 指向 ui/icon.svg）")
    elif PUBLIC_ICON.is_file() and (BUILD_UI_DIR / "icon.svg").read_bytes() != PUBLIC_ICON.read_bytes():
        report.error("dist/ui/icon.svg 与 public/icon.svg 不一致（Vite 应原样复制）")
    else:
        report.ok("dist/ui/icon.svg 存在且与 public/icon.svg 逐字节一致")


def check_zip(report: Report, zip_path: Path) -> None:
    if not zip_path.is_file():
        report.error(f"zip 文件不存在：{zip_path}（请先执行 python tools/build_zip.py）")
        return
    raw = zip_path.read_bytes()
    if len(raw) > MAX_PACKAGE_BYTES:
        report.error(f"zip 超过 32 MiB 上限：{len(raw)} B")
    try:
        archive = zipfile.ZipFile(zip_path)
    except zipfile.BadZipFile as exc:
        report.error(f"不是合法 zip：{exc}")
        return

    with archive:
        infos = archive.infolist()
        if len(infos) > MAX_ENTRIES:
            report.error(f"zip 条目数 {len(infos)} 超过 {MAX_ENTRIES}")
        names = [info.filename for info in infos]
        if len(set(names)) != len(names) or len({n.casefold() for n in names}) != len(names):
            report.error("zip 中存在重复条目名（含仅大小写不同）")
        if any(info.is_dir() for info in infos):
            report.error("zip 中不应含目录条目（build_zip.py 只写普通文件）")

        total = 0
        expected_ui: dict[str, bytes] = {}
        manifest_in_zip: bytes | None = None
        for info in infos:
            name = info.filename
            if name.startswith("/") or "\\" in name or ".." in PurePosixPath(name).parts:
                report.error(f"zip 非法路径：{name}")
                continue
            parts = PurePosixPath(name).parts
            if not parts or parts[0] not in {"manifest.json", "ui"}:
                report.error(f"zip 顶层只允许 manifest.json + ui/**：{name}")
                continue
            if any(part.startswith(".") for part in parts):
                report.error(f"zip 含隐藏文件/目录：{name}")
            ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
            if ext in EXECUTABLE_EXTENSIONS:
                report.error(f"zip 含可执行扩展名：{name}")
            mode = info.external_attr >> 16
            if mode and (mode & 0o170000) not in (0o100000, 0):
                report.error(f"zip 含非普通文件条目（mode=0o{mode:o}）：{name}")
            if info.file_size > MAX_ENTRY_UNCOMPRESSED:
                report.error(f"zip 单文件超过 64 MiB：{name}")
            total += info.file_size
            data = archive.read(info)
            if name == "manifest.json":
                manifest_in_zip = data
            elif name.startswith("ui/"):
                expected_ui[name[len("ui/"):]] = data

        if total > MAX_TOTAL_UNCOMPRESSED:
            report.error(f"zip 解压后总大小超过 128 MiB：{total}")
        if manifest_in_zip is None:
            report.error("zip 根缺少 manifest.json")
        elif manifest_in_zip != MANIFEST_PATH.read_bytes():
            report.error("zip 内 manifest.json 与仓库 manifest.json 不一致")
        else:
            report.ok("zip 内 manifest.json 与仓库文件逐字节一致")

        build_files = sorted(p for p in BUILD_UI_DIR.rglob("*") if p.is_file()) if BUILD_UI_DIR.is_dir() else []
        build_map = {p.relative_to(BUILD_UI_DIR).as_posix(): p.read_bytes() for p in build_files}
        if set(expected_ui) != set(build_map):
            missing = sorted(set(build_map) - set(expected_ui))
            extra = sorted(set(expected_ui) - set(build_map))
            report.error(f"zip 的 ui/** 与 dist/ui/** 不一致（缺失={missing}，多余={extra}）")
        else:
            mismatched = [rel for rel, data in build_map.items() if expected_ui.get(rel) != data]
            if mismatched:
                report.error(f"zip 的 ui/** 与 dist/ui/** 字节不一致：{mismatched}")
            else:
                report.ok("zip 的 ui/** 与 dist/ui/** 逐字节一致，无多余/缺失条目")
        if "ui/index.html" not in {f"ui/{rel}" for rel in build_map} and "index.html" not in build_map:
            report.error("zip 缺少 ui/index.html")
        if not (BUILD_UI_DIR / "icon.svg").is_file() and "icon.svg" not in expected_ui:
            report.error("zip 缺少 ui/icon.svg")
        report.ok(f"zip 结构合法：仅 manifest.json + ui/**（{len(infos)} 个条目，{len(raw)} B）")
        report.info(f"zip sha256: {hashlib.sha256(raw).hexdigest()}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="sample-react-sidebar 静态检查与构建产物/zip 校验")
    parser.add_argument("--zip", type=Path, default=None, help="同时校验构建出的插件 zip（如 dist/sample-react-sidebar.zip）")
    args = parser.parse_args(argv)

    report = Report()
    try:
        load_manifest(report)
        check_source(report)
        check_built(report)
        if args.zip is not None:
            check_zip(report, args.zip)
        else:
            report.info("未传 --zip：跳过 ZIP 结构检查（CI/发布前请带 --zip）")
    except CheckError as exc:
        report.error(str(exc))
    return report.summary()


if __name__ == "__main__":
    sys.exit(main())
