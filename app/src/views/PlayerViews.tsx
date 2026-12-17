/**
 * The player card's views. Everything they change is an action on the card or one of the player
 * tools; the song shown is read through the card's reference (its title and facts, never its
 * data). On the stage: cover, seek bar, transport, cues, the A–B loop, and the ways to the stage
 * card (visualizer and lyrics), the sound card and the queue card. In the shell's bottom dock: one
 * row.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type CardRead,
  DOCK_POSITION_ATTR,
  type FullContext,
  isRefusal,
  type ThumbnailContext,
} from "@chlorofil-os/core";
import {
  AudioLines,
  AudioWaveform,
  ListMusic,
  Moon,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume2,
} from "lucide-react";
import type { Line } from "../lyrics/lrc";
import { FACT, formatLength, textFact } from "../music/data";
import { DEVICE } from "../player/device";
import { getPlayheadTime, playerCommands, seek, songCommands } from "../player/engine";
import { coverUrl } from "../subsonic/api";
import {
  type LyricAlign,
  type LyricFont,
  type LyricStyle,
  type PaletteName,
  SOURCES,
  type Visual,
} from "../player/sound";
import {
  soundsOn,
  type LoopState,
  type PlayMode,
  type PlayerData,
  type Repeat as RepeatMode,
} from "../types/player";
import { useAudio, usePlayhead } from "./hooks";
import { LYRICS, QUEUE, SOUND, STAGE } from "../types/names";
import { createCard, useCardOfType, usePlayerData, useQueue } from "../workspace";
import { Choice, Row, Section, Toggle } from "./controls";
import { CurrentLine, type SongLyrics, useSongLyrics } from "./parts";
import { Cover, IconButton } from "./ui";

const NEXT_REPEAT: Record<RepeatMode, RepeatMode> = { off: "all", all: "one", one: "off" };

type PlayerContext = FullContext<PlayerData>;

/** The song card the player has loaded, read through its reference; undefined when none resolves. */
function useNow(ctx: PlayerContext): CardRead | undefined {
  const { resolve, read } = ctx;
  const ref = ctx.data.now;
  const facts = (ctx.summary.facts ?? {}) as Record<string, unknown>;
  const songId = typeof facts["songId"] === "string" ? facts["songId"] : undefined;
  return useMemo(() => {
    if (ref) {
      const resolved = resolve(ref);
      if (resolved.state === "ok") return resolved.card;
    }
    if (songId) {
      const direct = read(songId);
      if (!isRefusal(direct)) return direct;
    }
    return undefined;
  }, [ref, resolve, read, songId, ctx.summary]); // eslint-disable-line react-hooks/exhaustive-deps -- the summary changes with the song's
}

interface StageProps {
  ctx: PlayerContext;
  now: CardRead | undefined;
  lyrics: SongLyrics;
  thumbnail?: boolean;
}

/** The seek bar with elapsed and total time; seeking moves the audio, it is not card state. */
export function SeekBar() {
  const { duration } = useAudio();
  const second = usePlayhead(useCallback((time: number) => Math.floor(time), []));
  const [dragTime, setDragTime] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const max = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const shown = dragTime ?? Math.min(second, max || second);
  const percent = max > 0 ? Math.min(100, Math.max(0, (shown / max) * 100)) : 0;

  const timeAt = (clientX: number): number => {
    const box = trackRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || max <= 0) return 0;
    const ratio = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    return ratio * max;
  };

  return (
    <div className="flex items-center gap-2 text-xs tabular-nums text-muted-foreground">
      <span className="w-10 text-right">{formatLength(Math.floor(shown))}</span>
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.max(1, Math.floor(max))}
        aria-valuenow={Math.min(Math.floor(shown), Math.max(1, Math.floor(max)))}
        aria-valuetext={formatLength(Math.floor(shown))}
        data-no-swipe
        onPointerDown={(event) => {
          if (event.button !== 0 || max <= 0) return;
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          draggingRef.current = true;
          setDragTime(timeAt(event.clientX));
        }}
        onPointerMove={(event) => {
          if (!draggingRef.current) return;
          setDragTime(timeAt(event.clientX));
        }}
        onPointerUp={(event) => {
          if (!draggingRef.current) return;
          draggingRef.current = false;
          const target = timeAt(event.clientX);
          setDragTime(null);
          seek(target);
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          setDragTime(null);
        }}
        onKeyDown={(event) => {
          if (max <= 0) return;
          const step = event.shiftKey ? 15 : 5;
          let next: number | null = null;
          if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = shown - step;
          else if (event.key === "ArrowRight" || event.key === "ArrowUp") next = shown + step;
          else if (event.key === "PageDown") next = shown - 15;
          else if (event.key === "PageUp") next = shown + 15;
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = max;
          if (next === null) return;
          event.preventDefault();
          seek(Math.min(max, Math.max(0, next)));
        }}
        className={`group relative flex h-6 min-w-0 flex-1 touch-none select-none items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          max > 0 ? "cursor-pointer" : "cursor-default opacity-50"
        }`}
      >
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
        </div>
        <span
          aria-hidden
          className={`pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-primary shadow-sm transition-transform ${
            dragTime !== null ? "scale-125" : "group-hover:scale-110"
          }`}
          style={{ left: `${percent}%` }}
        />
      </div>
      <span className="w-10">{formatLength(duration)}</span>
    </div>
  );
}

