import assert from "node:assert/strict";
import test from "node:test";
import {
  computePeaksFromSamples,
  encodeWav,
  separateStereoChannels,
} from "../app/src/player/localDsp";

test("computePeaksFromSamples scales amplitudes to 0..255 at requested rate", () => {
  const samples = new Float32Array([0, 0.5, -0.25, 1.0, 0.1, -0.1]);
  const peaks = computePeaksFromSamples(samples, 200, 100);
  // step = 2 -> pairs (0, 0.5), (-0.25, 1.0), (0.1, -0.1)
  assert.deepEqual(peaks, [128, 255, 26]);
});

test("separateStereoChannels isolates center vocal energy from stereo sides", () => {
  const sampleRate = 16000;
  const length = sampleRate; // 1 second
  const left = new Float32Array(length);
  const right = new Float32Array(length);

  // Center-panned 1 kHz vocal tone + opposite-phase 300 Hz stereo instrument pad
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const vocal = 0.5 * Math.sin(2 * Math.PI * 1000 * t);
    const sidePad = 0.4 * Math.sin(2 * Math.PI * 300 * t);
    left[i] = vocal + sidePad;
    right[i] = vocal - sidePad;
  }

  const { vocals, music } = separateStereoChannels(left, right, sampleRate);
  assert.equal(vocals[0].length, length);
  assert.equal(music[0].length, length);

  // Compute RMS energy in second half (after filter settles)
  const rms = (arr: Float32Array) => {
    let sum = 0;
    const start = Math.floor(length * 0.5);
    for (let i = start; i < length; i++) {
      const v = arr[i] ?? 0;
      sum += v * v;
    }
    return Math.sqrt(sum / (length - start));
  };

  assert.ok(rms(vocals[0]) > 0.05, "vocals stem should carry audible energy");
  assert.ok(rms(music[0]) > 0.15, "music stem should preserve stereo accompaniment");
  // Side difference should remain intact in music while vocals are mono/center
  const sideDiff = (a: Float32Array, b: Float32Array) => {
    let sum = 0;
    const start = Math.floor(length * 0.5);
    for (let i = start; i < length; i++) {
      const d = (a[i] ?? 0) - (b[i] ?? 0);
      sum += d * d;
    }
    return Math.sqrt(sum / (length - start));
  };
  assert.equal(sideDiff(vocals[0], vocals[1]), 0);
  assert.ok(sideDiff(music[0], music[1]) > 0.3, "music stem should retain stereo width");
});

test("separateStereoChannels rejects center 80 Hz sub-bass kick from vocals", () => {
  const sampleRate = 16000;
  const length = sampleRate;
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const bass = 0.6 * Math.sin(2 * Math.PI * 80 * (i / sampleRate));
    left[i] = bass;
    right[i] = bass;
  }
  const { vocals, music } = separateStereoChannels(left, right, sampleRate);
  const rms = (arr: Float32Array) => {
    let sum = 0;
    const start = Math.floor(length * 0.25);
    const end = Math.floor(length * 0.75);
    for (let i = start; i < end; i++) {
      const v = arr[i] ?? 0;
      sum += v * v;
    }
    return Math.sqrt(sum / (end - start));
  };
  assert.ok(rms(vocals[0]) < 0.02, `expected sub-bass rejected from vocals, got ${rms(vocals[0])}`);
  assert.ok(rms(music[0]) > 0.35, `expected sub-bass preserved in music, got ${rms(music[0])}`);
});

test("separateStereoChannels strongly isolates center 1 kHz vocal from side pad", () => {
  const sampleRate = 16000;
  const length = sampleRate;
  const vocalOnly = new Float32Array(length);
  const padOnly = new Float32Array(length);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const v = 0.5 * Math.sin(2 * Math.PI * 1000 * t);
    const p = 0.5 * Math.sin(2 * Math.PI * 300 * t);
    vocalOnly[i] = v;
    padOnly[i] = p;
    left[i] = v + p;
    right[i] = v - p;
  }
  const { vocals, music } = separateStereoChannels(left, right, sampleRate);
  // Correlate vocals stem with pure vocal vs pure pad over steady middle section
  const corr = (a: Float32Array, b: Float32Array) => {
    let ab = 0;
    let aa = 0;
    let bb = 0;
    const start = Math.floor(length * 0.25);
    const end = Math.floor(length * 0.75);
    for (let i = start; i < end; i++) {
      const av = a[i] ?? 0;
      const bv = b[i] ?? 0;
      ab += av * bv;
      aa += av * av;
      bb += bv * bv;
    }
    return ab / Math.sqrt(aa * bb + 1e-12);
  };
  assert.ok(corr(vocals[0], vocalOnly) > 0.9, "vocals stem should strongly match center vocal");
  assert.ok(Math.abs(corr(vocals[0], padOnly)) < 0.05, "vocals stem should reject side pad");
  assert.ok(Math.abs(corr(music[0], vocalOnly)) < 0.2, "music stem should attenuate center vocal");
});

test("separateStereoChannels handles mono audio gracefully", () => {
  const sampleRate = 16000;
  const mono = new Float32Array(4000);
  for (let i = 0; i < mono.length; i++) {
    mono[i] = 0.5 * Math.sin(2 * Math.PI * 1000 * (i / sampleRate));
  }
  const { vocals, music } = separateStereoChannels(mono, null, sampleRate);
  assert.equal(vocals[0].length, mono.length);
  assert.equal(music[0].length, mono.length);
  assert.ok(vocals[0].some((v) => Math.abs(v) > 0.1));
});

test("encodeWav produces valid RIFF/WAVE 16-bit PCM header and payload length", () => {
  const ch0 = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const ch1 = new Float32Array([0, -0.5, 0.5, -1, 1]);
  const buf = encodeWav([ch0, ch1], 44100);
  const view = new DataView(buf);
  const ascii = (offset: number, len: number) =>
    String.fromCharCode(...new Uint8Array(buf, offset, len));

  assert.equal(ascii(0, 4), "RIFF");
  assert.equal(ascii(8, 4), "WAVE");
  assert.equal(ascii(12, 4), "fmt ");
  assert.equal(ascii(36, 4), "data");
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 44100);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(buf.byteLength, 44 + 5 * 2 * 2);
});
