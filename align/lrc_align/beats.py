"""Beat grid for fillers and music breaks: beats from the mix, octet phase from where lyric lines start.

An octet is 8 beats (two 4/4 bars). The tracker gives beats but not bar starts; sung lines mostly start on a
strong beat, so the phase (0..7) is the one most line starts fall on (within `tol` s). Cached as beats.json.
"""

import json
import os

import numpy as np

from . import audio

SR = 22050


ZONES = [("Sub", 20, 60), ("Bass", 60, 250), ("Low mid", 250, 500), ("Mid", 500, 2000), ("Presence", 2000, 6000),
         ("Air", 6000, 16000)]
ZONE_HOP = 0.1


def zone_activity(y: np.ndarray) -> list:
    """Per 100 ms: each zone's level in dB above that zone's own song median."""
    import librosa

    hop = int(SR * ZONE_HOP)
    S = np.abs(librosa.stft(y, n_fft=4096, hop_length=hop)) ** 2
    f = librosa.fft_frequencies(sr=SR, n_fft=4096)
    db = np.stack([10 * np.log10(S[(f >= lo) & (f < hi)].sum(0) + 1e-10) for _, lo, hi in ZONES], 1)
    return (db - np.median(db, 0)).round(1).tolist()


def track(path: str, cache: str) -> dict:
    """{"tempo": bpm, "beats": [s, …], "zones": [[6 × dB] per 100 ms]} from the full mix (librosa), cached."""
    if os.path.exists(cache):
        grid = json.load(open(cache))
        if "zones" in grid:
            return grid
    import librosa

    y = audio.decode(path, SR, mono=True)[0]
    tempo, frames = librosa.beat.beat_track(y=y, sr=SR, units="frames", tightness=120)
    beats = librosa.frames_to_time(frames, sr=SR).round(3).tolist()
    grid = {"tempo": round(float(np.atleast_1d(tempo)[0]), 1), "beats": beats, "zones": zone_activity(y)}
    json.dump(grid, open(cache, "w"))
    return grid


def dominant_zone(zones: list, t0: float, t1: float) -> int:
    """Index of the zone most above its usual level over [t0, t1); -1 when there's no data."""
    a, b = int(t0 / ZONE_HOP), max(int(t0 / ZONE_HOP) + 1, int(t1 / ZONE_HOP))
    seg = np.array(zones[a:b])
    return int(np.argmax(seg.mean(0))) if len(seg) else -1


def octet_phase(beats: list, starts: list, tol: float = 0.15) -> tuple:
    """(phase, share): beat index ≡ phase (mod 8) that most line starts land on, and the share that do."""
    if len(beats) < 16 or not starts:
        return 0, 0.0
    b = np.array(beats)
    idx = [int(np.argmin(np.abs(b - s))) for s in starts]
    near = [i for i, s in zip(idx, starts) if abs(b[i] - s) <= tol]
    if not near:
        return 0, 0.0
    counts = np.bincount(np.array(near) % 8, minlength=8)
    bar = counts.reshape(2, 4).sum(0)
    p4 = int(np.argmax(bar))
    p8 = p4 if counts[p4] >= counts[p4 + 4] else p4 + 4
    return p8, round(float((counts[p8] + counts[(p8 + 4) % 8]) / len(starts)), 2)


def boundaries(beats: list, phase: int, every: int = 8) -> np.ndarray:
    """Times of beats whose index ≡ phase (mod every)."""
    b = np.array(beats)
    return b[(np.arange(len(b)) - phase) % every == 0]


def snap_next(grid: np.ndarray, t: float, within: float) -> float:
    """First grid time ≥ t if it is within `within` s, else t."""
    after = grid[grid >= t - 0.05]
    return float(after[0]) if len(after) and after[0] - t <= within else t
