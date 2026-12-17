"""Music breaks as glyph lines, and the one .lrc writer.

`add_music` marks instrumental stretches: existing markers (`~~~`, `<<MUSIC>>`, `[Instrumental]`, a blank line
before a long gap) and any stretch of `gap` seconds or more with no words, including intro and outro. A music line
carries `music: true`, its kind (intro / break / outro) and `until` (the next line's start) for a countdown.

lrc-export <align.json> [-o out.lrc] [--gap 5] [--intro 🎵] [--brk "♪ ♪ ♪"] [--outro 🎵] [--plain]
rebuilds the .lrc from any alignment JSON.
"""

import argparse
import json
import os

GLYPHS = {"intro": "🎵", "break": "♪ ♪ ♪", "outro": "🎵"}
ZONE_EMOJI = ["🥁", "🎸", "🪘", "🎹", "🎻", "🪈"]


def stamp(t: float) -> str:
    m, s = divmod(max(0.0, t), 60)
    return f"{int(m):02d}:{s:05.2f}"


def _music(start: float, until: float, kind: str, glyphs: dict, marker: str = "") -> dict:
    return {"start": round(start, 2), "text": glyphs[kind], "words": [], "music": True, "kind": kind,
            "until": round(until, 2), "marker": marker}


def add_music(doc: dict, song_end: float, gap: float = 5.0, glyphs: dict = GLYPHS) -> dict:
    """Replace break markers with glyph lines and add them in every wordless gap ≥ `gap` s. Idempotent."""
    lines = [l for l in doc["lines"] if not l.get("music")]
    lyric = [l for l in lines if l["words"]]
    if not lyric:
        return doc
    first, last = lyric[0], lyric[-1]
    out = []
    for k, l in enumerate(lines):
        if l["words"]:
            out.append(l)
            continue
        nxt = next((m["words"][0]["start"] for m in lines[k + 1:] if m["words"]), song_end)
        prev_end = max((w["end"] for m in out for w in m["words"]), default=0.0)
        start = max(l["start"], prev_end)
        if nxt - start >= gap or (l["text"] and l["text"].strip()):
            kind = "intro" if not out or not any(m["words"] for m in out) else "outro" if nxt >= song_end else "break"
            if nxt - start >= 1.0:
                out.append(_music(start, nxt, kind, glyphs, l["text"]))
            continue
        out.append(l)
    filled = []
    for k, l in enumerate(out):
        filled.append(l)
        if not l["words"]:
            continue
        end = l["words"][-1]["end"]
        nxt_line = out[k + 1] if k + 1 < len(out) else None
        if nxt_line is not None and not nxt_line["words"]:
            continue
        nxt = nxt_line["words"][0]["start"] if nxt_line else song_end
        if nxt - end >= gap:
            filled.append(_music(end + 0.3, nxt, "outro" if nxt_line is None else "break", glyphs))
    if first["words"][0]["start"] >= gap and not (filled and filled[0].get("music")):
        filled.insert(0, _music(0.0, first["words"][0]["start"], "intro", glyphs))
    doc["lines"] = filled
    if doc.get("beats"):
        _fit_beats(doc)
    return doc


