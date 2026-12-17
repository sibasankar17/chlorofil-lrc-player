"""One song through the melodic pipeline: stem → pitch → notes → Sa → swaras → features → raag candidates.

Caches in the song's folder under `out/`, beside lrc-align's: `vocals.wav` (shared), `pitch.npz` (pYIN, the slow
step), `melody.json` (Sa and the notes as degrees). Features and the raag match are recomputed from the melody on
every run — they take milliseconds and follow edits to `raags.json`. A Sa set by hand stays until `--tonic auto`.
"""

import json
import os

from .. import audio
from . import classify, database, export, features, pitch, swara
from . import tonic as sa

VERSION = 1


def melody(path: str, out: str, want: str | None = None, force: bool = False) -> dict:
    """{"tonic", "ornament", "notes": [[start, end, degree]]}; `want` is a note name, "auto", or None (keep)."""
    cache = os.path.join(out, "melody.json")
    old = None
    if os.path.exists(cache):
        with open(cache) as fh:
            old = json.load(fh)
        if old.get("version") != VERSION:
            old = None
    kept = old["tonic"]["note"] if old and old["tonic"] and old["tonic"]["source"] == "manual" else None
    if want is None:
        want = kept or "auto"
    elif want.lower() != "auto":
        want = sa.NOTES[sa.pitch_class(want)]
    if old and not force and want.lower() == (kept or "auto").lower():
        return old
    wav = audio.vocal_stem(path, os.path.join(out, "vocals.wav"))
    f = pitch.track(wav, os.path.join(out, "pitch.npz"))
    midi = pitch.melody(wav, f["f0"], f["prob"])
    offset = pitch.tuning(midi)
    found = pitch.notes(midi, offset)
    if want.lower() == "auto":
        tonic = sa.detect(found, offset, sa.mix_chroma(path) if found else None)
    else:
        tonic = sa.manual(found, offset, want)
    mel = {"version": VERSION, "tonic": tonic, "ornament": pitch.ornament(midi, found),
           "notes": swara.degrees(found, tonic["semitone"]) if tonic else []}
    with open(cache, "w") as fh:
        json.dump(mel, fh)
    return mel


def analyze(path: str, out_root: str = "out", want: str | None = None, force: bool = False,
            raags: list | None = None) -> dict:
    """The song's raag report, written to `<out_root>/<song>/<song>.raag.json`."""
    name = os.path.splitext(os.path.basename(path))[0]
    out = os.path.join(out_root, name)
    os.makedirs(out, exist_ok=True)
    mel = melody(path, out, want, force)
    feat = features.extract(mel["notes"])
    ranked = classify.rank(feat, features.contours(mel["notes"]), database.load() if raags is None else raags)
    doc = export.report(name, os.path.abspath(path), mel, feat, ranked, *classify.verdict(ranked, mel["tonic"], feat))
    export.write(doc, os.path.join(out, name + ".raag.json"))
    return doc
