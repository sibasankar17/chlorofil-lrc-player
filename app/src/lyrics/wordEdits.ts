/**
 * Word-timing edits of one lyric line as pure functions, for the word review: it applies them to
 * its draft or writes the result with the line's `setTiming` action, and keeps them for undo and
 * redo. A boundary two words share moves for both (dragging one's start moves the other's end);
 * a gap between them stays; the first word moves the line's start. Seconds rounded to 1/100; a word is never shorter than 0.05 s.
 */
import type { WordTiming } from "../music/data";

/** The part of a line's data the review edits. */
export interface LineTiming {
  readonly start: number | null;
  /** The line's text; follows its words when one is renamed or deleted. */
  readonly text: string;
  readonly words: readonly WordTiming[];
}

const MIN = 0.05;
const round = (seconds: number): number => Math.round(seconds * 100) / 100;

/** The word without flags: its timing was checked. */
export function unflag(word: WordTiming): WordTiming {
  const { flags: _flags, ...kept } = word;
  return kept;
}

/** The first word's start is the line's start. */
const withFirst = (line: LineTiming, words: readonly WordTiming[], index: number): LineTiming => ({
  ...line,
  start: index === 0 ? (words[0]?.start ?? line.start) : line.start,
  words,
});

/** Word `index` starts at `at`; the word before it ends there. Null when there is no such word. */
export function setWordStart(line: LineTiming, index: number, at: number): LineTiming | null {
  const word = line.words[index];
  if (!word) return null;
  const start = Math.max(0, round(at));
  const words = line.words.map((item, i) => {
    if (i === index) return { ...unflag(item), start, end: Math.max(item.end, start + MIN) };
    // The word before follows only when they touch (a shared boundary) or would overlap; a gap
    // between them stays.
    if (i === index - 1 && (touching(item.end, word.start) || item.end > start))
      return { ...item, end: Math.max(item.start + MIN, start) };
    return item;
  });
  return withFirst(line, words, index);
}

/** Two times this close are one boundary (a word ends where the next starts). */
const touching = (a: number, b: number) => Math.abs(a - b) < 0.015;

/**
 * Word `index` ends at `at` (not before its start + 0.05 s). The word after follows when they
 * touch or would overlap (its start moves, never past its own end − 0.05 s); a gap stays.
 */
export function setWordEnd(line: LineTiming, index: number, at: number): LineTiming | null {
  const word = line.words[index];
  if (!word) return null;
  const next = line.words[index + 1];
  const limit = next ? next.end - MIN : Infinity;
  const end = Math.min(limit, Math.max(word.start + MIN, round(at)));
  const words = line.words.map((item, i) => {
    if (i === index) return { ...unflag(item), end };
    if (i === index + 1 && (touching(word.end, item.start) || end > item.start))
      return { ...item, start: end };
    return item;
  });
  return { ...line, words };
}

/**
 * Word `index` moved by `by` seconds, its length kept; the word before it ends no later than its
 * new start, the word after starts no earlier than its new end.
 */
export function moveWord(line: LineTiming, index: number, by: number): LineTiming | null {
  const word = line.words[index];
  if (!word) return null;
  const start = Math.max(0, round(word.start + by));
  const end = round(start + (word.end - word.start));
  const words = line.words.map((item, i) => {
    if (i === index) return { ...unflag(item), start, end };
    if (i === index - 1 && item.end > start) {
      return { ...item, end: Math.max(item.start + MIN, start) };
    }
    if (i === index + 1 && item.start < end) {
      const next = round(end);
      return { ...item, start: next, end: Math.max(item.end, next + MIN) };
    }
    return item;
  });
  return withFirst(line, words, index);
}

/** Word `index` accepted as it is: its flags cleared. */
export function acceptWord(line: LineTiming, index: number): LineTiming | null {
  if (!line.words[index]) return null;
  return {
    ...line,
    words: line.words.map((item, i) => (i === index ? unflag(item) : item)),
  };
}

/** Every word of the line accepted. */
export function acceptLine(line: LineTiming): LineTiming {
  return { ...line, words: line.words.map(unflag) };
}

/**
 * The line's text after its words changed: token `index` replaced (or dropped when `to` is null)
 * while the text splits into as many tokens as there are words, else the words joined.
 */
function textAfter(
  line: LineTiming,
  words: readonly WordTiming[],
  index: number,
  to: string | null,
) {
  const tokens = line.text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length !== line.words.length) return words.map((word) => word.text).join(" ");
  if (to === null) tokens.splice(index, 1);
  else tokens[index] = to;
  return tokens.join(" ");
}

/** Word `index` reads `text` (trimmed, one token); its timing is kept and counts as checked. */
export function setWordText(line: LineTiming, index: number, text: string): LineTiming | null {
  const word = line.words[index];
  const to = text.trim().replace(/\s+/g, "_");
  if (!word || to === "" || to === word.text) return null;
  const words = line.words.map((item, i) => (i === index ? { ...unflag(item), text: to } : item));
  return { ...line, text: textAfter(line, words, index, to), words };
}

/**
 * Word `index` taken out of the line (and its text); the first word's removal moves the line's
 * start. A line's only word stays (an empty line would be a music stretch: change it in Lyrics).
 */
export function deleteWord(line: LineTiming, index: number): LineTiming | null {
  if (!line.words[index] || line.words.length < 2) return null;
  const words = line.words.filter((_, i) => i !== index);
  return {
    start: index === 0 ? (words[0]?.start ?? line.start) : line.start,
    text: textAfter(line, words, index, null),
    words,
  };
}

/** Whether two timings are the same (draft lines that changed nothing are not saved). */
export function sameTiming(a: LineTiming, b: LineTiming): boolean {
  return (
    a.start === b.start && a.text === b.text && JSON.stringify(a.words) === JSON.stringify(b.words)
  );
}

/** The line starts at `at`; its words stay where they are. */
export function setLineStart(line: LineTiming, at: number): LineTiming {
  return { ...line, start: Math.max(0, round(at)) };
}

/** The whole line, its start and every word, moved by `by` seconds (never before 0). */
export function shiftLine(line: LineTiming, by: number): LineTiming {
  const first = Math.min(line.start ?? Number.POSITIVE_INFINITY, line.words[0]?.start ?? Infinity);
  const step = Number.isFinite(first) ? Math.max(-first, by) : by;
  const move = (seconds: number) => Math.max(0, round(seconds + step));
  return {
    ...line,
    start: line.start === null ? null : move(line.start),
    words: line.words.map((word) => ({
      ...word,
      start: move(word.start),
      end: move(word.end),
    })),
  };
}

/** The line's start set to its first word's (after word corrections); null when already there. */
export function startAtFirstWord(line: LineTiming): LineTiming | null {
  const first = line.words[0];
  if (!first || (line.start !== null && Math.abs(line.start - first.start) < 0.005)) return null;
  return { ...line, start: first.start };
}

/**
 * The line reading `text`: when it has as many words as the line has timed words, each word keeps
 * its timing under its new spelling (a renamed word counts as checked); otherwise the word timing
 * no longer fits and is dropped. Null when nothing changes or the text is empty.
 */
export function retext(line: LineTiming, text: string): LineTiming | null {
  const typed = text.trim().replace(/\s+/g, " ");
  if (typed === "" || typed === line.text) return null;
  const tokens = typed.split(" ");
  const words =
    tokens.length === line.words.length
      ? line.words.map((word, i) => {
          const to = tokens[i] ?? word.text;
          return to === word.text ? word : { ...unflag(word), text: to };
        })
      : [];
  return { ...line, text: typed, words };
}
