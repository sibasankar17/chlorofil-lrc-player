/**
 * Music stretches (intro, breaks, outro) from the vocal stem's waveform: where the voice stays
 * quiet long enough, the song is only music. Read from the peaks the service gives (one 0..255
 * peak per 10 ms of the separated vocals), so it needs a vocal stem and nothing else.
 */

/** A stretch of the song in seconds. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

export interface MusicOptions {
  /** The voice's level (share of 255) under which a frame counts as quiet. */
  readonly floor?: number;
  /** Seconds a quiet run must last to be a music stretch. */
  readonly minLength?: number;
  /** Seconds of smoothing: one short sound inside a break does not split it. */
  readonly smooth?: number;
}

/** The stretches with no voice, in order; times rounded to 1/100 s. */
export function musicSections(
  peaks: { readonly rate: number; readonly peaks: readonly number[] },
  { floor = 0.07, minLength = 3, smooth = 0.3 }: MusicOptions = {},
): Span[] {
  const { rate, peaks: level } = peaks;
  if (rate <= 0 || level.length === 0) return [];
  const limit = floor * 255;
  const half = Math.max(1, Math.round((smooth * rate) / 2));
  // A frame is voiced when the loudest peak within ± half the smoothing window is over the floor.
  const voiced = new Uint8Array(level.length);
  for (let i = 0; i < level.length; i++) {
    if ((level[i] ?? 0) <= limit) continue;
    const from = Math.max(0, i - half);
    const to = Math.min(level.length - 1, i + half);
    voiced.fill(1, from, to + 1);
  }
  const spans: Span[] = [];
  const round = (seconds: number) => Math.round(seconds * 100) / 100;
  let runStart = -1;
  for (let i = 0; i <= level.length; i++) {
    const quiet = i < level.length && voiced[i] === 0;
    if (quiet && runStart < 0) runStart = i;
    else if (!quiet && runStart >= 0) {
      if ((i - runStart) / rate >= minLength) {
        spans.push({ start: round(runStart / rate), end: round(i / rate) });
      }
      runStart = -1;
    }
  }
  return spans;
}

/**
 * Stretches joined while no sung line starts between them: a cough, a hum or a bit of bleed in
 * the vocal stem splits a break, but the lyrics say it is one break (one ♪ line).
 */
export function joinBetweenLines(spans: readonly Span[], lineStarts: readonly number[]): Span[] {
  // Lines not timed yet say nothing about where breaks are: the stretches stay as they are.
  if (lineStarts.length === 0) return [...spans];
  const starts = [...lineStarts].sort((a, b) => a - b);
  const joined: Span[] = [];
  for (const span of spans) {
    const last = joined[joined.length - 1];
    // Joined only inside the timed part: past the last timed sung line nothing says a break goes
    // on (the later lines are just not stamped yet).
    const known = starts.some((at) => at > span.start);
    if (last && known && !starts.some((at) => at >= last.end && at <= span.start)) {
      joined[joined.length - 1] = { start: last.start, end: span.end };
    } else joined.push(span);
  }
  return joined;
}
