/**
 * `lyric-line`: one line of a song's lyrics, a leaf card under the song (ChloroFilOS spec
 * 02-card-types §2.4). Its data is the line's time, text and, once word-synced, its words; the
 * song's table edits the time and the text in place through `setStart` and `setText`, and the
 * bulk bar offers `shift` and `clearStamp` for a selection. Undo and history are the shell's.
 */
import {
  batchAction,
  type BatchActionDef,
  cardAction,
  type CardActionDef,
  type CardTypeDef,
  IDEMPOTENT,
  MUTATING,
  type ObjectSchema,
} from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import {
  FACT,
  formatStamp,
  isLineData,
  type LineData,
  parseStamp,
  type WordTiming,
} from "../music/data";
import { LineFull, LineThumbnail } from "../views/LineViews";
import { LINE, LYRICS, SONG } from "./names";

const lineAction = <const S extends ObjectSchema>(def: CardActionDef<LineData, S>) =>
  cardAction<LineData, S>(def);

const lineBatch = <const S extends ObjectSchema>(def: BatchActionDef<LineData, S>) =>
  batchAction<LineData, S>(def);

const VALUE = {
  type: "object",
  properties: { value: { type: "string" } },
  required: ["value"],
  additionalProperties: false,
} as const;

const isWord = (value: unknown): value is WordTiming =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as WordTiming).text === "string" &&
  typeof (value as WordTiming).start === "number" &&
  typeof (value as WordTiming).end === "number";

/** `line` moved by `by` seconds, its words with it; never before 0. */
function shifted(line: LineData, by: number): LineData {
  if (line.start === null) return line;
  const move = (time: number) => Math.max(0, Math.round((time + by) * 100) / 100);
  return {
    ...line,
    start: move(line.start),
    words: line.words.map((word) => ({ ...word, start: move(word.start), end: move(word.end) })),
  };
}

