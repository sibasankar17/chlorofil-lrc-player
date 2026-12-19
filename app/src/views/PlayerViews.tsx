/**
 * The player card's views. Everything they change is an action on the card or one of the player
 * tools; the song shown is read through the card's reference (its title and facts, never its
 * data). On the stage: cover, seek bar, transport, cues, the A–B loop, and the ways to the stage
 * card (visualizer and lyrics), the sound card and the queue card. In the shell's bottom dock: one
 * row.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
  ChevronDown,
  ChevronUp,
  FolderOpen,
  ListMusic,
  Moon,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { Line } from "../lyrics/lrc";
import { FACT, formatLength, textFact } from "../music/data";
import { DEVICE } from "../player/device";
import { getPlayheadTime, playerCommands, seek, songCommands } from "../player/engine";
import {
  isLocalSongId,
  isMissingFromBrowserStorage,
  subscribeLocalAudio,
} from "../player/localAudio";
import { addLocalFilesToWorkspace } from "../player/localImport";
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

const LOCAL_AUDIO_ACCEPT =
  "audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.webm,.mp4,.lrc,.txt";

/** Picks local audio (and optional .lrc) files from disk and starts playing them immediately. */
function LocalFilePicker({
  mode = "button",
  label = "Play local files",
  disabled = false,
  onDone,
  onError,
}: {
  mode?: "primary" | "button" | "icon";
  label?: string;
  disabled?: boolean;
  onDone?: (text: string) => void;
  onError?: (cause: unknown) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const handleFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const files = input.files;
    if (!files || files.length === 0) return;
    setBusy(true);
    void addLocalFilesToWorkspace(files, { play: true })
      .then((result) => {
        if (result.queued === 0) {
          onDone?.("No supported audio files found");
          return;
        }
        const lyricsNote =
          result.lyricsLoaded > 0
            ? ` · ${String(result.lyricsLoaded)} lyric file${result.lyricsLoaded === 1 ? "" : "s"} attached`
            : "";
        onDone?.(
          `Playing ${String(result.queued)} local file${result.queued === 1 ? "" : "s"}${lyricsNote}`,
        );
      })
      .catch((cause: unknown) => {
        onError?.(cause);
      })
      .finally(() => {
        setBusy(false);
        input.value = "";
      });
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={LOCAL_AUDIO_ACCEPT}
        aria-label={label}
        className="hidden"
        onChange={handleFiles}
      />
      {mode === "icon" ? (
        <IconButton
          label={busy ? "Loading local files…" : label}
          disabled={disabled || busy}
          onClick={() => {
            inputRef.current?.click();
          }}
        >
          <FolderOpen className="h-4 w-4" />
        </IconButton>
      ) : (
        <ButtonLike
          primary={mode === "primary"}
          disabled={disabled || busy}
          onClick={() => {
            inputRef.current?.click();
          }}
        >
          <FolderOpen className="h-4 w-4" aria-hidden />
          {busy ? "Loading…" : label}
        </ButtonLike>
      )}
    </>
  );
}

