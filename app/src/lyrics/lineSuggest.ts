/**
 * Suggested line starts from the vocal stem's pauses: output only. A line is words with short
 * gaps; between lines the voice rests longer; between sections it rests longest (music). So with
 * N sung lines, the line starts are the first voice onset and the onsets after the N − 1 longest
 * rests. Nothing here is saved: the review shows the suggestions, and a line's time changes only
 * when the user takes one (or stamps / drags it).
 */

/** The vocal stem's level, one 0..255 peak per 1/rate s (the service's peaks). */
export interface VoiceLevels {
  readonly rate: number;
  readonly peaks: readonly number[];
}

/** A stretch where the voice sounds, in seconds. */
export interface Phrase {
  readonly start: number;
  readonly end: number;
  /** Seconds of rest before it (from the song's start for the first). */
  readonly rest: number;
  /** Its loudest moment against the song's typical voice level (1 = typical). */
  readonly level: number;
  /** Syllable onsets per second (the voice dips and rises again): words ≈ 1–6, a held vowel ≈ 0. */
  readonly syllables: number;
  /** "alap": a held, wordless vocal run (several long phrases, no syllables): no lyric line. */
  readonly kind?: "alap";
}

/** Syllable onsets in an envelope: falls below 70 % of the peak so far, then rises again. */
function syllableCount(env: ArrayLike<number>, from: number, to: number): number {
  let count = 0;
  let top = 0;
  let low = Infinity;
  let falling = false;
  for (let i = from; i < to; i++) {
    const v = env[i] ?? 0;
    if (!falling) {
      top = Math.max(top, v);
      if (v < 0.7 * top) {
        falling = true;
        low = v;
      }
    } else {
      low = Math.min(low, v);
      if (v > low / 0.7 && v > 0.5 * top) {
        count += 1;
        falling = false;
        top = v;
      }
    }
  }
  return count;
}

export interface VoiceOptions {
  /** A frame is voiced above this share of the loudest voice within `window` s around it. */
  readonly relative?: number;
  /** Seconds each side over which "the loudest voice around" is taken. */
  readonly window?: number;
  /** Rests shorter than this (s) are inside a word or a breath: not split. */
  readonly bridge?: number;
  /** Voiced bits shorter than this (s) are noise: dropped. */
  readonly shortest?: number;
}

const round = (seconds: number) => Math.round(seconds * 100) / 100;

/**
 * The stretches where the voice sounds, with the rest before each. Between lines a singer's
 * voice dips more than it stops (reverb, bleed in the stem), so a frame counts as a rest when it
 * is quiet next to the voice around it: under `relative` of the loudest within ± `window` s,
 * or under a quarter of the song's typical voice level.
 */
export function phrases(
  voice: VoiceLevels,
  { relative = 0.25, window = 1.5, bridge = 0.08, shortest = 0.2 }: VoiceOptions = {},
): Phrase[] {
  const { rate, peaks } = voice;
  const n = peaks.length;
  if (rate <= 0 || n === 0) return [];
  // 50 ms average, then the loudest of it within ± window (a sliding maximum)
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      sum += peaks[k] ?? 0;
      count += 1;
    }
    env[i] = sum / count;
  }
  const w = Math.max(1, Math.round(window * rate));
  const around = new Float32Array(n);
  const queue: number[] = [];
  let head = 0;
  for (let i = 0; i < n + w; i++) {
    if (i < n) {
      while (queue.length > head && (env[queue[queue.length - 1] ?? 0] ?? 0) <= (env[i] ?? 0)) {
        queue.pop();
      }
      queue.push(i);
    }
    const c = i - w;
    while (queue.length > head && (queue[head] ?? 0) < c - w) head += 1;
    if (c >= 0 && c < n) around[c] = env[queue[head] ?? 0] ?? 0;
  }
  const voiced = Array.from(env)
    .filter((x) => x > 10)
    .sort((a, b) => a - b);
  const floor = Math.max(10, 0.25 * (voiced[Math.floor(voiced.length / 2)] ?? 0));
  const runs: { from: number; to: number }[] = [];
  let from = -1;
  for (let i = 0; i <= n; i++) {
    const on = i < n && (env[i] ?? 0) > Math.max(floor, relative * (around[i] ?? 0));
    if (on && from < 0) from = i;
    else if (!on && from >= 0) {
      runs.push({ from, to: i });
      from = -1;
    }
  }
  // Join runs split by a rest shorter than `bridge`; drop bits shorter than `shortest`.
  const joined: { from: number; to: number }[] = [];
  for (const run of runs) {
    const last = joined[joined.length - 1];
    if (last && (run.from - last.to) / rate < bridge) last.to = run.to;
    else joined.push({ ...run });
  }
  const kept = joined.filter((run) => (run.to - run.from) / rate >= shortest);
  const typical = voiced[Math.floor(voiced.length / 2)] ?? 1;
  return kept.map((run, i) => {
    let peak = 0;
    for (let k = run.from; k < run.to; k++) peak = Math.max(peak, env[k] ?? 0);
    const seconds = (run.to - run.from) / rate;
    return {
      start: round(run.from / rate),
      end: round(run.to / rate),
      rest: round((run.from - (i > 0 ? (kept[i - 1]?.to ?? 0) : 0)) / rate),
      level: Math.round((peak / typical) * 100) / 100,
      syllables: Math.round((syllableCount(env, run.from, run.to) / seconds) * 10) / 10,
    };
  });
}

