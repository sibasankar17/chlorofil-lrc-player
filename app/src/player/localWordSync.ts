/**
 * On-browser word timing aligner: distributes words across each line window using syllable weight,
 * adaptive vocal energy region detection, and onset snapping from browser-computed waveform peaks.
 * Pure functions are exported for unit testing.
 */
import type { WordTiming } from "../music/data";
import { computeLocalPeaks } from "./localAudio";
import { getLocalPeaks } from "./localDsp";

export interface SyncInputLine {
  readonly id: string;
  readonly start: number | null;
  readonly text: string;
  readonly music: boolean;
}

export interface AlignedLineResult {
  readonly id: string;
  readonly words: WordTiming[];
}

export interface EnergyRegion {
  readonly start: number;
  readonly end: number;
}

const INDIC_LONG_MATRAS = new Set(["ा", "ी", "ू", "े", "ै", "ो", "ौ", "आ", "ई", "ऊ", "ए", "ऐ", "ओ", "औ"]);
const INDIC_MODIFIERS = /[\u0900-\u0903\u093A-\u094F\u0951-\u0957\u0962-\u0963]/u;

/**
 * Relative duration weight for a lyric word across Latin and Indic (Devanagari, etc.) scripts.
 * Counts orthographic syllables/akṣaras and gives extra weight to long vowels and punctuation pauses.
 */