export const lyricLineType: CardTypeDef<LineData> = {
  type: LINE,
  label: "Lyric line",
  icon: { name: "text" },
  leaf: true,
  defaultData: () => ({ start: null, text: "", music: false, words: [] }),
  isValid: isLineData,
  acceptsChildren: false,
  allowedParents: [LYRICS, SONG],
  controls: { share: "never", copy: "never", rename: "never" },
  display: { number: false, recommendedActions: false },
  suggestTitle: () => "Line",
  summarize: (data) => ({
    text: data.music ? "♪" : data.text,
    ...(data.words.some((word) => (word.flags?.length ?? 0) > 0)
      ? {
          badge: {
            value: data.words.filter((word) => (word.flags?.length ?? 0) > 0).length,
            tone: "warning" as const,
          },
        }
      : {}),
    ...(data.start === null ? { status: { label: "Not timed", tone: "warning" as const } } : {}),
    facts: {
      [FACT.text]: data.music ? "♪" : data.text,
      [FACT.music]: data.music,
      [FACT.words]: data.words.map(({ text, start, end, flags, score, voice }) => ({
        text,
        start,
        end,
        ...(score !== undefined ? { score } : {}),
        ...(voice !== undefined ? { voice } : {}),
        ...(flags && flags.length > 0 ? { flags: [...flags] } : {}),
      })),
      [FACT.flagged]: data.words.filter((word) => (word.flags?.length ?? 0) > 0).length,
      [FACT.lines]: data.music ? 0 : 1,
      [FACT.stamped]: !data.music && data.start !== null ? 1 : 0,
      [FACT.worded]: !data.music && data.words.length > 0 ? 1 : 0,
      [FACT.stamp]: data.start === null ? "" : formatStamp(data.start),
      ...(data.start === null ? {} : { [FACT.start]: data.start }),
    },
  }),
  describe: (data) =>
    data.music
      ? "A music stretch in the lyrics"
      : `Lyric line${data.start === null ? ", not timed" : ` at ${formatStamp(data.start)}`}: ${data.text}`,
  actions: {
    stamp: lineAction({
      title: "Stamp line",
      description: "Sets the time the line starts, in seconds.",
      inputSchema: {
        type: "object",
        properties: { at: { type: "number", minimum: 0 } },
        required: ["at"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      run: (data, { at }) => ({
        data: { ...data, start: Math.round(at * 100) / 100 },
        result: { at },
      }),
    }),
    setStart: lineAction({
      title: "Set time",
      description:
        "Sets the line's start from text: mm:ss.cc, m:ss or seconds; empty clears it. Anything else changes nothing.",
      inputSchema: VALUE,
      annotations: IDEMPOTENT,
      run: (data, { value }) => {
        const start = value.trim() === "" ? null : parseStamp(value);
        const ok = value.trim() === "" || start !== null;
        return { data: ok ? { ...data, start } : data, result: { ok } };
      },
    }),
    setText: lineAction({
      title: "Set text",
      description:
        "Sets the line's text; empty or only ♪ makes it a music stretch. Changed text drops the line's word timing, which no longer fits it.",
      inputSchema: VALUE,
      annotations: IDEMPOTENT,
      run: (data, { value }) => {
        const typed = value.trim();
        const music = typed === "" || /^[~♪\s]+$/.test(typed);
        const text = music ? "" : typed;
        return {
          data:
            text === data.text && music === data.music ? data : { ...data, text, music, words: [] },
          result: { text },
        };
      },
    }),
    nudgeWord: lineAction({
      title: "Nudge word",
      description:
        "Moves the start of one word (by its index in the line) earlier or later by seconds; the word before it ends there. The first word moves the line's time with it. Clears that word's flags.",
      inputSchema: {
        type: "object",
        properties: {
          index: { type: "integer", minimum: 0 },
          by: { type: "number", minimum: -5, maximum: 5 },
        },
        required: ["index", "by"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run: (data, { index, by }) => {
        const word = data.words[index];
        if (!word) return { data, result: { ok: false } };
        const start = Math.max(0, Math.round((word.start + by) * 100) / 100);
        const words = data.words.map((item, at) => {
          if (at === index) {
            const { flags: _flags, ...kept } = item;
            return { ...kept, start, end: Math.max(item.end, start + 0.05) };
          }
          return at === index - 1 ? { ...item, end: Math.max(item.start + 0.05, start) } : item;
        });
        return {
          data: { ...data, words, ...(index === 0 ? { start } : {}) },
          result: { ok: true, start },
        };
      },
    }),
    setWordStart: lineAction({
      title: "Set word start",
      description: "Sets the start of one word in seconds; previous word ends there. Clears flags.",
      inputSchema: {
        type: "object",
        properties: {
          index: { type: "integer", minimum: 0 },
          at: { type: "number", minimum: 0 },
        },
        required: ["index", "at"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run: (data, { index, at }) => {
        const word = data.words[index];
        if (!word) return { data, result: { ok: false } };
        const start = Math.max(0, Math.round(at * 100) / 100);
        const words = data.words.map((item, i) => {
          if (i === index) {
            const { flags: _flags, ...kept } = item;
            return { ...kept, start, end: Math.max(item.end, start + 0.05) };
          }
          return i === index - 1 ? { ...item, end: Math.max(item.start + 0.05, start) } : item;
        });
        return {
          data: { ...data, words, ...(index === 0 ? { start } : {}) },
          result: { ok: true, start },
        };
      },
    }),
    nudgeWordEnd: lineAction({
      title: "Nudge word end",
      description: "Moves the end of one word earlier or later by seconds.",
      inputSchema: {
        type: "object",
        properties: {
          index: { type: "integer", minimum: 0 },
          by: { type: "number", minimum: -5, maximum: 5 },
        },
        required: ["index", "by"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run: (data, { index, by }) => {
        const word = data.words[index];
        if (!word) return { data, result: { ok: false } };
        const end = Math.max(word.start + 0.05, Math.round((word.end + by) * 100) / 100);
        const words = data.words.map((item, i) => (i === index ? { ...item, end } : item));
        return { data: { ...data, words }, result: { ok: true, end } };
      },
    }),
    acceptWord: lineAction({
      title: "Accept word",
      description: "Clears flags on one word: its timing was checked.",
      inputSchema: {
        type: "object",
        properties: { index: { type: "integer", minimum: 0 } },
        required: ["index"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      run: (data, { index }) => {
        const word = data.words[index];
        if (!word) return { data, result: { ok: false } };
        const words = data.words.map((item, i) => {
          if (i !== index) return item;
          const { flags: _flags, ...kept } = item;
          return kept;
        });
        return { data: { ...data, words }, result: { ok: true } };
      },
    }),
    accept: lineAction({
      title: "Accept timing",
      description: "Clears the flags of every word of the line: its timing was checked.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: IDEMPOTENT,
      run: (data) => ({
        data: {
          ...data,
          words: data.words.map(({ flags: _flags, ...kept }) => kept),
        },
        result: { accepted: true },
      }),
    }),
    shift: lineBatch({
      title: "Shift time",
      description:
        "Moves the selected lines, and their words, earlier (negative) or later by seconds.",
      inputSchema: {
        type: "object",
        properties: { by: { type: "number", minimum: -600, maximum: 600 } },
        required: ["by"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      batch: true,
      run: (items, { by }) => ({
        data: Object.fromEntries(items.map((item) => [item.id, shifted(item.data, by)])),
        result: { shifted: items.length },
      }),
    }),
    clearStamp: lineBatch({
      title: "Clear time",
      description: "Removes the time and the word timing of the selected lines.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: MUTATING,
      batch: true,
      run: (items) => ({
        data: Object.fromEntries(
          items.map((item) => [item.id, { ...item.data, start: null, words: [] }]),
        ),
        result: { cleared: items.length },
      }),
    }),
    setTiming: lineAction({
      title: "Set timing",
      description:
        "Sets the line's start (seconds) and text when given, and all its word timing, in one step: the word review's edits, save, undo and redo. Unlike Set text, a new text keeps the words (they were renamed with it).",
      inputSchema: {
        type: "object",
        properties: {
          start: { type: "number", minimum: 0 },
          text: { type: "string" },
          words: { type: "array", items: { type: "object" } },
        },
        required: ["words"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run: (data, { start, text, words }) => {
        const timed = (words as readonly unknown[]).filter(isWord);
        return {
          data: {
            ...data,
            words: timed,
            ...(start !== undefined ? { start: Math.round(start * 100) / 100 } : {}),
            ...(text !== undefined && !data.music && text.trim() !== ""
              ? { text: text.trim() }
              : {}),
          },
          result: { words: timed.length },
        };
      },
    }),
    setWords: lineBatch({
      title: "Set word timing",
      description:
        "Writes the word timing of several lines in one step: words[i] are the words of the i-th card given.",
      inputSchema: {
        type: "object",
        properties: {
          words: { type: "array", items: { type: "array", items: { type: "object" } } },
        },
        required: ["words"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      batch: true,
      run: (items, { words }) => ({
        data: Object.fromEntries(
          items.map((item, index) => {
            const given = (words[index] ?? []) as readonly unknown[];
            const timed = given.filter(isWord);
            const first = timed[0];
            return [
              item.id,
              {
                ...item.data,
                words: timed,
                ...(first ? { start: item.data.start ?? first.start } : {}),
              },
            ];
          }),
        ),
        result: { lines: items.length },
      }),
    }),
  },
  views: { thumbnail: fromReact(LineThumbnail), full: fromReact(LineFull) },
};
