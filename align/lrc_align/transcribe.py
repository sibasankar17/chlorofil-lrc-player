"""lrc-transcribe <audio> [--model small|large-v3-turbo]: no lyrics at all → Whisper on the vocal stem.

Hindi transcription with word timestamps, Devanagari → readable Latin (translit.py), one LRC line per Whisper
segment. Output has the lrc-align shape (`<song>.align.json` + `.lrc`), ready for `lrc-realign` and editors;
the word score is Whisper's word probability. Text is a draft to correct by ear.
"""

import argparse
import json
import os
import time

import numpy as np

from . import audio, export, translit
from .export import stamp


def main() -> None:
    p = argparse.ArgumentParser(prog="lrc-transcribe")
    p.add_argument("audio")
    p.add_argument("-o", "--out", default="out")
    p.add_argument("--model", default="small", help="faster-whisper model: small, medium, large-v3-turbo …")
    p.add_argument("--lang", default="hi")
    p.add_argument("--vad", type=float, default=0.25, help="speech threshold of Whisper's VAD (0 = VAD off); singing needs it low")
    p.add_argument("--suffix", default="", help="output name suffix, e.g. .turbo, to keep runs side by side")
    a = p.parse_args()

    name = os.path.splitext(os.path.basename(a.audio))[0]
    out = os.path.join(a.out, name)
    os.makedirs(out, exist_ok=True)
    clock = {}

    t = time.time()
    wav = audio.vocal_stem(a.audio, os.path.join(out, "vocals.wav"))
    clock["stem"] = time.time() - t
    act = audio.activity(wav)
    song_end = len(wav) / audio.SR

    from faster_whisper import WhisperModel

    t = time.time()
    model = WhisperModel(a.model, device="cpu", compute_type="int8")
    segments, info = model.transcribe(
        wav, language=a.lang, task="transcribe", word_timestamps=True, vad_filter=a.vad > 0, beam_size=5,
        condition_on_previous_text=False, no_speech_threshold=0.8,
        vad_parameters={"threshold": a.vad, "min_silence_duration_ms": 700, "speech_pad_ms": 300} if a.vad > 0 else None)
    segments = list(segments)
    clock["asr"] = time.time() - t

    try:
        import uroman

        ur = uroman.Uroman()
    except Exception:
        ur = None

    doc = {"song": name, "audio": os.path.abspath(a.audio), "lang": a.lang, "source": "transcribed",
           "model": a.model, "version": 2, "lines": []}
    for seg in segments:
        words = []
        for w in seg.words or []:
            raw = w.word.strip()
            if not raw:
                continue
            latin = translit.to_latin(raw.strip("।,.!?"), ur) or raw
            f0, f1 = int(w.start / 0.02), max(int(w.start / 0.02) + 1, int(w.end / 0.02))
            words.append({"text": latin, "deva": raw, "norm": latin.lower(), "vocable": False, "filler": False,
                          "start": round(w.start, 3), "end": round(w.end, 3), "score": round(float(w.probability), 3),
                          "voice": round(float(act[f0:f1].mean()) if f1 <= len(act) else 0.0, 2)})
        if not words:
            continue
        line = {"start": words[0]["start"], "text": " ".join(x["text"] for x in words), "deva": seg.text.strip(),
                "words": words, "first_delta": 0.0, "avg_logprob": round(seg.avg_logprob, 3),
                "no_speech": round(seg.no_speech_prob, 3), "compression": round(seg.compression_ratio, 2)}
        doc["lines"].append(line)

    allw = [w for l in doc["lines"] for w in l["words"]]
    scores = np.array([w["score"] for w in allw]) if allw else np.array([0.0])
    doc["stats"] = {"words": len(allw), "lines": len(doc["lines"]), "filler": 0,
                    "score_median": round(float(np.median(scores)), 3),
                    "low_words": int((scores < 0.35).sum()), "language_prob": round(info.language_probability, 3),
                    "seconds": {k: round(v, 1) for k, v in clock.items()}, "song_seconds": round(song_end, 1)}
    export.add_beats(doc, a.audio, os.path.join(out, "beats.json"))
    export.add_music(doc, song_end)
    with open(os.path.join(out, f"{name}{a.suffix}.align.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    export.write_lrc(doc, os.path.join(out, f"{name}{a.suffix}.lrc"))
    print(json.dumps(doc["stats"], indent=1))
    for l in doc["lines"][:14]:
        print(f"[{stamp(l['start'])}] {l['text']}    | {l.get('deva', '')}")


if __name__ == "__main__":
    main()
