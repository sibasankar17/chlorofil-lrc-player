"""lrc-stems: a song as two tracks, vocals and music, for the player's karaoke switch.

Demucs htdemucs on the mix (PyAV decode, no ffmpeg CLI); the music track is everything but the vocals. Both are
written as stereo MP3 at the model's rate into the output folder: `vocals.mp3`, `no_vocals.mp3`.
"""

import argparse
import os

import av
import numpy as np
import torch

from . import audio


def write_mp3(path: str, wav: np.ndarray, rate: int, bitrate: int = 192_000):
    """`wav` (2, samples) float32 as an MP3 file."""
    with av.open(path, "w", format="mp3") as out:
        stream = out.add_stream("libmp3lame", rate=rate)
        stream.bit_rate = bitrate
        stream.layout = "stereo"
        frame_size = 1152
        pcm = np.ascontiguousarray(np.clip(wav, -1, 1).astype(np.float32))
        for start in range(0, pcm.shape[1], frame_size * 64):
            chunk = pcm[:, start:start + frame_size * 64]
            frame = av.AudioFrame.from_ndarray(chunk, format="fltp", layout="stereo")
            frame.sample_rate = rate
            frame.pts = start
            for packet in stream.encode(frame):
                out.mux(packet)
        for packet in stream.encode(None):
            out.mux(packet)


def separate(path: str, outdir: str):
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    model = get_model("htdemucs")
    model.eval()
    mix = torch.from_numpy(audio.decode(path, model.samplerate, mono=False))
    ref = mix.mean(0)
    mean, std = ref.mean(), ref.std()
    with torch.inference_mode():
        sources = apply_model(model, ((mix - mean) / std)[None], split=True, overlap=0.25, progress=True)[0]
    sources = sources * std + mean
    at = model.sources.index("vocals")
    vocals = sources[at].numpy()
    music = sum(sources[i] for i in range(len(model.sources)) if i != at).numpy()
    os.makedirs(outdir, exist_ok=True)
    write_mp3(os.path.join(outdir, "vocals.mp3"), vocals, model.samplerate)
    write_mp3(os.path.join(outdir, "no_vocals.mp3"), music, model.samplerate)
    print(f"stems written to {outdir}")


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("audio")
    p.add_argument("outdir")
    a = p.parse_args()
    separate(a.audio, a.outdir)


if __name__ == "__main__":
    main()
