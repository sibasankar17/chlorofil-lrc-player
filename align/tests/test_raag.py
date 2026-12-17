"""lrc-raag on synthetic melodies: python -m unittest discover -s tests (from align/)."""

import contextlib
import io
import json
import os
import random
import sys
import tempfile
import unittest

import numpy as np
import soundfile as sf

from lrc_align import audio
from lrc_align.raag import classify, cli, cluster, compare, database, export, features, phrases, pitch, swara, tonic
from lrc_align.raag.analyze import analyze

RAAGS = database.load()
STEP, HELD, BREATH = 0.25, 0.6, 0.5

YAMAN = ["N, R G R S", "G M P M G R S", "M D N S' N D P", "P M G R G R S"]
BHUPALI = ["G R S D, S", "S R G P G", "G P D P G R S", "S R G P D P G"]
BHUPALI_2 = ["S R G P G R S", "G R S D, S R G", "G P D P G", "P G R S D, S"]
DESHKAR = ["D P G P D", "G P D S' D", "S' D P G P D", "D P G R S D, P, D,"]
DESHKAR_2 = ["G P D S' D P", "D P G P D", "P D S' D P G P D", "S D, P, D, S R G P D"]


def timed(lines: list, repeat: int = 6) -> list:
    """Lines of swaras as `[start, end, degree]`: 0.25 s a note, the last of a line held, a breath between lines."""
    out, t = [], 0.0
    for line in lines * repeat:
        degs = swara.sequence(line)
        for i, d in enumerate(degs):
            length = HELD if i == len(degs) - 1 else STEP
            out.append([round(t, 2), round(t + length, 2), d])
            t += length
        t += BREATH
    return out


def sing(notes: list, sa_hz: float) -> np.ndarray:
    """Degree notes as a voice-like tone (three harmonics) at 16 kHz."""
    wav = np.zeros(int((notes[-1][1] + 0.5) * audio.SR), dtype=np.float32)
    for start, end, deg in notes:
        t = np.arange(int((end - start) * audio.SR)) / audio.SR
        hz = sa_hz * 2 ** (deg / 12)
        tone = sum(a * np.sin(2 * np.pi * hz * k * t) for k, a in ((1, 0.5), (2, 0.25), (3, 0.12)))
        tone *= np.minimum(1, np.minimum(t, t[::-1]) / 0.01)
        at = int(start * audio.SR)
        wav[at:at + len(t)] = tone
    return wav


def report(name: str, notes: list, confidence: float = 1.0) -> dict:
    feat = features.extract(notes)
    ranked = classify.rank(feat, features.contours(notes), RAAGS)
    mel = {"tonic": {"note": "A", "confidence": confidence, "source": "manual"}, "ornament": {"glide": 0.0, "wobble": 0.0}}
    return export.report(name, name + ".m4a", mel, feat, ranked, *classify.verdict(ranked, mel["tonic"], feat))


class Swaras(unittest.TestCase):
    def test_tokens_round_trip(self):
        for degree in range(-12, 25):
            self.assertEqual(swara.parse(swara.token(degree)), degree)
        self.assertEqual(swara.sequence("N, R G M P S'"), [-1, 2, 4, 6, 7, 12])
        with self.assertRaises(ValueError):
            swara.parse("X")

    def test_phrase_keys_ignore_octave_but_keep_direction(self):
        shape = [[-1, 2, 4], [11, 14, 16], [4, 2, -1]]
        self.assertEqual(phrases.count(shape, swara.sequence("N, R G")), 2)
        self.assertEqual(phrases.count(shape, swara.sequence("G R N,")), 1)
        up, down = phrases.moves(shape)
        self.assertEqual((up[11][2], down[2][11]), (2, 1))

    def test_phrases_split_at_breaths(self):
        self.assertEqual([len(line) for line in phrases.split(timed(YAMAN, 1))], [5, 7, 7, 7])


