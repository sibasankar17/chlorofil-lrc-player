"""Reference raags: `raags.json` beside this file, a hand-kept list meant to be corrected and extended.

Each entry: `raag`, `deva` (Devanagari name), `aroha`, `avaroha`, `vadi`, `samvadi`, `pakad` (any number of
characteristic phrases; add variants of other traditions as more phrases), optional `thaat`, `time`, `aliases`.
Swaras are written as in `swara.py`. The entries are a starting reference, not complete definitions.
"""

import json
import os

from .swara import SWARAS, sequence

PATH = os.path.join(os.path.dirname(__file__), "raags.json")


def load(path: str = PATH) -> list:
    """The entries with what scoring needs: `up`/`down`/`scale` (swara classes), `phrases` (degree lists)."""
    out = []
    with open(path, encoding="utf-8") as f:
        entries = json.load(f)
    for entry in entries:
        raag = dict(entry)
        raag["up"] = {d % 12 for d in sequence(entry["aroha"])}
        raag["down"] = {d % 12 for d in sequence(entry["avaroha"])}
        raag["phrases"] = [sequence(p) for p in entry["pakad"]]
        raag["scale"] = raag["up"] | raag["down"] | {d % 12 for p in raag["phrases"] for d in p}
        raag["vadi_at"], raag["samvadi_at"] = SWARAS.index(entry["vadi"]), SWARAS.index(entry["samvadi"])
        out.append(raag)
    return out


def find(name: str, raags: list) -> dict | None:
    """An entry by its name, Devanagari name or an alias, case-insensitive."""
    want = name.strip().casefold()
    for raag in raags:
        if want in {n.casefold() for n in (raag["raag"], raag.get("deva", ""), *raag.get("aliases", []))}:
            return raag
    return None
