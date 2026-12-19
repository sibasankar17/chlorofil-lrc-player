/**
 * On-browser vocal separation (mid/side + vocal-band DSP) and multi-lane waveform peak caching
 * for local audio files stored in IndexedDB. Runs entirely client-side with zero backend calls.
 */
import { getStoredBlobForSong } from "./localAudio";

export type LocalStemTrack = "vocals" | "music";
export type LocalPeakTrack = "mix" | "vocals" | "music" | "left" | "right";

export interface LocalPeaksResult {
  readonly rate: number;
  readonly peaks: number[];
}

export interface LocalSeparationProgress {
  readonly stage: "decoding" | "separating" | "encoding" | "saving" | "done";
  readonly message: string;
}

/** Computes 0..255 peak envelope from a single PCM channel at `rate` samples per second. */
export function computePeaksFromSamples(
  samples: ArrayLike<number>,
  sampleRate: number,
  rate = 100,
): number[] {
  const safeRate = Math.max(1, sampleRate);
  const step = Math.max(1, Math.floor(safeRate / Math.max(1, rate)));
  const length = samples.length;
  const count = Math.ceil(length / step);
  const peaks = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    let peak = 0;
    const start = i * step;
    const end = Math.min(length, start + step);
    for (let j = start; j < end; j++) {
      const value = Math.abs(samples[j] ?? 0);
      if (value > peak) peak = value;
    }
    peaks[i] = Math.min(255, Math.round(peak * 255));
  }
  return peaks;
}

/** Precomputed twiddle tables and radix-2 FFT / IFFT for power-of-two sizes. */
interface FftPlan {
  readonly size: number;
  readonly bitRev: Uint32Array;
  readonly cos: Float32Array;
  readonly sin: Float32Array;
  readonly window: Float32Array;
}

const fftPlans = new Map<number, FftPlan>();

function getFftPlan(size: number): FftPlan {
  const existing = fftPlans.get(size);
  if (existing) return existing;
  const bits = Math.round(Math.log2(size));
  const bitRev = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }
  const half = size >> 1;
  const cos = new Float32Array(half);
  const sin = new Float32Array(half);
  for (let k = 0; k < half; k++) {
    const angle = (-2 * Math.PI * k) / size;
    cos[k] = Math.cos(angle);
    sin[k] = Math.sin(angle);
  }
  // Sqrt-Hann window gives exact constant overlap-add unity gain with 75% overlap (scale 0.5).
  const window = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    window[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  }
  const plan: FftPlan = { size, bitRev, cos, sin, window };
  fftPlans.set(size, plan);
  return plan;
}

function runFft(re: Float32Array, im: Float32Array, plan: FftPlan, inverse: boolean): void {
  const n = plan.size;
  const { bitRev, cos, sin } = plan;
  for (let i = 0; i < n; i++) {
    const j = bitRev[i] ?? i;
    if (j > i) {
      const tr = re[i] ?? 0;
      const ti = im[i] ?? 0;
      re[i] = re[j] ?? 0;
      im[i] = im[j] ?? 0;
      re[j] = tr;
      im[j] = ti;
    }
  }
  const sign = inverse ? -1 : 1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = n / len;
    for (let start = 0; start < n; start += len) {
      for (let k = 0; k < half; k++) {
        const tw = k * step;
        const wr = cos[tw] ?? 1;
        const wi = (sin[tw] ?? 0) * sign;
        const e = start + k;
        const o = e + half;
        const or = re[o] ?? 0;
        const oi = im[o] ?? 0;
        const tr = or * wr - oi * wi;
        const ti = or * wi + oi * wr;
        re[o] = (re[e] ?? 0) - tr;
        im[o] = (im[e] ?? 0) - ti;
        re[e] = (re[e] ?? 0) + tr;
        im[e] = (im[e] ?? 0) + ti;
      }
    }
  }
  if (inverse) {
    const inv = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] = (re[i] ?? 0) * inv;
      im[i] = (im[i] ?? 0) * inv;
    }
  }
}

/** Steep vocal-band frequency weighting curve (kills sub-bass/kick and extreme hi-hat shimmer). */
function vocalBandWeight(hz: number): number {
  if (hz < 105 || hz > 8200) return 0;
  if (hz < 220) {
    const u = (hz - 105) / 115;
    return 0.5 - 0.5 * Math.cos(u * Math.PI);
  }
  if (hz <= 4200) return 1;
  const u = (hz - 4200) / 4000;
  return Math.pow(0.5 + 0.5 * Math.cos(u * Math.PI), 1.35);
}

