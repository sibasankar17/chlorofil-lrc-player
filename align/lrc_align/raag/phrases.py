"""Melodic phrases: the note list cut at breaths, and the movements inside each phrase.

A phrase's contour is its degrees with repeats collapsed. An n-gram is n consecutive contour notes, keyed with its
first note folded into the middle octave, so `N, R G` sung in any octave is the same key and direction is kept
(`S R` rises, `R S` falls, `S N,` falls to the lower Ni).
"""

from collections import Counter

import numpy as np

GAP = 0.35


def split(notes: list, gap: float = GAP) -> list:
    """Notes `[start, end, value, …]` grouped into phrases at silences of ≥ `gap` s."""
    out = []
    for n in notes:
        if out and n[0] - out[-1][-1][1] < gap:
            out[-1].append(n)
        else:
            out.append([n])
    return out


def contour(phrase: list) -> list:
    out = []
    for n in phrase:
        if not out or out[-1] != n[2]:
            out.append(n[2])
    return out


def key(degs) -> tuple:
    shift = 12 * (degs[0] // 12)
    return tuple(d - shift for d in degs)


def ngrams(contours: list, n: int) -> Counter:
    return Counter(key(c[i:i + n]) for c in contours for i in range(len(c) - n + 1))


def count(contours: list, pattern: list) -> int:
    """How often `pattern` (degrees) occurs in the contours, in any octave."""
    want, n = key(pattern), len(pattern)
    return sum(key(c[i:i + n]) == want for c in contours for i in range(len(c) - n + 1))


def moves(contours: list) -> tuple:
    """(up, down): 12×12 counts of rising and falling steps between swara classes, [from][to]."""
    up, down = np.zeros((12, 12)), np.zeros((12, 12))
    for c in contours:
        for a, b in zip(c, c[1:]):
            (up if b > a else down)[a % 12][b % 12] += 1
    return up, down


def path(steps: np.ndarray, floor: float = 0.03) -> list:
    """Swara classes that take part in ≥ `floor` of the steps of one direction, low to high."""
    part = steps.sum(0) + steps.sum(1)
    total = part.sum()
    return [i for i in range(12) if total and part[i] / total >= floor]
