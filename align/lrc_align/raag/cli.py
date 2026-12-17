"""lrc-raag <audio>… | --album DIR | --compare A B | --cluster DIR: swaras, phrases and raag candidates of songs.

Each song's report goes to `<out>/<song>/<song>.raag.json`, beside its `.align.json`; the vocal stem lrc-align
cached there is reused. `--tonic D` sets Sa by hand for one song (`--tonic auto` returns to detection).
"""

import argparse
import glob
import json
import os
import sys

from . import cluster, compare, database, export
from .analyze import analyze

AUDIO = (".m4a", ".mp3", ".flac", ".ogg", ".opus", ".wav", ".aac")


def songs_in(folder: str) -> list:
    found = sorted(p for p in glob.glob(os.path.join(glob.escape(folder), "**", "*"), recursive=True)
                   if p.lower().endswith(AUDIO))
    if not found:
        raise SystemExit(f"{folder}: no audio files")
    return found


def analyze_all(paths: list, a, raags: list) -> list:
    """Reports of every song that could be analysed; a failing file is reported and skipped."""
    docs = []
    for path in paths:
        print(f"· {os.path.basename(path)}", file=sys.stderr)
        try:
            docs.append(analyze(path, a.out, None, a.force, raags))
        except Exception as e:
            print(f"  failed: {e}", file=sys.stderr)
    return docs


def main() -> None:
    p = argparse.ArgumentParser(prog="lrc-raag", description=__doc__.split("\n")[0])
    p.add_argument("audio", nargs="*")
    p.add_argument("--album", metavar="DIR", help="analyse every song under DIR")
    p.add_argument("--compare", nargs=2, metavar=("A", "B"), help="melodic similarity of two songs")
    p.add_argument("--cluster", metavar="DIR", help="analyse every song under DIR and group them by melody")
    p.add_argument("--format", choices=("text", "json"), default="text")
    p.add_argument("-o", "--out", default="out")
    p.add_argument("--tonic", help="Sa of the one song given: a note (C, C#, Db … B) or 'auto'")
    p.add_argument("--threshold", type=float, default=cluster.THRESHOLD, help="similarity that joins a group")
    p.add_argument("--force", action="store_true", help="recompute Sa and the notes (pitch stays cached)")
    a = p.parse_args()
    if sum(map(bool, (a.audio, a.album, a.compare, a.cluster))) != 1:
        p.error("give audio files, or one of --album, --compare, --cluster")
    if a.tonic and len(a.audio) != 1:
        p.error("--tonic goes with exactly one audio file")
    raags = database.load()
    as_json = a.format == "json"
    show = lambda value: print(json.dumps(value, ensure_ascii=False, indent=1))

    if a.compare:
        docs = [analyze(path, a.out, None, a.force, raags) for path in a.compare]
        for doc in docs:
            if not compare.comparable(doc):
                raise SystemExit(f"{doc['song']}: {doc['reason']}")
        sim = compare.similarity(*docs)
        show({"songs": [d["song"] for d in docs], **sim}) if as_json else print(export.comparison(*docs, sim))
    elif a.cluster:
        result = cluster.groups(analyze_all(songs_in(a.cluster), a, raags), a.threshold)
        show(result) if as_json else print(export.grouping(result))
    else:
        if a.album:
            docs = analyze_all(songs_in(a.album), a, raags)
        else:
            docs = [analyze(path, a.out, a.tonic, a.force, raags) for path in a.audio]
        if as_json:
            show(docs if a.album or len(docs) > 1 else docs[0])
        else:
            print("\n\n".join(export.summary(d) for d in docs))


if __name__ == "__main__":
    main()
