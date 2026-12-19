/**
 * What the page's audio is doing right now, shared by the visualizers and the lyric transitions:
 * smoothed bass, mid and high energy, a decaying beat pulse with its onset (`hit`), the spectral
 * tone (0 dark to 1 bright), the raw spectrum and waveform, and `levels(n)`, the spectrum on `n`
 * log-spaced bands from 32 Hz to 16 kHz with peak hold. One reading per animation frame, taken by
 * whoever asks first in that frame. Without sound it idles gently, so a stage is never dead.
 */
import type { MotionEvent } from "../lyrics/events";
import { audio, getAnalyser, getAudioContext, getStereoAnalysers } from "./engine";

export const features = { bass: 0.1, mid: 0.1, high: 0.08, beat: 0, hit: false, tone: 0.4 };

let spectrum = new Uint8Array(0);
let wave = new Uint8Array(0);
let spectrumL = new Uint8Array(0);
let spectrumR = new Uint8Array(0);
let waveL = new Uint8Array(0);
let waveR = new Uint8Array(0);
const stereoState = { isStereo: false, width: 0, pan: 0 };
let average = 0;
let lastHit = 0;
let lastHitMs = 0;
let read = -1;
let remoteMotion: MotionEvent | null = null;
let remoteReceivedAt = 0;
let remoteHitPending = false;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** One live query, made on first use: these run many times per frame. */
let reducedQuery: MediaQueryList | null = null;
const reduced = (): boolean =>
  (reducedQuery ??= matchMedia("(prefers-reduced-motion: reduce)")).matches;

const localSounding = (): boolean => getAnalyser() !== null && !audio.paused;
const remoteSounding = (): boolean =>
  remoteMotion !== null && performance.now() - remoteReceivedAt < 1200;

/** Whether sound is playing locally or arriving from a remote playing device. */
export const sounding = (): boolean => localSounding() || remoteSounding();

/** Timestamp (`performance.now()`) of the most recent local beat hit, for remote broadcasters. */
export const getLastHitMs = (): number => lastHitMs;

/** Records a newly received remote audio motion frame from the active playing device. */
export function setRemoteMotion(event: MotionEvent): void {
  remoteMotion = event;
  remoteReceivedAt = performance.now();
  if (event.k) remoteHitPending = true;
}

/** Clears cached remote motion (e.g. when playback pauses or moves back to this device). */
export function clearRemoteMotion(): void {
  remoteMotion = null;
  remoteHitPending = false;
}

/** Active remote motion frame when following another device; null otherwise. */
export const getRemoteMotion = (): MotionEvent | null => (remoteSounding() ? remoteMotion : null);

