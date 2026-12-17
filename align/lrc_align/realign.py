"""lrc-realign <align.json> [-o out.align.json]: re-time the words of an existing alignment with the forced aligner.

For transcribed songs (Whisper text, Whisper timing) and for corrected text: each line's current start is the anchor,
the words are aligned on the cached vocal stem with MMS. Whisper's start and probability are kept as `asr_start` /
`asr_score`; a word moved by more than 0.3 s gets `moved: true` so editors can flag it.
"""

import argparse
import json
import os

from . import align, audio, export, text


def split_lines(lines: list, pause: float = 0.5, most: int = 8) -> list:
    """Whisper segments → lyric-sized lines: break at pauses ≥ `pause` s, then halve any line over `most` words
    at its largest gap."""
    def halve(ws):
        if len(ws) <= most:
            return [ws]
        gaps = [ws[k + 1]["start"] - ws[k]["end"] for k in range(len(ws) - 1)]
        mid = len(ws) // 2
        k = max(range(max(1, mid - 3), min(len(ws) - 1, mid + 3)), key=lambda j: gaps[j - 1]) if len(ws) > 2 else 1
        return halve(ws[:k]) + halve(ws[k:])

    out = []
    for l in lines:
        if not l["words"] or l.get("music"):
            out.append(l)
            continue
        runs, cur = [], [l["words"][0]]
        for w in l["words"][1:]:
            if w["start"] - cur[-1]["end"] >= pause:
                runs.append(cur)
                cur = []
            cur.append(w)
        runs.append(cur)
        for run in runs:
            for ws in halve(run):
                out.append({**{k: v for k, v in l.items() if k not in ("words", "text", "start", "deva")},
                            "start": ws[0]["start"], "text": " ".join(w["text"] for w in ws),
                            "deva": " ".join(w.get("deva", "") for w in ws), "words": ws})
    return out


def resplit(lines: list, gap: float = 0.7, most: int = 8, scrap: int = 2) -> list:
    """After re-timing: one stream of words in time order, cut where the singing pauses (≥ `gap` s) or a line
    passes `most` words (at its widest gap), then fold lines of ≤ `scrap` words into the closer neighbour."""
    meta = {k: v for l in lines if l["words"] for k, v in l.items() if k in ("avg_logprob", "no_speech", "compression")}
    words = sorted((w for l in lines if l["words"] and not l.get("music") for w in l["words"]), key=lambda w: w["start"])
    runs, cur = [], []
    for w in words:
        if cur and w["start"] - cur[-1]["end"] >= gap:
            runs.append(cur)
            cur = []
        cur.append(w)
    if cur:
        runs.append(cur)
    cut = []
    for r in runs:
        stack = [r]
        while stack:
            ws = stack.pop(0)
            if len(ws) <= most:
                cut.append(ws)
                continue
            mid = len(ws) // 2
            k = max(range(max(1, mid - 3), min(len(ws) - 1, mid + 3) + 1), key=lambda j: ws[j]["start"] - ws[j - 1]["end"])
            stack[:0] = [ws[:k], ws[k:]]
    k = 0
    while k < len(cut):
        ws = cut[k]
        if len(ws) <= scrap and len(cut) > 1:
            left = ws[0]["start"] - cut[k - 1][-1]["end"] if k > 0 else 1e9
            right = cut[k + 1][0]["start"] - ws[-1]["end"] if k + 1 < len(cut) else 1e9
            if min(left, right) < 1.5:
                if left <= right:
                    cut[k - 1] = cut[k - 1] + ws
                else:
                    cut[k + 1] = ws + cut[k + 1]
                del cut[k]
                continue
        k += 1
    return [{"start": ws[0]["start"], "text": " ".join(w["text"] for w in ws),
             "deva": " ".join(w.get("deva", "") for w in ws), "words": ws, "first_delta": 0.0} for ws in cut]


def main() -> None:
    p = argparse.ArgumentParser(prog="lrc-realign")
    p.add_argument("align_json")
    p.add_argument("-o", "--out")
    a = p.parse_args()

    doc = json.load(open(a.align_json, encoding="utf-8"))
    src = doc["audio"]
    name = os.path.splitext(os.path.basename(src))[0]
    work = os.path.join(os.path.dirname(os.path.abspath(a.align_json)))
    if os.path.basename(work) != name:
        work = os.path.join(os.path.dirname(__file__), "..", "out", name)
    wav = audio.vocal_stem(src, os.path.join(work, "vocals.wav"))
    act = audio.activity(wav)
    song_end = len(wav) / audio.SR
    em, stride = align.emissions(wav, os.path.join(work, "emissions.npz"))

    if doc.get("source") == "transcribed" and not doc.get("split"):
        doc["lines"] = split_lines(doc["lines"])
        doc["split"] = True
    lyric = [l for l in doc["lines"] if l["words"] and not l.get("music")]
    lines, keep = [], []
    for l in lyric:
        ws = []
        for w in l["words"]:
            norm = text.normalize_a(w["text"])
            if norm:
                ws.append((w, text.Word(w["text"], norm, bool(text.VOCABLE.match(norm)))))
        if ws:
            lines.append(text.Line(l["words"][0]["start"], l["text"], [tw for _, tw in ws]))
            keep.append((l, [w for w, _ in ws]))
    lines.sort(key=lambda x: x.start)
    order = sorted(range(len(keep)), key=lambda k: keep[k][1][0]["start"])
    keep = [keep[k] for k in order]

    timed = align.align_lines(em, stride, lines, align.tokenizer(), song_end, act)
    moved = 0
    for i, (l, ws) in enumerate(keep):
        for w, tm in zip(ws, timed.get(i, [])):
            w.setdefault("asr_start", w["start"])
            if "asr_score" not in w and doc.get("source") == "transcribed":
                w["asr_score"] = w["score"]
            w["moved"] = bool(abs(tm["start"] - w["asr_start"]) > 0.3)
            moved += w["moved"]
            w.update(start=tm["start"], end=tm["end"], score=tm["score"], filler=bool(tm.get("filler")))
        if ws:
            l["start"] = min(l["start"], ws[0]["start"])
    if doc.get("source") == "transcribed":
        doc["lines"] = resplit(doc["lines"])
    doc["realigned"] = True
    doc["stats"]["moved"] = moved
    if not (doc.get("beats") and doc.get("zones")):
        export.add_beats(doc, src, os.path.join(work, "beats.json"))
    export.add_music(doc, song_end)
    out = a.out or a.align_json
    with open(out, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    export.write_lrc(doc, out.replace(".align.json", ".lrc"))
    print(f"{out}: {sum(len(ws) for _, ws in keep)} words re-timed, {moved} moved > 0.3 s")


if __name__ == "__main__":
    main()
