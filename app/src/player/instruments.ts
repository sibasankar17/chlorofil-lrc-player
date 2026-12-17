/**
 * Which instruments are sounding, read from the analysers each frame (`instruments(t)`).
 *
 * Two spectra: the fine analyser (8192 points, about 5 Hz steps) for pitch and zones, the fast one
 * (2048 points) for onsets. Both are taken in linear power: the analysers' byte data is dB-scaled
 * and lifts quiet highs, so a voice would light every band.
 *
 * Each frame becomes a feature vector (`FEATURES`):
 * - six zones (sub, low, low mids, mids, presence, air): each one's share of the frame's power,
 *   its flatness (tonal 0 … noisy 1) and its flux (its rise since the last frame: onsets);
 * - up to three harmonic series, peeled off one after another (find the pitch whose harmonics hold
 *   the most power, take them out of the spectrum, search again): each one's share of the power,
 *   its register and how much its pitch wobbles from frame to frame (a voice's vibrato and glides;
 *   keys hold still), and how many steady series sound together (a chord);
 * - the power left once the series are out (noise: drums, breath).
 * A logistic model per instrument (`MODELS`) turns the features into the chance it is sounding. The
 * weights are fitted on a calibration set of song segments across the library's years, split into
 * drums, bass, other and vocals by Demucs (the stems give the right answers), and checked on songs
 * left out of the fit.
 */
import { getAnalyser, getAudioContext, getFineAnalyser } from "./engine";
import { getRemoteMotion, sounding } from "./features";

export const INSTRUMENTS = ["kick", "bass", "keys", "vocal", "brass", "snare", "cymbal"] as const;
export type Instrument = (typeof INSTRUMENTS)[number];

/** The zones, in Hz: sub, low, low mids, mids, presence, air. */
const ZONES: readonly (readonly [number, number])[] = [
  [30, 80],
  [80, 160],
  [160, 700],
  [700, 2500],
  [2500, 6000],
  [6000, 16000],
];
const AIR = 5;

/** The feature vector's entries, in order. */
export const FEATURES = [
  ...["sub", "low", "lmid", "mid", "pres", "air"].flatMap((zone) => [
    `share.${zone}`,
    `flat.${zone}`,
    `flux.${zone}`,
  ]),
  ...[1, 2, 3].flatMap((k) => [`series${k}.share`, `series${k}.register`, `series${k}.wobble`]),
  "steady",
  "noise",
  "air.held",
] as const;

/**
 * Each instrument's logistic model over the model inputs (`inputs`): a bias, then one weight per
 * input. Fitted on 36 songs from 2000 to 2026 (three 12 s segments each, labelled by their Demucs
 * stems), checked on 9 more:
 * F1 kick 0.53, bass 0.79, keys 0.68, vocal 0.78, brass 0.49, snare 0.62, cymbal 0.70.
 */