export function syllableWeight(word: string): number {
  const hasPause = /[,;:—–\-…]$/.test(word.trim());
  const pauseBonus = hasPause ? 0.35 : 0;
  const cleaned = word.replace(/[^\p{L}\p{M}\p{N}]+/gu, "").toLowerCase();
  if (!cleaned) return 0.5;

  // Indic script handling (Devanagari block etc.): count true akṣaras rather than raw codepoints.
  if (/[\u0900-\u0DFF]/u.test(cleaned)) {
    let weight = 0;
    let prevHalant = false;
    for (const ch of cleaned) {
      if (ch === "\u094D") {
        prevHalant = true;
        continue;
      }
      if (INDIC_LONG_MATRAS.has(ch)) {
        weight += prevHalant ? 1.35 : 0.48;
        prevHalant = false;
        continue;
      }
      if (INDIC_MODIFIERS.test(ch)) {
        continue;
      }
      if (!prevHalant) {
        weight += 1;
      }
      prevHalant = false;
    }
    return Math.max(1, Math.min(7, weight + pauseBonus));
  }

  const vowelGroups = cleaned.match(/[aeiouyáéíóúàèìòùâêîôûäëïöü]+/gu);
  const latinCount = vowelGroups ? vowelGroups.length : 0;
  if (latinCount === 0) return Math.max(1, Math.min(5, cleaned.length * 0.52 + pauseBonus));
  // Discount silent trailing 'e' on multi-letter English words (e.g., "time", "night" vs "me").
  const silentE = cleaned.length > 3 && /[^aeiouy]e$/.test(cleaned) && latinCount > 1 ? -0.5 : 0;
  return Math.max(0.9, Math.min(7, latinCount + silentE + cleaned.length * 0.12 + pauseBonus));
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Returns normalized vocal energy (0..1) inside `[start, end]`. */
function meanEnergy(
  peaks: readonly number[],
  rate: number,
  start: number,
  end: number,
): number {
  if (peaks.length === 0 || rate <= 0) return 0;
  const from = Math.max(0, Math.floor(start * rate));
  const to = Math.min(peaks.length, Math.max(from + 1, Math.ceil(end * rate)));
  let sum = 0;
  for (let i = from; i < to; i++) sum += (peaks[i] ?? 0) / 255;
  return sum / Math.max(1, to - from);
}

/** Computes a lightly smoothed 0..1 envelope slice and positive onset-flux slice over `[fromIdx, toIdx)`. */
function buildEnvelopeFeatures(
  peaks: readonly number[],
  fromIdx: number,
  toIdx: number,
): { readonly env: Float32Array; readonly onset: Float32Array; readonly valley: Float32Array } {
  const len = Math.max(0, toIdx - fromIdx);
  const env = new Float32Array(len);
  const onset = new Float32Array(len);
  const valley = new Float32Array(len);
  if (len === 0) return { env, onset, valley };

  // 3-tap triangular smoothing removes frame-to-frame jaggedness without blurring syllable attacks.
  for (let i = 0; i < len; i++) {
    const a = (peaks[Math.max(0, fromIdx + i - 1)] ?? 0) / 255;
    const b = (peaks[fromIdx + i] ?? 0) / 255;
    const c = (peaks[Math.min(peaks.length - 1, fromIdx + i + 1)] ?? 0) / 255;
    env[i] = 0.25 * a + 0.5 * b + 0.25 * c;
  }

  let maxOnset = 1e-4;
  let maxEnv = 1e-4;
  for (let i = 0; i < len; i++) {
    const cur = env[i] ?? 0;
    if (cur > maxEnv) maxEnv = cur;
    const prev = i > 0 ? (env[i - 1] ?? cur) : cur;
    const rise = Math.max(0, cur - prev);
    onset[i] = rise;
    if (rise > maxOnset) maxOnset = rise;
  }

  for (let i = 0; i < len; i++) {
    onset[i] = (onset[i] ?? 0) / maxOnset;
    const cur = env[i] ?? 0;
    const l = i > 1 ? (env[i - 2] ?? cur) : cur;
    const r = i + 2 < len ? (env[i + 2] ?? cur) : cur;
    const dip = Math.max(0, Math.min(l, r) - cur);
    valley[i] = Math.min(1, dip / (maxEnv * 0.35 + 1e-4));
  }
  return { env, onset, valley };
}

/** Finds active energy spans inside `[from, to]` using a percentile-aware adaptive threshold. */
export function detectActiveRegions(
  peaks: readonly number[],
  rate: number,
  from: number,
  to: number,
): EnergyRegion[] {
  if (peaks.length === 0 || rate <= 0 || to <= from) {
    return [{ start: from, end: Math.max(from + 0.1, to) }];
  }
  const startIdx = Math.max(0, Math.floor(from * rate));
  const endIdx = Math.min(peaks.length, Math.ceil(to * rate));
  if (endIdx <= startIdx) return [{ start: from, end: Math.max(from + 0.1, to) }];

  const slice: number[] = [];
  for (let i = startIdx; i < endIdx; i++) slice.push((peaks[i] ?? 0) / 255);
  slice.sort((a, b) => a - b);

  const floor = slice[Math.floor(slice.length * 0.15)] ?? 0;
  const maxVal = slice[slice.length - 1] ?? 0;
  const median = slice[Math.floor(slice.length * 0.5)] ?? 0;
  if (maxVal < 0.04) {
    return [{ start: from, end: Math.max(from + 0.1, to) }];
  }
  // Adaptive noise-floor threshold works for both quiet acoustic verses and dense loud choruses.
  const threshold = Math.max(
    0.04,
    floor + Math.max(0.03, (maxVal - floor) * 0.24),
    Math.min(maxVal * 0.38, median * 0.55),
  );

  const regions: EnergyRegion[] = [];
  let inRegion = false;
  let regStart = from;
  for (let i = startIdx; i < endIdx; i++) {
    const active = (peaks[i] ?? 0) / 255 >= threshold;
    const t = i / rate;
    if (active && !inRegion) {
      inRegion = true;
      regStart = t;
    } else if (!active && inRegion) {
      inRegion = false;
      if (t - regStart >= 0.08) regions.push({ start: regStart, end: t });
    }
  }
  if (inRegion) {
    regions.push({ start: regStart, end: endIdx / rate });
  }
  if (regions.length === 0) {
    return [{ start: from, end: Math.max(from + 0.1, to) }];
  }

  // Merge tiny consonant gaps shorter than 160 ms while keeping real breath pauses separated.
  const merged: EnergyRegion[] = [];
  for (const reg of regions) {
    const prev = merged[merged.length - 1];
    if (prev && reg.start - prev.end < 0.16) {
      merged[merged.length - 1] = { start: prev.start, end: reg.end };
    } else {
      merged.push(reg);
    }
  }
  return merged;
}

/**
 * Globally optimal word boundary placement inside `[activeStart, activeEnd]` using Dynamic
 * Programming over the cumulative voiced-energy integral, plus bonuses for energy valleys and
 * positive attack onsets. Naturally stretches held notes and keeps quick words tight.
 */
function alignBoundariesDP(
  weights: readonly number[],
  env: Float32Array,
  onset: Float32Array,
  valley: Float32Array,
  rate: number,
  activeStart: number,
  activeEnd: number,
): number[] {
  const m = weights.length;
  const len = env.length;
  const totalWeight = weights.reduce((a, b) => a + b, 0) || m;
  if (m <= 1 || len < m * 2) {
    const out: number[] = [];
    let c = activeStart;
    const span = activeEnd - activeStart;
    for (let i = 0; i < m - 1; i++) {
      c += ((weights[i] ?? 1) / totalWeight) * span;
      out.push(c);
    }
    return out;
  }

  // Downsample frames to ~50 Hz for fast exact DP (< 0.5 ms per line).
  const stride = Math.max(1, Math.round(rate / 50));
  const steps = Math.max(m + 2, Math.floor(len / stride));
  const dt = (activeEnd - activeStart) / steps;

  // Build cumulative voiced energy integral (small floor prevents stalling inside silence).
  const cum = new Float64Array(steps + 1);
  const stepOnset = new Float32Array(steps + 1);
  const stepValley = new Float32Array(steps + 1);
  let eSum = 0;
  for (let s = 0; s < steps; s++) {
    const startIdx = Math.min(len - 1, Math.floor((s / steps) * len));
    const endIdx = Math.min(len, Math.max(startIdx + 1, Math.floor(((s + 1) / steps) * len)));
    let ev = 0;
    let ov = 0;
    let vv = 0;
    for (let i = startIdx; i < endIdx; i++) {
      ev += env[i] ?? 0;
      if ((onset[i] ?? 0) > ov) ov = onset[i] ?? 0;
      if ((valley[i] ?? 0) > vv) vv = valley[i] ?? 0;
    }
    ev /= Math.max(1, endIdx - startIdx);
    eSum += ev + 0.06;
    cum[s + 1] = eSum;
    stepOnset[s + 1] = ov;
    stepValley[s + 1] = vv;
  }
  const bBonus = new Float32Array(steps + 1);
  for (let s = 1; s <= steps; s++) {
    const v = stepValley[s] ?? 0;
    // In real vocals the attack rise often trails the dip by 1-2 frames (~20-60 ms).
    const oNear = Math.max(stepOnset[s] ?? 0, stepOnset[Math.min(steps, s + 1)] ?? 0);
    bBonus[s] = v * 0.8 + oNear * 0.65 + v * oNear * 0.35;
  }
  const totalMass = Math.max(1e-4, eSum);

  const INF = 1e12;
  const dp = Array.from({ length: m }, () => new Float64Array(steps + 1).fill(INF));
  const back = Array.from({ length: m }, () => new Int32Array(steps + 1).fill(-1));
  const minSteps = Math.max(1, Math.floor(0.08 / Math.max(0.005, dt)));

  // Word 0 ends at s
  const dp0 = dp[0];
  if (dp0) {
    const expect0 = (weights[0] ?? 1) / totalWeight * totalMass;
    for (let s = minSteps; s <= steps - (m - 1) * minSteps; s++) {
      const mass = cum[s] ?? 0;
      const err = Math.abs(mass - expect0) / (expect0 + 0.16 * totalMass);
      dp0[s] = err * err * 1.8 - (bBonus[s] ?? 0) * 0.95;
    }
  }

  // Subsequent words i = 1..m-2
  for (let i = 1; i < m - 1; i++) {
    const prevDp = dp[i - 1];
    const curDp = dp[i];
    const curBack = back[i];
    if (!prevDp || !curDp || !curBack) continue;
    const expectW = ((weights[i] ?? 1) / totalWeight) * totalMass;
    const minS = (i + 1) * minSteps;
    const maxS = steps - (m - 1 - i) * minSteps;
    for (let s = minS; s <= maxS; s++) {
      const massAtS = cum[s] ?? 0;
      const bonus = (bBonus[s] ?? 0) * 0.95;
      const searchStart = Math.max(i * minSteps, s - Math.ceil(steps * 0.75));
      let bestCost = INF;
      let bestPrev = -1;
      for (let p = searchStart; p <= s - minSteps; p++) {
        const pc = prevDp[p] ?? INF;
        if (pc >= INF) continue;
        const wordMass = massAtS - (cum[p] ?? 0);
        const relErr = (wordMass - expectW) / (expectW + 0.16 * totalMass);
        const cost = pc + relErr * relErr * 1.8 - bonus;
        if (cost < bestCost) {
          bestCost = cost;
          bestPrev = p;
        }
      }
      curDp[s] = bestCost;
      curBack[s] = bestPrev;
    }
  }

  // Pick optimal last internal boundary before the final word ends at `steps`.
  const lastDp = dp[m - 2];
  const expectLast = ((weights[m - 1] ?? 1) / totalWeight) * totalMass;
  let bestEnd = steps - minSteps;
  let bestFinal = INF;
  if (lastDp) {
    for (let s = (m - 1) * minSteps; s <= steps - minSteps; s++) {
      const c = lastDp[s] ?? INF;
      if (c >= INF) continue;
      const lastMass = totalMass - (cum[s] ?? 0);
      const err = (lastMass - expectLast) / (expectLast + 0.16 * totalMass);
      const total = c + err * err * 1.8;
      if (total < bestFinal) {
        bestFinal = total;
        bestEnd = s;
      }
    }
  }

  const boundarySteps = new Array<number>(m - 1);
  let cur = bestEnd;
  for (let i = m - 2; i >= 0; i--) {
    boundarySteps[i] = cur;
    cur = back[i]?.[cur] ?? cur - minSteps;
  }

  return boundarySteps.map((s) => activeStart + (s / steps) * (activeEnd - activeStart));
}

/**
 * Aligns words inside timed lines (also interpolating untimed lines between timed anchors).
 * Produces WordTiming entries with energy-calibrated `score` and `voice` values ready for `flagWords`.
 */
export function alignWordsInLines(
  lines: readonly SyncInputLine[],
  peaks: readonly number[],
  rate: number,
  duration: number,
): AlignedLineResult[] {
  const lyricLines = lines.filter((line) => !line.music);
  if (lyricLines.length === 0) return [];

  // Build effective start times for lines between the first and last timed anchor.
  const effectiveStarts: (number | null)[] = lyricLines.map((line) => line.start);
  let anchorStartIdx = -1;
  for (let i = 0; i < effectiveStarts.length; i++) {
    const t = effectiveStarts[i];
    if (typeof t === "number") {
      if (anchorStartIdx >= 0 && i > anchorStartIdx + 1) {
        const fromT = effectiveStarts[anchorStartIdx] ?? 0;
        const span = Math.max(0.5, t - fromT);
        const step = span / (i - anchorStartIdx);
        for (let j = anchorStartIdx + 1; j < i; j++) {
          effectiveStarts[j] = round2(fromT + step * (j - anchorStartIdx));
        }
      }
      anchorStartIdx = i;
    }
  }

  // Compute global reference vocal energy for confidence calibration.
  let globalSum = 0;
  for (const value of peaks) globalSum += value / 255;
  const globalMean = peaks.length > 0 ? Math.max(0.05, globalSum / peaks.length) : 0.2;

  const results: AlignedLineResult[] = [];
  for (let i = 0; i < lyricLines.length; i++) {
    const line = lyricLines[i];
    const start = effectiveStarts[i];
    if (!line || typeof start !== "number") continue;

    const tokens = line.text.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      results.push({ id: line.id, words: [] });
      continue;
    }

    // Find the next line's start time (including music stretches from the full list).
    const fullIdx = lines.findIndex((item) => item.id === line.id);
    let nextStart: number | null = null;
    for (let j = fullIdx + 1; j < lines.length; j++) {
      const candidate = lines[j]?.start;
      if (typeof candidate === "number" && candidate > start) {
        nextStart = candidate;
        break;
      }
    }
    if (nextStart === null) {
      for (let j = i + 1; j < effectiveStarts.length; j++) {
        const candidate = effectiveStarts[j];
        if (typeof candidate === "number" && candidate > start) {
          nextStart = candidate;
          break;
        }
      }
    }

    const fallbackSpan = Math.min(8, Math.max(1.2, tokens.length * 0.48));
    const maxEnd =
      nextStart !== null
        ? Math.min(nextStart, start + 14)
        : duration > start
          ? Math.min(duration, start + fallbackSpan)
          : start + fallbackSpan;
    const rawEnd = Math.max(start + tokens.length * 0.12, maxEnd);

    // Narrow to the active vocal span inside this line window when clearly voiced.
    const regions = detectActiveRegions(peaks, rate, start, rawEnd);
    const firstRegion = regions[0];
    const lastRegion = regions[regions.length - 1];
    const activeStart =
      firstRegion && firstRegion.start - start < 1.5 ? Math.max(start, firstRegion.start) : start;
    const activeEnd =
      lastRegion && lastRegion.end > activeStart + tokens.length * 0.08
        ? Math.min(rawEnd, lastRegion.end)
        : rawEnd;
    const usableEnd = Math.max(activeStart + tokens.length * 0.08, activeEnd);

    const weights = tokens.map(syllableWeight);
    const fromIdx = Math.max(0, Math.floor(activeStart * rate));
    const toIdx = Math.min(peaks.length, Math.max(fromIdx + 1, Math.ceil(usableEnd * rate)));
    const { env, onset, valley } = buildEnvelopeFeatures(peaks, fromIdx, toIdx);
    const boundaries = alignBoundariesDP(weights, env, onset, valley, rate, activeStart, usableEnd);

    const words: WordTiming[] = [];
    for (let wi = 0; wi < tokens.length; wi++) {
      const text = tokens[wi] ?? "";
      const wStartRaw = wi === 0 ? activeStart : (boundaries[wi - 1] ?? activeStart);
      const wEndRaw = wi === tokens.length - 1 ? usableEnd : (boundaries[wi] ?? usableEnd);
      const wordStart = round2(wStartRaw);
      const wordEnd = round2(Math.max(wordStart + 0.08, wEndRaw));

      const voice = round2(Math.max(0, Math.min(1, meanEnergy(peaks, rate, wordStart, wordEnd))));
      const relEnergy = Math.min(1, voice / (globalMean * 1.35));
      // Evaluate onset clarity at the start edge for honest confidence scoring.
      const onsetIdx = Math.min(onset.length - 1, Math.max(0, Math.round((wStartRaw - activeStart) * rate)));
      const attack = onset[onsetIdx] ?? 0;
      const score = round2(Math.max(0.22, Math.min(0.96, 0.3 + relEnergy * 0.48 + attack * 0.18)));

      words.push({ text, start: wordStart, end: wordEnd, score, voice });
    }

    results.push({ id: line.id, words });
  }

  return results;
}

/** Runs browser-side word timing alignment for a local song, preferring separated vocal peaks. */
export async function runLocalWordSync(
  songId: string,
  lines: readonly SyncInputLine[],
  duration: number,
): Promise<{
  readonly aligned: AlignedLineResult[];
  readonly usedVocals: boolean;
}> {
  const vocalPeaks = await getLocalPeaks(songId, "vocals");
  if (vocalPeaks && vocalPeaks.peaks.length > 0) {
    return {
      aligned: alignWordsInLines(lines, vocalPeaks.peaks, vocalPeaks.rate, duration),
      usedVocals: true,
    };
  }
  const mixPeaks =
    (await getLocalPeaks(songId, "mix")) ?? (await computeLocalPeaks(songId, 100).catch(() => null));
  const peaks = mixPeaks?.peaks ?? [];
  const rate = mixPeaks?.rate ?? 100;
  return {
    aligned: alignWordsInLines(lines, peaks, rate, duration),
    usedVocals: false,
  };
}
