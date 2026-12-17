# lrc-align — Word-Level Lyric Synchronization Engine

`lrc_align` is a Python toolkit for automated **word-level lyric synchronization** (karaoke timing). It is optimized for music sung in Hindi with lyrics written in Romanized Latin script (Hinglish), Devanagari, or other Indic scripts, running entirely on CPU.

The engine isolates vocals, computes CTC phonetic emissions, resolves spelling and script discrepancies, aligns words within anchored windows, extends durations for held notes, and detects musical interludes snapped to musical beats.

---

## Architecture Overview

```mermaid
flowchart TD
    Audio["Audio File (.m4a, .mp3, .flac)"] --> Decode["PyAV Audio Decode (16 kHz)"]
    Decode --> Demucs["Demucs htdemucs Separation"]
    Demucs --> Stem["Vocal Stem (vocals.wav)"]
    
    Stem --> VAD["Vocal Activity Detection (RMS + median)"]
    Stem --> MMS["MMS-300M Alignment Model"]
    MMS --> Emissions["CTC Frame Emissions (emissions.npz)"]

    Lyrics["Lyrics (.lrc / embedded tag)"] --> Parse["Parse LRC & Non-Lyric Markers"]
    Parse --> Translit["Transliteration (translit.py / uroman)"]
    Translit --> Norm["Phonetic Normalization (text.py)"]
    Norm --> Vocables["Vocable Detection (la, ho, aha)"]

    Emissions --> Align["CTC Forced Alignment (align.py)"]
    Vocables --> Align
    VAD --> Align
    
    Audio --> BeatTrack["Beat Tracking (librosa) & Octet Phasing"]
    Align --> Breaks["Musical Breaks & Countdowns (export.py)"]
    BeatTrack --> Breaks

    Breaks --> JSON["<song>.align.json"]
    Breaks --> LRC["Enhanced <song>.lrc"]
```

---

## Core Alignment Pipeline (`lrc-align`)

When executing `lrc-align <audio> [lrc] [-o out]`:

### 1. Audio Decode & Vocal Stem Separation (`audio.py`)
- **Direct PyAV Decoding**: Audio is decoded and resampled to 16 kHz mono float32 arrays directly via `PyAV` (FFmpeg Python bindings), avoiding external CLI subprocess overhead.
- **Demucs Stem Separation**: Runs `htdemucs` (`--two-stems vocals`) with 25% window overlap. Separating vocal tracks removes backing tracks, drums, and heavy basslines that otherwise degrade phonetic alignment.
- **Vocal Activity Detection (VAD)**:
  - Evaluates RMS energy in 20 ms hops.
  - Normalizes dB levels against the song's 95th percentile volume level (`loud - 35 dB` threshold).
  - Runs a 200 ms (10-hop) sliding median filter across frames to reject transient instrumental plucks.
  - Outputs a continuous `0.0`–`1.0` voice activity curve per frame.

### 2. Acoustic Emissions (`align.py`)
- Evaluates Meta's **MMS-300M** multilingual forced-alignment checkpoint (`MahmoudAshraf/mms-300m-1130-forced-aligner` via `ctc-forced-aligner`).
- Generates character log-probabilities for every audio frame stride (typically ~20 ms).
- Caches results to `emissions.npz`. Re-running alignments with modified lyrics, thresholds, or anchors loads cached emissions in seconds without neural network inference.

### 3. Text Parsing, Transliteration & Normalization (`text.py`, `translit.py`)
- **LRC Ingestion**: Parses line timestamps `[mm:ss.xx]`. Untimed lines between timestamps are evenly distributed across the gap. Instrumental markers (`~~~`, `<<MUSIC>>`, `[Instrumental]`) are preserved as non-lyric flags.
- **Script Transliteration (`translit.py`)**:
  - Devanagari text is converted to readable Latin Hindi (`deva_word`), handling Hindi **schwa deletion** (dropping implicit `a` vowels at word ends and internal consonant clusters: e.g. *kar·na* $\to$ *karna*).
  - Words in other scripts (e.g. Odia) pass through `uroman`.
- **Phonetic Normalization (Variant A)**:
  - Strips punctuation and lowercases.
  - Applies deterministic spelling rewrites matching MMS Hindi phonetic representations:
    - `ee` $\to$ `ii`, `oo` $\to$ `uu`
    - `w` $\to$ `v`, `q` $\to$ `k`
    - Word-final `ey$` $\to$ `e`
    - Repeated letters collapsed: `(.)\1\1+` $\to$ `\1\1`
- **Vocable Tagging**:
  - Uses regular expressions to identify non-lexical vocables and vocal fills (`la+`, `ho+`, `he+y`, `oye`, `haaye`, `tu+ru+`).

