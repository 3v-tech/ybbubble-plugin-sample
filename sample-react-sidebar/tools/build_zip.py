#!/usr/bin/env python3
"""构建 sample-react-sidebar 插件 zip（确定性、零第三方依赖）。

React + Vite + TypeScript 源码先由 `npm run build` 输出到 `dist/ui/**`；本脚本只打包
`manifest.json` + `dist/ui/**`，ZIP 内路径映射为 `manifest.json` + `ui/**`。
README、package.json、node_modules、vite 配置、tools 等一律不进入 ZIP。

用法（在样例目录或任意目录）：
    npm ci
    npm run build
    python tools/build_zip.py
    python tools/build_zip.py --out dist/custom.zip

默认输出：<sample>/dist/sample-react-sidebar.zip（dist/ 已被 .gitignore 忽略）。
"""

from __future__ import annotations

import argparse
import hashlib
import sys
import zipfile
from pathlib import Path

SAMPLE_ROOT = Path(__file__).resolve().parent.parent
MANIFEST_PATH = SAMPLE_ROOT / "manifest.json"
BUILD_UI_DIR = SAMPLE_ROOT / "dist" / "ui"
DEFAULT_OUT = SAMPLE_ROOT / "dist" / "sample-react-sidebar.zip"

# 固定时间戳 / 权限位，使同一构建产物多次打包得到相同 zip 字节（便于核对分发包）。
FIXED_ZIP_TIME = (2026, 1, 1, 0, 0, 0)
UNIX_FILE_MODE = 0o100644
ZIP_DEFLATE_LEVEL = 9


def collect_entries() -> list[tuple[str, Path]]:
    """返回 [(zip 内路径, 源文件)]；manifest 在首位，ui 下文件按名称排序。"""
    if not (BUILD_UI_DIR / "index.html").is_file():
        raise SystemExit(
            "错误：未找到 dist/ui/index.html；请先在样例目录执行 `npm ci && npm run build`。"
        )
    if not MANIFEST_PATH.is_file():
        raise SystemExit(f"错误：未找到 {MANIFEST_PATH}")

    entries: list[tuple[str, Path]] = [("manifest.json", MANIFEST_PATH)]
    ui_files = sorted(p for p in BUILD_UI_DIR.rglob("*") if p.is_file())
    if not ui_files:
        raise SystemExit(f"错误：{BUILD_UI_DIR} 下没有可打包文件")
    seen: set[str] = set()
    for path in ui_files:
        if path.is_symlink():
            raise SystemExit(f"错误：拒绝打包符号链接 {path}")
        rel_ui = path.relative_to(BUILD_UI_DIR).as_posix()
        rel = f"ui/{rel_ui}"
        if rel in seen:
            raise SystemExit(f"错误：重复条目 {rel}")
        if any(part.startswith(".") for part in rel.split("/")):
            raise SystemExit(f"错误：拒绝打包隐藏文件/目录 {rel}")
        seen.add(rel)
        entries.append((rel, path))
    return entries


def build(out_path: Path, quiet: bool = False) -> int:
    entries = collect_entries()
    out_path = out_path.resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_name(out_path.name + ".tmp")
    if tmp_path.exists():
        tmp_path.unlink()

    with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=ZIP_DEFLATE_LEVEL) as zf:
        for arcname, source in entries:
            info = zipfile.ZipInfo(arcname, date_time=FIXED_ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3  # Unix：让 external_attr 的 unix_mode 被识别为普通文件（0o100644）
            info.external_attr = UNIX_FILE_MODE << 16
            zf.writestr(info, source.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=ZIP_DEFLATE_LEVEL)

    tmp_path.replace(out_path)
    data = out_path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if not quiet:
        print(f"zip: {out_path}")
        print(f"size: {len(data)} bytes")
        print(f"sha256: {digest}")
        print(f"entries ({len(entries)}):")
        for arcname, source in entries:
            print(f"  {arcname}  ({source.stat().st_size} bytes)")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="构建 sample-react-sidebar 插件 zip（仅 manifest.json + dist/ui/** → ui/**）"
    )
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"输出 zip 路径（默认 {DEFAULT_OUT}）")
    parser.add_argument("--quiet", action="store_true", help="只写文件，不打印条目")
    args = parser.parse_args(argv)
    return build(args.out, quiet=args.quiet)


if __name__ == "__main__":
    sys.exit(main())