/** Applies a simple soft limiter so separated stems never clip when encoded to 16-bit PCM. */
function softClip(value: number): number {
  if (value > 1 || value < -1) return Math.tanh(value);
  return value;
}

/**
 * STFT spectral Wiener-mask vocal/instrumental separator.
 * - For stereo input: separates independently at every frequency bin via smoothed Mid/Side
 *   panning centrality combined with a steep vocal-band mask (220 Hz – 4.2 kHz core, smooth
 *   formant skirts), preserving bass, snare punch, cymbals, and full stereo width in the music stem.
 * - For mono input: isolates harmonic vocal peaks standing above a smoothed local spectral floor
 *   within the vocal band, sending broadband percussion and bass to the music stem.
 */
export function separateStereoChannels(
  left: Float32Array,
  right: Float32Array | null,
  sampleRate: number,
): {
  readonly vocals: [Float32Array, Float32Array];
  readonly music: [Float32Array, Float32Array];
} {
  const length = left.length;
  const vocalL = new Float32Array(length);
  const vocalR = new Float32Array(length);
  const musicL = new Float32Array(length);
  const musicR = new Float32Array(length);
  if (length === 0) return { vocals: [vocalL, vocalR], music: [musicL, musicR] };

  const fftSize = length < 2048 ? 512 : 1024;
  const hop = fftSize >> 2; // 75% overlap for smooth artifact-free overlap-add
  const half = fftSize >> 1;
  const plan = getFftPlan(fftSize);
  const { window } = plan;
  const normSum = new Float32Array(length);

  // Precompute per-bin vocal frequency weight table.
  const binWeight = new Float32Array(half + 1);
  for (let k = 0; k <= half; k++) {
    binWeight[k] = vocalBandWeight((k * sampleRate) / fftSize);
  }

  const lRe = new Float32Array(fftSize);
  const lIm = new Float32Array(fftSize);
  const rRe = new Float32Array(fftSize);
  const rIm = new Float32Array(fftSize);
  const vRe = new Float32Array(fftSize);
  const vIm = new Float32Array(fftSize);
  const mlRe = new Float32Array(fftSize);
  const mlIm = new Float32Array(fftSize);
  const mrRe = new Float32Array(fftSize);
  const mrIm = new Float32Array(fftSize);
  const mag = new Float32Array(half + 1);
  const rawMask = new Float32Array(half + 1);
  const prevMask = new Float32Array(half + 1);
  const rCh = right?.length === length ? right : null;

  for (let pos = 0; pos < length; pos += hop) {
    lRe.fill(0);
    lIm.fill(0);
    rRe.fill(0);
    rIm.fill(0);

    const frameEnd = Math.min(fftSize, length - pos);
    for (let i = 0; i < frameEnd; i++) {
      const w = window[i] ?? 0;
      lRe[i] = (left[pos + i] ?? 0) * w;
      if (rCh) rRe[i] = (rCh[pos + i] ?? 0) * w;
    }

    runFft(lRe, lIm, plan, false);
    if (rCh) {
      runFft(rRe, rIm, plan, false);
      // Compute raw per-bin panning centrality ratio.
      for (let k = 0; k <= half; k++) {
        const lr = lRe[k] ?? 0;
        const li = lIm[k] ?? 0;
        const rr = rRe[k] ?? 0;
        const ri = rIm[k] ?? 0;
        const mr = 0.5 * (lr + rr);
        const mi = 0.5 * (li + ri);
        const sr = 0.5 * (lr - rr);
        const si = 0.5 * (li - ri);
        const midPow = mr * mr + mi * mi;
        const sidePow = sr * sr + si * si;
        const centrality = midPow / (midPow + sidePow * 1.45 + 1e-10);
        const soft = Math.max(0, Math.min(1, (centrality - 0.36) / 0.46));
        rawMask[k] = Math.pow(soft, 1.45) * (binWeight[k] ?? 0);
      }
      // Smooth across 3 adjacent bins and time to eliminate musical noise bubbling.
      for (let k = 0; k <= half; k++) {
        const leftM = rawMask[Math.max(0, k - 1)] ?? 0;
        const curM = rawMask[k] ?? 0;
        const rightM = rawMask[Math.min(half, k + 1)] ?? 0;
        const freqSmooth = 0.22 * leftM + 0.56 * curM + 0.22 * rightM;
        const mask = (prevMask[k] ?? 0) * 0.4 + freqSmooth * 0.6;
        prevMask[k] = mask;
        const att = Math.min(0.98, mask * 1.03);

        const lr = lRe[k] ?? 0;
        const li = lIm[k] ?? 0;
        const rr = rRe[k] ?? 0;
        const ri = rIm[k] ?? 0;
        const mr = 0.5 * (lr + rr);
        const mi = 0.5 * (li + ri);

        vRe[k] = mr * mask;
        vIm[k] = mi * mask;
        mlRe[k] = lr - mr * att;
        mlIm[k] = li - mi * att;
        mrRe[k] = rr - mr * att;
        mrIm[k] = ri - mi * att;

        if (k > 0 && k < half) {
          const mirror = fftSize - k;
          vRe[mirror] = vRe[k] ?? 0;
          vIm[mirror] = -(vIm[k] ?? 0);
          mlRe[mirror] = mlRe[k] ?? 0;
          mlIm[mirror] = -(mlIm[k] ?? 0);
          mrRe[mirror] = mrRe[k] ?? 0;
          mrIm[mirror] = -(mrIm[k] ?? 0);
        }
      }

      runFft(vRe, vIm, plan, true);
      runFft(mlRe, mlIm, plan, true);
      runFft(mrRe, mrIm, plan, true);

      for (let i = 0; i < frameEnd; i++) {
        const w = window[i] ?? 0;
        const idx = pos + i;
        normSum[idx] = (normSum[idx] ?? 0) + w * w;
        const vs = (vRe[i] ?? 0) * w;
        vocalL[idx] = (vocalL[idx] ?? 0) + vs;
        vocalR[idx] = (vocalR[idx] ?? 0) + vs;
        musicL[idx] = (musicL[idx] ?? 0) + (mlRe[i] ?? 0) * w;
        musicR[idx] = (musicR[idx] ?? 0) + (mrRe[i] ?? 0) * w;
      }
    } else {
      // Mono fallback: extract harmonic peaks above a wide local spectral floor inside the vocal band.
      for (let k = 0; k <= half; k++) {
        mag[k] = Math.hypot(lRe[k] ?? 0, lIm[k] ?? 0);
      }
      const winHalf = 8;
      for (let k = 0; k <= half; k++) {
        let floorSum = 0;
        let count = 0;
        const lo = Math.max(0, k - winHalf);
        const hi = Math.min(half, k + winHalf);
        for (let j = lo; j <= hi; j++) {
          floorSum += mag[j] ?? 0;
          count++;
        }
        const localMean = floorSum / Math.max(1, count);
        const prominence = (mag[k] ?? 0) / (localMean + 1e-6);
        const hMask = Math.max(0, Math.min(1, (prominence - 0.85) / 1.1));
        rawMask[k] = (0.35 + 0.65 * hMask) * (binWeight[k] ?? 0);
      }
      for (let k = 0; k <= half; k++) {
        const mask = (prevMask[k] ?? 0) * 0.4 + (rawMask[k] ?? 0) * 0.6;
        prevMask[k] = mask;
        const lr = lRe[k] ?? 0;
        const li = lIm[k] ?? 0;
        vRe[k] = lr * mask;
        vIm[k] = li * mask;
        mlRe[k] = lr * (1 - mask * 0.88);
        mlIm[k] = li * (1 - mask * 0.88);
        if (k > 0 && k < half) {
          const mirror = fftSize - k;
          vRe[mirror] = vRe[k] ?? 0;
          vIm[mirror] = -(vIm[k] ?? 0);
          mlRe[mirror] = mlRe[k] ?? 0;
          mlIm[mirror] = -(mlIm[k] ?? 0);
        }
      }
      runFft(vRe, vIm, plan, true);
      runFft(mlRe, mlIm, plan, true);
      for (let i = 0; i < frameEnd; i++) {
        const w = window[i] ?? 0;
        const idx = pos + i;
        normSum[idx] = (normSum[idx] ?? 0) + w * w;
        const vs = (vRe[i] ?? 0) * w;
        const ms = (mlRe[i] ?? 0) * w;
        vocalL[idx] = (vocalL[idx] ?? 0) + vs;
        vocalR[idx] = (vocalR[idx] ?? 0) + vs;
        musicL[idx] = (musicL[idx] ?? 0) + ms;
        musicR[idx] = (musicR[idx] ?? 0) + ms;
      }
    }
  }

  // Normalize overlap-add energy and soft-limit safely.
  for (let i = 0; i < length; i++) {
    const norm = Math.max(1e-4, normSum[i] ?? 1);
    const inv = 1 / norm;
    vocalL[i] = softClip((vocalL[i] ?? 0) * inv);
    vocalR[i] = softClip((vocalR[i] ?? 0) * inv);
    musicL[i] = softClip((musicL[i] ?? 0) * inv);
    musicR[i] = softClip((musicR[i] ?? 0) * inv);
  }

  return { vocals: [vocalL, vocalR], music: [musicL, musicR] };
}

