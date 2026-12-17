"""Which reference raag a melody follows, and whether the evidence is enough to say so.

Two scores per raag. Scale: the song's swaras are the raag's (little time outside it, none of it unused).
Grammar: the raag's pakad phrases recur, rising and falling steps stay on the swaras its aroha and avaroha allow,
and its vadi and samvadi carry the weight. Confidence = 0.30 scale + 0.70 grammar, so sharing seven notes with a
raag is never enough. The weights and thresholds are starting values, to be tuned on songs of known raag.
"""

import numpy as np

from . import features, phrases
from .swara import SWARAS

SCALE_WEIGHT, GRAMMAR_WEIGHT = 0.30, 0.70
MIN_SUNG, MIN_NOTES, MIN_TONIC = 20.0, 60, 0.35


def score(feat: dict, shape: list, raag: dict) -> dict:
    hist = features.vector(feat["hist"])
    inside = sorted(raag["scale"])
    outside = float(hist.sum() - hist[inside].sum())
    used = float(np.mean(np.minimum(1, hist[inside] / 0.02)))
    scale = used * max(0.0, 1 - 2 * outside)

    phrase = float(np.mean([min(1, phrases.count(shape, p) / 3) for p in raag["phrases"]]))
    up, down = phrases.moves(shape)
    allowed = []
    for steps, swaras in ((up, raag["up"]), (down, raag["down"])):
        ok = sorted(swaras)
        allowed.append(float(steps[np.ix_(ok, ok)].sum() / steps.sum()) if steps.sum() else 0.0)
    direction = float(np.mean(allowed))
    top = hist.max() or 1.0
    weight = float(0.6 * hist[raag["vadi_at"]] / top + 0.4 * hist[raag["samvadi_at"]] / top)
    grammar = 0.5 * phrase + 0.3 * direction + 0.2 * weight
    return {"name": raag["raag"], "deva": raag.get("deva", ""),
            "confidence": round(SCALE_WEIGHT * scale + GRAMMAR_WEIGHT * grammar, 3),
            "evidence": {"scale_similarity": round(scale, 3), "grammar_similarity": round(grammar, 3),
                         "phrase_similarity": round(phrase, 3), "direction_similarity": round(direction, 3),
                         "emphasis_similarity": round(weight, 3),
                         "outside_scale": [s for i, s in enumerate(SWARAS) if i not in raag["scale"] and hist[i] >= 0.02],
                         "pakad_found": {p: phrases.count(shape, q) for p, q in zip(raag["pakad"], raag["phrases"])}}}


def rank(feat: dict, shape: list, raags: list) -> list:
    """Every raag scored against the melody (its features and phrase contours), best first."""
    return sorted((score(feat, shape, r) for r in raags), key=lambda c: -c["confidence"])


def verdict(ranked: list, tonic: dict | None, feat: dict) -> tuple:
    """(classification, reason): `raag`, `raag-inspired`, `similar-scale` or `unclassified` — never a forced name."""
    if tonic is None or feat["sung"] < MIN_SUNG or feat["notes"] < MIN_NOTES:
        return "unclassified", f"insufficient evidence: {feat['sung']} s of sung notes, {feat['notes']} notes"
    if tonic["confidence"] < MIN_TONIC:
        return "unclassified", f"tonic uncertain ({tonic['note']}, {tonic['confidence']}): confirm it with --tonic"
    if not ranked:
        return "unclassified", "no reference raags"
    top = ranked[0]
    ev = top["evidence"]
    lead = top["confidence"] - ranked[1]["confidence"] if len(ranked) > 1 else 1.0
    if top["confidence"] >= 0.75 and ev["scale_similarity"] >= 0.85 and ev["grammar_similarity"] >= 0.65 and lead >= 0.05:
        return "raag", f"scale and phrases of {top['name']}"
    if top["confidence"] >= 0.60 and ev["grammar_similarity"] >= 0.50:
        return "raag-inspired", f"phrases lean to {top['name']}, not conclusively"
    if ev["scale_similarity"] >= 0.85:
        return "similar-scale", f"shares the scale of {top['name']} but not its phrases"
    return "unclassified", "no reference raag fits"