/** Reads the analyser once for the frame at `ms` (a `requestAnimationFrame` time). */
export function readAudio(ms: number): void {
  if (ms === read) return;
  read = ms;
  const analyser = getAnalyser();
  const rate = getAudioContext()?.sampleRate ?? 44100;
  features.hit = false;
  const t = ms / 1000;
  let bass: number;
  let mid: number;
  let high: number;
  if (analyser && localSounding()) {
    if (spectrum.length !== analyser.frequencyBinCount) {
      spectrum = new Uint8Array(analyser.frequencyBinCount);
      wave = new Uint8Array(analyser.fftSize);
    }
    analyser.getByteFrequencyData(spectrum);
    analyser.getByteTimeDomainData(wave);

    const stereo = getStereoAnalysers();
    if (stereo) {
      if (spectrumL.length !== stereo.left.frequencyBinCount) {
        spectrumL = new Uint8Array(stereo.left.frequencyBinCount);
        spectrumR = new Uint8Array(stereo.right.frequencyBinCount);
        waveL = new Uint8Array(stereo.left.fftSize);
        waveR = new Uint8Array(stereo.right.fftSize);
      }
      stereo.left.getByteFrequencyData(spectrumL);
      stereo.right.getByteFrequencyData(spectrumR);
      stereo.left.getByteTimeDomainData(waveL);
      stereo.right.getByteTimeDomainData(waveR);

      let diffSum = 0;
      let leftRms = 0;
      let rightRms = 0;
      for (let i = 0; i < waveL.length; i++) {
        const l = ((waveL[i] ?? 128) - 128) / 128;
        const r = ((waveR[i] ?? 128) - 128) / 128;
        diffSum += Math.abs(l - r);
        leftRms += l * l;
        rightRms += r * r;
      }
      const len = waveL.length || 1;
      const avgDiff = diffSum / len;
      leftRms = Math.sqrt(leftRms / len);
      rightRms = Math.sqrt(rightRms / len);
      const isStereo = avgDiff > 0.005;
      const sumRms = leftRms + rightRms;
      const pan = sumRms > 0.001 ? (rightRms - leftRms) / sumRms : 0;
      const width = isStereo ? Math.min(1, avgDiff * 8) : 0;
      stereoState.isStereo = isStereo;
      stereoState.width = width;
      stereoState.pan = pan;
    }
    const binHz = rate / analyser.fftSize;
    const band = (from: number, to: number) => {
      const first = Math.max(1, Math.floor(from / binHz));
      const last = Math.min(spectrum.length - 1, Math.ceil(to / binHz));
      let sum = 0;
      for (let bin = first; bin <= last; bin++) sum += spectrum[bin] ?? 0;
      return sum / (last - first + 1) / 255;
    };
    bass = band(30, 150);
    mid = band(150, 2000);
    high = band(2000, 12000);
    let weight = 0;
    let centre = 0;
    for (let bin = 2; bin < spectrum.length; bin += 2) {
      weight += spectrum[bin] ?? 0;
      centre += (spectrum[bin] ?? 0) * bin;
    }
    if (weight > 0) {
      const tone = Math.log(Math.max(100, (centre / weight) * binHz) / 100) / Math.log(60);
      features.tone += (clamp(tone, 0, 1) - features.tone) * 0.08;
    }
    average += (bass - average) * 0.03;
    if (bass > average * 1.2 + 0.04 && bass > 0.3 && bass > features.bass && ms - lastHit > 230) {
      features.beat = 1;
      features.hit = true;
      lastHit = ms;
      lastHitMs = performance.now();
    }
  } else if (remoteMotion && remoteSounding()) {
    bass = clamp(remoteMotion.b, 0, 1);
    mid = clamp(remoteMotion.m, 0, 1);
    high = clamp(remoteMotion.h, 0, 1);
    features.tone += (clamp(remoteMotion.t, 0, 1) - features.tone) * 0.25;
    const width = clamp(remoteMotion.w ?? 0, 0, 1);
    const pan = clamp(remoteMotion.a ?? 0, -1, 1);
    stereoState.width = width;
    stereoState.pan = pan;
    stereoState.isStereo = width > 0.04;
    if (remoteHitPending) {
      features.beat = 1;
      features.hit = true;
      remoteHitPending = false;
    } else {
      features.beat = Math.max(features.beat * 0.9, clamp(remoteMotion.p, 0, 1));
    }
    if (wave.length !== 256) {
      wave = new Uint8Array(256);
      waveL = new Uint8Array(256);
      waveR = new Uint8Array(256);
    }
    const leftScale = clamp(1 - Math.max(0, pan) * 0.6, 0.25, 1);
    const rightScale = clamp(1 + Math.min(0, pan) * 0.6, 0.25, 1);
    for (let i = 0; i < 256; i++) {
      const phase = (i / 256) * Math.PI * 2;
      const sample =
        bass * 0.65 * Math.sin(phase * 2 + t * 9) +
        mid * 0.45 * Math.sin(phase * 6 - t * 14) +
        high * 0.25 * Math.sin(phase * 15 + t * 21);
      const val = clamp(Math.round(128 + sample * 110), 0, 255);
      wave[i] = val;
      const spread = width * 0.2 * Math.sin(phase * 4 + t * 7);
      waveL[i] = clamp(Math.round(128 + (sample * leftScale + spread) * 110), 0, 255);
      waveR[i] = clamp(Math.round(128 + (sample * rightScale - spread) * 110), 0, 255);
    }
    features.bass += (bass - features.bass) * 0.45;
    features.mid += (mid - features.mid) * 0.35;
    features.high += (high - features.high) * 0.35;
    return;
  } else if (reduced()) {
    bass = 0.12;
    mid = 0.1;
    high = 0.08;
  } else {
    bass = 0.12 + 0.06 * Math.sin(t * 0.9);
    mid = 0.1 + 0.05 * Math.sin(t * 0.6 + 1);
    high = 0.08 + 0.04 * Math.sin(t * 0.5 + 2);
  }
  features.bass += (bass - features.bass) * 0.35;
  features.mid += (mid - features.mid) * 0.25;
  features.high += (high - features.high) * 0.25;
  features.beat *= 0.9;
}

