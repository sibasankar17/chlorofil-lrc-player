/**
 * The Line panel of the timeline: the line the next stamp (L) sets, and everything done to one
 * line. Text and start go through the review's own edits (its undo and its Draft), like the word
 * edits; splitting, joining, moving, inserting and deleting change the lyrics card's lines (cards
 * made, moved or deleted: the shell's undo, Ctrl+Z once the review has nothing of its own to undo).
 */
import type { ChildSummary } from "@chlorofil-os/core";
import {
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Merge,
  Plus,
  Scissors,
  Stamp,
  TextCursorInput,
  Trash2,
} from "lucide-react";
import { useRef, useState } from "react";
import { formatStamp, parseStamp, type WordTiming } from "../music/data";
import { type LineTiming, retext, setLineStart } from "../lyrics/wordEdits";
import { lineCommands } from "../player/engine";
import { LINE } from "../types/names";
import { createCard, userCallSync } from "../workspace";
import { Button, IconButton } from "./ui";

const FIELD =
  "rounded border border-input bg-background px-2 py-1 font-mono text-xs text-foreground disabled:opacity-50";
const KBD = "rounded border border-current/40 px-1 text-[10px] leading-none opacity-80";

const tokens = (text: string): string[] => text.split(/\s+/).filter(Boolean);

/** A time typed as mm:ss.cc, m:ss or seconds; null when it is none of those. */
function typed(value: string): number | null {
  const text = value.trim();
  return /^\d+(\.\d+)?$/.test(text) ? Number(text) : parseStamp(text);
}

/** One line as the panel needs it: its card and its timing as the review shows it (draft or card). */
export interface PanelLine {
  readonly card: ChildSummary;
  readonly timing: LineTiming;
  readonly music: boolean;
}

/** Moves card `id` to `index` among the lyrics card's other lines; whether it moved. */
function moveCard(lyricsCard: string, id: string, index: number): boolean {
  return (
    userCallSync("workspace.card.move", {
      cardId: id,
      newParentId: lyricsCard,
      index,
    }) !== null
  );
}

/**
 * The lines in time order: each untimed line goes along with the timed line above it (lines
 * before the first timed one stay first). Returns the ids in the new order.
 */
function timeOrder(lines: readonly PanelLine[]): string[] {
  const groups: { start: number; ids: string[] }[] = [{ start: -1, ids: [] }];
  for (const line of lines) {
    const start = line.timing.start;
    if (start === null) groups[groups.length - 1]?.ids.push(line.card.meta.id);
    else groups.push({ start, ids: [line.card.meta.id] });
  }
  return groups
    .map((group, at) => ({ ...group, at }))
    .sort((a, b) => a.start - b.start || a.at - b.at)
    .flatMap((group) => group.ids);
}