### 4. Bounded Forced Alignment (`align.py`)
- **Anchored Search Windows**:
  - Instead of unconstrained whole-song alignment, each line is aligned inside a bounded window:
    $$\text{window} = [\max(\text{start} - 1.0\text{s}, \text{prev\_end}),\ \min(\text{next\_start} + 0.5\text{s}, \text{song\_end})]$$
  - `<star>` tokens are inserted between words as silence/filler anchors.
- **Vocables Handling (`_filler_block`)**:
  - Lines composed entirely of vocables (e.g. `"la la la la"`) frequently cause CTC trellis collapse.
  - `_filler_block` bypasses CTC phonetic matching: it queries the VAD activity curve within the window and distributes the vocable syllables evenly across the active singing envelope.
- **Held-Note Extension (`_extend_ends`)**:
  - CTC aligners identify when the phonetic center ends, cutting off trailing vowels on sustained notes.
  - `_extend_ends` advances the word end boundary forward as long as the VAD curve remains above threshold (`act >= 0.6`), up to a 3-second cap or the onset of the next word.

### 5. Beat Tracking & Musical Breaks (`beats.py`, `export.py`)
- **Beat Tracking & Octet Phasing**:
  - Uses `librosa.beat.beat_track` to derive tempo (BPM) and beat timestamps.
  - Lyric line starts are compared against beat modulo 8 (two 4/4 bars) to determine the song's **octet phase** (the downbeat phase where vocal lines naturally begin).
- **Instrumental Breaks**:
  - Wordless gaps $\ge 5.0$ seconds are automatically converted to musical markers: `intro`, `break`, or `outro`.
  - Break start times snap to the next octet boundary (or closest beat).
  - Long breaks receive countdown lines (`♪ ♪ ♪` $\to$ `♪ ♪` $\to$ `♪`) at each octet.
- **Frequency Zone Detection**:
  - Evaluates energy across 6 spectral bands: *Sub* (20–60 Hz), *Bass* (60–250 Hz), *Low mid* (250–500 Hz), *Mid* (500–2 kHz), *Presence* (2–6 kHz), and *Air* (6–16 kHz).
  - Decorates break markers with dominant instrument emojis (🥁 for drums/bass, 🎸 for mids, 🎻/🪈 for high melodies).
- **Filler Syllable Snapping**:
  - Syllables of vocable lines are snapped onto discrete beat ticks.

---

## Output Formats

### 1. Enhanced LRC (`<song>.lrc`)
Contains line timestamps, inline `<mm:ss.xx>` word-level timestamps, and formatted musical break markers:

```lrc
[00:00.00] 🎵
[00:12.10] <00:12.10>Subah <00:12.52>ki <00:12.78>dhoop <00:13.15>mein <00:13.40>hum
[00:14.05] <00:14.05>geet <00:14.48>ek <00:14.72>naya <00:15.10>likhte <00:15.65>hain
[01:05.10] 🥁 ♪ ♪ ♪
[01:09.20] 🥁 ♪ ♪
[01:13.30] 🥁 ♪
```

### 2. Alignment JSON (`<song>.align.json`)
Structured representation for player rendering, waveform visualizers, and editors:

```json
{
  "song": "01 - Morning Song",
  "audio": "/path/to/music/Album/01 - Morning Song.m4a",
  "lang": "hi",
  "variant": "A",
  "anchors": true,
  "version": 2,
  "stats": {
    "words": 284,
    "filler": 12,
    "score_median": 0.812,
    "line_delta_median": 0.045,
    "line_delta_p90": 0.210,
    "seconds": { "stem": 18.2, "emissions": 8.4, "align": 1.1 },
    "song_seconds": 254.2
  },
  "tempo": 117.5,
  "beats": [0.51, 1.02, 1.53, 2.04],
  "octet_phase": 3,
  "lines": [
    {
      "start": 12.1,
      "text": "Subah ki dhoop mein hum",
      "first_delta": 0.0,
      "words": [
        {
          "text": "Subah",
          "norm": "subah",
          "vocable": false,
          "start": 12.1,
          "end": 12.48,
          "score": 0.89,
          "voice": 0.78,
          "filler": false
        }
      ]
    }
  ]
}
```

---

## Melodic Analysis (`lrc-raag`)

A second pipeline on the same vocal stem: `lrc-align` finds which word is sung when, `lrc-raag` finds which swaras
and melodic phrases are sung. Run it from `align/` so it reuses `out/<song>/vocals.wav`.

```bash
python -m lrc_align.raag.cli song.m4a                      # one song (or several)
python -m lrc_align.raag.cli song.m4a --tonic D            # set Sa by hand; --tonic auto goes back
python -m lrc_align.raag.cli --album ./songs/              # every song under a folder
python -m lrc_align.raag.cli --compare a.m4a b.m4a         # melodic similarity of two songs
python -m lrc_align.raag.cli --cluster ./songs/ --format json   # groups by melody
python -m unittest discover -s tests                       # tests (synthetic melodies, no Demucs)
```

