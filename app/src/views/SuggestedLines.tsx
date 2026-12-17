/**
 * Suggested lines: one row per suggested line start (where the voice starts again after a rest,
 * from the vocal stem). Each row shows the line that starts there on the timeline (within 0.6 s),
 * or nothing. A line the lyrics text lacks (an alap, a hum the suggestions found): + above /
 * below adds it at a row and every line after it moves one row later, to the next suggested
 * time; × takes a row's line out and the lines below move one row earlier. The times stay, the
 * texts move. Nothing changes until "Apply to timeline": then only the changed rows change lines
 * (unchanged lines keep their cards and word timing).
 */
import type { ChildSummary } from "@chlorofil-os/core";
import {
  Check,
  EyeOff,
  Lightbulb,
  MapPinPlus,
  Play,
  Plus,
  RotateCcw,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { applyLines, lineDataOfCards, planLines } from "../lyrics/applyLines";
import { linePhrases, type VoiceLevels } from "../lyrics/lineSuggest";
import type { LineTiming } from "../lyrics/wordEdits";
import { formatStamp, type LineData } from "../music/data";
import { Badge, Button } from "./ui";

const HEADING =
  "inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-primary";
const OPEN_KEY = "lrc.review.suggestedOpen";
/** "auto": as many rows as the song has sung lines (the longest rests); else the shortest rest. */
/** A line starting within this many seconds of a row is that row's line. */
const NEAR = 0.6;
const RESTS = ["auto", 0.2, 0.35, 0.5, 0.75, 1, 1.5, 2] as const;
type Rest = (typeof RESTS)[number];

const isMusicText = (text: string) => /^[~♪\s]+$/.test(text) && text.trim() !== "";

/** A row: a suggested vocal point, an alap, or a point the user added. */
interface Row {
  readonly start: number;
  readonly end: number;
  readonly rest: number;
  readonly kind?: "alap" | "custom";
}

/**
 * The manual sync in progress, kept in this browser per lyrics card until applied or reset: a
 * reload, leaving the page or another change elsewhere never loses it.
 */
interface Draft {
  /** auto: "time" when the song looks synced (most timed lines on a point), else "order". */
  readonly fill: "auto" | "order" | "time";
  readonly rest: Rest;
  /** Points the user added (seconds). */
  readonly added: readonly number[];
  /** Suggested points the user hid (their start, seconds). */
  readonly hidden: readonly number[];
  /** The rows' texts as edited; null: as filled. */
  readonly edited: readonly string[] | null;
}

const EMPTY: Draft = { fill: "auto", rest: "auto", added: [], hidden: [], edited: null };
const draftKeyOf = (key: string | undefined) => (key ? `lrc.suggested.draft.${key}` : null);

function loadDraft(key: string | undefined): Draft {
  const at = draftKeyOf(key);
  if (!at) return EMPTY;
  try {
    const kept = JSON.parse(localStorage.getItem(at) ?? "null") as Partial<Draft> | null;
    if (!kept || typeof kept !== "object") return EMPTY;
    const numbers = (v: unknown) =>
      Array.isArray(v) ? v.filter((n): n is number => typeof n === "number") : [];
    return {
      fill: kept.fill === "time" || kept.fill === "order" ? kept.fill : "auto",
      rest: RESTS.find((r) => r === kept.rest) ?? "auto",
      added: numbers(kept.added),
      hidden: numbers(kept.hidden),
      edited: Array.isArray(kept.edited)
        ? kept.edited.map((t) => (typeof t === "string" ? t : ""))
        : null,
    };
  } catch {
    return EMPTY;
  }
}

/** Whether the draft holds anything of the user's (else nothing to keep or lose). */
const isDirty = (d: Draft) => d.edited !== null || d.added.length > 0 || d.hidden.length > 0;

export function SuggestedLines({
  lines,
  timingOf,
  isMusic,
  voice,
  lyricsCard,
  readOnly,
  drafting,
  live,
  playhead,
  onPlay,
  onApplied,
  onCheckpoint,
  draftKey,
}: {
  /** The lyrics card's line cards, in its order. */
  lines: readonly ChildSummary[];
  /** A line's timing as the review shows it. */
  timingOf: (line: ChildSummary) => LineTiming;
  isMusic: (line: ChildSummary) => boolean;
  /** The vocal stem's level (none before Separate vocals / Word sync). */
  voice: VoiceLevels | null | undefined;
  lyricsCard: string | undefined;
  readOnly: boolean;
  drafting: boolean;
  live: boolean;
  playhead: number;
  /** Plays from `start` to `end`. */
  onPlay: (start: number, end: number) => void;
  /** The lines changed (the review's own undo steps no longer fit). */
  onApplied: () => void;
  /** Saves the lines as a version (before applying). */
  onCheckpoint: (label: string) => void;
  /** Where the draft is kept (the lyrics card's id). */
  draftKey: string | undefined;
}) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) === "1");
  const [draft, setDraftState] = useState<Draft>(() => loadDraft(draftKey));
  /** The draft's earlier states, for Undo (this page only). */
  const [past, setPast] = useState<readonly Draft[]>([]);
  // The draft follows the lyrics card (another song: its own draft).
  const [keyNow, setKeyNow] = useState(draftKey);
  if (keyNow !== draftKey) {
    setKeyNow(draftKey);
    setDraftState(loadDraft(draftKey));
    setPast([]);
  }
  useEffect(() => {
    const at = draftKeyOf(draftKey);
    if (!at) return;
    if (isDirty(draft) || draft.fill !== "auto" || draft.rest !== "auto")
      localStorage.setItem(at, JSON.stringify(draft));
    else localStorage.removeItem(at);
  }, [draft, draftKey]);
  const update = (next: Draft) => {
    setPast((now) => [...now.slice(-99), draft]);
    setDraftState(next);
  };
  const undo = () => {
    const last = past[past.length - 1];
    if (!last) return;
    setPast(past.slice(0, -1));
    setDraftState(last);
  };
  const { rest, edited } = draft;
  const dirty = isDirty(draft);

  const sung = useMemo(() => lines.filter((line) => !isMusic(line)), [lines, isMusic]);
  // The phrases a line can start on: weak blips (instrument bleed) out, each alap one phrase.
  const found = useMemo(() => (voice ? linePhrases(voice) : []), [voice]);
  /**
   * The rows: every alap, and the sung phrases that start a line: the first one and the ones
   * after the chosen rests (auto: the longest rests, one row per sung line).
   */
  const rows = useMemo<Row[]>(() => {
    const alaps = found.filter((phrase) => phrase.kind === "alap");
    const [first, ...others] = found.filter((phrase) => phrase.kind !== "alap");
    let kept: typeof others = [];
    if (rest === "auto") {
      const longest = new Set(
        [...others].sort((a, b) => b.rest - a.rest).slice(0, Math.max(0, sung.length - 1)),
      );
      kept = others.filter((phrase) => longest.has(phrase));
    } else kept = others.filter((phrase) => phrase.rest >= rest);
    const hidden = (at: number) => draft.hidden.some((h) => Math.abs(h - at) < 0.005);
    const suggested: Row[] = [...alaps, ...(first ? [first] : []), ...kept]
      .filter((phrase) => !hidden(phrase.start))
      .map(({ start, end, rest: r, kind }) => ({ start, end, rest: r, ...(kind ? { kind } : {}) }));
    const added: Row[] = draft.added.map((start) => ({
      start,
      end: start,
      rest: 0,
      kind: "custom",
    }));
    const all = [...suggested, ...added].sort((a, b) => a.start - b.start);
    // A point the user added ends where the next row starts.
    return all.map((row, i) =>
      row.kind === "custom" ? { ...row, end: all[i + 1]?.start ?? row.start + 4 } : row,
    );
  }, [found, rest, sung.length, draft.hidden, draft.added]);

  // The timeline as it is: each row's line is the timed line starting nearest it (within NEAR s,
  // each line on one row at most). A row with no line is a place a line may be missing.
  const before = useMemo<LineData[]>(
    () => lineDataOfCards(lines, timingOf, isMusic),
    [lines, timingOf, isMusic],
  );
  const matched = useMemo(() => {
    const out: (number | null)[] = rows.map(() => null);
    const pairs: { row: number; line: number; d: number }[] = [];
    rows.forEach((row, r) => {
      before.forEach((line, l) => {
        if (line.start === null) return;
        const d = Math.abs(line.start - row.start);
        if (d <= NEAR) pairs.push({ row: r, line: l, d });
      });
    });
    pairs.sort((x, y) => x.d - y.d);
    const used = new Set<number>();
    for (const { row, line } of pairs) {
      if (out[row] !== null || used.has(line)) continue;
      out[row] = line;
      used.add(line);
    }
    return out;
  }, [rows, before]);
  /** Most timed sung lines already start on a point: the song is synced, rows show it as is. */
  const synced = useMemo(() => {
    const timed = before.filter((line) => !line.music && line.start !== null).length;
    const onPoint = matched.filter((l) => l !== null && before[l]?.music === false).length;
    return timed > 0 && onPoint / timed >= 0.6;
  }, [before, matched]);
  const fill = draft.fill === "auto" ? (synced ? "time" : "order") : draft.fill;
  const textOf = (l: number) => {
    const line = before[l];
    return !line ? "" : line.music ? "♪" : line.text;
  };

  const fromTimeline = useMemo(
    () => matched.map((l) => (l === null ? "" : textOf(l))),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- textOf reads `before`
    [matched, before],
  );
  /**
   * The song's sung lines in order, one per row (alap rows stay empty): the lines moved onto the
   * vocal points. Lines past the last row are kept, untimed.
   */
  const fromOrder = useMemo(() => {
    const queue = sung.map((line) => timingOf(line).text);
    const out = rows.map((row) => (row.kind === "alap" ? "" : (queue.shift() ?? "")));
    return [...out, ...queue];
  }, [rows, sung, timingOf]);
  /** The rows' texts (past the last row: texts pushed off it). */
  const texts = edited ?? (fill === "order" ? fromOrder : fromTimeline);
  const placed = texts.slice(0, rows.length);
  const unplaced = texts.slice(rows.length).filter((text) => text.trim() !== "");
  const change = (next: string[]) => update({ ...draft, edited: next });
  const setText = (i: number, value: string) => {
    const next = [...texts];
    while (next.length <= i) next.push("");
    next[i] = value;
    change(next);
  };
  /** The row whose text box takes the focus next (a row just inserted). */
  const [focusRow, setFocusRow] = useState<number | null>(null);
  /**
   * A line is missing at row i (the lyrics text lacks it, the voice is there): row i gets an
   * empty text to type it in, and every text from row i on moves one row later. The rows keep
   * their times; the last texts go past the last row (kept, untimed).
   */
  const insertAt = (i: number) => {
    change([...texts.slice(0, i), "", ...texts.slice(i)]);
    setFocusRow(i);
  };
  /**
   * A vocal point the suggestions missed, at `at` seconds (the playhead): a new row there, with
   * no line yet; the texts stay on their rows.
   */
  const addPoint = (at: number) => {
    const start = Math.round(at * 100) / 100;
    if (rows.some((row) => Math.abs(row.start - start) < 0.1)) return;
    const index = rows.filter((row) => row.start < start).length;
    update({
      ...draft,
      added: [...draft.added, start],
      edited: [...texts.slice(0, index), "", ...texts.slice(index)],
    });
    setFocusRow(index);
  };
  /** A point that is no line start (its row is empty): the row goes, the texts stay on theirs. */
  const hidePoint = (i: number) => {
    const row = rows[i];
    if (!row || (texts[i] ?? "").trim() !== "") return;
    const next = [...texts.slice(0, i), ...texts.slice(i + 1)];
    update(
      row.kind === "custom"
        ? {
            ...draft,
            added: draft.added.filter((a) => Math.abs(a - row.start) >= 0.005),
            edited: next,
          }
        : { ...draft, hidden: [...draft.hidden, row.start], edited: next },
    );
  };
  /** Back to the rows as filled: no added or hidden points, no edits. */
  const reset = () => update({ ...draft, added: [], hidden: [], edited: null });
  /** Row i's line goes (no line is sung here): every text below moves one row earlier. */
  const removeAt = (i: number) => change([...texts.slice(0, i), ...texts.slice(i + 1)]);

  // What the timeline becomes: a row's line takes the row's text (at the row's time when the
  // text moved there or changed; its own time when not), an emptied row's line goes, a filled
  // row with no line adds one at the row's time; lines on no row stay as they are; texts pushed
  // past the last row stay, untimed, at the end.
  const plan = useMemo(() => {
    if (fill === "order") {
      // The rows' texts at the rows' times (a line already there keeps its own time), the ♪
      // lines where they are (a ♪ row replaces one within a second of it), the rest untimed.
      const fromRows: LineData[] = rows.flatMap((row, r) => {
        const text = (texts[r] ?? "").trim();
        if (text === "") return [];
        const l = matched[r] ?? null;
        const own = l !== null && textOf(l) === text ? (before[l]?.start ?? row.start) : row.start;
        const music = isMusicText(text);
        return [{ start: own, text: music ? "" : text, music, words: [] }];
      });
      const musicRows = fromRows.filter((line) => line.music).map((line) => line.start ?? 0);
      const keptMusic = before.filter(
        (line) => line.music && !musicRows.some((at) => Math.abs(at - (line.start ?? -9)) < 1),
      );
      const timed = [...fromRows, ...keptMusic.filter((line) => line.start !== null)].sort(
        (a, b) => (a.start ?? 0) - (b.start ?? 0),
      );
      const untimed: LineData[] = [
        ...keptMusic.filter((line) => line.start === null),
        ...unplaced.map((text) => ({ start: null, text: text.trim(), music: false, words: [] })),
      ];
      return planLines(before, [...timed, ...untimed]);
    }
    const out: (LineData | null)[] = [...before];
    const added: LineData[] = [];
    rows.forEach((row, r) => {
      const text = (texts[r] ?? "").trim();
      const l = matched[r] ?? null;
      const music = isMusicText(text);
      const line: LineData = { start: row.start, text: music ? "" : text, music, words: [] };
      if (l === null) {
        if (text !== "") added.push(line);
        return;
      }
      if (text === "") out[l] = null;
      else if (text !== textOf(l)) out[l] = line;
    });
    const kept = out.filter((line): line is LineData => line !== null);
    for (const line of added) {
      const at = kept.findIndex((other) => other.start !== null && other.start > (line.start ?? 0));
      kept.splice(at < 0 ? kept.length : at, 0, line);
    }
    const pushedOff: LineData[] = unplaced.map((text) => ({
      start: null,
      text: text.trim(),
      music: false,
      words: [],
    }));
    return planLines(before, [...kept, ...pushedOff]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- textOf reads `before`
  }, [fill, rows, texts, matched, before, unplaced.join("\n")]);

  const apply = () => {
    if (!lyricsCard) return;
    onCheckpoint("Before applying suggested lines");
    applyLines(lyricsCard, lines, before, plan);
    // The draft is done: the rows now show the lines where they went.
    setDraftState({ ...draft, added: [], hidden: [], edited: null });
    setPast([]);
    onApplied();
  };

  /** Whether row i reads as its line on the timeline (nothing to apply there). */
  const onTimeline = (i: number) => {
    const l = matched[i] ?? null;
    return l !== null && (texts[i] ?? "").trim() === textOf(l);
  };
  const changedRows = rows.filter(
    (_, i) => (placed[i] ?? "").trim() !== (fromTimeline[i] ?? ""),
  ).length;
  const playing = live
    ? rows.findIndex(
        (row, i) => playhead >= row.start && playhead < (rows[i + 1]?.start ?? Infinity),
      )
    : -1;
  const locked = readOnly || drafting || !lyricsCard;

  return (
    <details
      id="lyrics-suggested"
      open={open}
      onToggle={(e) => {
        const now = e.currentTarget.open;
        setOpen(now);
        localStorage.setItem(OPEN_KEY, now ? "1" : "0");
      }}
      className="rounded-lg border border-border bg-card/40 p-2 text-sm"
    >
      <summary className="cursor-pointer px-1">
        <span className={HEADING}>
          <Lightbulb /> Suggested lines ({rows.length})
        </span>{" "}
        <span className="text-xs text-muted-foreground">
          manual sync: a row per vocal point · + above / below adds a line missing from the text
          (the lines after it move to the next points) · × takes a line off a point · then apply (a
          version is saved first)
        </span>
      </summary>
      {!voice ? (
        <p className="mt-2 px-1 text-xs text-muted-foreground">
          Needs the vocals: 2 · Separate vocals first.
        </p>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 px-1 text-xs text-muted-foreground">
            <label
              className="flex items-center gap-1"
              title={
                dirty
                  ? "Apply or reset your changes first: on other rows they would land on other times"
                  : "Lines in order: your lines move onto the vocal points, one per row, to fix with + and ×. At their times: each row shows the line starting there now"
              }
            >
              rows show
              <select
                value={fill}
                disabled={dirty}
                onChange={(e) =>
                  update({ ...draft, fill: e.target.value === "time" ? "time" : "order" })
                }
                aria-label="Rows show"
                className="rounded border border-input bg-background px-1 py-1 text-xs text-foreground"
              >
                <option value="order">
                  the lines in order (move them onto the vocal points)
                  {draft.fill === "auto" ? " · auto: not synced yet" : ""}
                </option>
                <option value="time">
                  the lines at their times now{draft.fill === "auto" ? " · auto: synced" : ""}
                </option>
              </select>
            </label>
            <label
              className="flex items-center gap-1"
              title={
                dirty
                  ? "Apply or reset your changes first: on other rows they would land on other times"
                  : "How long the voice rests before a new line: fewer or more vocal points"
              }
            >
              rest before a line
              <select
                value={String(rest)}
                disabled={dirty}
                onChange={(e) =>
                  update({
                    ...draft,
                    rest: e.target.value === "auto" ? "auto" : (Number(e.target.value) as Rest),
                  })
                }
                aria-label="Rest before a line"
                className="rounded border border-input bg-background px-1 py-1 text-xs text-foreground"
              >
                {RESTS.map((value) => (
                  <option key={String(value)} value={String(value)}>
                    {value === "auto"
                      ? `auto (${String(sung.length)} rows, one per line)`
                      : `≥ ${String(value)} s`}
                  </option>
                ))}
              </select>
            </label>
            <Button
              size="sm"
              disabled={!live || readOnly}
              onClick={() => addPoint(playhead)}
              title={
                live
                  ? "A line starts here and the suggestions missed it: a new row at the playhead"
                  : "Play this song first: the new point is the playhead's time"
              }
            >
              <MapPinPlus className="h-3.5 w-3.5" /> Point at playhead
            </Button>
            <Button
              size="sm"
              disabled={past.length === 0}
              onClick={undo}
              title="Undo the last change to the rows (their texts, added or hidden points)"
            >
              <Undo2 className="h-3.5 w-3.5" /> Undo
            </Button>
            <Button
              size="sm"
              disabled={!dirty}
              onClick={reset}
              title="Drop all changes to the rows: as they were filled (Undo brings them back)"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </Button>
            {dirty && (
              <span
                className="text-amber-400"
                title="Kept in this browser until you apply or reset: a reload or leaving the page keeps it"
              >
                {changedRows} row{changedRows === 1 ? "" : "s"} changed · draft kept
              </span>
            )}
            {unplaced.length > 0 && (
              <Badge tone="warning">
                {unplaced.length} line{unplaced.length === 1 ? "" : "s"} pushed past the last row
                (kept, untimed)
              </Badge>
            )}
            <span className="ml-auto" />
            <Button
              variant="primary"
              size="sm"
              disabled={locked || plan.changed === 0}
              onClick={apply}
              title={
                drafting
                  ? "Save or discard the draft and turn Draft off first"
                  : "Adds, changes or moves the lines of the rows you changed; every other line stays as it is"
              }
            >
              <Check className="h-3.5 w-3.5" />
              {plan.changed > 0
                ? `Apply to timeline (${String(plan.changed)} change${plan.changed === 1 ? "" : "s"})`
                : "Timeline matches"}
            </Button>
          </div>
          <div className="divide-y divide-border/40">
            {rows.map((row, i) => {
              const end = rows[i + 1]?.start ?? row.end;
              const done = onTimeline(i);
              const changed = (placed[i] ?? "").trim() !== (fromTimeline[i] ?? "");
              return (
                <div
                  key={`${String(row.start)}:${String(i)}`}
                  className={`flex items-center gap-2 border-l-2 px-1 py-1 ${
                    changed ? "border-amber-400 bg-amber-500/5" : "border-transparent"
                  } ${i === playing ? "bg-muted/40" : ""}`}
                  title={
                    changed
                      ? `Changes on apply (now: ${(fromTimeline[i] ?? "") === "" ? "no line" : (fromTimeline[i] ?? "")})`
                      : undefined
                  }
                >
                  <button
                    type="button"
                    onClick={() => onPlay(row.start, end)}
                    title="Play this row"
                    className="flex min-w-[78px] items-center gap-1 font-mono text-xs text-amber-400 hover:underline"
                  >
                    <Play className="h-3 w-3" /> {formatStamp(row.start)}
                  </button>
                  {row.kind === "custom" ? (
                    <span className="w-12 text-right" title="A point you added">
                      <Badge tone="success">yours</Badge>
                    </span>
                  ) : row.kind === "alap" ? (
                    <span
                      className="w-12 text-right"
                      title={`A held, wordless vocal run (alap) to ${formatStamp(row.end)}: no lyric line unless you add one`}
                    >
                      <Badge tone="info">alap</Badge>
                    </span>
                  ) : (
                    <span
                      className="w-12 text-right font-mono text-[10px] text-muted-foreground"
                      title="Rest before this row"
                    >
                      {row.rest.toFixed(1)} s
                    </span>
                  )}
                  <input
                    value={placed[i] ?? ""}
                    onChange={(e) => setText(i, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                      e.preventDefault();
                      const to = i + (e.key === "ArrowUp" ? -1 : 1);
                      document
                        .querySelector<HTMLInputElement>(
                          `#lyrics-suggested input[data-row="${String(to)}"]`,
                        )
                        ?.focus();
                    }}
                    data-row={i}
                    disabled={readOnly}
                    placeholder={
                      changed
                        ? "type the missing line"
                        : row.kind === "alap"
                          ? `alap to ${formatStamp(row.end)} (no line; type one to add it)`
                          : "(no line here)"
                    }
                    ref={(el) => {
                      if (el && focusRow === i) {
                        el.focus();
                        setFocusRow(null);
                      }
                    }}
                    aria-label={`Line at ${formatStamp(row.start)}`}
                    className="min-w-0 flex-1 rounded border border-input bg-background px-2 py-1 text-sm text-foreground disabled:opacity-50"
                  />
                  {done && (
                    <span title="On the timeline at this time" className="text-emerald-400">
                      <Check className="h-3.5 w-3.5" />
                    </span>
                  )}
                  <span className="flex items-center gap-1">
                    <Button
                      size="sm"
                      disabled={readOnly}
                      onClick={() => insertAt(i)}
                      title="A line is missing here: a new line at this row's time; this row's line and all below move one row later (the times stay)"
                    >
                      <Plus className="h-3.5 w-3.5" /> above
                    </Button>
                    <Button
                      size="sm"
                      disabled={readOnly}
                      onClick={() => insertAt(i + 1)}
                      title="A line is missing after this one: a new line at the next row's time; the lines below move one row later (the times stay)"
                    >
                      <Plus className="h-3.5 w-3.5" /> below
                    </Button>
                    <Button
                      size="sm"
                      disabled={readOnly || (placed[i] ?? "").trim() !== ""}
                      onClick={() => hidePoint(i)}
                      title={
                        (placed[i] ?? "").trim() !== ""
                          ? "Only an empty row's point can go (× moves its line off first)"
                          : row.kind === "custom"
                            ? "Removes the point you added"
                            : "Not a line start: hides this point; the lines stay on their rows"
                      }
                    >
                      <EyeOff className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      disabled={readOnly || (placed[i] ?? "").trim() === ""}
                      onClick={() => removeAt(i)}
                      title="No line is sung here: this row's line goes, the lines below move one row earlier (the times stay)"
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </details>
  );
}
