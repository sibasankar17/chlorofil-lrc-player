"""Audio decode (PyAV, no ffmpeg CLI) and the Demucs vocal stem."""

import os

import av
import numpy as np
import soundfile as sf
import torch
import torchaudio.functional as AF

SR = 16000


def decode(path: str, rate: int, mono: bool) -> np.ndarray:
    """Whole file as float32 (channels, samples) at `rate`."""
    layout = "mono" if mono else "stereo"
    out = []
    with av.open(path) as f:
        rs = av.AudioResampler(format="fltp", layout=layout, rate=rate)
        for frame in f.decode(audio=0):
            for r in rs.resample(frame):
                out.append(r.to_ndarray())
        for r in rs.resample(None):
            out.append(r.to_ndarray())
    return np.concatenate(out, axis=1).astype(np.float32)


def embedded_lyrics(path: str) -> str:
    """The lyrics tag of the file (MP4 `©lyr`, ID3 `USLT`, Vorbis `LYRICS`), as PyAV exposes it."""
    with av.open(path) as f:
        tags = {**f.metadata, **f.streams.audio[0].metadata}
    for key, value in tags.items():
        if key.lower().startswith(("lyrics", "unsyncedlyrics")) and value.strip():
            return value.replace("\r\n", "\n")
    raise SystemExit(f"{path}: no embedded lyrics; pass a .lrc")


def vocal_stem(path: str, cache: str, stem: str | None = None) -> np.ndarray:
    """Demucs htdemucs vocals, mono 16 kHz; cached as a wav file. `stem`: pre-separated vocals
    (e.g. from `lrc-stems`), taken instead of running Demucs again to save minutes."""
    try:
        wav, sr = sf.read(cache, dtype="float32")
        if sr == SR:
            return wav
    except (OSError, RuntimeError):
        pass
    if stem and os.path.isfile(stem):
        mono = decode(stem, SR, mono=True)[0]
        sf.write(cache, mono, SR, subtype="FLOAT")
        return mono
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    model = get_model("htdemucs")
    model.eval()
    mix = torch.from_numpy(decode(path, model.samplerate, mono=False))
    ref = mix.mean(0)
    mean, std = ref.mean(), ref.std()
    with torch.inference_mode():
        sources = apply_model(model, ((mix - mean) / std)[None], split=True, overlap=0.25, progress=True)[0]
    vocals = sources[model.sources.index("vocals")] * std + mean
    mono = AF.resample(vocals.mean(0), model.samplerate, SR).numpy().astype(np.float32)
    sf.write(cache, mono, SR, subtype="FLOAT")
    return mono


def activity(wav: np.ndarray, hop_s: float = 0.02) -> np.ndarray:
    """Vocal activity 0..1 per 20 ms hop: RMS against the song's own loud level, 200 ms median (drops plucks)."""
    hop = int(SR * hop_s)
    n = len(wav) // hop
    rms = np.sqrt((wav[: n * hop].reshape(n, hop) ** 2).mean(1) + 1e-12)
    db = 20 * np.log10(rms)
    loud = np.percentile(db, 95)
    raw = np.clip((db - (loud - 35)) / 20, 0, 1)
    k = 10
    pad = np.pad(raw, (k // 2, k - k // 2 - 1), mode="edge")
    return np.median(np.lib.stride_tricks.sliding_window_view(pad, k), axis=1)