class Database(unittest.TestCase):
    def test_entries_are_well_formed(self):
        self.assertEqual(len({r["raag"] for r in RAAGS}), len(RAAGS))
        for r in RAAGS:
            self.assertGreaterEqual(len(r["phrases"]), 2, r["raag"])
            self.assertTrue(all(len(p) >= 3 for p in r["phrases"]), r["raag"])
            self.assertIn(0, r["scale"], r["raag"])
            self.assertTrue({r["vadi_at"], r["samvadi_at"]} <= r["scale"], r["raag"])

    def test_find_by_any_name(self):
        self.assertEqual(database.find("yaman", RAAGS)["raag"], "Yaman")
        self.assertEqual(database.find("भैरवी", RAAGS)["raag"], "Bhairavi")
        self.assertIsNone(database.find("nope", RAAGS))


class Tonic(unittest.TestCase):
    def pitched(self, sa: int) -> list:
        """Yaman with every Ga drawn out: Ga is held longest, but the lines still come to rest on Sa."""
        return [(s, e + (0.3 if d % 12 == 4 else 0), d + sa, 0.0) for s, e, d in timed(YAMAN)]

    def test_sa_is_not_the_most_sung_pitch(self):
        notes = self.pitched(62)
        held = np.zeros(12)
        for s, e, p, _ in notes:
            held[p % 12] += e - s
        self.assertNotEqual(int(np.argmax(held)), 62 % 12)
        found = tonic.detect(notes, 0.0)
        self.assertEqual(found["note"], "D")
        self.assertEqual(found["source"], "auto")

    def test_transposed_song_has_the_same_swaras(self):
        degrees = []
        for sa in (57, 62):
            notes = self.pitched(sa)
            degrees.append([n[2] for n in swara.degrees(notes, tonic.detect(notes, 0.0)["semitone"])])
        self.assertEqual(degrees[0], degrees[1])

    def test_manual_and_empty(self):
        self.assertEqual(tonic.manual(self.pitched(62), 0.0, "Eb")["note"], "D#")
        self.assertIsNone(tonic.detect([], 0.0))
        with self.assertRaises(SystemExit):
            tonic.pitch_class("H")


class Classification(unittest.TestCase):
    def test_pakad_and_scale_name_the_raag(self):
        doc = report("yaman", timed(YAMAN))
        self.assertEqual(doc["raag_candidates"][0]["name"], "Yaman")
        self.assertEqual(doc["classification"], "raag")
        self.assertEqual(doc["swaras"], ["Sa", "Re", "Ga", "tivra Ma", "Pa", "Dha", "Ni"])
        self.assertGreaterEqual(doc["evidence"]["phrase_similarity"], 0.9)

    def test_same_scale_different_raag(self):
        bhupali, deshkar = report("bhupali", timed(BHUPALI)), report("deshkar", timed(DESHKAR))
        self.assertEqual(bhupali["raag_candidates"][0]["name"], "Bhupali")
        self.assertEqual(deshkar["raag_candidates"][0]["name"], "Deshkar")
        other = next(c for c in bhupali["raag_candidates"] if c["name"] == "Deshkar")
        self.assertGreaterEqual(other["evidence"]["scale_similarity"], 0.85)
        self.assertLess(other["evidence"]["grammar_similarity"], bhupali["evidence"]["grammar_similarity"] - 0.2)

    def test_never_forced(self):
        short = report("short", timed(YAMAN, 1))
        self.assertEqual(short["classification"], "unclassified")
        self.assertIn("insufficient", short["reason"])
        unsure = report("unsure", timed(YAMAN), confidence=0.2)
        self.assertEqual(unsure["classification"], "unclassified")
        self.assertIn("tonic", unsure["reason"])
        rng = random.Random(7)
        wander = [" ".join(swara.token(d) for d in rng.sample(range(12), 6)) for _ in range(8)]
        self.assertNotIn(report("wander", timed(wander))["classification"], ("raag", "raag-inspired"))
        silent = features.extract([])
        self.assertEqual(classify.verdict([], None, silent)[0], "unclassified")