/** Encodes one or two float PCM channels (-1..1) as a standard 16-bit PCM RIFF/WAVE buffer. */
export function encodeWav(channels: readonly Float32Array[], sampleRate: number): ArrayBuffer {
  const numChannels = Math.max(1, Math.min(2, channels.length));
  const length = channels[0]?.length ?? 0;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = Math.round(sampleRate) * blockAlign;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, Math.round(sampleRate), true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  const ch0 = channels[0];
  const ch1 = channels[1] ?? ch0;
  for (let i = 0; i < length; i++) {
    const s0 = Math.max(-1, Math.min(1, ch0?.[i] ?? 0));
    view.setInt16(offset, s0 < 0 ? Math.round(s0 * 0x8000) : Math.round(s0 * 0x7fff), true);
    offset += 2;
    if (numChannels === 2) {
      const s1 = Math.max(-1, Math.min(1, ch1?.[i] ?? 0));
      view.setInt16(offset, s1 < 0 ? Math.round(s1 * 0x8000) : Math.round(s1 * 0x7fff), true);
      offset += 2;
    }
  }
  return buffer;
}

const DB_NAME = "lrc-cards:local-stems";
const DB_VERSION = 1;
const STEMS_STORE = "stems";
const PEAKS_STORE = "peaks";

interface StoredStemRecord {
  readonly bytes: ArrayBuffer;
  readonly type: string;
  readonly storedAt: number;
}

