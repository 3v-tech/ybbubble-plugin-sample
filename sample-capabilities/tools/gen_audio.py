#!/usr/bin/env python3
"""生成 sample-capabilities 的 2 个内置 WAV 提示音（确定性、纯标准库、零第三方依赖）。

输出（进入 zip 的 ui/assets/）：
  ui/assets/chime.wav  上行双音（660 Hz 0.22 s + 880 Hz 0.38 s，尾部静音），总计 0.64 s
  ui/assets/beep.wav   短促提示音（880 Hz 0.28 s），总计 0.28 s

格式：RIFF/WAVE、PCM 16-bit 有符号小端、单声道、16000 Hz（宿主音频服务要求 WAV 头为
`RIFF....WAVE`；播放时由系统音频栈重采样）。
两份文件均由纯正弦波 + 短淡入淡出合成，不含任何人声/版权素材；同一脚本重复运行得到相同字节。

用法：
    python tools/gen_audio.py            # 写入 ui/assets/
    python tools/gen_audio.py --check    # 只校验现有文件（不写）
"""

from __future__ import annotations

import argparse
import math
import struct
import sys
from pathlib import Path

SAMPLE_ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = SAMPLE_ROOT / "ui" / "assets"

SAMPLE_RATE = 16000
CHANNELS = 1
BITS_PER_SAMPLE = 16
FADE_SECONDS = 0.012
AMPLITUDE = 0.36

# (文件名, 总时长秒, [(起始秒, 时长秒, 频率Hz, 音量系数), ...])
SPECS = [
    (
        "chime.wav",
        0.64,
        [(0.00, 0.22, 660.0, 0.9), (0.24, 0.38, 880.0, 1.0)],
    ),
    (
        "beep.wav",
        0.28,
        [(0.00, 0.28, 880.0, 1.0)],
    ),
]


def synth(total_seconds: float, notes: list[tuple[float, float, float, float]]) -> list[int]:
    """合成一段单声道 16-bit PCM（返回样本列表）。"""
    total_samples = int(round(total_seconds * SAMPLE_RATE))
    samples = [0.0] * total_samples
    for start, duration, frequency, gain in notes:
        start_index = int(round(start * SAMPLE_RATE))
        note_samples = int(round(duration * SAMPLE_RATE))
        fade_samples = max(1, int(round(FADE_SECONDS * SAMPLE_RATE)))
        for offset in range(note_samples):
            index = start_index + offset
            if index >= total_samples:
                break
            envelope = 1.0
            if offset < fade_samples:
                envelope = offset / fade_samples
            elif offset >= note_samples - fade_samples:
                envelope = max(0.0, (note_samples - 1 - offset) / fade_samples)
            value = math.sin(2.0 * math.pi * frequency * offset / SAMPLE_RATE)
            samples[index] += value * envelope * gain
    pcm: list[int] = []
    for value in samples:
        clamped = max(-1.0, min(1.0, value * AMPLITUDE))
        pcm.append(int(round(clamped * 32767.0)))
    return pcm


def wav_bytes(pcm: list[int]) -> bytes:
    data = struct.pack("<" + "h" * len(pcm), *pcm)
    data_size = len(data)
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + data_size,
        b"WAVE",
        b"fmt ",
        16,
        1,  # PCM
        CHANNELS,
        SAMPLE_RATE,
        SAMPLE_RATE * CHANNELS * BITS_PER_SAMPLE // 8,
        CHANNELS * BITS_PER_SAMPLE // 8,
        BITS_PER_SAMPLE,
        b"data",
        data_size,
    )
    return header + data


def build(name: str, total_seconds: float, notes: list[tuple[float, float, float, float]]) -> bytes:
    return wav_bytes(synth(total_seconds, notes))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成 sample-capabilities 内置 WAV 提示音")
    parser.add_argument("--check", action="store_true", help="只校验现有文件，不写入")
    args = parser.parse_args(argv)
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    failed = 0
    for name, total_seconds, notes in SPECS:
        target = ASSETS_DIR / name
        payload = build(name, total_seconds, notes)
        if args.check:
            if not target.is_file():
                print(f"[FAIL] {name}: 缺失（先运行 python tools/gen_audio.py）")
                failed += 1
                continue
            actual = target.read_bytes()
            if actual != payload:
                print(f"[FAIL] {name}: 与 gen_audio.py 生成结果不一致（{len(actual)} bytes vs {len(payload)} bytes）")
                failed += 1
            else:
                print(f"[OK] {name}: {len(actual)} bytes, RIFF/WAVE, {SAMPLE_RATE} Hz mono 16-bit, {total_seconds:.2f}s")
        else:
            target.write_bytes(payload)
            print(f"wrote {target.relative_to(SAMPLE_ROOT).as_posix()}  {len(payload)} bytes  {total_seconds:.2f}s")
    print("RESULT:", "PASS" if failed == 0 else "FAIL")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
