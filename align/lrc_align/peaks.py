"""lrc-peaks: a track's waveform for the timeline: one peak (0..255 of full scale) per 10 ms. Prints JSON.

Reads the word sync's vocals.wav (soundfile) or the separated vocals.mp3 (PyAV, mono 16 kHz);
`--channel L|R`: one stereo channel of any file (the song's mix), through PyAV."""

import argparse
import json

import numpy as np
import soundfile as sf

RATE = 100
MP3_RATE = 16000


def _decode(path: str, layout: str) -> np.ndarray:
    """The file through PyAV at 16 kHz: (channels, samples) float32."""
    import av

    out = []
    with av.open(path) as f:
        rs = av.AudioResampler(format="fltp", layout=layout, rate=MP3_RATE)
        for frame in f.decode(audio=0):
            out.extend(r.to_ndarray() for r in rs.resample(frame))
        out.extend(r.to_ndarray() for r in rs.resample(None))
    return np.concatenate(out, axis=1).astype(np.float32)


def _read(path: str) -> tuple[np.ndarray, int]:
    """Mono magnitude (the loudest channel) and sample rate: soundfile for wav/flac, PyAV else."""
    try:
        wav, sr = sf.read(path, dtype="float32", always_2d=True)
        return np.abs(wav).max(axis=1), sr
    except (RuntimeError, OSError):  # LibsndfileError is a RuntimeError
        return np.abs(_decode(path, "mono")[0]), MP3_RATE


def _frames(level: np.ndarray, hop: int) -> np.ndarray:
    frames = len(level) // hop
    return level[:frames * hop].reshape(frames, hop).max(axis=1)


def peaks(path: str, channel: str | None = None) -> dict:
    """One peak per 10 ms, 0..255 of full scale: not stretched to the track's own loudest, so the
    mix, the separated vocals and music and the two channels show their real levels side by side."""
    if channel:
        level, sr = np.abs(_decode(path, "stereo")["LR".index(channel)]), MP3_RATE
    else:
        level, sr = _read(path)
    out = _frames(level, sr // RATE)
    return {"rate": RATE, "peaks": np.clip(out * 255, 0, 255).astype(int).tolist()}


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("wav")
    p.add_argument("--channel", choices=("L", "R"), help="one stereo channel of the file")
    a = p.parse_args()
    print(json.dumps(peaks(a.wav, a.channel), separators=(",", ":")))


if __name__ == "__main__":
    main()