const stemUrls = new Map<string, string>();
const inFlightStems = new Map<string, Promise<string | null>>();
const stemListeners = new Set<(songId: string | null) => void>();

const stemKey = (songId: string, track: LocalStemTrack) => `${songId}\n${track}`;
const peakKey = (songId: string, track: LocalPeakTrack) => `${songId}\n${track}`;

function notifyStems(songId: string | null): void {
  for (const listener of stemListeners) listener(songId);
}

/** Subscribes to changes in browser-cached separated stems. */
export function subscribeLocalStems(listener: (songId: string | null) => void): () => void {
  stemListeners.add(listener);
  return () => {
    stemListeners.delete(listener);
  };
}

function openStemDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("Browser IndexedDB storage is unavailable"));
  }
  return new Promise((resolve, reject) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STEMS_STORE)) {
          db.createObjectStore(STEMS_STORE);
        }
        if (!db.objectStoreNames.contains(PEAKS_STORE)) {
          db.createObjectStore(PEAKS_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("Could not open browser stem storage"));
    } catch (cause) {
      reject(cause instanceof Error ? cause : new Error("Could not open browser stem storage"));
    }
  });
}

async function putEntries(
  stems: readonly [string, StoredStemRecord][],
  peaks: readonly [string, LocalPeaksResult][],
): Promise<void> {
  const db = await openStemDb();
  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction([STEMS_STORE, PEAKS_STORE], "readwrite");
      const stemStore = tx.objectStore(STEMS_STORE);
      const peaksStore = tx.objectStore(PEAKS_STORE);
      for (const [k, v] of stems) stemStore.put(v, k);
      for (const [k, v] of peaks) peaksStore.put(v, k);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        const err = tx.error ?? new Error("Could not save separated stems");
        db.close();
        reject(err);
      };
      tx.onabort = () => {
        const err = tx.error ?? new Error("Saving separated stems was aborted");
        db.close();
        reject(err);
      };
    } catch (cause) {
      db.close();
      reject(cause instanceof Error ? cause : new Error("Could not save separated stems"));
    }
  });
}