1. **Pitch** (`raag/pitch.py`): pYIN on the stem every 10 ms, kept only where the stem is active; stable notes are
   runs of one semitone ≥ 70 ms on the singer's own tuning grid. Cached as `pitch.npz` (the slow step, ~15 s a song).
2. **Sa** (`raag/tonic.py`): each pitch class scored on time held, its Pa/Ma, phrase endings, the sung profile's key
   fit and the full mix's key fit. Reported with confidence, the top candidates and what each cue voted for.
3. **Swaras and phrases** (`raag/swara.py`, `raag/phrases.py`): notes as semitones from Sa (`S r R g G m M P d D n N`),
   phrases cut at breaths ≥ 0.35 s, n-grams keyed so octave doesn't matter but direction does. Cached as `melody.json`.
4. **Features** (`raag/features.py`): swaras held, nyas (phrase endings), rising/falling swaras, vadi/samvadi
   estimates, recurring phrases.
5. **Raag match** (`raag/classify.py`, `raag/raags.json`): confidence = 0.30 scale + 0.70 grammar (pakad found,
   steps allowed by aroha/avaroha, vadi/samvadi weight). Result: `raag`, `raag-inspired`, `similar-scale` or
   `unclassified` with a reason — too little melody or an uncertain Sa is never given a name.
6. **Similarity and groups** (`raag/compare.py`, `raag/cluster.py`): the same 0.30/0.70 split between two songs;
   average-linkage groups, named after a raag only when a confident member backs it.

Output: `out/<song>/<song>.raag.json` (`tonic`, `swaras`, `features`, `raag_candidates` with evidence,
`classification`, `reason`, `evidence`). `raags.json` is a hand-kept starting reference (30 raags): correct and
extend it. All weights and thresholds are starting values, not yet tuned on songs of known raag.

---

## Installation

```bash
cd align
uv venv --python 3.12
uv pip install -r requirements.txt
uv pip install --no-deps -e .
```

Models (`htdemucs`, MMS-300M forced aligner, and `faster-whisper`) download on first run into your user cache.

---

## Command-Line Tool Suite

| Command | Entrypoint | Description |
| :--- | :--- | :--- |
| **`lrc-align`** | `lrc_align.cli:main` | Full pipeline: aligns audio with `.lrc` or embedded audio metadata. |
| **`lrc-transcribe`** | `lrc_align.transcribe:main` | Transcribes audio without lyrics using `faster-whisper` on the Demucs vocal stem, transliterating Devanagari to Hinglish. |
| **`lrc-realign`** | `lrc_align.realign:main` | Re-times transcribed or manually edited lyrics against the cached vocal stem with MMS, flagging words moved $>0.3$s (`moved: true`). |
| **`lrc-export`** | `lrc_align.export:main` | Rebuilds `.lrc` from `.align.json` with custom break gaps and countdown glyphs. |
| **`lrc-analyze`** | `lrc_align.analyze:main` | Computes musical key (Krumhansl templates + Camelot code), tempo, spectral centroid, brightness, and dynamics. |
| **`lrc-peaks`** | `lrc_align.peaks:main` | Extracts 100 Hz waveform peaks (0–255) from a stem or mix for the interactive browser editor. |
| **`lrc-stems`** | `lrc_align.stems:main` | Separates mix into stereo `vocals.mp3` and `no_vocals.mp3` for karaoke toggle support. |
| **`lrc-raag`** | `lrc_align.raag.cli:main` | Swaras, melodic phrases, raag candidates, song similarity and groups from the vocal stem. |

---

## File Directory Reference

```text
align/
├── pyproject.toml            # Package configuration and CLI scripts
├── requirements.txt          # Pinned CPU Python dependencies
├── lrc_align/
│   ├── __init__.py
│   ├── cli.py                # lrc-align CLI orchestrator
│   ├── audio.py              # PyAV audio decode, Demucs stem separation, VAD
│   ├── text.py               # LRC parser, phonetic normalization, vocable detector
│   ├── translit.py           # Devanagari -> Latin transliteration & schwa deletion
│   ├── align.py              # MMS-300M emissions, anchored window CTC alignment, held notes
│   ├── beats.py              # Beat tracking, octet phrasing, frequency band activity
│   ├── export.py             # Instrumental breaks, countdown glyphs, LRC serializer
│   ├── transcribe.py         # Whisper ASR transcription for lyrics-less tracks
│   ├── realign.py            # Re-aligner for transcribed/edited lyrics
│   ├── analyze.py            # Song acoustics, key, Camelot, spectral profile
│   ├── peaks.py              # Waveform peak extraction for web UI
│   ├── stems.py              # Demucs stereo stems export (vocals / instrumental)
│   └── raag/                 # lrc-raag: pitch, tonic, swara, phrases, features, classify, compare, cluster
├── tests/                    # unittest suite (lrc-raag)
└── out/                      # Cached stems (vocals.wav), emissions.npz, .align.json, .lrc, pitch.npz, .raag.json
```
