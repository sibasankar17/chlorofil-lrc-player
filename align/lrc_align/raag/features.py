"""What a melody is made of: swaras held, resting notes, rising and falling paths, recurring phrases."""

import numpy as np

from . import phrases
from .swara import SWARAS, show

PRESENT = 0.03
MOTIF_MIN = 3


def shares(values) -> dict:
    """12 numbers as {swara: share}, absent swaras left out."""
    total = float(np.sum(values))
    return {SWARAS[i]: round(float(v) / total, 4) for i, v in enumerate(values) if total and v > 0}


def vector(by_swara: dict) -> np.ndarray:
    return np.array([by_swara.get(s, 0.0) for s in SWARAS])


def emphasis(feat: dict) -> np.ndarray:
    """Weight of each swara: time held, and time held at phrase ends (nyas)."""
    return 0.6 * vector(feat["hist"]) + 0.4 * vector(feat["nyas"])


def contours(notes: list) -> list:
    return [phrases.contour(line) for line in phrases.split(notes)]


def extract(notes: list) -> dict:
    """Features of degree notes `[start, end, degree]`. Everything is relative to Sa, so a transposed song is equal."""
    lines = phrases.split(notes)
    shape = [phrases.contour(line) for line in lines]
    held, rest = np.zeros(12), np.zeros(12)
    for n in notes:
        held[n[2] % 12] += n[1] - n[0]
    for line in lines:
        rest[line[-1][2] % 12] += line[-1][1] - line[-1][0]
    feat = {"hist": shares(held), "nyas": shares(rest)}
    feat["swaras"] = [s for s in SWARAS if feat["hist"].get(s, 0) >= PRESENT]
    up, down = phrases.moves(shape)
    feat["aroha"] = [SWARAS[i] for i in phrases.path(up)]
    feat["avaroha"] = [SWARAS[i] for i in reversed(phrases.path(down))]

    weight = emphasis(feat)
    order = [int(i) for i in np.argsort(-weight) if weight[i] > 0]
    feat["vadi"] = SWARAS[order[0]] if order else None
    # the samvadi sits a fourth or a fifth from the vadi: the strongest swara that does
    pair = [i for i in order[1:] if (i - order[0]) % 12 in (5, 7) and SWARAS[i] in feat["swaras"]]
    feat["samvadi"] = SWARAS[pair[0]] if pair else None

    grams = {n: phrases.ngrams(shape, n) for n in (2, 3, 4)}
    motifs = [(c, k) for n in (3, 4) for k, c in grams[n].items() if c >= MOTIF_MIN]
    feat["pakad"] = [{"phrase": show(k), "count": c} for c, k in sorted(motifs, key=lambda m: (-m[0], m[1]))[:12]]
    feat["grams"] = {}
    for n in (2, 3):
        total = sum(grams[n].values())
        feat["grams"][str(n)] = {show(k): round(c / total, 4) for k, c in grams[n].most_common(80)}
    feat["notes"] = len(notes)
    feat["phrases"] = len(lines)
    feat["sung"] = round(float(held.sum()), 1)
    return feat