// prettier-ignore
const MODELS: readonly (readonly number[])[] = [
  // kick
  [-3.089, -0.9718, -0.0362, 7.675, -3.741, 0.8162, 6.187, 1.127, 1.485, 0.6501, 2.373, 1.649, 2.505, 0.5359, 0.8314, -0.858, -0.2601, -0.7533, 0.8464, 1.384, 0.2444, -0.2034, 0.4041, 0.2123, -0.2692, -1.526, 0.14, -0.1258, -0.034, -0.1106, -29.25, 0.4266, 1.252, 0.5729, 0.3866, 0.0081, -0.063, 1.064, 0.2124, -13.73, 4.923, -0.9648, 30.75, -0.0358, -0.6655, 1.375, -0.385, -2.35, -10.6, 4.044, -0.4702, 5.27, 3.021, 2.068, 4.453, -0.2135, -0.3143, 0.4338, -0.2821, -0.2646, 0.5564, -0.0734, -0.2823, 0.1565, 0.0565, 1.345, 9.603],
  // bass
  [8.275, 0.8861, -1.26, 1.928, 1.45, -2.876, -0.3538, -0.9084, -0.0607, -0.5165, -0.8566, -0.0019, -1.511, -0.6908, 0.0143, -0.708, -2.937, 0.1898, 0.8544, 0.4531, -0.0943, -0.042, 0.5689, 0.0303, -0.0621, -0.465, 0.0055, -0.1439, 0.0878, 1.229, 4.286, 1.337, 1.404, 1.483, 0.2765, -0.3076, 0.4651, 2.1, 1.649, -25.02, -0.127, -1.02, 11.36, -0.486, -1.024, -0.7432, -0.2403, -1.882, 2.095, 0.9271, -0.8994, 7.043, 10.06, 0.3389, -4.813, -1.254, 0.2627, 0.4729, 0.8263, 0.5319, -0.4724, -3.523, -0.0852, 0.0176, -0.3037, -2.538, 5.571],
  // keys
  [7.871, 0.6382, 0.0709, -0.3259, -0.0748, -0.8912, 1.593, -1.978, 1.076, 2.387, 1.983, 0.1234, 2.519, 1.356, 0.2652, 1.28, -0.6225, 0.3238, -1.685, 0.1393, -0.2332, -0.2777, 0.549, -0.0114, -0.2017, 0.4872, -0.0151, -0.0537, -0.011, 0.9038, 23.54, -0.1241, 0.5291, 3.427, 0.107, 0.2403, -0.3412, -6.074, 0.289, -5.835, -5.577, -0.235, -2.205, -4.637, -1.18, -9.216, -6.315, -2.27, -15.43, -10.85, 0.2493, -14.61, -1.652, 0.0315, 12.48, 0.8419, -0.5675, -2.167, 3.05, -0.288, -0.8658, 0.1614, 0.0802, -0.1769, 0.3641, 0.2739, -31.52],
  // vocal
  [2.167, -1.222, 0.167, 0.8493, -2.232, -0.0379, 0.2459, 2.065, -3.77, 0.2727, 0.4948, -3.877, -3.547, -2.063, -2.124, -3.077, 0.5145, -0.0908, 1.159, -0.269, 0.3128, 0.141, 0.2868, 0.1783, 0.0763, 0.192, 0.0877, -0.0008, 0.0036, -0.6539, -48.46, 0.6048, 0.2369, 0.8253, -0.2732, -0.3201, 0.7682, 1.821, 0.0212, -3.008, 2.366, 0.17, -1.032, 2.529, -0.1398, -7.901, 3.748, 2.619, 21.37, 6.833, -0.4773, 18, 3.087, 1.181, -14.65, -0.3, 0.6683, 1.897, -1.671, -0.2038, 1.271, -1.744, 0.1384, 0.4081, -0.5406, -0.5274, 32.6],
  // brass
  [12.84, 0.7986, 0.3302, -0.1012, 1.008, -0.1908, -0.1357, 0.4902, 1.764, -2.309, -0.5636, 0.0595, 3.367, -10.23, -4.465, 5.266, -6.414, 0.7254, -1.063, 0.4309, -0.1704, -0.508, 0.826, 0.0346, -0.1767, 0.9114, 0.033, 0.0231, 0.0067, 2.739, 32.19, -0.195, -0.2638, -0.5669, 1.481, 4.889, 0.1407, -4.377, 0.6262, -10.3, -1.78, -0.0931, 14.31, -3.872, 2.05, 15.96, -6.133, -1.345, -19.46, -12.45, 1.816, -41.1, -7.228, -0.3029, 15.97, 0.1631, -0.4137, -1.231, 2.16, 0.2573, -1.018, -1.871, -0.1394, -1.556, 0.6608, -2.759, -35.41],
  // snare
  [-4.72, 1.093, -0.2546, 3.299, -1.498, -0.2804, 6.811, -0.6035, 0.1475, 7.507, 0.5782, -1.065, 5.776, -1.836, 0.042, 4.426, -1.007, 0.2548, 3.593, 0.7114, 0.1002, -0.1972, 0.2245, 0.0807, -0.1642, -0.6767, 0.0274, -0.0403, 0.0153, -0.927, -2.902, 0.2087, 0.2975, 0.8065, 0.1099, 0.6565, 0.0058, 1.508, 0.3957, -12.44, 3.687, -0.0038, 12.14, 1.929, -0.0875, 16.28, 2.558, -0.7898, -12.52, 4.203, 1.545, -0.2272, 1.024, 0.5869, 17.39, -0.5895, -0.2415, 0.5907, -1.131, -0.175, 0.3098, 2.422, -0.3684, -0.0543, 0.1904, 0.8595, 13.53],
  // cymbal
  [8.694, 0.1742, -0.0865, -1.167, -0.366, 1.02, -1.264, 0.7635, 0.9315, -0.0173, 0.0414, 1.454, -1.985, -1.227, 3.97, 2.797, -11.91, 2.267, -1.869, 0.1999, 0.0674, 0.0978, -0.2316, 0.0156, -0.0587, -0.9557, 0.0007, 0.0185, 0.0648, 0.1891, 42.76, -0.2624, 0.5222, 0.2706, -0.182, 1, 3.723, -0.1994, -0.9464, 7.122, -1.275, 0.1113, -0.9234, -2.688, 0.7763, -11.43, -0.3355, -2.09, 6.926, -0.5253, -0.5058, -5.985, -13.99, -0.9599, -12.15, 1.008, 0.1609, -0.1023, 1.248, 0.023, -0.3039, 0.835, -0.2485, -0.0261, -0.4882, -0.0065, -15.7],
];
/** The model inputs: the features, each zone's share as log10, and each feature's slow average. */
const INPUTS = FEATURES.length + ZONES.length + FEATURES.length;
/** The slow average's step per frame (about 0.15 s at 60 frames a second). */
const SLOW = 0.1;

