/**
 * Lyric lines as the app shows them and the shapes they arrive in: the summaries of `lyric-line`
 * cards (what the sheet reads), `.lrc` text (pasted or from the service) and the service's word
 * timing (`.align.json`).
 */
import type { Summary } from "@chlorofil-os/core";
import { FACT, type LineData, textFact } from "../music/data";

export interface Word {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface Line {
  /** Seconds; `null` for a line not stamped yet. */
  readonly start: number | null;
  readonly text: string;
  readonly words: readonly Word[];
  /** A music stretch (intro, break, count-in), not sung text. */
  readonly music: boolean;
}

/** Word timing as `lrc-align` writes it; only the fields the app reads. */
export interface AlignDoc {
  readonly lines: readonly {
    readonly start: number;
    readonly text: string;
    readonly music?: boolean;
    readonly kind?: string;
    readonly words: readonly {
      readonly text: string;
      readonly start: number;
      readonly end: number;
      readonly score?: number;
      readonly voice?: number;
    }[];
  }[];
  readonly stats?: { readonly words?: number; readonly flagged?: number };
}

const STAMP = /^\[(\d+):(\d+(?:\.\d+)?)\]/;
const TAG = /^\[[a-z]+:[^\]]*\]$/i;

/** Lowercase, dash-joined slug for matching song titles and filenames. */
export function slugOf(name: string): string {
  return name
    .replace(/^\d+\s*[-.]\s*/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** `.lrc` text → lines. Unstamped lines keep `start: null`; `[ar:…]`-style tags are dropped. */
export function parseLrc(text: string): Line[] {
  const lines: Line[] = [];
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (const raw of body.split(/\r?\n/)) {
    let rest = raw.trim();
    if (!rest || TAG.test(rest)) continue;
    const starts: number[] = [];
    for (let match = STAMP.exec(rest); match; match = STAMP.exec(rest)) {
      starts.push(Number(match[1]) * 60 + Number(match[2]));
      rest = rest.slice(match[0].length).trimStart();
    }
    const sung = rest.replace(/<\d+:\d+(?:\.\d+)?>/g, "").trim();
    const music = sung === "" || /^[~♪\s]+$/.test(sung);
    if (starts.length === 0) lines.push({ start: null, text: sung, words: [], music });
    for (const start of starts) lines.push({ start, text: sung, words: [], music });
  }
  return lines;
}

/** Lines → `.lrc` text; unstamped lines are written bare, so nothing typed is lost. */
export function formatLrc(lines: readonly Line[]): string {
  return (
    lines
      .map((line) => (line.start === null ? line.text : `[${formatStamp(line.start)}]${line.text}`))
      .join("\n") + "\n"
  );
}

/** `mm:ss.cc`. */
export function formatStamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds * 100));
  const minutes = Math.floor(total / 6000);
  const rest = (total % 6000) / 100;
  return `${String(minutes).padStart(2, "0")}:${rest.toFixed(2).padStart(5, "0")}`;
}

/** The sheet's lines from the summaries of a song's `lyric-line` cards, in the order given. */
export function fromSummaries(items: readonly { readonly summary: Summary }[]): Line[] {
  return items.map(({ summary }) => {
    const facts = summary.facts ?? {};
    const start = facts[FACT.start];
    const words = facts[FACT.words];
    return {
      start: typeof start === "number" ? start : null,
      text: textFact(facts, FACT.text),
      music: facts[FACT.music] === true,
      words: Array.isArray(words) ? words : [],
    };
  });
}

/** The lines of a word-timing document as line-card data: sung lines and music stretches, no countdowns. */
export function lineDataOf(doc: AlignDoc): LineData[] {
  return doc.lines
    .filter((line) => line.music !== true || line.kind !== "count")
    .map((line) => ({
      start: line.start,
      text: line.music === true ? "" : line.text,
      music: line.music === true,
      words: line.words.map((word) => ({
        text: word.text,
        start: word.start,
        end: word.end,
        ...(typeof word.score === "number" ? { score: Math.round(word.score * 1000) / 1000 } : {}),
        ...(typeof word.voice === "number" ? { voice: word.voice } : {}),
      })),
    }));
}

/** `.lrc` lines as line-card data. */
export function lineDataOfLrc(text: string): LineData[] {
  return parseLrc(text).map((line) => ({
    start: line.start,
    text: line.music ? "" : line.text,
    music: line.music,
    words: [],
  }));
}

/** Index of the line under `time`: the last stamped line that has started; -1 before the first. */
export function lineAt(lines: readonly Line[], time: number): number {
  let found = -1;
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i]?.start ?? null;
    if (start !== null && start <= time) found = i;
  }
  return found;
}