class Similarity(unittest.TestCase):
    def test_same_raag_beats_same_scale(self):
        a, b, c = (report(n, timed(m)) for n, m in (("a", BHUPALI), ("b", BHUPALI_2), ("c", DESHKAR)))
        self.assertEqual(compare.similarity(a, a)["similarity"], 1.0)
        same, scale_only = compare.similarity(a, b), compare.similarity(a, c)
        self.assertGreaterEqual(scale_only["scale_similarity"], 0.9)
        self.assertGreater(same["grammar_similarity"], scale_only["grammar_similarity"] + 0.15)
        self.assertGreater(same["similarity"], scale_only["similarity"])

    def test_groups(self):
        docs = [report(n, timed(m)) for n, m in (("bhupali 1", BHUPALI), ("bhupali 2", BHUPALI_2), ("yaman", YAMAN),
                                                 ("deshkar 1", DESHKAR), ("deshkar 2", DESHKAR_2))]
        docs.append(report("short", timed(YAMAN, 1)))
        result = cluster.groups(docs)
        where = {s["song"]: i for i, g in enumerate(result["groups"]) for s in g["songs"]}
        self.assertEqual(where["bhupali 1"], where["bhupali 2"])
        self.assertEqual(where["deshkar 1"], where["deshkar 2"])
        self.assertEqual(len({where["bhupali 1"], where["deshkar 1"], where["yaman"], where["short"]}), 4)
        self.assertEqual(result["groups"][where["bhupali 1"]]["raag"], "Bhupali")
        self.assertEqual(result["groups"][where["short"]]["kind"], "insufficient")
        self.assertIn("Bhupali candidates", export.grouping(result))


class Pipeline(unittest.TestCase):
    """From audio, with the stem already cached as lrc-align leaves it (no Demucs)."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = os.path.join(cls.tmp.name, "out")
        cls.paths = {}
        # A#3 sung 30 cents sharp; the second song the same raag-less scale a fourth lower
        for name, lines, hz in (("यमन गीत", YAMAN, 233.08 * 2 ** 0.025), ("bhupali", BHUPALI, 174.61)):
            wav = sing(timed(lines), hz)
            os.makedirs(os.path.join(cls.out, name))
            sf.write(os.path.join(cls.out, name, "vocals.wav"), wav, audio.SR, subtype="FLOAT")
            cls.paths[name] = os.path.join(cls.tmp.name, name + ".wav")
            sf.write(cls.paths[name], wav, audio.SR)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_notes_follow_the_melody(self):
        sung = timed(YAMAN, 1)
        wav = sing(sung, 220.0)
        f = pitch.track(wav)
        midi = pitch.melody(wav, f["f0"], f["prob"])
        self.assertAlmostEqual(pitch.tuning(midi), 0.0, delta=0.05)
        found = pitch.notes(midi, pitch.tuning(midi))
        self.assertEqual([n[2] - 57 for n in found], [n[2] for n in sung])

    def test_report_cache_and_manual_tonic(self):
        name = "यमन गीत"
        doc = analyze(self.paths[name], self.out)
        self.assertEqual(doc["tonic"]["note"], "A#")
        self.assertAlmostEqual(doc["tonic"]["cents"], 30, delta=8)
        self.assertEqual(doc["raag_candidates"][0]["name"], "Yaman")
        self.assertEqual(doc["classification"], "raag")
        saved = os.path.join(self.out, name, name + ".raag.json")
        with open(saved, encoding="utf-8") as f:
            self.assertIn("यमन", f.read())
        self.assertEqual(export.load(saved), doc)

        cache = os.path.join(self.out, name, "melody.json")
        stamp = os.stat(cache).st_mtime_ns
        analyze(self.paths[name], self.out)
        self.assertEqual(os.stat(cache).st_mtime_ns, stamp)

        self.assertEqual(analyze(self.paths[name], self.out, "C")["tonic"]["source"], "manual")
        kept = analyze(self.paths[name], self.out, force=True)
        self.assertEqual((kept["tonic"]["note"], kept["tonic"]["source"]), ("C", "manual"))
        self.assertNotEqual(kept["raag_candidates"][0]["name"], "Yaman")
        self.assertEqual(analyze(self.paths[name], self.out, "auto")["tonic"]["note"], "A#")

    def test_cli_compare(self):
        argv = ["lrc-raag", "--compare", *self.paths.values(), "-o", self.out, "--format", "json"]
        shown = io.StringIO()
        with contextlib.redirect_stdout(shown):
            sys.argv, old = argv, sys.argv
            try:
                cli.main()
            finally:
                sys.argv = old
        result = json.loads(shown.getvalue())
        self.assertEqual(result["songs"], list(self.paths))
        self.assertLess(result["similarity"], 0.6)
        self.assertLess(result["scale_similarity"], 0.8)


if __name__ == "__main__":
    unittest.main()