/** How fast each level falls back: the drums at once, the held instruments slowly. */
const RELEASE = [0.35, 0.12, 0.1, 0.12, 0.12, 0.35, 0.08];
/** A frame whose loudest bin is below this (dBFS) is silence. */
const SILENT_DB = -80;
/** The pitch search: 55 Hz to 1.1 kHz in 1/96 octave steps; harmonics up to 4 kHz. */
const PITCH_LOW = 55;
const PITCH_STEPS = 415;
const HARMONICS = 12;
const HARMONIC_TOP = 4000;
/** Series peeled off per frame. */
const SERIES = 3;

interface Track {
  /** Pitch in octaves above 1 Hz. */
  octave: number;
  /** Mean pitch change per frame in cents (smoothed). */
  wobble: number;
}

export interface Detector {
  /** Each instrument's level, 0 to 1, in `INSTRUMENTS` order. */
  readonly level: Float32Array;
  /** Each instrument's chance this frame, before smoothing. */
  readonly chance: Float32Array;
  /** 1 for each instrument that came in this frame (its level rose past half), else 0. */
  readonly onset: Uint8Array;
  /** The instrument that fits best right now, or null when none clearly sounds. */
  best: Instrument | null;
  /** This frame's features (`FEATURES` order); zero while silent. */
  readonly features: Float32Array;
  /** The models' inputs (see `INPUTS`). */
  readonly inputs: Float32Array;
  /** This frame's series, strongest first: pitch in Hz. */
  readonly pitches: number[];
  fine: Float32Array;
  rest: Float32Array;
  fast: Float32Array;
  prev: Float32Array;
  tracks: Track[];
  air: number;
}

export const newDetector = (): Detector => ({
  level: new Float32Array(INSTRUMENTS.length),
  chance: new Float32Array(INSTRUMENTS.length),
  onset: new Uint8Array(INSTRUMENTS.length),
  best: null,
  features: new Float32Array(FEATURES.length),
  inputs: new Float32Array(INPUTS),
  pitches: [],
  fine: new Float32Array(0),
  rest: new Float32Array(0),
  fast: new Float32Array(0),
  prev: new Float32Array(0),
  tracks: [],
  air: 0,
});

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** `lin` at a fractional bin, linearly interpolated. */
function at(lin: Float32Array, bin: number): number {
  const i = Math.floor(bin);
  const here = lin[i] ?? 0;
  return here + ((lin[i + 1] ?? 0) - here) * (bin - i);
}

/** dBFS bins to linear magnitudes into `into`; returns the loudest bin's dB. */
function linear(db: Float32Array, into: Float32Array): number {
  let peak = -Infinity;
  for (let i = 0; i < db.length; i++) {
    const value = db[i] ?? -Infinity;
    if (value > peak) peak = value;
    into[i] = value <= -110 ? 0 : Math.pow(10, value / 20);
  }
  return peak;
}

/**
 * Reads one frame: `fine` and `fast` are the analysers' float spectra (dBFS per bin, `fineHz` and
 * `fastHz` wide). Without a frame (null: paused) every level falls back.
 */
