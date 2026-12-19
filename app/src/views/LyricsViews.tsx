/**
 * The lyrics card's views. Full: the lyric editor of one song, over its `lyric-line` cards: get
 * the text in (what Navidrome already holds, LRCLIB on request, or paste), time
 * the lines in the sync editor (stamp the chosen line at the playhead and move on, as Musicolet's
 * lyric editor does), then word sync on the service, review of flagged words and publish as
 * `.lrc`. Every change is a line card's own action, so undo and history are the shell's. Settings:
 * this song's lyric offset and its own transition.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ChildSummary,
  type FullContext,
  isRefusal,
  type JsonValue,
  type LayoutSpec,
  type ThumbnailContext,
} from "@chlorofil-os/core";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  ListOrdered,
  Settings2,
  Table,
  MicOff,
  Pencil,
  RefreshCw,
  Search,
  Stamp,
  Upload,
  Wand2,
} from "lucide-react";
import { formatLrc, fromSummaries, lineDataOf, lineDataOfLrc } from "../lyrics/lrc";
import { applyLines, planLines } from "../lyrics/applyLines";
import { saveVersion } from "../lyrics/versions";
import { findLyrics } from "../lyrics/lrclib";
import { flagWords } from "../lyrics/flags";
import {
  fetchJob,
  fetchStems,
  fetchWords,
  type Job,
  publishLrc,
  startStems,
  startWordSync,
  type StemsState,
} from "../lyrics/service";
import { watchJobs } from "../lyrics/events";
import { TRANSITION_IDS, TRANSITIONS, type TransitionId } from "../lyrics/transitions";
import {
  FACT,
  formatLength,
  formatStamp,
  type LineData,
  numberFact,
  textFact,
} from "../music/data";
import { lineCommands } from "../player/engine";
import { isLocalSongId } from "../player/localAudio";
import { hasLocalStems, separateLocalSong } from "../player/localDsp";
import { runLocalWordSync } from "../player/localWordSync";
import { serverLyrics, type Song, startScan } from "../subsonic/api";
import { LINE } from "../types/names";
import type { LyricsData } from "../types/lyrics";
import { songAbove, userCall, useTree } from "../workspace";
import { Row, Section, Select, Slider } from "./controls";
import { useAudio } from "./hooks";
import { Layout } from "./parts";
import { subsonicSong } from "./SongViews";
import { forgetPeaks } from "./Waveform";
import { ReviewWords } from "./ReviewWords";
import { Badge, Button, Notice, ProgressBar, SectionTitle } from "./ui";

type LyricsContext = FullContext<LyricsData>;

const LINES_TABLE: LayoutSpec = {
  source: "children",
  layout: "table",
  options: {
    columns: [
      { ref: { fact: FACT.stamp }, label: "Time", edit: "setStart" },
      { ref: { fact: FACT.text }, label: "Line", edit: "setText" },
      { ref: { fact: FACT.worded }, label: "Words" },
    ],
  },
};

/** Lyric searches for the song, each opening in a new tab the user controls. */
function searchLinks(song: Song): readonly { label: string; href: string }[] {
  const about = [`"${song.title}"`, song.album, song.year].filter(Boolean).join(" ");
  const google = (extra: string) =>
    `https://www.google.com/search?q=${encodeURIComponent(`${about} ${extra}`)}`;
  return [
    { label: "Google · lyrics", href: google("lyrics") },
    { label: "Google · in English letters", href: google("lyrics in english") },
    {
      label: "lrclib · synced",
      href: `https://lrclib.net/search/${encodeURIComponent(`${song.title} ${song.artist ?? ""}`.trim())}`,
    },
  ];
}

/** `lines` with their words flagged for review (`flagWords` over the whole song). */
function flagged(lines: readonly LineData[]): LineData[] {
  const words = flagWords(lines.map((line) => line.words));
  return lines.map((line, index) => ({ ...line, words: words[index] ?? [] }));
}

/** Adds one `lyric-line` card per line under the lyrics card; the first refusal stops it and is returned. */
function addLines(ctx: LyricsContext, lines: readonly LineData[]): string | null {
  for (const line of lines) {
    const made = ctx.addChild(LINE, line, {
      title: line.music ? "♪" : line.text.slice(0, 80) || "Line",
      rename: false,
    });
    if (isRefusal(made)) return made.reason;
  }
  return null;
}

