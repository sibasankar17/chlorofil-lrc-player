/**
 * View parts several card types share: the host of a shell-owned layout, a song's lyrics read
 * from its cards, and the one line under the playhead.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CardQuery, FullContext, LayoutSpec } from "@chlorofil-os/core";
import { fromSummaries, type Line, lineAt } from "../lyrics/lrc";
import { FACT, numberFact, textFact } from "../music/data";
import { LINE, LYRICS } from "../types/names";
import { usePlayhead } from "./hooks";

/**
 * A shell layout (ChloroFilOS spec 03-views §3) of `ctx`'s card: the element is the shell's to
 * render and update; this only mounts it and mounts it anew when `spec` changes by value.
 */
export function Layout({ ctx, spec }: { ctx: FullContext; spec: LayoutSpec }) {
  const host = useRef<HTMLDivElement>(null);
  const key = JSON.stringify(spec);
  const { mountLayout } = ctx;
  useEffect(() => {
    if (!host.current) return;
    const layout = mountLayout(host.current, JSON.parse(key) as LayoutSpec);
    return () => {
      layout.unmount();
    };
  }, [mountLayout, key]);
  return <div ref={host} />;
}

/** One sung line with the words up to the playhead lit; a plain line when it has no word timing. */
export function ActiveLine({ line }: { line: Line }) {
  const word = usePlayhead(
    useCallback(
      (time: number) => {
        let found = -1;
        for (let i = 0; i < line.words.length; i++) {
          if ((line.words[i]?.start ?? Infinity) <= time) found = i;
        }
        return found;
      },
      [line],
    ),
  );
  if (line.words.length === 0) return <>{line.text}</>;
  return (
    <>
      {line.words.map((item, index) => (
        <span key={index} className={index <= word ? "text-primary" : "text-foreground/60"}>
          {item.text}{" "}
        </span>
      ))}
    </>
  );
}

/** The line under the playhead on one row; nothing between lines. */
export function CurrentLine({ lines, live }: { lines: readonly Line[]; live: boolean }) {
  const active = usePlayhead(
    useCallback((time: number) => (live ? lineAt(lines, time) : -1), [lines, live]),
  );
  const line = lines[active];
  if (!line) return null;
  return (
    <p className="truncate text-lg font-semibold">
      <ActiveLine line={line} />
    </p>
  );
}

/** What a song's lyrics card holds, as a view shows it. */
export interface SongLyrics {
  readonly lines: readonly Line[];
  /** Seconds the lines show later than their times (the lyrics card's offset). */
  readonly offset: number;
  /** The lyrics card's own transition; "" = the player's. */
  readonly transition: string;
}

const NO_LYRICS: SongLyrics = { lines: [], offset: 0, transition: "" };

/**
 * The lyrics of a song card: its `lyric-line` cards ordered by their time, and its lyrics card's
 * offset and transition, read through the view's read scope once and then on every change
 * (`watch` reports changes only).
 */
export function useSongLyrics(
  ctx: Pick<FullContext, "query" | "watch">,
  song: string | undefined,
): SongLyrics {
  const [lyrics, setLyrics] = useState<SongLyrics>(NO_LYRICS);
  const { watch, query } = ctx;
  useEffect(() => {
    if (song === undefined) {
      setLyrics(NO_LYRICS);
      return;
    }
    const lines: CardQuery = {
      types: [LINE],
      under: song,
      sort: [{ fact: FACT.start }],
      limit: 500,
    };
    const card: CardQuery = { types: [LYRICS], under: song, limit: 1 };
    const show = () => {
      const found = query(lines);
      const held = query(card);
      const facts = "items" in held ? held.items[0]?.summary.facts : undefined;
      setLyrics({
        lines: "items" in found ? fromSummaries(found.items) : [],
        offset: numberFact(facts, FACT.offset),
        transition: textFact(facts, FACT.transition),
      });
    };
    show();
    const offLines = watch(lines, show);
    const offCard = watch(card, show);
    return () => {
      offLines();
      offCard();
    };
  }, [watch, query, song]);
  return lyrics;
}