/** The waveform of the frame last read: bytes around 128; empty before the first play. */
export const waveform = (): Uint8Array => wave;

/** Left and right waveforms when playing; fallbacks to wave if stereo not yet read. */
export const stereoWaveforms = (): { left: Uint8Array; right: Uint8Array } => ({
  left: waveL.length > 0 ? waveL : wave,
  right: waveR.length > 0 ? waveR : wave,
});

/** Stereo field diagnostics: whether the audio source has true stereo separation, width (0..1), pan (-1..1). */
export const stereoInfo = (): { isStereo: boolean; width: number; pan: number } => stereoState;

/** A place in the stereo field where sound is coming from right now. */
export interface FieldSource {
  /** Left to right, -1..1: the level difference between the channels there. */
  pan: number;
  /** 0 when the channels move together (in front) through 0.5 (diffuse) to 1 (opposed, behind). */
  phase: number;
  /** How loud it is against the loudest place of the last seconds, 0..1. */
  energy: number;
}

const FIELD_PAN = 7;
const FIELD_PHASE = 3;
const field: FieldSource[] = Array.from({ length: FIELD_PAN * FIELD_PHASE }, (_, cell) => ({
  pan: ((cell % FIELD_PAN) + 0.5) / FIELD_PAN - 0.5,
  phase: (Math.floor(cell / FIELD_PAN) + 0.5) / FIELD_PHASE,
  energy: 0,
}));
const fieldPower = new Float32Array(field.length);
const fieldPan = new Float32Array(field.length);
const fieldPhase = new Float32Array(field.length);
let fieldPeak = 0;
let fieldRead = -1;
let fieldTime = new Float32Array(0);
let fieldWindow = new Float32Array(0);
let leftRe = new Float32Array(0);
let leftIm = new Float32Array(0);
let rightRe = new Float32Array(0);
let rightIm = new Float32Array(0);

/** In-place radix-2 FFT; the length is a power of two (an analyser's `fftSize`). */
function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const r = re[i] ?? 0;
      re[i] = re[j] ?? 0;
      re[j] = r;
      const m = im[i] ?? 0;
      im[i] = im[j] ?? 0;
      im[j] = m;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const stepRe = Math.cos((-2 * Math.PI) / size);
    const stepIm = Math.sin((-2 * Math.PI) / size);
    for (let start = 0; start < n; start += size) {
      let wRe = 1;
      let wIm = 0;
      for (let k = start; k < start + half; k++) {
        const oRe = (re[k + half] ?? 0) * wRe - (im[k + half] ?? 0) * wIm;
        const oIm = (re[k + half] ?? 0) * wIm + (im[k + half] ?? 0) * wRe;
        re[k + half] = (re[k] ?? 0) - oRe;
        im[k + half] = (im[k] ?? 0) - oIm;
        re[k] = (re[k] ?? 0) + oRe;
        im[k] = (im[k] ?? 0) + oIm;
        const next = wRe * stepRe - wIm * stepIm;
        wIm = wRe * stepIm + wIm * stepRe;
        wRe = next;
      }
    }
  }
}