/** Sleep timer control with countdown badge and duration picker. */
function SleepTimerControl({ ctx }: { ctx: PlayerContext }) {
  const sleepUntil = ctx.data.sleepUntil ?? null;
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof sleepUntil !== "number") return;
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [sleepUntil]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  let label = "";
  if (sleepUntil === "track") {
    label = "track end";
  } else if (typeof sleepUntil === "number") {
    const remainingSec = Math.max(0, Math.ceil((sleepUntil - nowMs) / 1000));
    const m = Math.floor(remainingSec / 60);
    const s = remainingSec % 60;
    label = m > 0 ? `${String(m)}m` : `${String(s)}s`;
  }

  return (
    <div ref={ref} className="relative inline-flex items-center">
      <IconButton
        label={sleepUntil ? `Sleep timer: ${label}` : "Sleep timer"}
        active={Boolean(sleepUntil)}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Moon className="h-4 w-4" />
      </IconButton>
      {sleepUntil && (
        <span className="ml-1 inline-flex items-center gap-0.5 rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">
          <span>{label}</span>
          <button
            type="button"
            aria-label="Cancel sleep timer"
            onClick={() => ctx.callAction("setSleepTimer", { mode: "off" })}
            className="ml-0.5 text-primary/70 hover:text-primary"
          >
            ×
          </button>
        </span>
      )}
      {open && (
        <div
          className="absolute bottom-full mb-2 left-1/2 z-50 -translate-x-1/2 rounded-md border border-border bg-card p-1 shadow-lg text-xs"
          role="menu"
        >
          {[15, 30, 45, 60].map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                ctx.callAction("setSleepTimer", { minutes: m });
                setOpen(false);
              }}
              className="block w-full whitespace-nowrap rounded px-3 py-1.5 text-left hover:bg-muted"
            >
              {String(m)} minutes
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              ctx.callAction("setSleepTimer", { mode: "track" });
              setOpen(false);
            }}
            className="block w-full whitespace-nowrap rounded px-3 py-1.5 text-left hover:bg-muted"
          >
            End of track
          </button>
          {sleepUntil && (
            <button
              type="button"
              onClick={() => {
                ctx.callAction("setSleepTimer", { mode: "off" });
                setOpen(false);
              }}
              className="block w-full whitespace-nowrap rounded px-3 py-1.5 text-left text-destructive hover:bg-destructive/10"
            >
              Turn off
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Shuffle, previous, play / pause, next, repeat, sleep timer and volume: each one action or tool call. */
function Transport({ ctx }: { ctx: PlayerContext }) {
  const { shuffle, repeat, volume, now } = ctx.data;
  const { callAction } = ctx;
  const here = ctx.data.device === DEVICE;
  const together = ctx.data.mode === "together";
  const along = !here && soundsOn(ctx.data, DEVICE);
  const playing = ctx.data.playing && (here || along);
  const elsewhere = ctx.data.playing && !here && !along;
  const step = playerCommands.step;
  return (
    <div className="flex flex-wrap items-center justify-center gap-1">
      {elsewhere && !together && (
        <span className="mr-2 rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
          Playing on another device · Play to move it here
        </span>
      )}
      {elsewhere && together && (
        <span className="mr-2 rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
          Playing on another device · Play to play here too
        </span>
      )}
      {along && (
        <button
          type="button"
          onClick={() => callAction("leave", { device: DEVICE })}
          className="mr-2 rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground hover:bg-accent"
        >
          Playing here too · Stop here
        </button>
      )}
      <IconButton
        label="Shuffle"
        active={shuffle}
        onClick={() => callAction("setShuffle", { on: !shuffle })}
      >
        <Shuffle className="h-4 w-4" />
      </IconButton>
      <IconButton label="Previous" onClick={() => step(-1)}>
        <SkipBack className="h-5 w-5" />
      </IconButton>
      <IconButton
        label={playing ? "Pause" : "Play"}
        large
        disabled={!now}
        onClick={() =>
          elsewhere && together
            ? callAction("join", { device: DEVICE })
            : callAction(playing ? "pause" : "resume", playing ? {} : { device: DEVICE })
        }
      >
        {playing ? <Pause className="h-6 w-6" /> : <Play className="h-6 w-6" />}
      </IconButton>
      <IconButton label="Next" onClick={() => step(1)}>
        <SkipForward className="h-5 w-5" />
      </IconButton>
      <IconButton
        label={`Repeat: ${repeat}`}
        active={repeat !== "off"}
        onClick={() => callAction("setRepeat", { mode: NEXT_REPEAT[repeat] })}
      >
        {repeat === "one" ? <Repeat1 className="h-4 w-4" /> : <Repeat className="h-4 w-4" />}
      </IconButton>
      <SleepTimerControl ctx={ctx} />
      <label className="ml-2 flex items-center gap-1.5 text-muted-foreground">
        <Volume2 className="h-4 w-4" aria-hidden />
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(event) => callAction("setVolume", { value: Number(event.target.value) })}
          aria-label="Volume"
          className="h-1 w-24 cursor-pointer accent-primary"
        />
      </label>
    </div>
  );
}

/**
 * The loaded song's three hot cues: an empty one takes the playhead's time, a set one jumps to
 * it, its × clears it. Cues are the song card's (`card.song.setCue`).
 */
function Cues({ now }: { now: CardRead }) {
  const cues = (now.summary.facts?.[FACT.cues] ?? []) as (number | null)[];
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="mr-1 text-muted-foreground">Cues</span>
      {[0, 1, 2].map((slot) => {
        const at = cues[slot] ?? null;
        return (
          <span key={slot} className="inline-flex overflow-hidden rounded-full bg-muted">
            <button
              type="button"
              title={at === null ? "Set this cue at the playhead" : "Jump to this cue"}
              onClick={() => {
                if (at === null) songCommands.setCue(now.meta.id, slot, getPlayheadTime());
                else seek(at);
              }}
              className={`px-2.5 py-0.5 tabular-nums ${at === null ? "text-muted-foreground" : "font-medium text-primary"}`}
            >
              {at === null ? `Cue ${String(slot + 1)}` : formatLength(at)}
            </button>
            {at !== null && (
              <button
                type="button"
                aria-label={`Clear cue ${String(slot + 1)}`}
                onClick={() => {
                  songCommands.setCue(now.meta.id, slot, -1);
                }}
                className="px-1.5 text-muted-foreground hover:text-foreground"
              >
                ×
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}

/** A-B loop controls: set A, set B, toggle loop, clear loop. */
function LoopControls({ ctx }: { ctx: PlayerContext }) {
  const loop = ctx.data.loop;
  const a = loop?.a ?? null;
  const b = loop?.b ?? null;
  const active = loop?.active ?? false;

  const updateLoop = (patch: { a?: number; b?: number; active?: boolean }) => {
    const args: Record<string, number | boolean> = {};
    if (typeof patch.a === "number") args["a"] = patch.a;
    if (typeof patch.b === "number") args["b"] = patch.b;
    if (typeof patch.active === "boolean") args["active"] = patch.active;
    ctx.callAction("setLoop", args);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="mr-1 text-muted-foreground">A–B</span>
      <span className="inline-flex overflow-hidden rounded-full bg-muted">
        <button
          type="button"
          title={a === null ? "Set A at playhead" : `Jump to A (${formatLength(a)})`}
          onClick={() => {
            if (a === null) {
              updateLoop({ a: getPlayheadTime(), ...(b !== null ? { b } : {}) });
            } else {
              seek(a);
            }
          }}
          className={`px-2.5 py-0.5 tabular-nums ${a === null ? "text-muted-foreground" : "font-medium text-primary"}`}
        >
          {a === null ? "Set A" : `A ${formatLength(a)}`}
        </button>
        {a !== null && (
          <button
            type="button"
            title="Update A to playhead"
            aria-label="Update A to playhead"
            onClick={() => {
              updateLoop({ a: getPlayheadTime(), ...(b !== null ? { b } : {}) });
            }}
            className="border-l border-border/50 px-1.5 text-muted-foreground hover:text-foreground"
          >
            ↻
          </button>
        )}
      </span>
      <span className="inline-flex overflow-hidden rounded-full bg-muted">
        <button
          type="button"
          title={b === null ? "Set B at playhead" : `Jump to B (${formatLength(b)})`}
          onClick={() => {
            if (b === null) {
              updateLoop({ b: getPlayheadTime(), ...(a !== null ? { a } : {}) });
            } else {
              seek(b);
            }
          }}
          className={`px-2.5 py-0.5 tabular-nums ${b === null ? "text-muted-foreground" : "font-medium text-primary"}`}
        >
          {b === null ? "Set B" : `B ${formatLength(b)}`}
        </button>
        {b !== null && (
          <button
            type="button"
            title="Update B to playhead"
            aria-label="Update B to playhead"
            onClick={() => {
              updateLoop({ b: getPlayheadTime(), ...(a !== null ? { a } : {}) });
            }}
            className="border-l border-border/50 px-1.5 text-muted-foreground hover:text-foreground"
          >
            ↻
          </button>
        )}
      </span>
      {(a !== null || b !== null) && (
        <>
          <button
            type="button"
            aria-label="Toggle A-B loop"
            title={active ? "Disable A–B loop" : "Enable A–B loop"}
            onClick={() => updateLoop({ active: !active })}
            className={`rounded-full px-2.5 py-0.5 font-medium ${
              active
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground"
            }`}
          >
            Loop
          </button>
          <button
            type="button"
            title="Clear A–B loop"
            aria-label="Clear A-B loop"
            onClick={() => ctx.callAction("clearLoop", {})}
            className="px-1 text-muted-foreground hover:text-foreground"
          >
            ×
          </button>
        </>
      )}
    </div>
  );
}

/** Tile: renders the active Now Playing player in the main root card view. */
export function PlayerThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const storeData = usePlayerData();
  const summaryFacts = ctx.summary.facts;
  const songId = typeof summaryFacts?.["songId"] === "string" ? summaryFacts["songId"] : undefined;
  const songRef =
    typeof summaryFacts?.["songRef"] === "string" ? summaryFacts["songRef"] : undefined;

  const playerCtx = useMemo<PlayerContext>(() => {
    const facts = (summaryFacts ?? {}) as Record<string, unknown>;
    const data: PlayerData = storeData ?? {
      now: songRef ? { ref: songRef } : null,
      cursor: null,
      playing: facts["playing"] === true,
      device: typeof facts["device"] === "string" ? facts["device"] : "",
      shuffle: facts["shuffle"] === true,
      repeat: facts["repeat"] === "all" || facts["repeat"] === "one" ? facts["repeat"] : "off",
      volume: typeof facts["volume"] === "number" ? facts["volume"] : 1,
      source: facts["source"] === "music" || facts["source"] === "vocals" ? facts["source"] : "mix",
      visual: (typeof facts["visual"] === "string" ? facts["visual"] : "bars") as Visual,
      palette: (typeof facts["palette"] === "string" ? facts["palette"] : "aurora") as PaletteName,
      sparks: facts["sparks"] !== false,
      lyricStyle: (typeof facts["lyricStyle"] === "string"
        ? facts["lyricStyle"]
        : "sheet") as LyricStyle,
      transition: typeof facts["transition"] === "string" ? facts["transition"] : "typewriter",
      lyricFont: (typeof facts["font"] === "string" ? facts["font"] : "serif") as LyricFont,
      lyricAlign: (typeof facts["align"] === "string" ? facts["align"] : "center") as LyricAlign,
      lyricScale: typeof facts["scale"] === "number" ? facts["scale"] : 1,
      lyricUpper: facts["upper"] === true,
      lyricStamps: facts["stamps"] !== false,
      ...(facts["loop"] ? { loop: facts["loop"] as LoopState } : {}),
      ...(facts["sleepUntil"] !== undefined
        ? { sleepUntil: facts["sleepUntil"] as number | "track" | null }
        : {}),
    };
    return {
      ...ctx,
      data,
      readOnly: false,
    } as unknown as PlayerContext;
  }, [ctx, storeData, summaryFacts, songRef]);

  const now = useNow(playerCtx);
  const lyrics = useSongLyrics(ctx, now?.meta.id ?? songId);

  if (!now) {
    return (
      <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground">
        <AudioLines className="h-10 w-10 opacity-30" />
        <div className="flex flex-col gap-1">
          <p className="text-base font-semibold text-foreground">Nothing playing</p>
          <p className="text-xs">Pick a song from your music to start playback.</p>
        </div>
      </div>
    );
  }

  const statusLabel = ctx.summary.status?.label ?? (playerCtx.data.playing ? "Playing" : "Paused");

  return (
    <div className="flex w-full flex-col gap-2 pb-2">
      <div className="flex items-center justify-between px-3 pt-1">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
            statusLabel === "Playing"
              ? "bg-emerald-500/10 text-emerald-400"
              : "bg-muted text-muted-foreground"
          }`}
        >
          {statusLabel === "Playing" && (
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400"
            />
          )}
          <span>{statusLabel}</span>
        </span>
      </div>
      <Deck ctx={playerCtx} now={now} lyrics={lyrics} thumbnail />
    </div>
  );
}

/** Opens the loaded song's lyrics/waveform card (making one if needed), which opens at the seek location. */
function openWaveform(ctx: PlayerContext, songId: string): void {
  const found = ctx.query({ types: [LYRICS], under: songId, limit: 1 });
  const existing = "items" in found ? found.items[0]?.meta.id : undefined;
  const target =
    existing ??
    (ctx.readOnly
      ? undefined
      : (createCard({ parentId: songId, type: LYRICS, title: "Lyrics" }) ?? undefined));
  ctx.navigate(target ?? songId);
}

/** One row for the bottom dock: song, transport with seek, the current lyric line. */
function Strip({ ctx, now, lyrics }: StageProps) {
  const lines: readonly Line[] = lyrics.lines;
  const facts = now?.summary.facts;
  return (
    <div className="grid grid-cols-1 items-center gap-x-6 gap-y-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.2fr)]">
      <div className="flex min-w-0 items-center gap-3">
        <Cover
          src={coverUrl(textFact(facts, FACT.cover) || undefined, 128)}
          size="h-14 w-14"
          alt=""
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-semibold">
            {now?.meta.title ?? "Nothing playing"}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {[textFact(facts, FACT.artist), textFact(facts, FACT.album)]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        {now && (
          <IconButton
            label="Open waveform at seek location"
            onClick={() => openWaveform(ctx, now.meta.id)}
          >
            <AudioWaveform className="h-4 w-4" />
          </IconButton>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <Transport ctx={ctx} />
        <SeekBar />
      </div>
      <div className="hidden min-w-0 text-right md:block">
        <CurrentLine lines={lines} live />
      </div>
    </div>
  );
}

/** The ways to the cards that go with the player: the stage, the sound and the queue. */
function Links({ ctx }: { ctx: PlayerContext }) {
  const stage = useCardOfType(STAGE);
  const sound = useCardOfType(SOUND);
  const queue = useQueue();
  const links = [
    { id: stage, type: STAGE, title: "Stage", note: "visualizer and lyrics", icon: AudioWaveform },
    {
      id: sound,
      type: SOUND,
      title: "Sound",
      note: "speed, equaliser, filter",
      icon: SlidersHorizontal,
    },
    {
      id: queue?.id ?? null,
      type: QUEUE,
      title: "Queue",
      note: !queue || queue.count === 0 ? "empty" : `${String(queue.count)} songs`,
      icon: ListMusic,
    },
  ];
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      {links.map(({ id, type, title, note, icon: Icon }) =>
        id === null ? null : (
          <button
            key={type}
            type="button"
            onClick={() => ctx.navigate(id)}
            className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-left text-sm hover:bg-muted"
          >
            <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="font-semibold">{title}</span>
            <span className="min-w-0 truncate text-muted-foreground">{note}</span>
          </button>
        ),
      )}
    </div>
  );
}

/** The deck: cover and title, seek bar, transport, cues and loop, then the ways to the other cards. */
function Deck({ ctx, now, thumbnail }: StageProps) {
  const facts = now?.summary.facts;
  return (
    <div className={`flex w-full ${thumbnail ? "px-1" : ""} flex-col gap-4`}>
      <div className="flex items-center gap-4">
        <Cover
          src={coverUrl(textFact(facts, FACT.cover) || undefined, 300)}
          size={thumbnail ? "h-20 w-20" : "h-28 w-28"}
          alt=""
        />
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className={`truncate ${thumbnail ? "text-xl" : "text-2xl"} font-bold tracking-tight`}>
            {now?.meta.title ?? "Nothing playing"}
          </h3>
          <p className="truncate text-sm text-muted-foreground">
            {[textFact(facts, FACT.artist), textFact(facts, FACT.album)]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {now && (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => ctx.navigate(now.meta.id)}
                className="text-sm text-primary hover:underline"
              >
                Open the song
              </button>
              <button
                type="button"
                onClick={() => openWaveform(ctx, now.meta.id)}
                title="Open this song's waveform at the player's seek location"
                className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
              >
                <AudioWaveform className="h-3.5 w-3.5" aria-hidden />
                Open waveform
              </button>
            </div>
          )}
        </div>
      </div>
      <SeekBar />
      <Transport ctx={ctx} />
      <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
        {now && textFact(facts, FACT.songId) && <Cues now={now} />}
        <LoopControls ctx={ctx} />
        {facts?.[FACT.stems] === true && (
          <Choice
            label="Track"
            options={SOURCES}
            value={ctx.data.source ?? "mix"}
            names={{ music: "karaoke", vocals: "vocals only" }}
            onPick={(value) => ctx.callAction("setSource", { value })}
          />
        )}
      </div>
      {!thumbnail && <Links ctx={ctx} />}
    </div>
  );
}

/**
 * The player card's settings (the shell's Settings dialog): how playback behaves. How the
 * visualizer and the lyrics look is in the stage card's settings; Reset settings restores both.
 */
export function PlayerSettings({ ctx }: { ctx: PlayerContext }) {
  const off = ctx.readOnly;
  return (
    <div className="flex flex-col gap-4">
      <Section title="Playback">
        <Row
          label="Several devices"
          hint="One at a time: Play on a device moves the music there. Together: other devices play along in step"
        >
          <select
            value={ctx.data.mode ?? "handoff"}
            disabled={off}
            onChange={(event) => {
              ctx.callAction("setMode", { mode: event.target.value as PlayMode });
            }}
            aria-label="Several devices"
            className="rounded border border-input bg-background px-2 py-1 text-sm"
          >
            <option value="handoff">One at a time</option>
            <option value="together">Together</option>
          </select>
        </Row>
        <Row
          label="Loudness normalization"
          hint="ReplayGain: normalizes volume differences across songs"
        >
          <Toggle
            on={ctx.data.replayGain === true}
            disabled={off}
            onChange={(on) => {
              ctx.callAction("setReplayGain", { enabled: on });
            }}
          />
        </Row>
        <Row
          label="Gapless playback"
          hint="Preloads upcoming tracks to eliminate gaps between songs"
        >
          <Toggle
            on={ctx.data.gapless !== false}
            disabled={off}
            onChange={(on) => {
              ctx.callAction("setGapless", { enabled: on });
            }}
          />
        </Row>
      </Section>
      <div className="flex justify-end pt-1">
        <button
          type="button"
          disabled={off}
          onClick={() => {
            void ctx.callAction("resetSettings", {});
          }}
          className="flex items-center gap-1.5 rounded-md border border-border bg-secondary px-3 py-1.5 text-xs font-medium hover:bg-secondary/80 disabled:opacity-50"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset settings
        </button>
      </div>
    </div>
  );
}

/**
 * Full view. In the shell's bottom dock (read from the dock frame's `data-dock-position`): one
 * row; anywhere else: the whole player.
 */
export function PlayerFull({ ctx }: { ctx: PlayerContext }) {
  const now = useNow(ctx);
  const root = useRef<HTMLDivElement>(null);
  const [docked, setDocked] = useState(false);
  useLayoutEffect(() => {
    const frame = root.current?.closest(`[${DOCK_POSITION_ATTR}]`);
    setDocked(frame?.getAttribute(DOCK_POSITION_ATTR) === "bottom");
  }, []);
  const lyrics = useSongLyrics(ctx, now?.meta.id);
  return (
    <div ref={root}>
      {docked ? (
        <Strip ctx={ctx} now={now} lyrics={lyrics} />
      ) : (
        <Deck ctx={ctx} now={now} lyrics={lyrics} />
      )}
    </div>
  );
}
