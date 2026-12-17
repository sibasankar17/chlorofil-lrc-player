"""lrc-align <audio> [lrc] [-o out] [--no-anchors] [--stem vocals.mp3]: lyrics from the .lrc, else the file's embedded tag. Vocal stem → alignment → .align.json + enhanced .lrc."""

import argparse
import json
import os
import time

import numpy as np

from . import align, audio, export, text


stamp = export.stamp


def main() -> None:
    p = argparse.ArgumentParser(prog="lrc-align")
    p.add_argument("audio")
    p.add_argument("lrc", nargs="?", help="sidecar .lrc; default: the lyrics tag embedded in the audio file")
    p.add_argument("-o", "--out", default="out")
    p.add_argument("--no-anchors", action="store_true")
    p.add_argument("--stem", help="vocals separated before (e.g. Separate vocals' vocals.mp3): used instead of Demucs")
    p.add_argument("--stem-only", action="store_true", help="write the vocal stem (vocals.wav) and stop")
    a = p.parse_args()

    name = os.path.splitext(os.path.basename(a.audio))[0]
    out = os.path.join(a.out, name)
    os.makedirs(out, exist_ok=True)
    clock = {}

    t = time.time()
    wav = audio.vocal_stem(a.audio, os.path.join(out, "vocals.wav"), a.stem)
    clock["stem"] = time.time() - t
    if a.stem_only:
        print("vocals ready in %.1f s" % clock["stem"])
        return
    song_end = len(wav) / audio.SR
    act = audio.activity(wav)

    t = time.time()
    em, stride = align.emissions(wav, os.path.join(out, "emissions.npz"))
    clock["emissions"] = time.time() - t

    lines = text.parse_lrc(open(a.lrc, encoding="utf-8-sig").read() if a.lrc else audio.embedded_lyrics(a.audio))
    t = time.time()
    timed = align.align_lines(em, stride, lines, align.tokenizer(), song_end, act, anchors=not a.no_anchors)
    clock["align"] = time.time() - t

    doc = {"song": name, "audio": os.path.abspath(a.audio), "lang": "hi", "variant": "A", "anchors": not a.no_anchors, "version": 2, "lines": []}
    for i, line in enumerate(lines):
        entry = {"start": line.start, "text": line.text, "words": []}
        if line.lyric:
            for w, tm in zip(line.words, timed[i]):
                a0, a1 = int(tm["start"] / 0.02), max(int(tm["start"] / 0.02) + 1, int(tm["end"] / 0.02))
                tm.setdefault("filler", False)
                entry["words"].append({"text": w.text, "norm": w.norm, "vocable": w.vocable, **tm,
                                       "voice": round(float(act[a0:a1].mean()) if a1 <= len(act) else 0.0, 2)})
            entry["first_delta"] = round(entry["words"][0]["start"] - line.start, 3)
        doc["lines"].append(entry)

    words = [w for l in doc["lines"] for w in l["words"]]
    scores = np.array([w["score"] for w in words if w["score"] is not None])
    deltas = np.array([abs(l["first_delta"]) for l in doc["lines"] if "first_delta" in l])
    doc["stats"] = {"words": len(words), "filler": sum(w["filler"] for w in words), "score_median": round(float(np.median(scores)), 3),
                    "line_delta_median": round(float(np.median(deltas)), 3),
                    "line_delta_p90": round(float(np.percentile(deltas, 90)), 3),
                    "seconds": {k: round(v, 1) for k, v in clock.items()}, "song_seconds": round(song_end, 1)}
    export.add_beats(doc, a.audio, os.path.join(out, "beats.json"))
    export.add_music(doc, song_end)
    suffix = "" if not a.no_anchors else ".noanchors"
    with open(os.path.join(out, f"{name}{suffix}.align.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    export.write_lrc(doc, os.path.join(out, f"{name}{suffix}.lrc"))
    print(json.dumps(doc["stats"], indent=1))


if __name__ == "__main__":
    main()
