"""lrc-analyze: what a song sounds like, for sorting. Port of the Stem Sorter's `analyzeCore`.

One pass over the mix (mono, 22.05 kHz): the average spectrum of up to 140 windows gives the energy per
instrument zone (per octave), the dominant zone, spectral centroid, 85 % rolloff and flatness; a chroma profile
against the Krumhansl key templates gives the key (with its Camelot code); frame levels give the dynamic range;
the autocorrelation of the onset envelope gives the tempo. Prints one JSON object.
"""

import argparse
import json

import numpy as np

from . import audio

SR = 22050
FFT = 4096
ZONES = [("Sub & Kick", 20, 80), ("Bass", 80, 250), ("Mids", 250, 2000), ("Presence", 2000, 6000), ("Air", 6000, 20000)]
NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
CAMELOT = {"C major": "8B", "C# major": "3B", "D major": "10B", "D# major": "5B", "E major": "12B", "F major": "7B",
           "F# major": "2B", "G major": "9B", "G# major": "4B", "A major": "11B", "A# major": "6B", "B major": "1B",
           "C minor": "5A", "C# minor": "12A", "D minor": "7A", "D# minor": "2A", "E minor": "9A", "F minor": "4A",
           "F# minor": "11A", "G minor": "6A", "G# minor": "1A", "A minor": "8A", "A# minor": "3A", "B minor": "10A"}


def spectrum(mono: np.ndarray):
    """Average magnitude spectrum of up to 140 non-silent Hann windows, and each window's RMS."""
    usable = max(0, len(mono) - FFT)
    step = max(FFT, usable // 140) if usable else FFT
    window = np.hanning(FFT)
    total, levels = np.zeros(FFT // 2), []
    for off in range(0, len(mono) - FFT + 1, step):
        chunk = mono[off:off + FFT]
        rms = float(np.sqrt(np.mean(chunk ** 2)))
        if rms < 0.0008:
            continue
        levels.append(rms)
        total += np.abs(np.fft.rfft(chunk * window))[:FFT // 2]
        if len(levels) >= 140:
            break
    if not levels:
        return np.full(FFT // 2, 1e-9), [0.001]
    return total / len(levels), levels


def key_of(avg: np.ndarray, freqs: np.ndarray):
    """(label, confidence): the chroma profile of 65–2000 Hz against the 24 Krumhansl templates."""
    chroma = np.zeros(12)
    band = (freqs >= 65) & (freqs <= 2000)
    classes = np.round(12 * np.log2(freqs[band] / 16.3516)).astype(int) % 12
    np.add.at(chroma, classes, np.sqrt(avg[band]))
    chroma /= max(chroma.max(), 1e-9)
    best = (-2.0, "C major")
    for root in range(12):
        for mode, template in (("major", MAJOR), ("minor", MINOR)):
            score = float(np.corrcoef(chroma, np.roll(template, root))[0, 1])
            if score > best[0]:
                best = (score, f"{NOTES[root]} {mode}")
    return best[1], best[0]


def tempo_of(mono: np.ndarray):
    """(bpm, confidence) in 70–180 from the autocorrelation of the onset envelope of the first 150 s."""
    hop, win = 512, 1024
    y = mono[:SR * 150]
    frames = (len(y) - win) // hop
    if frames < 16:
        return 0, 0.0
    index = np.arange(win)[None, :] + hop * np.arange(frames)[:, None]
    level = np.sqrt(np.mean(y[index] ** 2, axis=1))
    env = np.maximum(0, np.diff(level, prepend=0))
    env -= env.mean()
    rate = SR / hop
    lags = range(int(60 * rate / 180), int(np.ceil(60 * rate / 70)) + 1)
    scores = [float(np.dot(env[:-lag], env[lag:])) for lag in lags]
    best = int(np.argmax(scores))
    bpm = 60 * rate / lags[best]
    while bpm < 70:
        bpm *= 2
    while bpm > 180:
        bpm /= 2
    zero = float(np.dot(env, env))
    return round(bpm), scores[best] / zero if zero > 0 else 0.0


def analyze(path: str) -> dict:
    mono = audio.decode(path, SR, mono=True)[0]
    avg, levels = spectrum(mono)
    freqs = np.arange(FFT // 2) * SR / FFT
    avg, freqs = avg[1:], freqs[1:]
    density = np.array([avg[(freqs >= lo) & (freqs < hi)].sum() / np.log2(hi / lo) for _, lo, hi in ZONES])
    zone = int(np.argmax(density))
    centroid = float((freqs * avg).sum() / max(avg.sum(), 1e-9))
    mid = avg[(freqs >= 50) & (freqs <= 10000)] + 1e-9
    flatness = float(np.exp(np.log(mid).mean()) / mid.mean())
    rolloff = float(freqs[np.searchsorted(np.cumsum(avg), 0.85 * avg.sum())])
    ordered = np.sort(levels)
    spread = lambda p: float(ordered[int(p * (len(ordered) - 1))])
    dynamics = 20 * np.log10((spread(0.95) + 1e-9) / (spread(0.10) + 1e-9)) if len(ordered) > 2 else 0.0
    key, key_conf = key_of(avg, freqs)
    bpm, bpm_conf = tempo_of(mono)
    texture = "Tonal" if flatness < 0.06 else "Harmonic" if flatness < 0.20 else "Mixed" if flatness < 0.45 else "Noisy/Perc"
    brightness = ("Dark" if centroid < 250 else "Warm" if centroid < 800 else "Balanced" if centroid < 2500
                  else "Bright" if centroid < 5000 else "Brilliant")
    return {"version": 1, "zone": ZONES[zone][0], "zoneShare": round(float(density[zone] / max(density.sum(), 1e-9)), 3),
            "energies": [round(float(d), 3) for d in density / max(density.max(), 1e-9)],
            "key": key, "camelot": CAMELOT[key], "keyConfidence": round(key_conf, 3),
            "bpm": bpm, "bpmConfidence": round(bpm_conf, 3),
            "centroid": round(centroid), "rolloff": round(rolloff), "flatness": round(flatness, 4),
            "texture": texture, "brightness": brightness, "dynamics": round(float(dynamics), 1),
            "duration": round(len(mono) / SR, 2)}


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("audio")
    print(json.dumps(analyze(p.parse_args().audio)))


if __name__ == "__main__":
    main()