def _fit_beats(doc: dict, cap: int = 4) -> None:
    """Music lines start on the next octet boundary (2 s reach, else next beat); long breaks get a countdown
    line at each octet (♪ ♪ ♪ → ♪ ♪ → ♪, capped at `cap`); filler syllables land on successive beats."""
    import numpy as np

    from . import beats as B

    allb = np.array(doc["beats"])
    octs = B.boundaries(doc["beats"], doc.get("octet_phase", 0))
    one = float(np.median(np.diff(allb))) if len(allb) > 1 else 0.5
    out = []
    for l in doc["lines"]:
        if l.get("music"):
            s = B.snap_next(octs, l["start"], 2.0)
            if s == l["start"]:
                s = B.snap_next(allb, l["start"], 0.6)
            if s < l["until"] - one:
                l["start"] = round(s, 2)
            out.append(l)
            if l["kind"] == "outro":
                continue
            if l["kind"] == "break":
                left = int(np.sum((octs > l["start"] - 0.05) & (octs < l["until"] - one)))
                l["text"] = " ".join(["♪"] * max(1, min(cap, left)))
            marks = [t for t in octs if l["start"] + one < t < l["until"] - one]
            for t in marks:
                left = int(np.sum((octs > t - 0.05) & (octs < l["until"] - one)))
                out.append({"start": round(float(t), 2), "text": " ".join(["♪"] * max(1, min(cap, left))),
                            "words": [], "music": True, "kind": "count", "until": l["until"], "marker": ""})
            continue
        fill = [w for w in l["words"] if w.get("filler")]
        if fill and len(fill) == len(l["words"]):
            s0, e0 = fill[0]["start"], fill[-1]["end"]
            avail = allb[(allb >= s0 - 0.3) & (allb < e0)]
            if len(avail):
                step = max(1, len(avail) // len(fill))
                for k, w in enumerate(fill):
                    j = min(len(avail) - 1, k * step)
                    w["start"] = round(float(avail[j]), 3)
                for k, w in enumerate(fill):
                    w["end"] = round(fill[k + 1]["start"] - 0.01, 3) if k + 1 < len(fill) else round(max(e0, w["start"] + one), 3)
                l["start"] = min(l["start"], fill[0]["start"])
        out.append(l)
    doc["lines"] = sorted(out, key=lambda l: l["start"])
    if doc.get("zones") and doc.get("zone_emoji", True):
        _zone_emoji(doc)


def _zone_emoji(doc: dict, emoji: list = ZONE_EMOJI) -> None:
    """Prefix each music line with the emoji of the zone most active until the next line (frequency guess)."""
    from . import beats as B

    lines = doc["lines"]
    for k, l in enumerate(lines):
        if not l.get("music"):
            continue
        t1 = lines[k + 1]["start"] if k + 1 < len(lines) else l["until"]
        z = B.dominant_zone(doc["zones"], l["start"], max(t1, l["start"] + 0.5))
        if z < 0:
            continue
        notes = l["text"] if l["kind"] in ("break", "count") else ""
        l["zone"] = B.ZONES[z][0]
        l["text"] = (emoji[z] + " " + notes).strip()


def add_beats(doc: dict, audio_path: str, cache: str) -> None:
    """Tempo, beats and octet phase (from lyric line starts) into the doc."""
    from . import beats as B

    grid = B.track(audio_path, cache)
    starts = [l["words"][0]["start"] for l in doc["lines"] if l["words"] and not l["words"][0].get("filler")]
    phase, share = B.octet_phase(grid["beats"], starts)
    doc.update(tempo=grid["tempo"], beats=grid["beats"], octet_phase=phase, octet_share=share, zones=grid.get("zones"))


def write_lrc(doc: dict, path: str, words: bool = True) -> None:
    """Line stamp + word tags for lyric lines; glyph lines for music; blank markers as empty lines."""
    rows = []
    for l in doc["lines"]:
        if l["words"]:
            t0 = min(l["start"], l["words"][0]["start"])
            body = " ".join((f"<{stamp(w['start'])}>" if words else "") + w["text"] for w in l["words"])
            rows.append(f"[{stamp(t0)}] {body}" if words else f"[{stamp(t0)}]{body}")
        else:
            rows.append(f"[{stamp(l['start'])}]{l.get('text', '')}")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(rows) + "\n")


def main() -> None:
    p = argparse.ArgumentParser(prog="lrc-export")
    p.add_argument("align_json")
    p.add_argument("-o", "--out")
    p.add_argument("--gap", type=float, default=5.0)
    p.add_argument("--intro", default=GLYPHS["intro"])
    p.add_argument("--brk", default=GLYPHS["break"])
    p.add_argument("--outro", default=GLYPHS["outro"])
    p.add_argument("--plain", action="store_true", help="line-level only, no word tags")
    p.add_argument("--update-json", action="store_true", help="also write music lines and beats back into the .align.json")
    a = p.parse_args()
    doc = json.load(open(a.align_json, encoding="utf-8"))
    if not (doc.get("beats") and doc.get("zones")) and doc.get("audio") and os.path.exists(doc["audio"]):
        add_beats(doc, doc["audio"], os.path.join(os.path.dirname(os.path.abspath(a.align_json)), "beats.json"))
    end = doc.get("stats", {}).get("song_seconds") or max(w["end"] for l in doc["lines"] for w in l["words"]) + 5
    add_music(doc, end, a.gap, {"intro": a.intro, "break": a.brk, "outro": a.outro})
    out = a.out or os.path.splitext(a.align_json)[0].removesuffix(".align") + ".lrc"
    write_lrc(doc, out, words=not a.plain)
    if a.update_json:
        with open(a.align_json, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, indent=1)
    print(out)


if __name__ == "__main__":
    main()
