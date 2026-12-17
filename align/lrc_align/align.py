"""CTC forced alignment (MMS-300M via ctc-forced-aligner) of LRC words on the vocal stem."""

import os

import numpy as np
import torch
from ctc_forced_aligner import generate_emissions, get_alignments, get_spans, load_alignment_model, postprocess_results

STAR = "<star>"


def emissions(wav: np.ndarray, cache: str):
    """Frame log-probs for the whole stem (cached .npz) and the frame stride in ms."""
    if os.path.exists(cache):
        z = np.load(cache)
        return torch.from_numpy(z["e"]), float(z["stride"])
    model, _ = load_alignment_model("cpu", dtype=torch.float32)
    with torch.inference_mode():
        em, stride = generate_emissions(model, torch.from_numpy(wav), batch_size=4)
    np.savez(cache, e=em.numpy(), stride=stride)
    return em, float(stride)


def tokenizer():
    from transformers import AutoTokenizer

    return AutoTokenizer.from_pretrained("MahmoudAshraf/mms-300m-1130-forced-aligner")


def _align(em, stride, words, tok, offset):
    """One run of `words` on emission frames `em`; times shifted by `offset` seconds."""
    tokens, text = [], []
    for w in words:
        tokens += [STAR, " ".join(w.norm)]
        text += [STAR, w]
    tokens.append(STAR)
    text.append(STAR)
    segments, scores, blank = get_alignments(em, tokens, tok)
    spans = get_spans(tokens, segments, blank)
    res = postprocess_results([t if t == STAR else t.text for t in text], spans, stride, scores)
    out = []
    for r in res:
        out.append({"start": round(r["start"] + offset, 3), "end": round(r["end"] + offset, 3),
                    "score": float(np.exp(r["score"]))})
    return out


HOP = 0.02


def _filler_block(act, thr, t0, t1, words, anchor):
    """A vocables-only line: one block over the sung span in [t0, t1] (voice already on at t0 → starts at `anchor`), words spread evenly."""
    a, b = int(t0 / HOP), min(len(act), int(t1 / HOP))
    on = np.flatnonzero(act[a:b] >= thr)
    if len(on) == 0:
        s, e = t0, min(t1, t0 + 0.5 * len(words))
    else:
        s = max(t0, anchor) if on[0] == 0 else (a + on[0]) * HOP
        e = (a + on[-1] + 1) * HOP
    step = (e - s) / len(words)
    return [{"start": round(s + k * step, 3), "end": round(s + (k + 1) * step, 3), "score": None, "filler": True}
            for k in range(len(words))]


def _extend_ends(timed, act, thr, limit, max_hold=3.0):
    """Held notes: a word's end runs on while the voice stays on, up to the next word (or `limit`)."""
    for k, w in enumerate(timed):
        stop = timed[k + 1]["start"] - HOP if k + 1 < len(timed) else limit
        stop = min(stop, w["start"] + max_hold)
        f = int(w["end"] / HOP)
        while f < len(act) and (f + 1) * HOP <= stop and act[f] >= thr:
            f += 1
        w["end"] = round(max(w["end"], min(stop, f * HOP)), 3)


def align_lines(em, stride, lines, tok, song_end, act, anchors=True, pad=1.0, thr=0.6):
    """Word timings per lyric line.

    Anchored: each line inside [start - pad, next start + pad / 2], never before the previous line's last word.
    Vocables-only lines (la la la, ho ho) become one block over the sung span. Word ends are extended
    over held notes. `act` is the smoothed vocal activity per 20 ms hop.
    """
    fps = 1000.0 / stride
    lyric = [i for i, l in enumerate(lines) if l.lyric]
    result = {}
    if not anchors:
        flat = [(i, w) for i in lyric for w in lines[i].words]
        timed = _align(em, stride, [w for _, w in flat], tok, 0.0)
        for (i, _), t in zip(flat, timed):
            result.setdefault(i, []).append(t)
    else:
        floor = 0.0
        for i in lyric:
            nxt = lines[i + 1].start if i + 1 < len(lines) else song_end
            t0 = max(0.0, lines[i].start - pad, floor)
            t1 = min(song_end, nxt + pad / 2)
            if t1 - t0 < 0.2 * len(lines[i].words):
                t1 = min(song_end, t0 + 0.4 * len(lines[i].words))
            if all(w.vocable for w in lines[i].words):
                f0 = max(0.0, lines[i].start - 0.25, floor)
                result[i] = _filler_block(act, thr, f0, min(t1, nxt), lines[i].words, lines[i].start)
            else:
                a, b = int(t0 * fps), min(len(em), int(t1 * fps))
                result[i] = _align(em[a:b], stride, lines[i].words, tok, a / fps)
            floor = result[i][-1]["end"] + HOP
    order = [i for i in lyric if i in result]
    for n, i in enumerate(order):
        if result[i] and result[i][0].get("filler"):
            continue
        limit = result[order[n + 1]][0]["start"] - HOP if n + 1 < len(order) else song_end
        _extend_ends(result[i], act, thr, limit)
    return result
