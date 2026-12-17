"""How alike two songs are melodically, from their `.raag.json` features (relative to Sa, so key doesn't matter).

Scale: do they use the same swaras (presence, not how long each is held). Grammar: do they move the same way —
the same rising and falling steps, the same three-note phrases, the same swaras held and rested on.
Similarity = 0.30 scale + 0.70 grammar; the weights are starting values.
"""

import numpy as np

from . import features

SCALE_WEIGHT, GRAMMAR_WEIGHT = 0.30, 0.70


def _cosine(a: dict, b: dict) -> float:
    dot = sum(v * b.get(k, 0.0) for k, v in a.items())
    norm = np.sqrt(sum(v * v for v in a.values()) * sum(v * v for v in b.values()))
    return float(dot / norm) if norm else 0.0


def similarity(a: dict, b: dict) -> dict:
    """{"similarity", "scale_similarity", "grammar_similarity", …} of two raag reports."""
    fa, fb = a["features"], b["features"]
    pa, pb = (np.minimum(1, features.vector(f["hist"]) / 0.05) for f in (fa, fb))
    scale = float(np.minimum(pa, pb).sum() / max(np.maximum(pa, pb).sum(), 1e-9))
    steps = _cosine(fa["grams"]["2"], fb["grams"]["2"])
    phrase = _cosine(fa["grams"]["3"], fb["grams"]["3"])
    ea, eb = features.emphasis(fa), features.emphasis(fb)
    weight = float(ea @ eb / max(np.linalg.norm(ea) * np.linalg.norm(eb), 1e-9))
    grammar = 0.4 * steps + 0.4 * phrase + 0.2 * weight
    oa, ob = a.get("ornament") or {}, b.get("ornament") or {}
    ornament = round(1 - abs(oa["glide"] - ob["glide"]), 3) if "glide" in oa and "glide" in ob else None
    return {"similarity": round(SCALE_WEIGHT * scale + GRAMMAR_WEIGHT * grammar, 3),
            "scale_similarity": round(scale, 3), "grammar_similarity": round(grammar, 3),
            "step_similarity": round(steps, 3), "phrase_similarity": round(phrase, 3),
            "emphasis_similarity": round(weight, 3), "ornamentation_similarity": ornament}


def comparable(doc: dict) -> bool:
    """Whether a report has enough melody to compare at all."""
    return doc["tonic"] is not None and not doc["reason"].startswith("insufficient")