export function LineEditor({
  lines,
  at,
  lyricsCard,
  suggestion,
  playhead,
  live,
  readOnly,
  drafting,
  onEdit,
  onStamp,
  onUseSuggestion,
  onSelect,
  onCheckpoint,
  onStructure,
}: {
  /** All lines in the lyrics card's order. */
  lines: readonly PanelLine[];
  /** The place in `lines` of the line being edited. */
  at: number;
  /** The lyrics card the lines live in (where split, insert and move work). */
  lyricsCard: string | undefined;
  /** The suggested start for this line (from the vocals' pauses), if any. */
  suggestion: number | undefined;
  playhead: number;
  live: boolean;
  readOnly: boolean;
  /** Draft on: only text and start edits (they go into the draft); the others wait for Save. */
  drafting: boolean;
  /** Changes this line's timing as one step of the review's undo (and into its draft). */
  onEdit: (change: (timing: LineTiming) => LineTiming | null) => void;
  /** Stamp line = now (L): this line starts at the playhead less the delay; then the next line. */
  onStamp: () => void;
  onUseSuggestion: () => void;
  /** Makes another line the one being edited and stamped. */
  onSelect: (id: string) => void;
  /** Saves the lines as a version before a change to many of them. */
  onCheckpoint: (label: string) => void;
  /** Lines were made, moved or deleted: the review's own undo steps no longer fit. */
  onStructure: () => void;
}) {
  const textRef = useRef<HTMLInputElement>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const line = lines[at];
  if (!line) return null;
  const { card, timing, music } = line;
  const id = card.meta.id;
  const next = lines[at + 1];
  const nextStart = next?.timing.start ?? null;
  // Lines are made, moved and deleted on the cards: not with Draft on, and not while read-only.
  const locked = readOnly || drafting || !lyricsCard;
  const lockedWhy = readOnly
    ? "Read-only"
    : drafting
      ? "Save or discard the draft and turn Draft off to change the lines themselves"
      : !lyricsCard
        ? "No lyrics card"
        : "";

  const setText = (value: string) => {
    if (value.trim() === timing.text) return;
    if (value.trim() === "" || /^[~♪\s]+$/.test(value)) {
      // An empty line is a music stretch: the line's own action makes it one.
      if (drafting) return;
      lineCommands.setText(id, "");
      onStructure();
      return;
    }
    onEdit((now) => retext(now, value));
  };
  const setStart = (value: string) => {
    if (value.trim() === "") {
      if (timing.start === null || drafting) return;
      lineCommands.clear(id);
      onStructure();
      return;
    }
    const to = typed(value);
    if (to !== null) onEdit((now) => setLineStart(now, to));
  };

  /** Cuts the text at the caret: the second half becomes the next line. */
  const split = () => {
    const input = textRef.current;
    if (!input || !lyricsCard) return;
    const caret = input.selectionStart ?? input.value.length;
    const first = input.value.slice(0, caret).trim();
    const second = input.value.slice(caret).trim();
    if (first === "" || second === "") return;
    // Word timing goes along when the words are the text's words, one for one.
    const cut = tokens(first).length;
    const aligned = timing.words.length === tokens(input.value).length;
    const wordsA: readonly WordTiming[] = aligned ? timing.words.slice(0, cut) : [];
    const wordsB: readonly WordTiming[] = aligned ? timing.words.slice(cut) : [];
    // The second half starts at its first word, else at the playhead when it is inside this line.
    const inside =
      live &&
      timing.start !== null &&
      playhead > timing.start &&
      (nextStart ?? Infinity) > playhead;
    const startB = wordsB[0]?.start ?? (inside ? playhead : null);
    lineCommands.setTiming(id, {
      start: timing.start,
      text: first,
      words: wordsA,
    });
    const made = createCard({
      parentId: lyricsCard,
      type: LINE,
      data: {
        start: startB === null ? null : Math.round(startB * 100) / 100,
        text: second,
        music: false,
        words: wordsB,
      },
      index: at + 1,
      title: second.slice(0, 80),
    });
    onStructure();
    if (made) onSelect(made);
  };

  /** Joins the next line onto this one (its words too when both lines have them). */
  const merge = () => {
    if (!next || music || next.music) return;
    const both = timing.words.length > 0 && next.timing.words.length > 0;
    lineCommands.setTiming(id, {
      start: timing.start,
      text: `${timing.text} ${next.timing.text}`.trim(),
      words: both ? [...timing.words, ...next.timing.words] : [],
    });
    lineCommands.delete(next.card.meta.id);
    onStructure();
  };

  const move = (by: -1 | 1) => {
    if (!lyricsCard) return;
    if (moveCard(lyricsCard, id, at + by)) onStructure();
  };

  /** A new line below this one, starting at the playhead when it is past this line. */
  const insert = (above: boolean) => {
    if (!lyricsCard) return;
    // Above: the new line is sung where this one was thought to start; this line moves on (its
    // start and its word timing no longer fit: it waits for its stamp). Below: at the playhead
    // when that is past this line.
    const start = above
      ? timing.start
      : live && timing.start !== null && playhead > timing.start
        ? Math.round(playhead * 100) / 100
        : null;
    const made = createCard({
      parentId: lyricsCard,
      type: LINE,
      data: { start, text: "New line", music: false, words: [] },
      index: above ? at : at + 1,
      title: "New line",
    });
    if (made && above && timing.start !== null)
      userCallSync(`card.${LINE}.clearStamp`, { cardIds: [id] });
    onStructure();
    if (!made) return;
    onSelect(made);
    // The new line's text, selected for typing over.
    window.setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Line text"]');
      input?.focus();
      input?.select();
    }, 50);
  };

  const remove = () => {
    const then = next?.card.meta.id ?? lines[at - 1]?.card.meta.id;
    lineCommands.delete(id);
    onStructure();
    if (then) onSelect(then);
  };

  /** Puts every line in time order (moves only the lines out of place). */
  const sortByTime = () => {
    if (!lyricsCard) return;
    const want = timeOrder(lines);
    const now = lines.map((item) => item.card.meta.id);
    onCheckpoint("Before sorting lines by time");
    want.forEach((lineId, index) => {
      if (now[index] === lineId) return;
      if (!moveCard(lyricsCard, lineId, index)) return;
      now.splice(now.indexOf(lineId), 1);
      now.splice(index, 0, lineId);
    });
    onStructure();
  };
  const outOfOrder = timeOrder(lines).some(
    (lineId, index) => lines[index]?.card.meta.id !== lineId,
  );

  const submit =
    (commit: (value: string) => void, shown: string) =>
    (e: React.FocusEvent<HTMLInputElement> | React.KeyboardEvent<HTMLInputElement>) => {
      const input = e.currentTarget;
      if ("key" in e) {
        if (e.key === "Escape") {
          input.value = shown;
          input.blur();
        } else if (e.key === "Enter") input.blur();
        return;
      }
      if (input.value !== shown) commit(input.value);
    };

  const step = (by: -1 | 1) => {
    const to = lines[at + by];
    if (to) onSelect(to.card.meta.id);
  };

  const startText = timing.start === null ? "" : formatStamp(timing.start);
  return (
    <section
      id="lyrics-line"
      aria-label="Line"
      className="flex flex-col gap-1.5 rounded-lg border border-border bg-card/80 p-2 text-xs text-muted-foreground"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="w-16 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-primary">
          <TextCursorInput /> Line
        </h3>
        <IconButton label="Line before" disabled={at <= 0} onClick={() => step(-1)}>
          <ChevronLeft className="h-4 w-4" />
        </IconButton>
        <span className="min-w-[4.5rem] text-center tabular-nums">
          {at + 1} / {lines.length}
        </span>
        <IconButton label="Line after" disabled={at >= lines.length - 1} onClick={() => step(1)}>
          <ChevronRight className="h-4 w-4" />
        </IconButton>
        {music ? (
          <span className="w-full min-w-0 basis-full flex-1 px-2 text-sm text-foreground sm:w-auto sm:min-w-[12rem] sm:basis-auto">♪ music</span>
        ) : (
          <input
            key={`${id}:${timing.text}`}
            ref={textRef}
            className={`${FIELD} w-full min-w-0 basis-full flex-1 font-sans text-sm sm:w-auto sm:min-w-[12rem] sm:basis-auto`}
            defaultValue={timing.text}
            disabled={readOnly}
            aria-label="Line text"
            title="Enter applies, Esc puts it back. Same number of words: the words keep their timing"
            onBlur={submit(setText, timing.text)}
            onKeyDown={submit(setText, timing.text)}
          />
        )}
        <input
          key={`${id}:${startText}`}
          className={`${FIELD} w-[5.25rem] sm:w-24`}
          defaultValue={startText}
          placeholder="not timed"
          disabled={readOnly}
          aria-label="Line start (mm:ss.cc or seconds; empty clears it)"
          title="Line start: mm:ss.cc or seconds; empty clears it"
          onBlur={submit(setStart, startText)}
          onKeyDown={submit(setStart, startText)}
        />
        {suggestion !== undefined && (
          <Button
            size="sm"
            disabled={readOnly}
            onClick={onUseSuggestion}
            title="Use the suggested start (from the vocals' pauses) for this line, then go to the next line"
          >
            ≈ {formatStamp(suggestion)}
          </Button>
        )}
        <Button
          size="sm"
          variant="primary"
          disabled={!live || readOnly}
          onClick={onStamp}
          title={
            live
              ? "This line starts now (the playhead less the delay); then the next line [L]"
              : "Play this song first: a stamp is the playhead's time"
          }
        >
          <Stamp className="h-4 w-4" /> Stamp = now <kbd className={`${KBD} hidden sm:inline-flex`}>L</kbd>
        </Button>
        <button
          type="button"
          aria-expanded={actionsOpen}
          onClick={() => setActionsOpen((open) => !open)}
          className="ml-auto inline-flex shrink-0 items-center gap-1 rounded border border-border bg-secondary px-2 py-1 text-xs font-medium text-secondary-foreground sm:hidden"
        >
          {actionsOpen ? "Less" : "More"}
          {actionsOpen ? (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden />
          )}
        </button>
      </div>
      <div
        className={`${
          actionsOpen ? "flex" : "hidden sm:flex"
        } flex-wrap items-center gap-1.5 sm:pl-[4.5rem]`}
      >
        {!music && (
          <>
            <Button
              size="sm"
              disabled={locked}
              onClick={split}
              title={
                lockedWhy ||
                "Click in the text where the line breaks, then Split: the second half becomes the next line (with its words when the line is word-synced)"
              }
            >
              <Scissors className="h-3.5 w-3.5" /> Split at cursor
            </Button>
            <Button
              size="sm"
              disabled={locked || !next || next.music}
              onClick={merge}
              title={lockedWhy || "Joins the next line onto this one"}
            >
              <Merge className="h-3.5 w-3.5" /> Join next
            </Button>
          </>
        )}
        <Button
          size="sm"
          disabled={locked || at <= 0}
          onClick={() => move(-1)}
          title={lockedWhy || "Moves this line one place up (its time stays)"}
        >
          <ArrowUp className="h-3.5 w-3.5" /> Up
        </Button>
        <Button
          size="sm"
          disabled={locked || at >= lines.length - 1}
          onClick={() => move(1)}
          title={lockedWhy || "Moves this line one place down (its time stays)"}
        >
          <ArrowDown className="h-3.5 w-3.5" /> Down
        </Button>
        <Button
          size="sm"
          disabled={locked}
          onClick={() => insert(true)}
          title={
            lockedWhy ||
            "Adds a line above this one, starting where this one starts; this line then waits for its new stamp (its word timing goes)"
          }
        >
          <Plus className="h-3.5 w-3.5" /> Insert above
        </Button>
        <Button
          size="sm"
          disabled={locked}
          onClick={() => insert(false)}
          title={
            lockedWhy || "Adds a line below this one (at the playhead when it is past this line)"
          }
        >
          <Plus className="h-3.5 w-3.5" /> Insert below
        </Button>
        <Button
          size="sm"
          disabled={locked}
          onClick={remove}
          title={lockedWhy || "Deletes this line"}
        >
          <Trash2 className="h-3.5 w-3.5" /> Delete
        </Button>
        <span className="ml-auto" />
        <Button
          size="sm"
          disabled={locked || !outOfOrder}
          onClick={sortByTime}
          title={
            lockedWhy ||
            (outOfOrder
              ? "Puts all lines in the order of their times (an untimed line stays below the line above it)"
              : "The lines are in time order")
          }
        >
          <ArrowDownWideNarrow className="h-3.5 w-3.5" /> Sort lines by time
        </Button>
      </div>
    </section>
  );
}
