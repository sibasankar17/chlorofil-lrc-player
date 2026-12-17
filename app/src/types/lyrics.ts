/**
 * `lyrics`: a song's lyrics card, the one child of a song. Its children are the `lyric-line`
 * cards; its full view is the lyric editor (find or paste the text, tap sync, word sync, review,
 * publish). It rolls the lines' counts up as facts, which the song, its album and the library
 * roll up in turn. Its data is how this song's lyrics show: a time offset and its own transition.
 */
import {
  cardAction,
  type CardActionDef,
  type CardTypeDef,
  type ChildSummary,
  IDEMPOTENT,
  MUTATING,
  type ObjectSchema,
} from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { FACT, numberFact, type WordTiming } from "../music/data";
import { TRANSITION_IDS } from "../lyrics/transitions";
import { LyricsFull, LyricsSettings, LyricsThumbnail } from "../views/LyricsViews";
import { LINE, LYRICS, SONG } from "./names";

/** One line as a saved version keeps it. */
export interface VersionLine {
  readonly start: number | null;
  readonly text: string;
  readonly music: boolean;
  readonly words: readonly WordTiming[];
}

/** The song's lines at one moment: saved by hand, or before a change to many lines at once. */
export interface LyricsVersion {
  readonly id: string;
  /** ISO time it was saved. */
  readonly at: string;
  readonly label: string;
  /** Saved before a bulk change (true) or by the user (false). */
  readonly auto: boolean;
  readonly lines: readonly VersionLine[];
}

export interface LyricsData {
  /** Seconds the lines show earlier (negative) or later than their times; absent = 0. */
  readonly offset?: number;
  /** This song's own transition (`../lyrics/transitions`); absent or "" = the player's. */
  readonly transition?: string;
  /** Saved versions of the lines, newest last (at most VERSIONS_KEPT). */
  readonly versions?: readonly LyricsVersion[];
}

/** How many versions a song keeps: the oldest automatic one goes first, then the oldest. */
export const VERSIONS_KEPT = 20;

const isVersionLine = (value: unknown): value is VersionLine => {
  if (typeof value !== "object" || value === null) return false;
  const line = value as Partial<VersionLine>;
  return (
    (line.start === null || typeof line.start === "number") &&
    typeof line.text === "string" &&
    typeof line.music === "boolean" &&
    Array.isArray(line.words)
  );
};

/** `versions` with one more, trimmed to VERSIONS_KEPT (automatic ones dropped first). */
function keep(versions: readonly LyricsVersion[], added: LyricsVersion): LyricsVersion[] {
  const out = [...versions, added];
  while (out.length > VERSIONS_KEPT) {
    const auto = out.findIndex((v) => v.auto);
    out.splice(auto >= 0 && auto < out.length - 1 ? auto : 0, 1);
  }
  return out;
}

const isLyricsData = (data: unknown): data is LyricsData =>
  typeof data === "object" && data !== null && !Array.isArray(data);

const lyricsAction = <const S extends ObjectSchema>(def: CardActionDef<LyricsData, S>) =>
  cardAction<LyricsData, S>(def);

function counts(children: readonly ChildSummary[]) {
  let lines = 0;
  let stamped = 0;
  let worded = 0;
  let flagged = 0;
  for (const child of children) {
    lines += numberFact(child.summary.facts, FACT.lines);
    stamped += numberFact(child.summary.facts, FACT.stamped);
    worded += numberFact(child.summary.facts, FACT.worded);
    flagged += numberFact(child.summary.facts, FACT.flagged);
  }
  return { lines, stamped, worded, flagged };
}

import { LYRICS_CONTROLS } from "../player/tools";

export { LYRICS_CONTROLS };

export const lyricsType: CardTypeDef<LyricsData> = {
  type: LYRICS,
  label: "Lyrics",
  icon: { name: "mic-vocal" },
  defaultData: () => ({}),
  isValid: isLyricsData,
  acceptsChildren: [LINE],
  defaultChildType: LINE,
  allowedParents: [SONG],
  readScope: "parent",
  controls: LYRICS_CONTROLS,
  display: { number: false, recommendedActions: false },
  childPreview: () => "list",
  tileSpan: { cols: 2, rows: 1 },
  suggestTitle: () => "Lyrics",
  summarize: (data, children) => {
    const { lines, stamped, worded, flagged } = counts(children);
    return {
      text:
        lines === 0
          ? "No lyrics yet"
          : `${String(lines)} lines · ${String(stamped)} timed · ${String(worded)} with words`,
      ...(lines > 0 ? { progress: stamped / lines } : {}),
      ...(flagged > 0 ? { badge: { value: flagged, tone: "warning" as const } } : {}),
      facts: {
        [FACT.lines]: lines,
        [FACT.stamped]: stamped,
        [FACT.worded]: worded,
        [FACT.flagged]: flagged,
        [FACT.offset]: data.offset ?? 0,
        [FACT.transition]: data.transition ?? "",
      },
    };
  },
  describe: () => "A song's lyrics: one lyric-line card per line",
  actions: {
    saveVersion: lyricsAction({
      title: "Save version",
      description:
        "Saves the song's lines as they are now (start, text, music, words) as a version to restore later; `auto` marks one saved before a change to many lines.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1 },
          at: { type: "string", minLength: 1 },
          label: { type: "string" },
          auto: { type: "boolean" },
          lines: { type: "array", items: { type: "object" } },
        },
        required: ["id", "at", "label", "lines"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run: (data, { id, at, label, auto, lines }) => {
        const kept = (lines as readonly unknown[]).filter(isVersionLine);
        const version: LyricsVersion = {
          id,
          at,
          label: label.trim() || "Saved",
          auto: auto === true,
          lines: kept,
        };
        return {
          data: { ...data, versions: keep(data.versions ?? [], version) },
          result: { id: version.id, lines: kept.length },
        };
      },
    }),
    deleteVersion: lyricsAction({
      title: "Delete version",
      description: "Deletes one saved version of the lines by its id.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run: (data, { id }) => ({
        data: { ...data, versions: (data.versions ?? []).filter((v) => v.id !== id) },
        result: { id },
      }),
    }),
    setOffset: lyricsAction({
      title: "Lyric offset",
      description:
        "Shows this song's lines earlier (negative) or later by seconds, -10 to 10, without changing their times.",
      inputSchema: {
        type: "object",
        properties: { value: { type: "number", minimum: -10, maximum: 10 } },
        required: ["value"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      run: (data, { value }) => ({
        data: { ...data, offset: Math.round(value * 100) / 100 },
        result: { value },
      }),
    }),
    setTransition: lyricsAction({
      title: "Lyric transition",
      description:
        "Sets this song's own lyric transition by its id; an empty value takes the player's again.",
      inputSchema: {
        type: "object",
        properties: { value: { type: "string" } },
        required: ["value"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      run: (data, { value }) => ({
        data: { ...data, transition: TRANSITION_IDS.includes(value) ? value : "" },
        result: { value },
      }),
    }),
  },
  views: {
    thumbnail: fromReact(LyricsThumbnail),
    full: fromReact(LyricsFull),
    settings: fromReact(LyricsSettings),
  },
};
