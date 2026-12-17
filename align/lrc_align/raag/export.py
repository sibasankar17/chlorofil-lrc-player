"""The `<song>.raag.json` report and its text form for the terminal."""

import json

from .swara import NAMES, SWARAS

VERSION = 1
CANDIDATES = 5


def report(song: str, audio_path: str, mel: dict, feat: dict, ranked: list, classification: str, reason: str) -> dict:
    top = ranked[0]["evidence"] if ranked else {}
    tonic = mel["tonic"]
    return {"song": song, "audio": audio_path, "analysis_version": VERSION, "tonic": tonic,
            "swaras": [NAMES[SWARAS.index(s)] for s in feat["swaras"]], "features": feat, "ornament": mel["ornament"],
            "raag_candidates": ranked[:CANDIDATES], "classification": classification, "reason": reason,
            "evidence": {"tonic_confidence": tonic["confidence"] if tonic else None, "sung_seconds": feat["sung"],
                         "notes": feat["notes"],
                         **{k: top.get(k) for k in ("scale_similarity", "grammar_similarity", "phrase_similarity",
                                                    "direction_similarity", "emphasis_similarity")}}}


def write(doc: dict, path: str) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)


def load(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _candidate(c: dict) -> str:
    ev = c["evidence"]
    name = f"{c['name']} ({c['deva']})" if c["deva"] else c["name"]
    return f"{name} {c['confidence']:.2f} · scale {ev['scale_similarity']:.2f} · grammar {ev['grammar_similarity']:.2f}"


def summary(doc: dict) -> str:
    feat, tonic = doc["features"], doc["tonic"]
    rows = [doc["song"]]
    if tonic:
        rows.append(f"  Sa       {tonic['note']} {tonic['cents']:+d} cents ({tonic['hz']} Hz) · "
                    f"confidence {tonic['confidence']:.2f} · {tonic['source']}")
        rows.append(f"  Swaras   {' '.join(feat['swaras'])}")
        rows.append(f"  Aroha    {' '.join(feat['aroha'])}  ·  Avaroha  {' '.join(feat['avaroha'])}")
        rows.append(f"  Vadi     {feat['vadi'] or '-'}  ·  Samvadi  {feat['samvadi'] or '-'}")
        rows.append("  Phrases  " + (", ".join(f"{m['phrase']} ×{m['count']}" for m in feat["pakad"][:6]) or "-"))
    rows.append(f"  Raag     {doc['classification']} — {doc['reason']}")
    rows += [f"           {i}. {_candidate(c)}" for i, c in enumerate(doc["raag_candidates"][:3], 1)]
    return "\n".join(rows)


def comparison(a: dict, b: dict, sim: dict) -> str:
    part = lambda k: "-" if sim[k] is None else f"{sim[k]:.2f}"
    return "\n".join([f"{a['song']}  ↔  {b['song']}",
                      f"  Similarity  {part('similarity')}  (0.30 scale + 0.70 grammar)",
                      f"  Scale       {part('scale_similarity')}",
                      f"  Grammar     {part('grammar_similarity')}  · steps {part('step_similarity')} · "
                      f"phrases {part('phrase_similarity')} · emphasis {part('emphasis_similarity')}",
                      f"  Ornament    {part('ornamentation_similarity')}"])


def grouping(result: dict) -> str:
    rows = []
    for g in result["groups"]:
        rows.append(g["label"] + (f"  (cohesion {g['cohesion']:.2f})" if g["cohesion"] is not None else ""))
        for s in g["songs"]:
            lean = f" · {s['raag']} {s['confidence']:.2f}" if s["raag"] else ""
            rows.append(f"  {s['song']}  [{s['role']} · {s['classification']}{lean}]")
        rows.append("")
    return "\n".join(rows).rstrip()