function windowed(analyser: AnalyserNode, re: Float32Array, im: Float32Array): void {
  analyser.getFloatTimeDomainData(fieldTime);
  for (let i = 0; i < re.length; i++) re[i] = (fieldTime[i] ?? 0) * (fieldWindow[i] ?? 0);
  im.fill(0);
}

/**
 * Where the sound sits around the listener, read from the two channels: every frequency between
 * 80 Hz and 10 kHz is placed by its level difference (left to right) and its phase difference (in
 * front when the channels agree, diffuse, behind when they oppose), and what lands in the same
 * place adds up. A fixed list of places, silent ones with `energy` 0; each one's `pan` and `phase`
 * follow the sound inside it. One reading per frame, after `readAudio`; idles gently without sound.
 */
export function soundfield(t: number): readonly FieldSource[] {
  if (fieldRead === read) return field;
  fieldRead = read;
  const stereo = getStereoAnalysers();
  fieldPower.fill(0);
  fieldPan.fill(0);
  fieldPhase.fill(0);
  if (stereo && localSounding()) {
    const n = stereo.left.fftSize;
    if (fieldTime.length !== n) {
      fieldTime = new Float32Array(n);
      fieldWindow = Float32Array.from(
        { length: n },
        (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n),
      );
      leftRe = new Float32Array(n);
      leftIm = new Float32Array(n);
      rightRe = new Float32Array(n);
      rightIm = new Float32Array(n);
    }
    windowed(stereo.left, leftRe, leftIm);
    windowed(stereo.right, rightRe, rightIm);
    fft(leftRe, leftIm);
    fft(rightRe, rightIm);
    const binHz = (getAudioContext()?.sampleRate ?? 44100) / n;
    const last = Math.min(n / 2 - 1, Math.floor(10000 / binHz));
    for (let bin = Math.ceil(80 / binHz); bin <= last; bin++) {
      const lr = leftRe[bin] ?? 0;
      const li = leftIm[bin] ?? 0;
      const rr = rightRe[bin] ?? 0;
      const ri = rightIm[bin] ?? 0;
      const left = Math.hypot(lr, li);
      const right = Math.hypot(rr, ri);
      if (left + right < 1e-7) continue;
      const pan = (right - left) / (left + right);
      // a channel that is nearly silent there has no phase to compare: that sound is simply at the side
      const both = Math.min(1, (4 * Math.min(left, right)) / (left + right));
      const phase = (Math.abs(Math.atan2(li * rr - lr * ri, lr * rr + li * ri)) / Math.PI) * both;
      // weighted by frequency, so the bass does not outweigh everything else
      const power = (left * left + right * right) * bin;
      const cell =
        Math.min(FIELD_PHASE - 1, Math.floor(phase * FIELD_PHASE)) * FIELD_PAN +
        Math.min(FIELD_PAN - 1, Math.floor(((pan + 1) / 2) * FIELD_PAN));
      fieldPower[cell] = (fieldPower[cell] ?? 0) + power;
      fieldPan[cell] = (fieldPan[cell] ?? 0) + power * pan;
      fieldPhase[cell] = (fieldPhase[cell] ?? 0) + power * phase;
    }
    fieldPeak = Math.max(fieldPeak * 0.995, 1e-9, ...fieldPower);
  } else if (remoteMotion && remoteSounding()) {
    const pan = clamp(remoteMotion.a ?? 0, -1, 1);
    const width = clamp(remoteMotion.w ?? 0, 0, 1);
    const places: readonly [number, number, number][] = [
      [0, 0.1, clamp(features.bass, 0.05, 1)],
      [pan, width * 0.35, clamp(features.mid, 0.05, 1)],
      [clamp(pan - width * 0.5, -1, 1), width * 0.6, clamp(features.high, 0.05, 1)],
      [clamp(pan + width * 0.5, -1, 1), width * 0.6, clamp(features.high, 0.05, 1)],
    ];
    for (const [p, ph, lvl] of places) {
      const cell =
        Math.min(FIELD_PHASE - 1, Math.floor(ph * FIELD_PHASE)) * FIELD_PAN +
        Math.min(FIELD_PAN - 1, Math.floor(((p + 1) / 2) * FIELD_PAN));
      const power = lvl * lvl;
      fieldPower[cell] = (fieldPower[cell] ?? 0) + power;
      fieldPan[cell] = (fieldPan[cell] ?? 0) + power * p;
      fieldPhase[cell] = (fieldPhase[cell] ?? 0) + power * ph;
    }
    fieldPeak = Math.max(0.25, ...fieldPower);
  } else {
    // three slow places in front, so the stage is not dead
    const still = reduced();
    for (const [at, cell] of [1, 3, 5].entries()) {
      const pan = (at - 1) * 0.6 + (still ? 0 : 0.12 * Math.sin(t * 0.5 + at * 2));
      const level = 0.3 + (still ? 0 : 0.08 * Math.sin(t * 0.9 + at));
      fieldPower[cell] = level * level;
      fieldPan[cell] = fieldPower[cell] * pan;
      fieldPhase[cell] = fieldPower[cell] * (0.1 + (still ? 0 : 0.08 * Math.sin(t * 0.4 + at)));
    }
    fieldPeak = 1;
  }
  for (const [cell, place] of field.entries()) {
    const power = fieldPower[cell] ?? 0;
    const target = Math.sqrt(power / fieldPeak);
    if (power > 0) {
      const follow = place.energy < 0.02 ? 1 : 0.3;
      place.pan += ((fieldPan[cell] ?? 0) / power - place.pan) * follow;
      place.phase += ((fieldPhase[cell] ?? 0) / power - place.phase) * follow;
    }
    place.energy += (target - place.energy) * (target > place.energy ? 0.45 : 0.12);
  }
  return field;
}