function revokeStemUrl(key: string): void {
  const existing = stemUrls.get(key);
  if (existing) {
    URL.revokeObjectURL(existing);
    stemUrls.delete(key);
  }
}

/** Synchronously returns a cached Object URL for a separated local stem if loaded. */
export function peekLocalStemUrl(songId: string, track: LocalStemTrack): string | null {
  return stemUrls.get(stemKey(songId, track)) ?? null;
}

/** Resolves a separated local stem Blob from IndexedDB into a playback Object URL. */
export function resolveLocalStemUrl(songId: string, track: LocalStemTrack): Promise<string | null> {
  const key = stemKey(songId, track);
  const cached = stemUrls.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = inFlightStems.get(key);
  if (pending) return pending;

  const load = (async () => {
    let db: IDBDatabase;
    try {
      db = await openStemDb();
    } catch {
      return null;
    }
    const rec = await new Promise<StoredStemRecord | null>((resolve) => {
      try {
        const tx = db.transaction(STEMS_STORE, "readonly");
        const req = tx.objectStore(STEMS_STORE).get(key);
        req.onsuccess = () => {
          db.close();
          resolve((req.result as StoredStemRecord | undefined) ?? null);
        };
        req.onerror = () => {
          db.close();
          resolve(null);
        };
      } catch {
        db.close();
        resolve(null);
      }
    });
    if (!rec || !(rec.bytes instanceof ArrayBuffer) || rec.bytes.byteLength === 0) return null;
    const blob = new Blob([rec.bytes], { type: rec.type || "audio/wav" });
    const url = URL.createObjectURL(blob);
    const existing = stemUrls.get(key);
    if (existing) {
      URL.revokeObjectURL(url);
      return existing;
    }
    stemUrls.set(key, url);
    return url;
  })().finally(() => {
    inFlightStems.delete(key);
  });

  inFlightStems.set(key, load);
  return load;
}

/** Checks whether both vocals and music stems exist in browser storage for `songId`. */
export async function hasLocalStems(songId: string): Promise<boolean> {
  let db: IDBDatabase;
  try {
    db = await openStemDb();
  } catch {
    return false;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STEMS_STORE, "readonly");
      const store = tx.objectStore(STEMS_STORE);
      let found = 0;
      let done = 0;
      const check = (key: string) => {
        const req = store.getKey(key);
        req.onsuccess = () => {
          if (req.result !== undefined) found += 1;
          done += 1;
          if (done === 2) {
            db.close();
            resolve(found === 2);
          }
        };
        req.onerror = () => {
          done += 1;
          if (done === 2) {
            db.close();
            resolve(found === 2);
          }
        };
      };
      check(stemKey(songId, "vocals"));
      check(stemKey(songId, "music"));
    } catch {
      db.close();
      resolve(false);
    }
  });
}