/** The lines Navidrome itself serves for a song (an `.lrc` beside the file, or embedded), as line data. */
async function navidromeLines(songId: string): Promise<LineData[]> {
  const lines = (await serverLyrics(songId).catch(() => null)) ?? [];
  return lineDataOfLrc(
    lines
      .map((line) =>
        line.start === undefined ? line.value : `[${formatStamp(line.start)}]${line.value}`,
      )
      .join("\n"),
  );
}

/**
 * A song without line cards takes, once, the lyrics Navidrome serves for the file. Returns whether
 * that look-up is still running.
 */
function useLyricsImport(ctx: LyricsContext, song: Song): boolean {
  const local = isLocalSongId(song.id);
  const [looking, setLooking] = useState(ctx.children.length === 0 && !ctx.readOnly && !local);
  const asked = useRef(false);
  useEffect(() => {
    if (!looking || asked.current || local) return;
    asked.current = true;
    void (async () => {
      const lines = await navidromeLines(song.id);
      if (lines.length > 0) {
        const refused = addLines(ctx, lines);
        ctx.notify(
          refused
            ? { level: "warning", text: refused }
            : {
                level: "success",
                text: `${String(lines.length)} lines imported from Navidrome`,
              },
        );
      }
      setLooking(false);
    })();
  }, [looking]); // eslint-disable-line react-hooks/exhaustive-deps -- once per mount of an empty song
  return looking;
}