export function detect(
  d: Detector,
  fine: Float32Array | null,
  fineHz: number,
  fast: Float32Array | null,
  fastHz: number,
): void {
  let loud = false;
  if (fine && fast) {
    if (d.fine.length !== fine.length) {
      d.fine = new Float32Array(fine.length);
      d.rest = new Float32Array(fine.length);
    }
    if (d.fast.length !== fast.length) {
      d.fast = new Float32Array(fast.length);
      d.prev = new Float32Array(fast.length);
    }
    loud = linear(fine, d.fine) > SILENT_DB;
    linear(fast, d.fast);
    if (loud) measure(d, fineHz, fastHz);
    d.prev.set(d.fast);
  }
  if (!loud) {
    d.features.fill(0);
    d.pitches.length = 0;
    d.tracks = [];
    d.air *= 0.9;
  }
  const { features, inputs } = d;
  const n = FEATURES.length;
  for (let i = 0; i < n; i++) {
    const value = features[i] ?? 0;
    inputs[i] = value;
    const slow = inputs[n + ZONES.length + i] ?? 0;
    inputs[n + ZONES.length + i] = slow + (value - slow) * SLOW;
  }
  for (let z = 0; z < ZONES.length; z++) inputs[n + z] = Math.log10((features[z * 3] ?? 0) + 1e-4);
  let best = -1;
  for (let k = 0; k < INSTRUMENTS.length; k++) {
    const model = MODELS[k] ?? [];
    let z = model[0] ?? 0;
    for (let i = 0; i < INPUTS; i++) z += (model[i + 1] ?? 0) * (inputs[i] ?? 0);
    const chance = loud ? 1 / (1 + Math.exp(-z)) : 0;
    d.chance[k] = chance;
    // below an even chance it is not there; above, the level follows the certainty
    const target = clamp((chance - 0.5) / 0.4, 0, 1);
    const level = d.level[k] ?? 0;
    const next = level + (target - level) * (target > level ? 0.6 : (RELEASE[k] ?? 0.1));
    d.level[k] = next;
    d.onset[k] = level < 0.5 && next >= 0.5 ? 1 : 0;
    if (next > 0.3 && (best < 0 || next > (d.level[best] ?? 0))) best = k;
  }
  d.best = best < 0 ? null : (INSTRUMENTS[best] ?? null);
}

/** The strongest harmonic series left in `rest`: its pitch (Hz) and the power on its harmonics. */
function strongest(rest: Float32Array, binHz: number): { hz: number; power: number } {
  let bestScore = 0;
  let bestStep = -1;
  const scores = new Float32Array(PITCH_STEPS);
  for (let step = 0; step < PITCH_STEPS; step++) {
    const hz = PITCH_LOW * Math.pow(2, step / 96);
    let score = 0;
    // harmonics add, the half-steps between them count against (so half the pitch, which also
    // lands on every second harmonic, loses)
    for (let h = 1; h <= HARMONICS && h * hz < HARMONIC_TOP; h++) {
      score += at(rest, (h * hz) / binHz) - 0.5 * at(rest, ((h - 0.5) * hz) / binHz);
    }
    scores[step] = score;
    if (score > bestScore) {
      bestScore = score;
      bestStep = step;
    }
  }
  if (bestStep < 0) return { hz: 0, power: 0 };
  // a parabola through the best step and its neighbours places the pitch between steps
  const left = scores[bestStep - 1] ?? bestScore;
  const right = scores[bestStep + 1] ?? bestScore;
  const bend = left - 2 * bestScore + right;
  const shift = bend < 0 ? clamp((0.5 * (left - right)) / bend, -0.5, 0.5) : 0;
  const hz = PITCH_LOW * Math.pow(2, (bestStep + shift) / 96);
  // take the series out: each harmonic a little wider the higher it is (vibrato smears them)
  let power = 0;
  for (let h = 1; h <= HARMONICS && h * hz < HARMONIC_TOP; h++) {
    const centre = Math.round((h * hz) / binHz);
    const wide = Math.max(1, Math.round((0.012 * h * hz) / binHz));
    for (let i = Math.max(1, centre - wide); i <= Math.min(rest.length - 1, centre + wide); i++) {
      power += (rest[i] ?? 0) ** 2;
      rest[i] = 0;
    }
  }
  return { hz, power };
}

