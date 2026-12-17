"""Sa: the singer's tonic, scored from several cues instead of taking the most sung pitch.

Film songs rarely carry a drone, so each of the twelve pitch classes is scored on: how long it is held, whether
its Pa (or Ma) is there too, how often phrases come to rest on it, how well the sung pitch profile fits a key on
it, and how well the full mix does (the accompaniment's key, as lrc-analyze reads it). Confidence is the lead over
the runner-up together with how many cues agree; a wrong Sa is fixed by hand (`lrc-raag --tonic`).
"""

import numpy as np

from .. import analyze as acoustics
from .. import audio
from . import phrases

NOTES = acoustics.NOTES
FLATS = {"DB": "C#", "EB": "D#", "GB": "F#", "AB": "G#", "BB": "A#"}
WEIGHTS = {"held": 0.25, "fifth": 0.15, "rest": 0.25, "shape": 0.15, "mix": 0.20}


def pitch_class(name: str) -> int:
    name = name.strip().upper()
    name = FLATS.get(name, name)
    if name not in NOTES:
        raise SystemExit(f"--tonic: {name!r} is not a note (C, C#, Db … B) or 'auto'")
    return NOTES.index(name)


def mix_chroma(path: str) -> np.ndarray:
    """Pitch-class profile of the full mix, built as lrc-analyze builds it for the key."""
    avg, _ = acoustics.spectrum(audio.decode(path, acoustics.SR, mono=True)[0])
    freqs = np.arange(acoustics.FFT // 2) * acoustics.SR / acoustics.FFT
    band = (freqs >= 65) & (freqs <= 2000)
    chroma = np.zeros(12)
    np.add.at(chroma, np.round(12 * np.log2(freqs[band] / 16.3516)).astype(int) % 12, np.sqrt(avg[band]))
    return chroma


def key_fit(profile: np.ndarray) -> np.ndarray:
    """Per root: the better Krumhansl correlation (major or minor) of a pitch-class profile, floored at 0."""
    if profile.std() == 0:
        return np.zeros(12)
    return np.array([max(0.0, *(float(np.corrcoef(profile, np.roll(t, root))[0, 1])
                                for t in (acoustics.MAJOR, acoustics.MINOR))) for root in range(12)])


def _describe(pc: int, notes: list, offset: float) -> dict:
    """Sa on pitch class `pc`: its grid semitone at or just below the median sung note, and that in Hz."""
    median = float(np.median([n[2] for n in notes]))
    sa = round(median - (median - pc) % 12)
    return {"note": NOTES[pc], "cents": round(offset * 100), "hz": round(440 * 2 ** ((sa + offset - 69) / 12), 2),
            "semitone": sa}


def detect(notes: list, offset: float, chroma: np.ndarray | None = None) -> dict | None:
    """Sa from pitch notes `(start, end, semitone, …)`; None when nothing was sung."""
    if not notes:
        return None
    held, rest = np.zeros(12), np.zeros(12)
    for n in notes:
        held[n[2] % 12] += n[1] - n[0]
    for line in phrases.split(notes):
        rest[line[-1][2] % 12] += line[-1][1] - line[-1][0]
    cues = {"held": held, "fifth": np.maximum(np.roll(held, -7), 0.8 * np.roll(held, -5)), "rest": rest,
            "shape": key_fit(held)}
    if chroma is not None:
        cues["mix"] = key_fit(chroma)
    cues = {k: v / v.max() for k, v in cues.items() if v.max() > 0}
    score = sum(WEIGHTS[k] * v for k, v in cues.items()) / sum(WEIGHTS[k] for k in cues)
    order = np.argsort(-score)
    best = int(order[0])
    agree = float(np.mean([int(np.argmax(v)) == best for v in cues.values()]))
    lead = float(score[best] - score[order[1]])
    return {**_describe(best, notes, offset), "confidence": round(0.5 * agree + 0.5 * min(1.0, lead / 0.15), 2),
            "source": "auto", "candidates": [{"note": NOTES[i], "score": round(float(score[i]), 3)} for i in order[:3]],
            "cues": {k: NOTES[int(np.argmax(v))] for k, v in cues.items()}}


def manual(notes: list, offset: float, name: str) -> dict | None:
    """Sa as the user set it."""
    if not notes:
        return None
    return {**_describe(pitch_class(name), notes, offset), "confidence": 1.0, "source": "manual"}