/** Paste or type the lyrics of a song that has none: one line card per line on Apply. */
function PasteLyrics({
  ctx,
  song,
  duration,
}: {
  ctx: LyricsContext;
  song: Song;
  duration: number;
}) {
  const [text, setText] = useState("");
  const [finding, setFinding] = useState(false);
  const links = useMemo(() => searchLinks(song), [song]);
  const apply = () => {
    const refused = addLines(ctx, lineDataOfLrc(text));
    if (refused) ctx.notify({ level: "warning", text: refused });
  };
  const find = () => {
    setFinding(true);
    findLyrics({
      title: song.title,
      artist: song.artist ?? "",
      album: song.album ?? "",
      duration,
    })
      .then((hit) => {
        if (!hit) {
          ctx.notify({
            level: "info",
            text: "LRCLIB has no lyrics for this song",
          });
          return;
        }
        setText(hit.text);
        ctx.notify({
          level: "success",
          text: hit.synced
            ? "Synced lyrics found. Check them, then Add as lines."
            : "Lyrics found without times. Add as lines, then use Tap sync.",
        });
      })
      .catch((cause: unknown) => {
        ctx.notify({
          level: "warning",
          text: cause instanceof Error ? cause.message : "LRCLIB could not be reached",
        });
      })
      .finally(() => {
        setFinding(false);
      });
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Button
          variant="primary"
          disabled={finding || ctx.readOnly}
          title="Asks lrclib.net for this song's lyrics by its title, artist, album and length"
          onClick={find}
        >
          <Search className="h-4 w-4" /> {finding ? "Looking on LRCLIB…" : "Find synced lyrics"}
        </Button>
        <span className="text-muted-foreground">or paste them below.</span>
      </div>
      <textarea
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
        rows={12}
        spellCheck={false}
        placeholder="Paste or type the lyrics, one line per sung line. A pasted .lrc keeps its [mm:ss.xx] stamps."
        aria-label="Lyrics text"
        className="rounded-md border border-input bg-background px-3 py-2 font-mono text-sm"
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <Button variant="primary" disabled={text.trim() === "" || ctx.readOnly} onClick={apply}>
          Add as lines
        </Button>
        <span className="text-muted-foreground">Search the web:</span>
        {links.map((link) => (
          <a
            key={link.label}
            href={link.href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            {link.label} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
        ))}
      </div>
    </div>
  );
}

/**
 * Word sync: saves the song's lines to the service as `.lrc`, runs its aligner, and writes the
 * words it returns onto the line cards in one `setWords` call. Returns the job, whether it runs,
 * a failure to show, and the start.
 */
/** Seconds between a line's stamp and its first aligned word past which the words are not taken. */
const FAR_WORDS = 10;

function useWordSync(ctx: LyricsContext, song: Song, duration: number, lines: readonly ChildSummary[]) {
  const [job, setJob] = useState<Job>({ state: "none", log: [] });
  const [error, setError] = useState<string | null>(null);
  const active = job.state === "queued" || job.state === "running";
  // The timed part: from the first timed line to the last. The aligner spreads untimed lines
  // between timed ones but has nothing to place lines before the first or after the last, so
  // those wait (stamp them, then Word sync again).
  const timedPart = useMemo(() => {
    const timed = (line: ChildSummary) => typeof line.summary.facts?.[FACT.start] === "number";
    const first = lines.findIndex(timed);
    const last = lines.length - 1 - [...lines].reverse().findIndex(timed);
    return first < 0 ? [] : lines.slice(first, last + 1);
  }, [lines]);
  const latest = useRef({ lines, ctx });
  latest.current = { lines, ctx };

  /**
   * The service's last result onto the line cards: each aligned line goes to the next lyric line
   * with the same text (in lyrics order), so lines stamped meanwhile, or a page opened after the
   * job, change nothing about where the words land.
   */
  const finish = useCallback(() => {
    fetchWords(song)
      .then((doc) => {
        forgetPeaks(song.id);
        const aligned = flagged(lineDataOf(doc).filter((line) => !line.music));
        const cards = latest.current.lines.filter(
          (line) => line.summary.facts?.[FACT.music] !== true,
        );
        const norm = (text: string) =>
          text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
        const taken = new Set<number>();
        let at = 0;
        const ids: string[] = [];
        const words: JsonValue[] = [];
        let faraway = 0;
        for (const line of aligned) {
          const text = norm(line.text);
          const fits = (index: number) =>
            !taken.has(index) && norm(textFact(cards[index]?.summary.facts, FACT.text)) === text;
          let found = -1;
          for (let i = at; i < cards.length && found < 0; i++) if (fits(i)) found = i;
          for (let i = 0; i < at && found < 0; i++) if (fits(i)) found = i;
          const card = cards[found];
          if (!card) continue;
          taken.add(found);
          at = found + 1;
          // Words far from the line's own stamp were found in the wrong place (the last line of a
          // run has no next line to bound it): the line gets none, and loses any it had.
          const stamp = card.summary.facts?.[FACT.start];
          const first = line.words[0]?.start;
          const far =
            typeof stamp === "number" && first !== undefined && Math.abs(first - stamp) > FAR_WORDS;
          if (far) faraway += 1;
          ids.push(card.meta.id);
          words.push((far ? [] : line.words) as unknown as JsonValue);
        }
        if (ids.length === 0) {
          setError("The word sync result matches none of the lines (their text changed since).");
          return;
        }
        // The sync as it was is kept: a word sync result never loses it.
        saveVersion(
          latest.current.ctx.id,
          latest.current.lines,
          "Before a word sync result",
          true,
          latest.current.ctx.data.versions,
        );
        lineCommands.setWords(ids, words);
        const missed = aligned.length - ids.length;
        latest.current.ctx.notify({
          level: missed > 0 || faraway > 0 ? "warning" : "success",
          text: `Word timing added to ${String(ids.length - faraway)} lines${
            missed > 0 ? `; ${String(missed)} aligned lines no longer match a line's text` : ""
          }${
            faraway > 0
              ? `; ${String(faraway)} left without words: the aligner put them over ${String(FAR_WORDS)} s from their stamp (stamp the line after it, then Word sync again)`
              : ""
          }`,
        });
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "The word timing could not be read");
      });
  }, [song]);

  // The job's state comes over the service's event stream; one read when the view mounts shows a
  // job that was already running.
  const local = isLocalSongId(song.id);
  useEffect(() => {
    if (local) return;
    fetchJob(song)
      .then(setJob)
      .catch(() => undefined);
    return watchJobs((event) => {
      if (event.kind !== "align" || event.id !== song.id) return;
      setJob({ state: event.state, log: event.log });
      if (event.state === "done") finish();
    });
  }, [song, finish, local]);

  const start = () => {
    setError(null);
    if (local) {
      const inputs = timedPart.map((line) => {
        const startVal = line.summary.facts?.[FACT.start];
        return {
          id: line.meta.id,
          start: typeof startVal === "number" ? startVal : null,
          text: textFact(line.summary.facts, FACT.text),
          music: line.summary.facts?.[FACT.music] === true,
        };
      });
      if (inputs.length === 0) {
        setError("Stamp at least one line first so word sync knows where lines begin.");
        return;
      }
      setJob({ state: "running", log: ["Aligning words in browser…"] });
      void runLocalWordSync(song.id, inputs, duration)
        .then(({ aligned, usedVocals }) => {
          if (aligned.length === 0) {
            setJob({ state: "none", log: [] });
            setError("No lyric lines could be aligned. Stamp at least one sung line first.");
            return;
          }
          const withFlags = flagWords(aligned.map((item) => item.words));
          saveVersion(
            latest.current.ctx.id,
            latest.current.lines,
            "Before browser word sync",
            true,
            latest.current.ctx.data.versions,
          );
          const ids = aligned.map((item) => item.id);
          const wordsPayload = withFlags.map((words) => words as unknown as JsonValue);
          lineCommands.setWords(ids, wordsPayload);
          forgetPeaks(song.id);
          const totalWords = withFlags.reduce((sum, list) => sum + list.length, 0);
          setJob({ state: "none", log: [] });
          latest.current.ctx.notify({
            level: "success",
            text: `Aligned ${String(totalWords)} words across ${String(ids.length)} lines in browser${usedVocals ? " (using separated vocals)" : " (using mix waveform)"}`,
          });
        })
        .catch((cause: unknown) => {
          setJob({ state: "none", log: [] });
          setError(cause instanceof Error ? cause.message : "Browser word sync failed");
        });
      return;
    }
    startWordSync(song, formatLrc(fromSummaries(timedPart)))
      .then((started) => {
        setJob(started);
        if (started.state === "done") finish();
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "Word sync could not start");
      });
  };
  return { job, active, error, start, apply: finish };
}

/** Writes the song's lines to the library as `.lrc` and stamps the card; asks Navidrome to rescan. */
function usePublish(
  ctx: LyricsContext,
  song: Song,
  songCard: string,
  lines: readonly ChildSummary[],
) {
  const [busy, setBusy] = useState(false);
  const local = isLocalSongId(song.id);
  const publish = () => {
    const lrcText = formatLrc(fromSummaries(lines).filter((line) => line.start !== null));
    if (local) {
      const stem = (song.path ? song.path.replace(/\.[^.]+$/, "") : song.title) || "lyrics";
      const blob = new Blob([lrcText], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${stem}.lrc`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1000);
      userCall("card.song.markPublished", {
        cardId: songCard,
        at: new Date().toISOString(),
      });
      ctx.notify({ level: "success", text: `Downloaded ${stem}.lrc` });
      return;
    }
    setBusy(true);
    publishLrc(song, lrcText)
      .then((path) => {
        userCall("card.song.markPublished", {
          cardId: songCard,
          at: new Date().toISOString(),
        });
        ctx.notify({ level: "success", text: `Published to ${path}` });
        void startScan().catch(() => undefined);
      })
      .catch((cause: unknown) => {
        ctx.notify({
          level: "warning",
          text: cause instanceof Error ? cause.message : "The lyrics could not be published",
        });
      })
      .finally(() => {
        setBusy(false);
      });
  };
  return { busy, publish };
}

/** Tile: how far the song's lyrics are, from the summary. */
export function LyricsThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const { summary } = ctx;
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <span className="truncate text-muted-foreground">{summary.text}</span>
      {summary.progress !== undefined && (
        <ProgressBar value={summary.progress} label="Lines timed" />
      )}
    </div>
  );
}

const TRANSITION_NAMES: Partial<Record<string, string>> = {
  "": "The player's",
  ...Object.fromEntries(Object.entries(TRANSITIONS).map(([id, style]) => [id, style.name])),
};

/** Settings (the shell's Settings dialog): this song's lyric offset and its own transition. */
export function LyricsSettings({ ctx }: { ctx: LyricsContext }) {
  return (
    <Section title="This song's lyrics">
      <Row
        label="Offset"
        hint="Shows the lines later (+) or earlier (−) without changing their times"
      >
        <Slider
          value={ctx.data.offset ?? 0}
          min={-5}
          max={5}
          step={0.1}
          unit=" s"
          disabled={ctx.readOnly}
          onChange={(value) => ctx.callAction("setOffset", { value })}
        />
      </Row>
      <Row
        label="Transition"
        hint="How this song's words arrive and leave, over the player's choice"
      >
        <Select
          value={ctx.data.transition ?? ""}
          options={["", ...(TRANSITION_IDS as readonly TransitionId[])]}
          names={TRANSITION_NAMES}
          disabled={ctx.readOnly}
          onPick={(value) => ctx.callAction("setTransition", { value })}
        />
      </Row>
    </Section>
  );
}

/** Full view: the song it belongs to, the tools, then the sync editor (or the way to get text in). */
export function LyricsFull({ ctx }: { ctx: LyricsContext }) {
  const { children, id } = ctx;
  // Read again once the workspace tree has loaded (a direct link renders before it).
  const songId = useTree(() => songAbove(id)?.id ?? null);
  const above = useMemo(() => (songId === null ? null : songAbove(id)), [id, songId]);
  if (!above) return <Notice tone="warning">This lyrics card is not under a song.</Notice>;
  return (
    <Editor
      ctx={ctx}
      songCard={above.id}
      song={subsonicSong(above.title, above.data)}
      duration={above.data.duration}
      hasStems={above.data.stems === true}
      key={children.length === 0 ? "empty" : "lines"}
    />
  );
}

/** Bulk edit all lines of a song as text (.lrc format) after lyrics have been added. */
function BulkEditLyrics({
  ctx,
  lines,
  song,
  duration,
  onDone,
}: {
  ctx: LyricsContext;
  lines: readonly ChildSummary[];
  song: Song;
  duration: number;
  onDone: () => void;
}) {
  const shown = useMemo(() => fromSummaries(lines), [lines]);
  const original = useMemo(() => formatLrc(shown), [shown]);
  /** The cards as line data (a music stretch's text is empty, as in its data). */
  const before = useMemo<LineData[]>(
    () =>
      shown.map((line) => ({
        start: line.start,
        text: line.music ? "" : line.text,
        music: line.music,
        words: [...line.words],
      })),
    [shown],
  );
  const [text, setText] = useState(original);
  const [finding, setFinding] = useState(false);
  const links = useMemo(() => searchLinks(song), [song]);

  /** The steps from the cards to the text: unchanged lines keep their cards and word timing. */
  const plan = useMemo(() => planLines(before, lineDataOfLrc(text)), [text, before]);
  const changedLines = plan.changed;

  const apply = () => {
    saveVersion(ctx.id, lines, "Before editing as text", true, ctx.data.versions);
    if (!applyLines(ctx.id, lines, before, plan)) {
      ctx.notify({ level: "warning", text: "A line could not be added" });
      return;
    }
    ctx.notify({
      level: "success",
      text: `${String(changedLines)} line${changedLines === 1 ? "" : "s"} updated`,
    });
    onDone();
  };

  const find = () => {
    setFinding(true);
    findLyrics({
      title: song.title,
      artist: song.artist ?? "",
      album: song.album ?? "",
      duration,
    })
      .then((hit) => {
        if (!hit) {
          ctx.notify({
            level: "info",
            text: "LRCLIB has no lyrics for this song",
          });
          return;
        }
        setText(hit.text);
        ctx.notify({
          level: "success",
          text: hit.synced
            ? "Synced lyrics loaded from LRCLIB. Check them, then Apply."
            : "Unsynced lyrics loaded from LRCLIB. Apply to replace lines.",
        });
      })
      .catch((cause: unknown) => {
        ctx.notify({
          level: "warning",
          text: cause instanceof Error ? cause.message : "LRCLIB could not be reached",
        });
      })
      .finally(() => {
        setFinding(false);
      });
  };

  return (
    <section
      id="lyrics-text"
      aria-label="Edit lyrics as text"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <SectionTitle
          icon={<FileText />}
          title="1 · Edit lyrics as text"
          note="One line per row with its [mm:ss.xx] stamp; a row of just ♪ is a music break. Unchanged lines keep their word timing, also when lines around them are added, moved or deleted."
        />
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="secondary"
            disabled={finding || ctx.readOnly}
            onClick={find}
            title="Fetch lyrics from LRCLIB"
          >
            <Search className="h-4 w-4" /> {finding ? "Searching…" : "Look on LRCLIB"}
          </Button>
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={changedLines === 0 || text.trim() === "" || ctx.readOnly}
            onClick={apply}
            title="Changes only the lines that differ; the others keep their times and words"
          >
            {changedLines > 0
              ? `Apply ${String(changedLines)} change${changedLines === 1 ? "" : "s"}`
              : "No changes"}
          </Button>
        </div>
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={16}
        spellCheck={false}
        placeholder="Paste or edit the lyrics text here. Keeps [mm:ss.xx] timestamps."
        className="rounded-md border border-input bg-background p-3 font-mono text-xs leading-relaxed"
      />
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>Search the web:</span>
        {links.map((link) => (
          <a
            key={link.label}
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 hover:underline"
          >
            <span>{link.label}</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        ))}
      </div>
    </section>
  );
}

/**
 * Separate vocals for this song (the service's Demucs job): its state and output, started here;
 * once both tracks exist the song card is marked (`markStems`), for the player's karaoke switch.
 */
function useSeparation(song: Song, songCard: string, has: boolean) {
  const [stems, setStems] = useState<StemsState>({
    state: "none",
    log: [],
    files: [],
  });
  const [error, setError] = useState<string | null>(null);
  const [progressText, setProgressText] = useState<string | null>(null);
  // Whether the last look found both tracks: when they appear (a separation finished), the
  // waveform lanes read the new vocals and music.
  const wasDone = useRef<boolean | null>(null);
  const local = isLocalSongId(song.id);
  const read = useCallback(() => {
    if (local) {
      void hasLocalStems(song.id).then((exists) => {
        setStems({
          state: exists ? "done" : "none",
          log: [],
          files: exists ? ["vocals", "no_vocals"] : [],
        });
        if (exists && !has) userCall("card.song.markStems", { cardId: songCard, on: true });
        if (exists && wasDone.current === false) forgetPeaks(song.id);
        wasDone.current = exists;
      });
      return;
    }
    fetchStems(song)
      .then((found) => {
        setStems(found);
        const done = found.files.length === 2;
        if (done && !has) userCall("card.song.markStems", { cardId: songCard, on: true });
        if (done && wasDone.current === false) forgetPeaks(song.id);
        wasDone.current = done;
      })
      .catch(() => undefined);
  }, [song, songCard, has, local]);
  useEffect(() => {
    read();
    if (local) return;
    return watchJobs((event) => {
      if (event.kind === "stems" && event.id === song.id) read();
    });
  }, [read, song.id, local]);
  const start = () => {
    setError(null);
    if (local) {
      setStems({ state: "running", log: [], files: [] });
      setProgressText("Preparing audio…");
      void separateLocalSong(song.id, (p) => {
        setProgressText(p.message);
      })
        .then(() => {
          setProgressText(null);
          setStems({ state: "done", log: [], files: ["vocals", "no_vocals"] });
          userCall("card.song.markStems", { cardId: songCard, on: true });
          forgetPeaks(song.id);
        })
        .catch((cause: unknown) => {
          setProgressText(null);
          setStems({ state: "none", log: [], files: [] });
          setError(cause instanceof Error ? cause.message : "Browser vocal separation failed");
        });
      return;
    }
    startStems(song)
      .then(read)
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "The separation could not start");
      });
  };
  const done = has || stems.files.length === 2;
  const active = stems.state === "queued" || stems.state === "running";
  return { stems, done, active, error, progressText, start };
}