/** A loud frame's features, into `d.features` and `d.pitches`. */
function measure(d: Detector, fineHz: number, fastHz: number): void {
  const { fine, rest, fast, prev, features } = d;
  let total = 0;
  const shares: number[] = [];
  for (const [z, [from, to]] of ZONES.entries()) {
    const first = Math.max(1, Math.round(from / fineHz));
    const last = Math.min(fine.length - 1, Math.round(to / fineHz));
    let sum = 0;
    let logs = 0;
    for (let i = first; i <= last; i++) {
      const p = (fine[i] ?? 0) ** 2;
      sum += p;
      logs += Math.log(p + 1e-14);
    }
    const count = Math.max(1, last - first + 1);
    shares.push(sum);
    total += sum;
    features[z * 3 + 1] = sum > 0 ? Math.exp(logs / count) / (sum / count + 1e-14) : 1;
    const a = Math.max(1, Math.round(from / fastHz));
    const b = Math.min(fast.length - 1, Math.round(to / fastHz));
    let mag = 0;
    let rise = 0;
    for (let i = a; i <= b; i++) {
      const m = fast[i] ?? 0;
      mag += m;
      rise += Math.max(0, m - (prev[i] ?? 0));
    }
    features[z * 3 + 2] = mag > 0 ? rise / mag : 0;
  }
  for (const [z, sum] of shares.entries()) features[z * 3] = sum / (total + 1e-14);

  // peel off the series, and follow each one from the last frame's nearest (within a semitone)
  rest.set(fine);
  const tonal = (() => {
    const first = Math.max(1, Math.round(PITCH_LOW / fineHz));
    const last = Math.min(fine.length - 1, Math.round(HARMONIC_TOP / fineHz));
    let sum = 0;
    for (let i = first; i <= last; i++) sum += (fine[i] ?? 0) ** 2;
    return sum;
  })();
  const base = ZONES.length * 3;
  const tracks: Track[] = [];
  d.pitches.length = 0;
  let explained = 0;
  let steady = 0;
  for (let k = 0; k < SERIES; k++) {
    const { hz, power } = strongest(rest, fineHz);
    const share = tonal > 0 ? power / tonal : 0;
    if (hz <= 0 || share < 0.02) {
      features[base + k * 3] = 0;
      features[base + k * 3 + 1] = 0;
      features[base + k * 3 + 2] = 0;
      continue;
    }
    const octave = Math.log2(hz);
    let near: Track | undefined;
    for (const track of d.tracks) {
      if (
        Math.abs(track.octave - octave) < 1 / 12 &&
        (!near || Math.abs(track.octave - octave) < Math.abs(near.octave - octave))
      ) {
        near = track;
      }
    }
    const cents = near ? Math.abs(octave - near.octave) * 1200 : 0;
    const wobble = near ? near.wobble + (cents - near.wobble) * 0.3 : 0;
    tracks.push({ octave, wobble });
    d.pitches.push(hz);
    explained += power;
    if (near && wobble < 5 && hz > 150) steady++;
    features[base + k * 3] = share;
    features[base + k * 3 + 1] = Math.log2(hz / 200);
    features[base + k * 3 + 2] = Math.min(wobble, 60) / 30;
  }
  d.tracks = tracks;
  d.air += ((features[AIR * 3] ?? 0) * (features[AIR * 3 + 1] ?? 0) - d.air) * 0.05;
  features[base + SERIES * 3] = steady;
  features[base + SERIES * 3 + 1] = total > 0 ? 1 - explained / total : 1;
  features[base + SERIES * 3 + 2] = d.air;
}

const live = newDetector();
let readAt = Number.NaN;
let fineFrame = new Float32Array(0);
let fastFrame = new Float32Array(0);

/** The page's instruments for the frame at `t` (seconds); read once per frame. */
export function instruments(t: number): Detector {
  if (t === readAt) return live;
  readAt = t;
  const fast = getAnalyser();
  const fine = getFineAnalyser();
  const rate = getAudioContext()?.sampleRate ?? 44100;
  if (fast && fine && sounding()) {
    if (fineFrame.length !== fine.frequencyBinCount) {
      fineFrame = new Float32Array(fine.frequencyBinCount);
    }
    if (fastFrame.length !== fast.frequencyBinCount) {
      fastFrame = new Float32Array(fast.frequencyBinCount);
    }
    fine.getFloatFrequencyData(fineFrame);
    fast.getFloatFrequencyData(fastFrame);
    detect(live, fineFrame, rate / fine.fftSize, fastFrame, rate / fast.fftSize);
  } else {
    const remote = sounding() ? getRemoteMotion() : null;
    if (remote?.i) {
      for (let i = 0; i < INSTRUMENTS.length; i++) {
        const target = Math.max(0, Math.min(1, (remote.i[i] ?? 0) / 100));
        const prev = live.level[i] ?? 0;
        live.level[i] = prev + (target - prev) * 0.45;
        live.onset[i] = remote.o?.[i] ? 1 : 0;
      }
      live.best =
        typeof remote.ib === "number" && remote.ib >= 0 ? (INSTRUMENTS[remote.ib] ?? null) : null;
    } else {
      detect(live, null, 1, null, 1);
    }
  }
  return live;
}
