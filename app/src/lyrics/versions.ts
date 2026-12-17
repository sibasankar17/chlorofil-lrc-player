/**
 * Saved versions of a song's lines (point-in-time restore): the lyrics card keeps them in its
 * data (`saveVersion` / `deleteVersion`), so they go with the workspace and sync like any card
 * data. One is saved by hand, and one before every change to many lines at once (apply suggested
 * lines, edit as text, use suggestions, starts → first words, sort, a word sync result), so no
 * such change can lose the user's sync. Restoring saves the lines as they are first, so a restore
 * can be undone by restoring that one.
 */
import type { ChildSummary, JsonObject } from "@chlorofil-os/core";
import { FACT, type WordTiming } from "../music/data";
import { LYRICS } from "../types/names";
import type { LyricsVersion, VersionLine } from "../types/lyrics";
import { userCallSync } from "../workspace";
import { applyLines, planLines } from "./applyLines";

/** The lines as a version keeps them, from the line cards' summaries, in order. */
export function linesOfCards(cards: readonly ChildSummary[]): VersionLine[] {
  return cards.map(({ summary }) => {
    const facts = summary.facts ?? {};
    const start = facts[FACT.start];
    const music = facts[FACT.music] === true;
    const text = facts[FACT.text];
    return {
      start: typeof start === "number" ? start : null,
      text: music || typeof text !== "string" ? "" : text,
      music,
      words: (Array.isArray(facts[FACT.words]) ? facts[FACT.words] : []) as unknown as WordTiming[],
    };
  });
}

const same = (a: readonly VersionLine[], b: readonly VersionLine[]) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Saves the cards' lines as a version on the lyrics card; an automatic one is skipped when the
 * newest version already holds the same lines. Whether it was saved.
 */
export function saveVersion(
  lyricsCard: string | undefined,
  cards: readonly ChildSummary[],
  label: string,
  auto: boolean,
  versions: readonly LyricsVersion[] = [],
): boolean {
  if (!lyricsCard || cards.length === 0) return false;
  const lines = linesOfCards(cards);
  const newest = versions[versions.length - 1];
  if (auto && newest && same(newest.lines, lines)) return false;
  return (
    userCallSync(`card.${LYRICS}.saveVersion`, {
      cardId: lyricsCard,
      id: `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      label,
      auto,
      lines: lines as unknown as JsonObject[],
    }) !== null
  );
}

export function deleteVersion(lyricsCard: string, id: string): void {
  userCallSync(`card.${LYRICS}.deleteVersion`, { cardId: lyricsCard, id });
}

/** How many lines restoring `version` would change. */
export function restoreChanges(cards: readonly ChildSummary[], version: LyricsVersion): number {
  return planLines(linesOfCards(cards), version.lines, true).changed;
}

/**
 * Puts the song's lines back as `version` has them (text, start, word timing): unchanged lines
 * keep their cards. The lines as they are now are saved first ("Before restoring …").
 */
export function restoreVersion(
  lyricsCard: string,
  cards: readonly ChildSummary[],
  version: LyricsVersion,
  versions: readonly LyricsVersion[],
): boolean {
  saveVersion(lyricsCard, cards, `Before restoring “${version.label}”`, true, versions);
  const before = linesOfCards(cards);
  return applyLines(lyricsCard, cards, before, planLines(before, version.lines, true));
}
