"""LRC parsing and the text the aligner sees (variant A: rules toward uroman's Hindi spelling).

Lyrics may be written in any script: a word with non-Latin letters is romanized first (Devanagari by the rules in
`translit`, every other script, Odia included, by `uroman`), then normalized like typed Latin lyrics. The words
shown keep their own script.
"""

import re
from dataclasses import dataclass, field

STAMP = re.compile(r"\[(\d+):(\d+(?:\.\d+)?)\]")
NON_LYRIC = re.compile(r"^(?:[\s~♪*.\-]*|\s*(?:<<|\[|\()?\s*(?:music|instrumental|interlude|intro|outro|chorus|bridge)\s*(?:>>|\]|\))?\s*)$", re.I)
TAG = re.compile(r"^\[(?:ar|ti|al|au|by|length|offset|re|ve|#):", re.I)
VOCABLE = re.compile(r"^(?:la+|ho+|hu+|oh+|aa+|o+|he+y|hm+|m+|oye|hoye|haaye|haye|aha|pa+|pap+a|ra+|ru+|tu+ru+)$")
SPLIT = re.compile(r"[\s\-.…,!?।॥|]+")
NON_ASCII = re.compile(r"[^\x00-\x7F]")
LETTERS = re.compile(r"[^a-z']")


@dataclass
class Word:
    text: str
    norm: str
    vocable: bool


@dataclass
class Line:
    start: float
    text: str
    words: list = field(default_factory=list)

    @property
    def lyric(self) -> bool:
        return bool(self.words)


def normalize_a(word: str) -> str:
    """Lowercase Latin letters only, then spelling rules toward uroman's romanized Hindi."""
    w = LETTERS.sub("", word.lower().replace("’", "'")).strip("'")
    if not w:
        return ""
    w = w.replace("ee", "ii").replace("oo", "uu").replace("w", "v").replace("q", "k")
    w = re.sub(r"ey$", "e", w)
    w = re.sub(r"(.)\1\1+", r"\1\1", w)
    return w


_uroman = None


def romanized(word: str) -> str:
    """`word` in Latin letters: itself when it already is, else through `translit` (uroman loaded on first need)."""
    global _uroman
    if not NON_ASCII.search(word):
        return word
    from . import translit

    if _uroman is None and not translit.DEVA.search(word):
        import uroman

        _uroman = uroman.Uroman()
    return translit.to_latin(word, _uroman)


def split_words(text: str) -> list:
    """Display words: split on spaces, hyphens and dandas; a word with no letters is dropped."""
    out = []
    for raw in SPLIT.split(text.strip()):
        norm = normalize_a(romanized(raw))
        if norm:
            out.append(Word(raw.strip(".,!?…"), norm, bool(VOCABLE.match(norm))))
    return out


def parse_lrc(text: str) -> list:
    """Timed lines in time order. `~~~`, `<<MUSIC>>` and empty lines are kept as non-lyric markers.

    Lyric lines without a timestamp (between two timed ones) get times spread evenly between their neighbours.
    """
    rows = []
    for raw in text.splitlines():
        if TAG.match(raw.strip()):
            continue
        stamps = STAMP.findall(raw)
        body = STAMP.sub("", raw).strip()
        if not stamps and not body:
            continue
        words = [] if NON_LYRIC.match(body) else split_words(body)
        rows.append(([int(m) * 60 + float(s) for m, s in stamps], body, words))
    lines, pending = [], []
    for times, body, words in rows:
        if not times:
            pending.append((body, words))
            continue
        if pending and lines:
            t0, t1 = lines[-1].start, min(times)
            step = (t1 - t0) / (len(pending) + 1)
            for k, (b, w) in enumerate(pending, 1):
                lines.append(Line(round(t0 + k * step, 2), b, list(w)))
        pending = []
        for t in times:
            lines.append(Line(t, body, list(words)))
    lines.sort(key=lambda l: l.start)
    return lines
