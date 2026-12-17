"""Swaras: pitch relative to Sa, on twelve semitones (microtonal shading is kept only as each note's deviation).

Shorthand: `S r R g G m M P d D n N` — lowercase is komal, `m` shuddh Ma, `M` tivra Ma. A trailing `,` is the
lower octave and `'` the upper one (`N, R G`, `P D S'`). A degree is semitones from the singer's middle Sa.
"""

SWARAS = "S r R g G m M P d D n N".split()
NAMES = ["Sa", "komal Re", "Re", "komal Ga", "Ga", "Ma", "tivra Ma", "Pa", "komal Dha", "Dha", "komal Ni", "Ni"]


def degrees(notes: list, sa: int) -> list:
    """Pitch notes `(start, end, semitone, …)` as `[start, end, degree]` from Sa (a semitone on the same grid)."""
    return [[n[0], n[1], n[2] - sa] for n in notes]


def token(degree: int) -> str:
    octave = degree // 12
    return SWARAS[degree % 12] + ("'" * octave if octave > 0 else "," * -octave)


def parse(text: str) -> int:
    name = text.rstrip("',")
    if name not in SWARAS:
        raise ValueError(f"not a swara: {text!r}")
    return SWARAS.index(name) + 12 * (text.count("'") - text.count(","))


def sequence(text: str) -> list:
    """`"N, R G"` → [-1, 2, 4]."""
    return [parse(t) for t in text.split()]


def show(degs) -> str:
    """Degrees as swaras, in the octave that needs the fewest marks."""
    degs = list(degs)
    if sum(d >= 12 for d in degs) > sum(d < 12 for d in degs):
        degs = [d - 12 for d in degs]
    return " ".join(token(d) for d in degs)