/** A phrase this short (s) and this quiet (against the typical voice) is bleed or noise. */
const WEAK = { seconds: 1, level: 0.8 };
/**
 * An alap phrase: one long unbroken block (at least `seconds`), a breath of at least `breath` s
 * on both sides (sung words come in groups split by gaps shorter than that), not many syllables;
 * an alap is a run of at least `run` of them, `within` s apart.
 */
const HELD = { seconds: 1.8, breath: 0.2, syllables: 2.5, run: 3, within: 1.5 };

/**
 * The phrases a line can start on: `phrases` without the weak ones (short and quiet: bleed of an
 * instrument in the vocal stem), with each run of held phrases (long unbroken blocks between
 * breaths, a few of them in a row: an alap) joined into one, marked "alap". Rests are counted
 * again between the phrases that stay.
 */
export function linePhrases(voice: VoiceLevels, options?: VoiceOptions): Phrase[] {
  const found = phrases(voice, options).filter(
    (p) => !(p.end - p.start < WEAK.seconds && p.level < WEAK.level),
  );
  const held = found.map((p, i) => {
    const before = i > 0 ? p.start - (found[i - 1]?.end ?? 0) : Infinity;
    const after = i + 1 < found.length ? (found[i + 1]?.start ?? 0) - p.end : Infinity;
    return (
      p.end - p.start >= HELD.seconds &&
      before >= HELD.breath &&
      after >= HELD.breath &&
      p.syllables < HELD.syllables
    );
  });
  const out: Phrase[] = [];
  for (let i = 0; i < found.length;) {
    const first = found[i];
    if (!first) break;
    let j = i;
    if (held[i])
      while (
        j + 1 < found.length &&
        held[j + 1] &&
        (found[j + 1]?.start ?? 0) - (found[j]?.end ?? 0) < HELD.within
      )
        j += 1;
    if (j - i + 1 >= HELD.run) {
      const run = found.slice(i, j + 1);
      out.push({
        ...first,
        end: run[run.length - 1]?.end ?? first.end,
        level: Math.max(...run.map((p) => p.level)),
        syllables: 0,
        kind: "alap",
      });
      i = j + 1;
    } else {
      out.push(first);
      i += 1;
    }
  }
  return out.map((p, i) => ({
    ...p,
    rest: round(p.start - (i > 0 ? (out[i - 1]?.end ?? 0) : 0)),
  }));
}

/**
 * Suggested starts for `count` sung lines, in order: the first sung phrase's start and the
 * starts of the sung phrases after the `count − 1` longest rests (weak phrases and alaps aside). Fewer phrases than lines: those found, the
 * rest null.
 */
export function suggestStarts(voice: VoiceLevels, count: number): (number | null)[] {
  // An alap carries no lyric line: the lines start on the sung phrases.
  const found = linePhrases(voice).filter((p) => p.kind !== "alap");
  if (count <= 0 || found.length === 0)
    return Array.from({ length: Math.max(0, count) }, () => null);
  const [first, ...rest] = found;
  const boundaries = [...rest]
    .sort((a, b) => b.rest - a.rest)
    .slice(0, count - 1)
    .map((phrase) => phrase.start);
  const starts = [first?.start ?? 0, ...boundaries].sort((a, b) => a - b);
  return Array.from({ length: count }, (_, i) => starts[i] ?? null);
}