/** How far words are thrown right now: about 0.55 quiet to 1.6 loud. */
export const energy = (): number =>
  clamp(0.55 + features.bass * 1.5 + features.high * 0.8 + features.beat * 0.4, 0.55, 1.6);

export interface Levels {
  readonly v: Float32Array;
  readonly pk: Float32Array;
}

const held = new Map<number, Levels>();
const heldL = new Map<number, Levels>();
const heldR = new Map<number, Levels>();

function computeLevels(
  spec: Uint8Array,
  n: number,
  t: number,
  state: Levels,
  phaseOffset = 0,
): Levels {
  const analyser = getAnalyser();
  const live = analyser !== null && localSounding() && spec.length > 0;
  const remote = !live && remoteSounding() ? remoteMotion : null;
  const binHz = live ? (getAudioContext()?.sampleRate ?? 44100) / analyser.fftSize : 1;
  const lowest = 32;
  const ratio = 16000 / lowest;
  const still = reduced();
  for (let i = 0; i < n; i++) {
    let target: number;
    if (live) {
      const from = lowest * Math.pow(ratio, i / n);
      const to = lowest * Math.pow(ratio, (i + 1) / n);
      let peak = 0;
      if (to - from < binHz) {
        const at = (from + to) / 2 / binHz;
        const bin = Math.floor(at);
        const here = spec[bin] ?? 0;
        peak = here + ((spec[Math.min(bin + 1, spec.length - 1)] ?? 0) - here) * (at - bin);
      } else {
        const first = Math.floor(from / binHz);
        const last = Math.min(spec.length - 1, Math.ceil(to / binHz) - 1);
        for (let bin = first; bin <= last; bin++) peak = Math.max(peak, spec[bin] ?? 0);
      }
      target = Math.min(1, Math.pow(peak / 255, 1.5) * (0.9 + (0.55 * i) / n));
    } else if (remote && remote.v.length > 0) {
      const pos = (i / Math.max(1, n - 1)) * (remote.v.length - 1);
      const lo = Math.floor(pos);
      const hi = Math.min(remote.v.length - 1, lo + 1);
      const frac = pos - lo;
      const v0 = remote.v[lo] ?? 0;
      const v1 = remote.v[hi] ?? v0;
      const skew =
        phaseOffset > 0 && stereoState.isStereo
          ? 1 + stereoState.pan * 0.25 * (i / Math.max(1, n))
          : 1;
      target = clamp(((v0 + (v1 - v0) * frac) / 100) * skew, 0, 1);
    } else if (still) {
      target = 0.05 + 0.05 * Math.pow(Math.sin(((i + phaseOffset) / n) * Math.PI * 3), 2);
    } else {
      target =
        0.05 +
        0.07 *
          (0.5 + 0.5 * Math.sin(i * 0.31 + (t + phaseOffset) * 1.2)) *
          (0.55 + 0.45 * Math.sin(i * 0.07 - (t + phaseOffset) * 0.6));
    }
    const value = state.v[i] ?? 0;
    state.v[i] = value + (target - value) * (target > value ? 0.55 : 0.13);
    state.pk[i] = Math.max(state.v[i] ?? 0, (state.pk[i] ?? 0) - 0.006);
  }
  return state;
}