/** Reads precomputed browser peaks for any track lane (`mix`, `vocals`, `music`, `left`, `right`). */
export async function getLocalPeaks(
  songId: string,
  track: LocalPeakTrack,
): Promise<LocalPeaksResult | null> {
  let db: IDBDatabase;
  try {
    db = await openStemDb();
  } catch {
    return null;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PEAKS_STORE, "readonly");
      const req = tx.objectStore(PEAKS_STORE).get(peakKey(songId, track));
      req.onsuccess = () => {
        db.close();
        const result = req.result as LocalPeaksResult | undefined;
        if (result && Array.isArray(result.peaks) && result.peaks.length > 0) {
          resolve(result);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

/** Computes separated vocal/music stems and all 5 waveform peak lanes in the browser. */
export async function separateLocalSong(
  songId: string,
  onProgress?: (progress: LocalSeparationProgress) => void,
): Promise<{ readonly bytes: number; readonly duration: number }> {
  if (typeof AudioContext === "undefined") {
    throw new Error("Web Audio API is unavailable in this browser");
  }
  const blob = await getStoredBlobForSong(songId);
  if (!blob) {
    throw new Error("Audio file not found in browser storage");
  }

  onProgress?.({ stage: "decoding", message: "Decoding audio in browser…" });
  const ctx = new AudioContext();
  let buffer: AudioBuffer;
  try {
    const raw = await blob.arrayBuffer();
    buffer = await ctx.decodeAudioData(raw);
  } finally {
    await ctx.close().catch(() => undefined);
  }

  onProgress?.({ stage: "separating", message: "Isolating vocals and music…" });
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const sampleRate = buffer.sampleRate;
  const separated = separateStereoChannels(left, right, sampleRate);

  onProgress?.({ stage: "encoding", message: "Encoding stems & computing waveforms…" });
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

  const vocalsWav = encodeWav(separated.vocals, sampleRate);
  const musicWav = encodeWav(separated.music, sampleRate);

  const rate = 100;
  const mixSource = new Float32Array(left.length);
  if (right) {
    for (let i = 0; i < left.length; i++) {
      mixSource[i] = ((left[i] ?? 0) + (right[i] ?? 0)) * 0.5;
    }
  } else {
    mixSource.set(left);
  }
  const mixPeaks = computePeaksFromSamples(mixSource, sampleRate, rate);
  const leftPeaks = computePeaksFromSamples(left, sampleRate, rate);
  const rightPeaks = right ? computePeaksFromSamples(right, sampleRate, rate) : leftPeaks;
  const vocalPeaks = computePeaksFromSamples(separated.vocals[0], sampleRate, rate);
  const musicPeaks = computePeaksFromSamples(separated.music[0], sampleRate, rate);

  onProgress?.({ stage: "saving", message: "Saving stems to browser storage…" });
  const now = Date.now();
  await putEntries(
    [
      [stemKey(songId, "vocals"), { bytes: vocalsWav, type: "audio/wav", storedAt: now }],
      [stemKey(songId, "music"), { bytes: musicWav, type: "audio/wav", storedAt: now }],
    ],
    [
      [peakKey(songId, "mix"), { rate, peaks: mixPeaks }],
      [peakKey(songId, "left"), { rate, peaks: leftPeaks }],
      [peakKey(songId, "right"), { rate, peaks: rightPeaks }],
      [peakKey(songId, "vocals"), { rate, peaks: vocalPeaks }],
      [peakKey(songId, "music"), { rate, peaks: musicPeaks }],
    ],
  );

  // Refresh cached Object URLs immediately.
  const vKey = stemKey(songId, "vocals");
  const mKey = stemKey(songId, "music");
  revokeStemUrl(vKey);
  revokeStemUrl(mKey);
  stemUrls.set(vKey, URL.createObjectURL(new Blob([vocalsWav], { type: "audio/wav" })));
  stemUrls.set(mKey, URL.createObjectURL(new Blob([musicWav], { type: "audio/wav" })));

  onProgress?.({ stage: "done", message: "Vocals separated in browser" });
  notifyStems(songId);
  return { bytes: vocalsWav.byteLength + musicWav.byteLength, duration: buffer.duration };
}

/** Deletes stored stems and peaks for a single local song. */
export async function deleteLocalStems(songId: string): Promise<void> {
  revokeStemUrl(stemKey(songId, "vocals"));
  revokeStemUrl(stemKey(songId, "music"));
  try {
    const db = await openStemDb();
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STEMS_STORE, PEAKS_STORE], "readwrite");
        const stems = tx.objectStore(STEMS_STORE);
        const peaks = tx.objectStore(PEAKS_STORE);
        stems.delete(stemKey(songId, "vocals"));
        stems.delete(stemKey(songId, "music"));
        for (const track of ["mix", "vocals", "music", "left", "right"] as const) {
          peaks.delete(peakKey(songId, track));
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    });
  } catch {
    // ignore storage failures
  }
  notifyStems(songId);
}

/** Clears all separated local stems and peaks from browser storage. */
export async function clearLocalStems(): Promise<void> {
  for (const key of Array.from(stemUrls.keys())) revokeStemUrl(key);
  try {
    const db = await openStemDb();
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STEMS_STORE, PEAKS_STORE], "readwrite");
        tx.objectStore(STEMS_STORE).clear();
        tx.objectStore(PEAKS_STORE).clear();
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    });
  } catch {
    // ignore storage failures
  }
  notifyStems(null);
}
