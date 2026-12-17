"""Songs grouped by melody: average-linkage clustering on pairwise similarity, then each group named — or not.

A group is called after a raag only when at least half its songs lean to that raag and one of them is a confident
match; otherwise it is just "similar melodic patterns". Songs without enough melody stay in their own group.
"""

from collections import Counter

import numpy as np

from . import compare

THRESHOLD = 0.7
ORDER = {"raag": 0, "similar": 1, "single": 2, "insufficient": 3}


def _entry(doc: dict, role: str) -> dict:
    top = doc["raag_candidates"][0] if doc["raag_candidates"] else None
    return {"song": doc["song"], "role": role, "classification": doc["classification"],
            "raag": top["name"] if top else None, "confidence": top["confidence"] if top else None}


def groups(docs: list, threshold: float = THRESHOLD) -> dict:
    """{"threshold", "groups": [{"kind", "label", "raag", "cohesion", "songs": […]}]} of raag reports."""
    usable = [d for d in docs if compare.comparable(d)]
    n = len(usable)
    sim = np.eye(n)
    for i in range(n):
        for j in range(i + 1, n):
            sim[i, j] = sim[j, i] = compare.similarity(usable[i], usable[j])["similarity"]
    labels = [1] * n
    if n > 1:
        from scipy.cluster.hierarchy import fcluster, linkage
        from scipy.spatial.distance import squareform

        labels = fcluster(linkage(squareform(1 - sim, checks=False), "average"), 1 - threshold, "distance")
    out = []
    for label in sorted(set(labels)):
        at = [i for i in range(n) if labels[i] == label]
        members = [usable[i] for i in at]
        leaning = Counter(m["raag_candidates"][0]["name"] for m in members
                          if m["classification"] in ("raag", "raag-inspired"))
        sure = {m["raag_candidates"][0]["name"] for m in members if m["classification"] == "raag"}
        raag = next((name for name, c in leaning.most_common() if 2 * c >= len(members) and name in sure), None)
        pairs = [sim[i, j] for i in at for j in at if i < j]
        kind = "raag" if raag else "similar" if len(members) > 1 else "single"
        text = f"{raag} candidates" if raag else "Similar melodic patterns" if len(members) > 1 else "No close match"
        roles = ["high confidence" if raag and m["classification"] == "raag" and m["raag_candidates"][0]["name"] == raag
                 else "similar melodic patterns" if len(members) > 1 else "ungrouped" for m in members]
        out.append({"kind": kind, "label": text, "raag": raag,
                    "cohesion": round(float(np.mean(pairs)), 3) if pairs else None,
                    "songs": [_entry(m, r) for m, r in zip(members, roles)]})
    rest = [d for d in docs if not compare.comparable(d)]
    if rest:
        out.append({"kind": "insufficient", "label": "Insufficient evidence", "raag": None, "cohesion": None,
                    "songs": [_entry(d, "insufficient evidence") for d in rest]})
    out.sort(key=lambda g: (ORDER[g["kind"]], -len(g["songs"])))
    return {"threshold": threshold, "groups": out}