/** The spectrum on `n` log-spaced bands (0..1 each) with their falling peaks, at time `t` seconds. */
export function levels(n: number, t: number): Levels {
  let state = held.get(n);
  if (!state) {
    state = { v: new Float32Array(n), pk: new Float32Array(n) };
    held.set(n, state);
  }
  return computeLevels(spectrum, n, t, state, 0);
}

/** Discrete Left and Right levels for dual channel / stereo visualizers. */
export function stereoLevels(n: number, t: number): { left: Levels; right: Levels } {
  let sL = heldL.get(n);
  if (!sL) {
    sL = { v: new Float32Array(n), pk: new Float32Array(n) };
    heldL.set(n, sL);
  }
  let sR = heldR.get(n);
  if (!sR) {
    sR = { v: new Float32Array(n), pk: new Float32Array(n) };
    heldR.set(n, sR);
  }
  const specL = spectrumL.length > 0 ? spectrumL : spectrum;
  const specR = spectrumR.length > 0 ? spectrumR : spectrum;
  return {
    left: computeLevels(specL, n, t, sL, 0),
    right: computeLevels(specR, n, t, sR, 0.4),
  };
}

/** The three colours a palette runs through, low to high. */
export type Palette = readonly [string, string, string];

export const PALETTES = {
  chlorofil: ["#0E9F6E", "#22D39A", "#B8FDE2"],
  prism: ["#FF2E97", "#7A5CFF", "#00F5D4"],
  plasma: ["#FF006E", "#FFBE0B", "#3A86FF"],
  tropical: ["#00F5A0", "#00D9F5", "#FF4D8D"],
  sunset: ["#FF5C7A", "#FFB43D", "#58E6CF"],
  aurora: ["#7C5CFF", "#3DD6FF", "#7CFFB2"],
  ember: ["#FF3D3D", "#FF8A3D", "#FFE27A"],
  mono: ["#2BD67B", "#2BD67B", "#B6FFD9"],
} as const satisfies Record<string, Palette>;

export type PaletteId = keyof typeof PALETTES;

const ramps = new Map<string, string[]>();

/** The colour at `u` (0..1) of a palette, from a 256-step table made once per palette. */
export function ramp(palette: PaletteId, u: number): string {
  let table = ramps.get(palette);
  if (!table) {
    const stops = PALETTES[palette].map((hex) =>
      [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)),
    );
    table = [];
    for (let i = 0; i < 256; i++) {
      const t = (i / 255) * 2;
      const k = Math.min(1, Math.floor(t));
      const from = stops[k] ?? [0, 0, 0];
      const to = stops[k + 1] ?? from;
      const mixed = [0, 1, 2].map((c) =>
        Math.round((from[c] ?? 0) + ((to[c] ?? 0) - (from[c] ?? 0)) * (t - k)),
      );
      table.push(`rgb(${mixed.join(",")})`);
    }
    ramps.set(palette, table);
  }
  return table[clamp(Math.round(u * 255), 0, 255)] ?? "#fff";
}
