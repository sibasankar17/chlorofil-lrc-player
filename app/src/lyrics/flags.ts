/**
 * Flags on word timing: which words of a freshly aligned song deserve a look. Pure, from what the
 * aligner returns per word (its score, the vocal energy under the word, the times). Thresholds are
 * the plan's start values; they are tuned here, not in the service.
 */
import type { WordFlag, WordTiming } from "../music/data";

const SCORE_FLOOR = 0.3;
const SCORE_SHARE = 0.15;
const SILENT_VOICE = 0.2;
const SHORT_SECONDS = 0.06;
const LONG_SECONDS = 3;

/** The score under which a word is `low`: the song's bottom 15 %, never above the absolute floor. */
function lowScore(words: readonly WordTiming[]): number {
  const scores = words
    .flatMap((word) => (word.score === undefined ? [] : [word.score]))
    .sort((a, b) => a - b);
  const cut = scores[Math.floor(scores.length * SCORE_SHARE)] ?? 0;
  return Math.min(SCORE_FLOOR, cut);
}

/**
 * `lines` (each line's words, in song order) with `flags` set on every word: `low` score, `silent`
 * (no vocal energy under it), `short`, `long` (unless it ends its line: held notes are normal
 * there) and `order` (starts before the word before it).
 */
export function flagWords(lines: readonly (readonly WordTiming[])[]): WordTiming[][] {
  const floor = lowScore(lines.flat());
  let before = -Infinity;
  return lines.map((words) =>
    words.map((word, index) => {
      const flags: WordFlag[] = [];
      const length = word.end - word.start;
      if (word.score !== undefined && word.score < floor) flags.push("low");
      if (word.voice !== undefined && word.voice < SILENT_VOICE) flags.push("silent");
      if (length < SHORT_SECONDS) flags.push("short");
      if (length > LONG_SECONDS && index < words.length - 1) flags.push("long");
      if (word.start < before) flags.push("order");
      before = word.start;
      const { flags: _old, ...rest } = word;
      return flags.length > 0 ? { ...rest, flags } : rest;
    }),
  );
}