/**
 * The song's lyrics in one place: get the text (Navidrome, LRCLIB, paste, edit as
 * text), separate the vocals, stamp the lines, word sync, correct lines and words on the
 * timeline, publish. Every change is a card action (lines are this card's children).
 */
function Editor({
  ctx,
  songCard,
  song,
  duration,
  hasStems,
}: {
  ctx: LyricsContext;
  songCard: string;
  song: Song;
  duration: number;
  hasStems: boolean;
}) {
  const { children } = ctx;
  const audioState = useAudio();
  const live = audioState.songId === song.id;
  const looking = useLyricsImport(ctx, song);
  const sync = useWordSync(ctx, song, duration, children);
  const separation = useSeparation(song, songCard, hasStems);
  const publishing = usePublish(ctx, song, songCard, children);
  // The text section starts open for a song without lines (to add them), closed otherwise.
  const [textOpen, setTextOpen] = useState(ctx.children.length === 0);
  const timeline = useRef<HTMLDivElement>(null);
  const toTimeline = () => timeline.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  const flaggedWords = numberFact(ctx.summary.facts, FACT.flagged);
  const stamped = numberFact(ctx.summary.facts, FACT.stamped);
  const total = numberFact(ctx.summary.facts, FACT.lines);
  const empty = children.length === 0;
  return (
    <div className="flex w-full flex-col gap-4">
      {/* The timeline: lines, words, music stretches, corrections */}
      <div ref={timeline} className="scroll-mt-2">
        <ReviewWords
          lines={children}
          live={live}
          song={song}
          songCard={songCard}
          duration={duration}
          readOnly={ctx.readOnly}
          showTitle={false}
          separated={separation.done}
          lyricsCard={ctx.id}
          lineOrder={children.map((child) => child.meta.id)}
          versions={ctx.data.versions ?? []}
          last={
            <details className="rounded-lg border border-border bg-card p-3 text-sm">
              <summary className="cursor-pointer">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-primary">
                  <Settings2 /> Lyric settings
                </span>{" "}
                <span className="text-xs text-muted-foreground">
                  offset, transition and look for this song
                </span>
              </summary>
              <div className="mt-3">
                <LyricsSettings ctx={ctx} />
              </div>
            </details>
          }
          top={
            <>
              {/* The steps, in order, in three groups; each says what it needs */}
              <section
                id="lyrics-steps"
                aria-label="Steps"
                className="flex flex-col gap-2 rounded-lg border border-border bg-card/60 p-2.5"
              >
                {/* The song and where its lyrics stand, then the steps from text to a published .lrc */}
                <SectionTitle
                  icon={<ListOrdered />}
                  title="Steps"
                  note={
                    <button
                      type="button"
                      onClick={() => ctx.navigate(songCard)}
                      className="min-w-0 truncate text-left text-sm hover:underline"
                      title="Go to song card"
                    >
                      <span className="font-semibold text-foreground">{song.title}</span>
                      <span className="text-muted-foreground">
                        {" "}
                        · {song.artist} · {formatLength(duration)}
                      </span>
                    </button>
                  }
                  end={
                    <>
                      {total > 0 && (
                        <Badge tone={stamped === total ? "success" : "neutral"}>
                          {stamped} / {total} lines timed
                        </Badge>
                      )}
                      {flaggedWords > 0 && (
                        <Badge tone="warning">{flaggedWords} words to review</Badge>
                      )}
                      {separation.done && <Badge tone="info">Vocals separated</Badge>}
                    </>
                  }
                />
                <div className="flex flex-wrap items-end gap-x-5 gap-y-2">
                  <StepGroup label="Prepare">
                    <Button
                      variant={textOpen ? "primary" : "secondary"}
                      aria-expanded={textOpen}
                      onClick={() => setTextOpen(!textOpen)}
                      title={
                        empty
                          ? "Show or hide adding the lyrics: look them up or paste them"
                          : "Show or hide editing all lines at once as text"
                      }
                    >
                      <FileText className="h-4 w-4" /> 1 · {empty ? "Add text" : "Edit text"}
                      {empty ? "" : ` (${String(children.length)})`}
                      {textOpen ? (
                        <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                      )}
                    </Button>
                    <Button
                      variant={separation.done ? "secondary" : "primary"}
                      disabled={separation.done || separation.active || ctx.readOnly}
                      onClick={separation.start}
                      title={
                        isLocalSongId(song.id)
                          ? "Separates center vocals and karaoke music right in your browser (stored in IndexedDB)"
                          : "Splits the song into vocals and music on the service (a few minutes): the waveform, the music stretches and the player's karaoke"
                      }
                    >
                      <MicOff className="h-4 w-4" />{" "}
                      {separation.done
                        ? "2 · Vocals separated"
                        : separation.active
                          ? separation.progressText
                            ? `2 · ${separation.progressText}`
                            : "2 · Separating vocals…"
                          : "2 · Separate vocals"}
                    </Button>
                  </StepGroup>
                  <StepGroup label="Time">
                    <Button
                      variant="secondary"
                      onClick={toTimeline}
                      title="Play the song and press L on each line's first word; goes to the timeline"
                    >
                      <Stamp className="h-4 w-4" /> 3 · Stamp lines (L)
                    </Button>
                    <Button
                      disabled={sync.active || stamped === 0 || ctx.readOnly}
                      title={
                        stamped === 0
                          ? "Stamp at least one line first: word sync times the words from the lines' times"
                          : isLocalSongId(song.id)
                            ? "Aligns every word right in your browser using syllable weights & vocal energy peaks"
                            : "Times every word from the lines' times, on the service"
                      }
                      onClick={sync.start}
                    >
                      <Wand2 className="h-4 w-4" />{" "}
                      {sync.active ? "4 · Aligning words…" : "4 · Word sync"}
                    </Button>
                    {!isLocalSongId(song.id) && sync.job.state === "done" && (
                      <Button
                        disabled={ctx.readOnly}
                        onClick={sync.apply}
                        title="Puts the service's last word sync result onto the lines again (by their text): for a run that finished while no page was open, or after editing"
                      >
                        <RefreshCw className="h-4 w-4" /> Apply result
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      onClick={toTimeline}
                      title="Edit, split, move and delete lines and words on the timeline; goes to the timeline"
                    >
                      <Pencil className="h-4 w-4" /> 5 · Correct
                    </Button>
                  </StepGroup>
                  <div className="flex flex-col gap-1 sm:ml-auto">
                    <span className="px-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Finish
                    </span>
                    <Button
                      variant={stamped > 0 && stamped === total ? "primary" : "secondary"}
                      disabled={publishing.busy || stamped === 0 || ctx.readOnly}
                      title={
                        isLocalSongId(song.id)
                          ? "Downloads the timed lines as an .lrc file"
                          : "Writes the timed lines beside the song in the library as an .lrc file"
                      }
                      onClick={publishing.publish}
                    >
                      <Upload className="h-4 w-4" />{" "}
                      {isLocalSongId(song.id)
                        ? "6 · Download .lrc"
                        : publishing.busy
                          ? "Publishing…"
                          : "6 · Publish .lrc"}
                    </Button>
                  </div>
                </div>
              </section>

              {separation.error && <Notice tone="danger">{separation.error}</Notice>}
              {sync.error && <Notice tone="danger">{sync.error}</Notice>}

              {/* 1 · Text, shown or hidden by its step: add (no lines yet) or edit all lines */}
              {!textOpen ? null : empty ? (
                looking ? (
                  <p className="text-sm text-muted-foreground">Looking for lyrics in Navidrome…</p>
                ) : (
                  <PasteLyrics ctx={ctx} song={song} duration={duration} />
                )
              ) : (
                <BulkEditLyrics
                  ctx={ctx}
                  lines={children}
                  song={song}
                  duration={duration}
                  onDone={() => setTextOpen(false)}
                />
              )}
            </>
          }
          after={
            <>
              {!empty && (
                <details className="rounded-lg border border-border bg-card p-3 text-sm">
                  <summary className="cursor-pointer">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-primary">
                      <Table /> Lines as a table
                    </span>{" "}
                    <span className="text-xs text-muted-foreground">
                      select several to shift or clear their times
                    </span>
                  </summary>
                  <div className="mt-3 [&_input]:w-full [&_table]:table-fixed [&_th:nth-child(1)]:w-32 [&_th:nth-child(3)]:w-24">
                    <Layout ctx={ctx} spec={LINES_TABLE} />
                  </div>
                </details>
              )}
            </>
          }
        />
      </div>
    </div>
  );
}

/** A labelled group of step buttons. */
function StepGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="px-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}
