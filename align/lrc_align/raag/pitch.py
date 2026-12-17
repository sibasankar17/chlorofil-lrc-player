"""Vocal melody: pYIN on the Demucs stem, then the stable notes on the singer's own semitone grid.

The stem still carries instrument leakage, so a frame only counts when pYIN tracks it as voiced (its path
decision, with only a low floor on the frame probability: weak frames inside a held note are still that note),
the stem is active there (`audio.activity`) and it is not just faint bleed. Notes are runs of one semitone that
last; anything shorter is a glide or an ornament and is left out of the note list (but measured, see `ornament`).
"""

import os

import numpy as np

from .. import audio

HOP = 0.01
FMIN, FMAX = 70.0, 1000.0
MIN_PROB = 0.1
MIN_ACTIVITY = 0.3
MIN_LEVEL_DB = -50.0


def track(wav: np.ndarray, cache: str | None = None) -> dict:
    """{"f0": Hz per 10 ms (0 where unvoiced), "prob": voiced probability} of the stem (pYIN), cached as npz."""
    if cache and os.path.exists(cache):
        saved = np.load(cache)
        if "f0" in saved and float(saved["hop"]) == HOP:
            return {"f0": saved["f0"], "prob": saved["prob"]}
    import librosa

    f0, voiced, prob = librosa.pyin(wav, fmin=FMIN, fmax=FMAX, sr=audio.SR, frame_length=1024,
                                    hop_length=int(audio.SR * HOP))
    out = {"f0": np.where(voiced, np.nan_to_num(f0), 0).astype(np.float32), "prob": prob.astype(np.float32)}
    if cache:
        np.savez_compressed(cache, hop=HOP, **out)
    return out


def melody(wav: np.ndarray, f0: np.ndarray, prob: np.ndarray) -> np.ndarray:
    """MIDI pitch per 10 ms frame; NaN where nothing is reliably sung."""
    midi = np.full(len(f0), np.nan)
    act = audio.activity(wav)
    if not len(act):
        return midi
    hop = int(audio.SR * HOP)
    n = min(len(f0), len(wav) // hop)
    level = np.full(len(f0), -120.0)
    level[:n] = 10 * np.log10((wav[:n * hop].reshape(n, hop) ** 2).mean(1) + 1e-12)
    at = np.minimum((np.arange(len(f0)) * HOP / 0.02).astype(int), len(act) - 1)
    ok = (f0 > 0) & (prob >= MIN_PROB) & (act[at] >= MIN_ACTIVITY) & (level >= MIN_LEVEL_DB)
    midi[ok] = 69 + 12 * np.log2(f0[ok] / 440)
    return midi


def tuning(midi: np.ndarray) -> float:
    """The singer's offset from the A440 grid in semitones (-0.5..0.5]: circular mean of the steady frames."""
    steady = midi[1:][np.abs(np.diff(midi)) < 0.1]
    if not len(steady):
        return 0.0
    return float(np.angle(np.exp(2j * np.pi * (steady % 1)).mean()) / (2 * np.pi))


def notes(midi: np.ndarray, offset: float, min_dur: float = 0.07, bridge: float = 0.03) -> list:
    """[(start s, end s, semitone, deviation in semitones)]: runs of one grid semitone lasting ≥ `min_dur`.

    Runs of ≤ 20 ms are dropped first (octave slips, consonants), then equal neighbours ≤ `bridge` s apart join.
    The semitone is a MIDI number on the grid shifted by `offset`.
    """
    q = np.where(np.isnan(midi), -1000, np.round(np.nan_to_num(midi) - offset)).astype(int)
    edges = np.flatnonzero(np.diff(q)) + 1
    runs = []
    for s, e in zip(np.concatenate([[0], edges]), np.concatenate([edges, [len(q)]])):
        if q[s] == -1000 or e - s < 3:
            continue
        if runs and runs[-1][2] == q[s] and (s - runs[-1][1]) * HOP <= bridge:
            runs[-1] = (runs[-1][0], e, q[s])
        else:
            runs.append((s, e, q[s]))
    return [(round(s * HOP, 2), round(e * HOP, 2), int(p), round(float(np.nanmean(midi[s:e])) - offset - p, 3))
            for s, e, p in runs if (e - s) * HOP >= min_dur]


def ornament(midi: np.ndarray, found: list) -> dict:
    """{"glide": share of sung time outside stable notes, "wobble": median pitch spread inside a note, cents}."""
    sung = int((~np.isnan(midi)).sum())
    if not sung or not found:
        return {"glide": 0.0, "wobble": 0.0}
    spans = [(int(round(s / HOP)), int(round(e / HOP))) for s, e, _, _ in found]
    held = sum(int((~np.isnan(midi[s:e])).sum()) for s, e in spans)
    wobble = float(np.median([np.nanstd(midi[s:e]) for s, e in spans])) * 100
    return {"glide": round(1 - held / sung, 3), "wobble": round(wobble, 1)}
