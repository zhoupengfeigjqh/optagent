# -*- coding: utf-8 -*-
"""振动信号特征提取（纯 numpy，确定性）。

每个分析窗口输出：
- 时域：RMS、峭度、峰值因子；
- 频域：轴承特征频率（BPFO/BPFI/BSF/FTF）的包络谱幅值、轴频 1x/2x 幅值。
三轴各算一遍后取最大值聚合，避免个别轴缺失导致完全失效。
"""
from __future__ import annotations

import math

import numpy as np

EPS = 1e-12
# 包络解调带通范围（避开轴频等低频与直流；采样率不足时自动退化为全带）
DEMOD_LOW_HZ = 200.0
DEMOD_HIGH_HZ = 8000.0


def bearing_frequencies(rpm: float, z: float, ball_d: float, pitch_d: float, contact_deg: float) -> dict:
    """由轴承几何参数与转速计算故障特征频率（Hz）。"""
    fr = max(rpm, 1.0) / 60.0
    ratio = (ball_d / max(pitch_d, EPS)) * math.cos(math.radians(contact_deg))
    ratio = min(max(ratio, 0.0), 0.99)
    bpo = z / 2.0 * fr * (1.0 - ratio)
    bpi = z / 2.0 * fr * (1.0 + ratio)
    bsf = (max(pitch_d, EPS) / (2.0 * max(ball_d, EPS))) * fr * (1.0 - ratio * ratio)
    ftf = fr / 2.0 * (1.0 - ratio)
    return {
        "BPFO": bpo,
        "BPFI": bpi,
        "BSF": bsf,
        "FTF": ftf,
        "shaft": fr,
    }


def _band_amp(spec: np.ndarray, freqs: np.ndarray, f: float, df: float) -> float:
    if f <= 0 or f >= freqs[-1]:
        return 0.0
    bw = max(2.0 * df, 0.05 * f)
    mask = (freqs >= f - bw) & (freqs <= f + bw)
    if not np.any(mask):
        return 0.0
    return float(np.max(spec[mask]))


def _bandpass_envelope(x: np.ndarray, fs: float) -> np.ndarray:
    """带通滤波 + FFT 法求解析信号包络（避开低频轴频与直流，避免引入 scipy）。"""
    n = len(x)
    spec = np.fft.fft(x)
    nyq = fs / 2.0
    low = DEMOD_LOW_HZ
    high = min(DEMOD_HIGH_HZ, nyq * 0.95)
    if high > low:
        freqs = np.fft.fftfreq(n, d=1.0 / fs)
        mask = (np.abs(freqs) >= low) & (np.abs(freqs) <= high)
        spec = spec * mask
    h = np.zeros(n)
    if n % 2 == 0:
        h[0] = 1.0
        h[n // 2] = 1.0
        h[1:n // 2] = 2.0
    else:
        h[0] = 1.0
        h[1:(n + 1) // 2] = 2.0
    return np.abs(np.fft.ifft(spec * h))


def _axis_features(x: np.ndarray, fs: float, bearing: dict) -> dict | None:
    x = np.asarray(x, dtype=float)
    x = x - np.mean(x)
    n = len(x)
    if n < 8:
        return None
    rms = float(np.sqrt(np.mean(x * x)))
    if rms < 1e-9:
        return None
    kurt = float(np.mean(x ** 4) / (rms ** 4))
    crest = float(np.max(np.abs(x)) / rms)

    window = np.hanning(n)
    wsum = float(window.sum()) or 1.0
    freqs = np.fft.rfftfreq(n, d=1.0 / fs)
    df = fs / n
    spec = np.abs(np.fft.rfft(x * window)) * 2.0 / wsum
    # 去掉直流
    spec[0] = 0.0

    env = _bandpass_envelope(x, fs)
    env = env - np.mean(env)
    env_spec = np.abs(np.fft.rfft(env * window)) * 2.0 / wsum
    env_spec[0] = 0.0
    env_freqs = freqs

    fault_amps = {}
    for name in ("BPFO", "BPFI", "BSF", "FTF"):
        f0 = bearing[name]
        a1 = _band_amp(env_spec, env_freqs, f0, df)
        a2 = _band_amp(env_spec, env_freqs, 2.0 * f0, df)
        fault_amps[name] = a1 + 0.5 * a2

    shaft1 = _band_amp(spec, freqs, bearing["shaft"], df)
    shaft2 = _band_amp(spec, freqs, 2.0 * bearing["shaft"], df)
    return {
        "rms": rms,
        "kurt": kurt,
        "crest": crest,
        "fault_amps": fault_amps,
        "shaft1": shaft1,
        "shaft2": shaft2,
    }


def window_features(channels: dict, fs: float, bearing: dict) -> dict | None:
    """对三轴信号提取特征；全部轴无效返回 None。"""
    results = []
    for axis in ("X", "Y", "Z"):
        arr = channels.get(axis)
        if arr is None or len(arr) == 0:
            continue
        feat = _axis_features(arr, fs, bearing)
        if feat is not None:
            results.append(feat)
    if not results:
        return None
    return {
        "rms": max(r["rms"] for r in results),
        "kurt": max(r["kurt"] for r in results),
        "crest": max(r["crest"] for r in results),
        "fault_amps": {
            name: max(r["fault_amps"][name] for r in results)
            for name in ("BPFO", "BPFI", "BSF", "FTF")
        },
        "shaft1": max(r["shaft1"] for r in results),
        "shaft2": max(r["shaft2"] for r in results),
        "sample_count": int(len(next(iter(channels.values())))),
    }