function ButtonLike({
  primary,
  disabled,
  onClick,
  children,
}: {
  primary: boolean;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 ${
        primary
          ? "bg-primary text-primary-foreground hover:bg-primary/90"
          : "border border-border bg-secondary text-secondary-foreground hover:bg-secondary/80"
      }`}
    >
      {children}
    </button>
  );
}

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

/** The seek bar with elapsed/total time, hover timestamp preview, and A–B loop range highlight. */
export function SeekBar({ loop }: { loop?: LoopState | undefined }) {
  const { duration } = useAudio();
  const second = usePlayhead(useCallback((time: number) => Math.floor(time), []));
  const [dragTime, setDragTime] = useState<number | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const max = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const shown = dragTime ?? Math.min(second, max || second);
  const percent = max > 0 ? Math.min(100, Math.max(0, (shown / max) * 100)) : 0;

  const loopA = loop?.a;
  const loopB = loop?.b;
  const hasLoopRange =
    max > 0 && typeof loopA === "number" && typeof loopB === "number" && loopB > loopA;
  const loopLeft = hasLoopRange ? Math.max(0, Math.min(100, (loopA / max) * 100)) : 0;
  const loopWidth = hasLoopRange
    ? Math.max(0, Math.min(100 - loopLeft, ((loopB - loopA) / max) * 100))
    : 0;
  const hoverPercent =
    hoverTime !== null && max > 0 ? Math.max(0, Math.min(100, (hoverTime / max) * 100)) : 0;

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
          const t = timeAt(event.clientX);
          setDragTime(t);
          setHoverTime(t);
        }}
        onPointerMove={(event) => {
          if (max <= 0) return;
          const t = timeAt(event.clientX);
          setHoverTime(t);
          if (draggingRef.current) setDragTime(t);
        }}
        onPointerLeave={() => {
          if (!draggingRef.current) setHoverTime(null);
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
          setHoverTime(null);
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
        {hoverTime !== null && max > 0 && (
          <span
            aria-hidden
            className="pointer-events-none absolute -top-6 -translate-x-1/2 rounded border border-border bg-popover px-1.5 py-0.5 text-[10px] font-medium text-popover-foreground shadow-sm"
            style={{ left: `${hoverPercent}%` }}
          >
            {formatLength(Math.floor(hoverTime))}
          </span>
        )}
        <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted transition-[height] group-hover:h-2">
          {hasLoopRange && (
            <div
              className={`absolute inset-y-0 ${loop?.active ? "bg-primary/35" : "bg-muted-foreground/30"}`}
              style={{ left: `${loopLeft}%`, width: `${loopWidth}%` }}
            />
          )}
          <div className="relative h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
        </div>
        <span
          aria-hidden
          className={`pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-primary shadow-sm transition-transform ${
            dragTime !== null ? "scale-125" : "scale-95 group-hover:scale-110"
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

/** Shuffle, previous, -10s, play / pause, +10s, next, repeat, sleep timer, mute and volume. */
function Transport({
  ctx,
  minimalMobile = false,
}: {
  ctx: PlayerContext;
  /** On mobile tile/full deck, show only core playback controls on the primary row; extras live in the progressive reveal drawer. */
  minimalMobile?: boolean;
}) {
  const { shuffle, repeat, volume, now } = ctx.data;
  const { callAction } = ctx;
  const prevVolume = useRef(0.8);
  const { duration } = useAudio();
  const here = ctx.data.device === DEVICE;
  const together = ctx.data.mode === "together";
  const along = !here && soundsOn(ctx.data, DEVICE);
  const playing = ctx.data.playing && (here || along);
  const elsewhere = ctx.data.playing && !here && !along;
  const step = playerCommands.step;
  const muted = volume <= 0.001;

  const skipBy = (delta: number) => {
    const cur = getPlayheadTime();
    const max = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
    seek(Math.max(0, Math.min(max, cur + delta)));
  };

  const toggleMute = () => {
    if (!muted) {
      prevVolume.current = volume;
      callAction("setVolume", { value: 0 });
    } else {
      callAction("setVolume", { value: prevVolume.current > 0.05 ? prevVolume.current : 0.8 });
    }
  };

  return (
    <div className="flex flex-col items-center gap-1.5 sm:flex-row sm:flex-wrap sm:justify-center sm:gap-1">
      {elsewhere && !together && (
        <span className="w-full rounded-full bg-muted px-2.5 py-0.5 text-center text-[11px] text-muted-foreground sm:mr-2 sm:w-auto sm:text-xs">
          Playing on another device · Play to move it here
        </span>
      )}
      {elsewhere && together && (
        <span className="w-full rounded-full bg-muted px-2.5 py-0.5 text-center text-[11px] text-muted-foreground sm:mr-2 sm:w-auto sm:text-xs">
          Playing on another device · Play to play here too
        </span>
      )}
      {along && (
        <button
          type="button"
          onClick={() => callAction("leave", { device: DEVICE })}
          className="w-full rounded-full bg-muted px-2.5 py-0.5 text-center text-[11px] text-muted-foreground hover:bg-accent sm:mr-2 sm:w-auto sm:text-xs"
        >
          Playing here too · Stop here
        </button>
      )}
      <div className="flex items-center justify-center gap-1.5 sm:contents">
        <span className={minimalMobile ? "inline-flex" : "hidden sm:inline-flex"}>
          <IconButton
            label="Shuffle"
            active={shuffle}
            onClick={() => callAction("setShuffle", { on: !shuffle })}
          >
            <Shuffle className="h-4 w-4" />
          </IconButton>
        </span>
        <IconButton label="Previous" onClick={() => step(-1)}>
          <SkipBack className="h-5 w-5" />
        </IconButton>
        <span className={minimalMobile ? "hidden sm:inline-flex" : "inline-flex"}>
          <IconButton label="Back 10s (←)" disabled={!now} onClick={() => skipBy(-10)}>
            <RotateCcw className="h-4 w-4" />
          </IconButton>
        </span>
        <IconButton
          label={playing ? "Pause (Space)" : "Play (Space)"}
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
        <span className={minimalMobile ? "hidden sm:inline-flex" : "inline-flex"}>
          <IconButton label="Forward 10s (→)" disabled={!now} onClick={() => skipBy(10)}>
            <RotateCw className="h-4 w-4" />
          </IconButton>
        </span>
        <IconButton label="Next" onClick={() => step(1)}>
          <SkipForward className="h-5 w-5" />
        </IconButton>
        <span className={minimalMobile ? "inline-flex" : "hidden sm:inline-flex"}>
          <IconButton
            label={`Repeat: ${repeat}`}
            active={repeat !== "off"}
            onClick={() => callAction("setRepeat", { mode: NEXT_REPEAT[repeat] })}
          >
            {repeat === "one" ? <Repeat1 className="h-4 w-4" /> : <Repeat className="h-4 w-4" />}
          </IconButton>
        </span>
        <span className="hidden sm:inline-flex">
          <SleepTimerControl ctx={ctx} />
        </span>
      </div>
      <div
        className={`${
          minimalMobile ? "hidden sm:flex" : "flex"
        } w-full items-center justify-center gap-1 sm:ml-1 sm:w-auto sm:gap-1.5`}
      >
        {!minimalMobile && (
          <>
            <span className="inline-flex sm:hidden">
              <IconButton
                label="Shuffle"
                active={shuffle}
                onClick={() => callAction("setShuffle", { on: !shuffle })}
              >
                <Shuffle className="h-4 w-4" />
              </IconButton>
            </span>
            <span className="inline-flex sm:hidden">
              <IconButton
                label={`Repeat: ${repeat}`}
                active={repeat !== "off"}
                onClick={() => callAction("setRepeat", { mode: NEXT_REPEAT[repeat] })}
              >
                {repeat === "one" ? (
                  <Repeat1 className="h-4 w-4" />
                ) : (
                  <Repeat className="h-4 w-4" />
                )}
              </IconButton>
            </span>
            <span className="inline-flex sm:hidden">
              <SleepTimerControl ctx={ctx} />
            </span>
          </>
        )}
        <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5 text-muted-foreground sm:flex-none">
          <IconButton label={muted ? "Unmute (M)" : "Mute (M)"} onClick={toggleMute}>
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </IconButton>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(event) => callAction("setVolume", { value: Number(event.target.value) })}
            aria-label="Volume"
            className="h-1.5 min-w-0 flex-1 touch-none cursor-pointer accent-primary sm:h-1 sm:w-24 sm:flex-none"
          />
          <span className="w-8 shrink-0 text-right text-[11px] tabular-nums">
            {String(Math.round(volume * 100))}%
          </span>
        </div>
      </div>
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
          <p className="text-xs">
            Pick a song from your library or play audio files directly from this device.
          </p>
        </div>
        <LocalFilePicker
          mode="primary"
          onDone={(text) => {
            ctx.notify({ level: "success", text });
          }}
          onError={(cause) => {
            ctx.reportError(cause);
          }}
        />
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
    <div className="grid grid-cols-1 items-center gap-x-6 gap-y-2 pb-[env(safe-area-inset-bottom)] md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.2fr)]">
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
        <LocalFilePicker
          mode="icon"
          disabled={ctx.readOnly}
          onDone={(text) => {
            ctx.notify({ level: "success", text });
          }}
          onError={(cause) => {
            ctx.reportError(cause);
          }}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <Transport ctx={ctx} />
        <SeekBar loop={ctx.data.loop} />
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
      note:
        !queue || queue.count === 0
          ? "empty"
          : `${String(queue.count)} song${queue.count === 1 ? "" : "s"}`,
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

/** The deck: cover and title, seek bar, transport, progressive secondary controls on mobile, and links. */
function Deck({ ctx, now, thumbnail }: StageProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const { duration } = useAudio();
  const facts = now?.summary.facts;
  const songId = textFact(facts, FACT.songId);
  const missingLocal = useSyncExternalStore(
    subscribeLocalAudio,
    () => isLocalSongId(songId) && isMissingFromBrowserStorage(songId),
  );
  const volume = ctx.data.volume;
  const muted = volume <= 0.001;
  const prevVolume = useRef(0.8);
  const skipBy = (delta: number) => {
    const cur = getPlayheadTime();
    const max = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
    seek(Math.max(0, Math.min(max, cur + delta)));
  };
  const activeExtras = [
    ctx.data.sleepUntil ? "Sleep" : null,
    ctx.data.loop?.active ? "A–B" : null,
    ctx.data.source && ctx.data.source !== "mix"
      ? ctx.data.source === "music"
        ? "Karaoke"
        : "Vocals"
      : null,
    muted ? "Muted" : null,
  ].filter(Boolean);

  return (
    <div className={`flex w-full flex-col ${thumbnail ? "gap-2 px-1" : "gap-3.5 sm:gap-4"}`}>
      <div className={`flex items-center ${thumbnail ? "gap-2.5" : "gap-3 sm:gap-4"}`}>
        <Cover
          src={coverUrl(textFact(facts, FACT.cover) || undefined, 300)}
          size={thumbnail ? "h-12 w-12" : "h-16 w-16 sm:h-28 sm:w-28"}
          alt=""
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:gap-1">
          <h3
            className={`truncate font-bold tracking-tight ${thumbnail ? "text-base" : "text-xl sm:text-2xl"}`}
          >
            {now?.meta.title ?? "Nothing playing"}
          </h3>
          <p className="truncate text-xs text-muted-foreground sm:text-sm">
            {[textFact(facts, FACT.artist), textFact(facts, FACT.album)]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {!thumbnail && now && (
            <div className="hidden flex-wrap items-center gap-3 pt-1 sm:flex">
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
              <LocalFilePicker
                mode={missingLocal ? "primary" : "button"}
                label={missingLocal ? "Load audio file" : "Play local files"}
                disabled={ctx.readOnly}
                onDone={(text) => {
                  ctx.notify({ level: "success", text });
                }}
                onError={(cause) => {
                  ctx.reportError(cause);
                }}
              />
            </div>
          )}
        </div>
      </div>
      {missingLocal && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-500">
          <span className="min-w-0 flex-1">
            {thumbnail
              ? "File not in this browser's storage."
              : "File not in this browser's storage — pick it again to store and play here."}
          </span>
          <LocalFilePicker
            mode="primary"
            label={thumbnail ? "Load file" : "Load audio file"}
            disabled={ctx.readOnly}
            onDone={(text) => {
              ctx.notify({ level: "success", text });
            }}
            onError={(cause) => {
              ctx.reportError(cause);
            }}
          />
        </div>
      )}
      {!now && !thumbnail && (
        <div className="sm:hidden">
          <LocalFilePicker
            mode="primary"
            label="Play local files"
            disabled={ctx.readOnly}
            onDone={(text) => {
              ctx.notify({ level: "success", text });
            }}
            onError={(cause) => {
              ctx.reportError(cause);
            }}
          />
        </div>
      )}
      <SeekBar loop={ctx.data.loop} />
      <Transport ctx={ctx} minimalMobile />
      {!thumbnail && (
        <>
          {/* Progressive reveal trigger on mobile; desktop shows everything inline below */}
          <div className="flex justify-center sm:hidden">
            <button
              type="button"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((open) => !open)}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
              <span>{moreOpen ? "Hide controls" : "More controls"}</span>
              {!moreOpen && activeExtras.length > 0 && (
                <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                  {activeExtras.join(" · ")}
                </span>
              )}
              {moreOpen ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden />
              )}
            </button>
          </div>
          <div
            className={`${
              moreOpen ? "flex" : "hidden sm:flex"
            } flex-col gap-3 rounded-xl border border-border/70 bg-card/60 p-3 sm:contents sm:rounded-none sm:border-0 sm:bg-transparent sm:p-0`}
          >
            {/* Mobile-only extras moved out of primary transport row */}
            <div className="flex flex-col gap-2.5 sm:hidden">
              <div className="flex items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={!now}
                  onClick={() => skipBy(-10)}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-3 py-1.5 text-xs text-foreground disabled:opacity-40"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                  −10s
                </button>
                <button
                  type="button"
                  disabled={!now}
                  onClick={() => skipBy(10)}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-3 py-1.5 text-xs text-foreground disabled:opacity-40"
                >
                  <RotateCw className="h-3.5 w-3.5" aria-hidden />
                  +10s
                </button>
                <SleepTimerControl ctx={ctx} />
              </div>
              <div className="flex items-center gap-2 text-muted-foreground">
                <IconButton
                  label={muted ? "Unmute (M)" : "Mute (M)"}
                  onClick={() => {
                    if (!muted) {
                      prevVolume.current = volume;
                      ctx.callAction("setVolume", { value: 0 });
                    } else {
                      ctx.callAction("setVolume", {
                        value: prevVolume.current > 0.05 ? prevVolume.current : 0.8,
                      });
                    }
                  }}
                >
                  {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                </IconButton>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={volume}
                  onChange={(event) =>
                    ctx.callAction("setVolume", { value: Number(event.target.value) })
                  }
                  aria-label="Volume"
                  className="h-1.5 min-w-0 flex-1 touch-none cursor-pointer accent-primary"
                />
                <span className="w-8 shrink-0 text-right text-[11px] tabular-nums">
                  {String(Math.round(volume * 100))}%
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 border-t border-border/50 pt-2.5 sm:border-t-0 sm:pt-0">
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
            {now && (
              <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 border-t border-border/50 pt-2.5 text-xs sm:hidden">
                <button
                  type="button"
                  onClick={() => ctx.navigate(now.meta.id)}
                  className="whitespace-nowrap text-primary hover:underline"
                >
                  Open the song
                </button>
                <button
                  type="button"
                  onClick={() => openWaveform(ctx, now.meta.id)}
                  className="inline-flex items-center gap-1 whitespace-nowrap text-primary hover:underline"
                >
                  <AudioWaveform className="h-3.5 w-3.5" aria-hidden />
                  Open waveform
                </button>
                {!missingLocal && (
                  <LocalFilePicker
                    mode="button"
                    label="Play local files"
                    disabled={ctx.readOnly}
                    onDone={(text) => {
                      ctx.notify({ level: "success", text });
                    }}
                    onError={(cause) => {
                      ctx.reportError(cause);
                    }}
                  />
                )}
              </div>
            )}
          </div>
          <Links ctx={ctx} />
        </>
      )}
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
