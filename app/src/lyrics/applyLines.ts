/**
 * Puts a new list of lines onto a lyrics card's line cards with the fewest changes: lines whose
 * text is unchanged keep their card (and its word timing) even when lines around them come and
 * go; a changed line between two kept ones is rewritten in place; the rest are deleted or made.
 * For "Edit lyrics as text" and "Suggested lines". Every change is a card action (undo: the shell).
 */
import type { ChildSummary, JsonValue } from "@chlorofil-os/core";
import { formatStamp, type LineData } from "../music/data";
import { lineCommands } from "../player/engine";
import { LINE } from "../types/names";
import { createCard, userCall } from "../workspace";
import { changedCount, type TextStep, textSteps, withKeptStarts } from "./textDiff";
import { retext } from "./wordEdits";

/** A start moved further than this (s) leaves the line's word timing behind: it no longer fits. */
const MOVED = 0.3;

const stampOf = (start: number | null) => (start === null ? "" : formatStamp(start));

/**
 * What applying `after` to the cards (`before`, their data in order) would do. An untimed line
 * in `after` keeps the time of the card it lands on, unless `exact` (a restore: as saved).
 */
export function planLines(before: readonly LineData[], after: readonly LineData[], exact = false) {
  const plan = textSteps(before, after);
  const lines = exact ? [...after] : withKeptStarts(before, after, plan);
  const changed = exact
    ? plan.filter((step) => {
        if (step.kind !== "keep") return true;
        const a = before[step.from];
        const b = lines[step.to];
        return (
          !a ||
          !b ||
          stampOf(a.start) !== stampOf(b.start) ||
          JSON.stringify(a.words) !== JSON.stringify(b.words)
        );
      }).length
    : changedCount(before, lines, plan);
  return { steps: plan, lines, changed, exact };
}

/**
 * Applies a plan from `planLines`: `cards` are the lyrics card's line cards in order (as
 * `before` was read from). Returns false when a line could not be made.
 */
export function applyLines(
  lyricsCard: string,
  cards: readonly ChildSummary[],
  before: readonly LineData[],
  plan: {
    readonly steps: readonly TextStep[];
    readonly lines: readonly LineData[];
    /** A restore: each line gets exactly the saved start and word timing. */
    readonly exact?: boolean;
  },
): boolean {
  const { steps, lines } = plan;
  if (plan.exact) return restore(lyricsCard, cards, before, steps, lines);
  for (const step of steps) {
    if (step.kind !== "keep" && step.kind !== "rewrite") continue;
    const card = cards[step.from];
    const was = before[step.from];
    const next = lines[step.to];
    if (!card || !was || !next) continue;
    const cardId = card.meta.id;
    // A rewritten line keeps its word timing when it has as many words as before.
    let words = was.words;
    if (step.kind === "rewrite") {
      const renamed =
        !was.music && !next.music
          ? retext({ start: was.start, text: was.text, words: was.words }, next.text)
          : null;
      if (renamed && renamed.words.length > 0) {
        lineCommands.setTiming(cardId, renamed);
        words = renamed.words;
      } else if (was.music !== next.music || was.text !== next.text) {
        userCall(`card.${LINE}.setText`, { cardId, value: next.music ? "" : next.text });
        words = [];
      }
    }
    if (stampOf(was.start) === stampOf(next.start)) continue;
    if (next.start === null) userCall(`card.${LINE}.clearStamp`, { cardIds: [cardId] });
    else if (words.length > 0 && Math.abs(next.start - (was.start ?? next.start)) > MOVED)
      lineCommands.setTiming(cardId, { start: next.start, text: "", words: [] });
    else userCall(`card.${LINE}.stamp`, { cardId, at: next.start });
  }
  for (const step of steps)
    if (step.kind === "delete") {
      const card = cards[step.from];
      if (card) lineCommands.delete(card.meta.id);
    }
  for (const step of steps) {
    if (step.kind !== "add") continue;
    const next = lines[step.to];
    if (!next) continue;
    const made = createCard({
      parentId: lyricsCard,
      type: LINE,
      data: next,
      index: step.to,
      title: next.music ? "♪" : next.text.slice(0, 80) || "Line",
    });
    if (!made) return false;
  }
  return true;
}

/** The cards' data as `applyLines` compares it (a music stretch's text is empty, as in its data). */
export function lineDataOfCards(
  cards: readonly ChildSummary[],
  timing: (card: ChildSummary) => {
    start: number | null;
    text: string;
    words: LineData["words"];
  },
  music: (card: ChildSummary) => boolean,
): LineData[] {
  return cards.map((card) => {
    const t = timing(card);
    const isMusic = music(card);
    return { start: t.start, text: isMusic ? "" : t.text, music: isMusic, words: t.words };
  });
}

/** `applyLines` for a restore: text, start and word timing exactly as saved. */
function restore(
  lyricsCard: string,
  cards: readonly ChildSummary[],
  before: readonly LineData[],
  steps: readonly TextStep[],
  lines: readonly LineData[],
): boolean {
  for (const step of steps) {
    if (step.kind !== "keep" && step.kind !== "rewrite") continue;
    const card = cards[step.from];
    const was = before[step.from];
    const next = lines[step.to];
    if (!card || !was || !next) continue;
    const cardId = card.meta.id;
    if (was.music !== next.music || was.text !== next.text)
      userCall(`card.${LINE}.setText`, { cardId, value: next.music ? "" : next.text });
    const sameWords = JSON.stringify(was.words) === JSON.stringify(next.words);
    if (stampOf(was.start) === stampOf(next.start) && sameWords && was.text === next.text) continue;
    if (next.start === null) {
      userCall(`card.${LINE}.clearStamp`, { cardIds: [cardId] });
      if (next.words.length > 0)
        lineCommands.setWords([cardId], [next.words as unknown as JsonValue]);
    } else {
      lineCommands.setTiming(cardId, {
        start: next.start,
        text: next.music ? "" : next.text,
        words: next.words,
      });
    }
  }
  for (const step of steps)
    if (step.kind === "delete") {
      const card = cards[step.from];
      if (card) lineCommands.delete(card.meta.id);
    }
  for (const step of steps) {
    if (step.kind !== "add") continue;
    const next = lines[step.to];
    if (!next) continue;
    const made = createCard({
      parentId: lyricsCard,
      type: LINE,
      data: next,
      index: step.to,
      title: next.music ? "♪" : next.text.slice(0, 80) || "Line",
    });
    if (!made) return false;
  }
  return true;
}
