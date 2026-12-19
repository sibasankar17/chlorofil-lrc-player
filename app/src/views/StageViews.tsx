/**
 * The stage card's and the sound card's views. Both show the player card's options
 * (`usePlayerData`) and change them through its actions (`playerCommands.act`). Stage: the
 * visualizer and the lyric stage of the playing song, their options, the visualizer's text
 * overlays (HUD) on or off, and the two filling the screen. Sound: speed, equaliser, filter and
 * loudness normalization.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type FullContext, isRefusal, type ThumbnailContext } from "@chlorofil-os/core";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Maximize2,
  Minimize2,
  MicOff,
  Music2,
  Pause,
  Play,
  Plus,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
} from "lucide-react";
import { TRANSITION_IDS, TRANSITIONS, type TransitionId } from "../lyrics/transitions";
import { DEVICE } from "../player/device";
import { playerCommands } from "../player/engine";
import { OLED_PREFS, setOledPref, useIdle, useOled, usePixelShift } from "../player/oled";
import {
  motionAvailable,
  onShake,
  setMotionPref,
  useMotion,
  useMotionPref,
} from "../player/motion";
import { useWakeLock } from "../player/wake";
import {
  EQ_BANDS,
  EQ_PRESETS,
  eqOf,
  filterOf,
  FILTERS,
  LYRIC_ALIGNS,
  LYRIC_FONTS,
  LYRIC_STYLES,
  PALETTES_IDS,
  SPEED_PRESETS,
  stageOf,
  type StageOptions,
  type Visual,
  VISUAL_GROUPS,
  VISUALS,
} from "../player/sound";
import { PALETTES } from "../player/features";
import { soundsOn, type PlayerData } from "../types/player";
import { usePlayerData } from "../workspace";
import { Choice, Row, Section, Select, Slider, Toggle } from "./controls";
import { LyricStage } from "./LyricStage";
import { SeekBar } from "./PlayerViews";
import { useSongLyrics } from "./parts";
import { IconButton } from "./ui";
import { Visualizer } from "./Visualizer";

const TRANSITION_NAMES = Object.fromEntries(
  Object.entries(TRANSITIONS).map(([id, style]) => [id, style.name]),
) as Record<TransitionId, string>;

const LINES_NAMES = { sheet: "all lines", three: "three lines", focus: "one line" } as const;

const OLED_NAMES = { auto: "auto (phones)", on: "on", off: "off" } as const;

const VIZ_NAMES: Record<Visual, string> = {
  bars: "bars",
  radial: "radial",
  chlorofil: "chlorofil",
  aurora: "aurora",
  kaleido: "kaleido",
  nebula: "nebula",
  synthwave: "synthwave",
  ribbon: "ribbon",
  lissajous: "lissajous",
  waterfall: "waterfall",
  ridge: "ridge",
  spectro: "spectro",
  scope: "scope",
  stereo: "L/R channels",
  space3d: "3D space",
  fireworks: "fireworks",
  tunnel: "3D tunnel",
  terrain: "3D terrain",
  globe: "3D globe",
  vortex: "3D vortex",
  helix: "3D helix",
  constellation: "3D constellation",
  instruments: "3D instruments",
};

const act = playerCommands.act;

/** Sets one stage option of the player card (`card.player.setStage`). */
function setStage(name: keyof StageOptions, value: string | number | boolean) {
  act("setStage", { name, value: String(value) });
}

/** The player's stage options, whatever is missing at its default. */
function useStage(): StageOptions {
  const data = usePlayerData();
  return useMemo(() => stageOf((data ?? {}) as unknown as Record<string, unknown>), [data]);
}

/**
 * Whether the frame fills the screen, with the ways in and out. The browser's full screen is
 * asked for; where it is refused the frame still covers the page, and Escape leaves it.
 */
function useFullScreen(frame: React.RefObject<HTMLElement>) {
  const [full, setFull] = useState(false);
  const native = useRef(false);
  const leave = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    native.current = false;
    setFull(false);
  }, []);
  const enter = useCallback(() => {
    setFull(true);
    void frame.current?.requestFullscreen().catch(() => undefined);
  }, [frame]);
  useEffect(() => {
    const changed = () => {
      if (document.fullscreenElement === frame.current) native.current = true;
      else if (native.current) {
        native.current = false;
        setFull(false);
      }
    };
    document.addEventListener("fullscreenchange", changed);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
    };
  }, [frame]);
  useEffect(() => {
    if (!full) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") leave();
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
    };
  }, [full, leave]);
  return { full, enter, leave };
}

const COMPACT = "(max-width: 767px)";

function subscribeCompact(listener: () => void): () => void {
  const query = matchMedia(COMPACT);
  query.addEventListener("change", listener);
  return () => {
    query.removeEventListener("change", listener);
  };
}

/** Whether the stage is on a phone-width screen (below Tailwind's `md`), live as it resizes or turns. */
function useCompact(): boolean {
  return useSyncExternalStore(subscribeCompact, () => matchMedia(COMPACT).matches);
}

/**
 * The lyric area when there are none: one small pill instead of a sentence. A muted mic and three
 * bars keeping time say "music, no words"; tapping it opens the song, where lyrics are found or
 * added. With no song, a note asks for one.
 */
function NoLyrics({ song, open }: { song: string | undefined; open: (id: string) => unknown }) {
  const pill =
    "inline-flex items-center gap-2 rounded-full bg-background/70 px-3 py-1.5 text-xs text-foreground/75 ring-1 ring-border backdrop-blur";
  return (
    <div className="flex h-full items-end justify-center pb-1">
      {song ? (
        <button
          type="button"
          data-no-swipe
          title="No lyrics yet: open the song to find or add them"
          onClick={(event) => {
            event.stopPropagation();
            open(song);
          }}
          className={`${pill} hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
        >
          <MicOff className="h-3.5 w-3.5" aria-hidden />
          <span className="flex h-3 items-end gap-[2px]" aria-hidden>
            <span className="h-1.5 w-[3px] animate-pulse rounded-full bg-current" />
            <span className="h-3 w-[3px] animate-pulse rounded-full bg-current [animation-delay:200ms]" />
            <span className="h-2 w-[3px] animate-pulse rounded-full bg-current [animation-delay:400ms]" />
          </span>
          <span className="sr-only">No lyrics. Add them</span>
          <Plus className="h-3.5 w-3.5" aria-hidden />
        </button>
      ) : (
        <span className={pill}>
          <Music2 className="h-3.5 w-3.5" aria-hidden />
          Pick a song
        </span>
      )}
    </div>
  );
}

/** What the swipe label shows: the visual's name and place, or the first-time hint. */
interface Flash {
  readonly text: string;
  readonly place: string;
  readonly key: number;
}

/**
 * Horizontal swipes on the full-screen stage while `active`: left the next visual, right the
 * previous (`card.player.setStage`), each with a short label of the new one. A touch or pen
 * gesture of at least 48 px, mostly sideways, under 0.8 s; one that starts on a control (the seek
 * bar, the buttons: `data-no-swipe`) is left to it. Entering shows the hint once.
 */
function useSwipe(active: boolean, visual: Visual) {
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  const [flash, setFlash] = useState<Flash | null>(null);
  const show = useCallback((text: string, place: string) => {
    setFlash({ text, place, key: Date.now() });
  }, []);
  useEffect(() => {
    if (active) show(VIZ_NAMES[visual], "Swipe for another visual");
    else setFlash(null);
    // only on entering: the visual changing is shown by the swipe itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => {
      setFlash(null);
    }, 1400);
    return () => {
      window.clearTimeout(timer);
    };
  }, [flash]);
  // the next (1) or previous (-1) visual, with its label: a swipe, or a shake of the phone
  const step = (by: 1 | -1) => {
    const at = VISUALS.indexOf(visual);
    const next = VISUALS[(at + by + VISUALS.length) % VISUALS.length] ?? visual;
    setStage("visual", next);
    show(VIZ_NAMES[next], `${String(VISUALS.indexOf(next) + 1)} / ${String(VISUALS.length)}`);
  };
  const onPointerDown = (event: React.PointerEvent) => {
    const onControl = (event.target as HTMLElement).closest("[data-no-swipe]") !== null;
    start.current =
      event.pointerType === "mouse" || onControl
        ? null
        : { x: event.clientX, y: event.clientY, t: event.timeStamp };
  };
  const onPointerUp = (event: React.PointerEvent) => {
    const from = start.current;
    start.current = null;
    if (!from) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.5 || event.timeStamp - from.t > 800) {
      return;
    }
    step(dx < 0 ? 1 : -1);
  };
  const onPointerCancel = () => {
    start.current = null;
  };
  return {
    flash,
    step,
    handlers: active ? { onPointerDown, onPointerUp, onPointerCancel } : {},
  };
}

/** The visualizer over the lyric stage of the playing song, then their options. */
export function StageFull({ ctx }: { ctx: FullContext }) {
  const data = usePlayerData();
  const stage = useStage();
  const song = data?.now?.ref;
  const lyrics = useSongLyrics(ctx, song);
  const { read } = ctx;
  const title = useMemo(() => {
    const card = song ? read(song) : undefined;
    return card && !isRefusal(card) ? card.meta.title : "";
  }, [read, song]);
  const frame = useRef<HTMLDivElement>(null);
  const { full, enter, leave } = useFullScreen(frame);
  const oled = useOled();
  const shift = usePixelShift(oled.on);
  const compact = useCompact();
  // full screen: the stage alone, edge to edge; swipes (touch) change the visual, the title and
  // the controls hide when idle
  const idle = useIdle(full, 3500);
  const playing = data?.playing === true && soundsOn(data, DEVICE);
  const swipe = useSwipe(full, stage.visual);
  // the screen stays on while the stage fills it, or on a phone while music plays (here or on another device)
  useWakeLock(full || (compact && data?.playing === true));
  // the phone's tilt steers the picture while the stage is open; a shake changes the visual
  const motion = useMotionPref();
  useMotion(motion);
  const stepRef = useRef(swipe.step);
  stepRef.current = swipe.step;
  useEffect(() => {
    if (!motion) return;
    return onShake(() => {
      stepRef.current(1);
    });
  }, [motion]);
  const [more, setMore] = useState(false);
  // The picture fills the stage and the lyrics sit over its lower part on a fade.
  const sheet = stage.lyricStyle === "sheet";
  // larger lines where there is room (full screen) or where the column is narrow (a phone); the
  // user's own scale still applies
  const boost = full && !compact ? (sheet ? 1.15 : 1.4) : compact ? (sheet ? 1.1 : 1.3) : 1;
  const lyricScale = Math.min(2.2, stage.scale * boost);
  const lyricStage = (
    <LyricStage
      lines={lyrics.lines}
      live
      look={{
        transition: lyrics.transition || stage.transition,
        lines: stage.lyricStyle,
        font: stage.font,
        align: stage.align,
        scale: lyricScale,
        upper: stage.upper,
        stamps: stage.stamps,
        palette: stage.palette,
        offset: lyrics.offset,
      }}
      className="h-full"
      empty={<NoLyrics song={song} open={(id) => ctx.navigate(id)} />}
    />
  );
  return (
    <section
      className={`relative -mx-4 -my-4 flex min-h-full w-[calc(100%+2rem)] flex-1 flex-col sm:-mx-6 sm:-my-6 sm:w-[calc(100%+3rem)] ${oled.on ? "dark oled bg-background text-foreground" : ""}`}
      aria-label="Stage"
    >
      {/* edge to edge: the stage leaves the card body's padding and the title sits
          over the top of the picture */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center gap-2 bg-gradient-to-b from-background/80 to-transparent px-4 pb-8 pt-3 [&>button]:pointer-events-auto">
        <h3
          className={`min-w-0 flex-1 truncate font-semibold ${compact ? "text-base" : "text-lg"}`}
        >
          {title || "Nothing playing"}
        </h3>
        <IconButton label="Full screen" onClick={enter}>
          <Maximize2 className="h-4 w-4" />
        </IconButton>
      </div>
      <div
        ref={frame}
        {...swipe.handlers}
        className={
          full
            ? `fixed inset-0 z-50 flex touch-none select-none flex-col bg-background pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] ${idle ? "cursor-none" : ""}`
            : "flex min-h-0 flex-1 flex-col"
        }
      >
        {full && (
          <div
            data-no-swipe
            className={`absolute right-[max(0.75rem,env(safe-area-inset-right))] top-[max(0.75rem,env(safe-area-inset-top))] z-30 transition-opacity duration-500 ${idle ? "pointer-events-none opacity-0" : "opacity-60 hover:opacity-100"}`}
          >
            <IconButton label="Exit full screen" onClick={leave}>
              <Minimize2 className="h-4 w-4" />
            </IconButton>
          </div>
        )}
        {full && (
          <p
            className={`absolute left-[max(1rem,env(safe-area-inset-left))] right-14 top-[max(1rem,env(safe-area-inset-top))] z-30 truncate font-semibold transition-opacity duration-500 ${compact ? "text-sm" : "text-lg"} ${idle ? "opacity-0" : "opacity-80"}`}
          >
            {title || "Nothing playing"}
          </p>
        )}
        {swipe.flash && (
          <div
            key={swipe.flash.key}
            role="status"
            className="pointer-events-none absolute left-1/2 top-[22%] z-30 flex -translate-x-1/2 flex-col items-center gap-0.5 rounded-2xl bg-background/70 px-4 py-2 backdrop-blur"
          >
            <span className="flex items-center gap-2 text-base font-semibold capitalize">
              <ChevronLeft className="h-4 w-4 opacity-60" aria-hidden />
              {swipe.flash.text}
              <ChevronRight className="h-4 w-4 opacity-60" aria-hidden />
            </span>
            <span className="text-xs text-muted-foreground">{swipe.flash.place}</span>
          </div>
        )}
        {/* in OLED mode the picture and the lyrics drift a few pixels, slowly, against burn-in; on compact phones stack visualizer above lyrics so they never collide */}
        <div
          className={`relative flex flex-1 flex-col overflow-hidden transition-transform duration-[2000ms] ease-in-out ${full ? "" : compact ? "min-h-[54dvh]" : "min-h-[70vh]"}`}
          style={shift ? { transform: shift } : undefined}
        >
          <Visualizer
            mode={stage.visual}
            palette={stage.palette}
            sparks={stage.sparks}
            hud={stage.hud}
            oled={oled.on}
            className={
              compact
                ? "relative min-h-[200px] w-full flex-1"
                : "absolute inset-0 h-full w-full"
            }
          />
          <div
            className={
              compact
                ? `relative shrink-0 border-t border-border/30 bg-background/95 px-3 pt-3 transition-[padding] duration-500 ${full && !idle ? "pb-36" : "pb-4"} ${sheet ? "h-[46%] min-h-[190px] max-h-[320px]" : "h-[36%] min-h-[150px] max-h-[240px]"}`
                : `absolute inset-x-0 bottom-0 bg-gradient-to-t from-background via-background/75 to-transparent px-8 pt-10 transition-[padding] duration-500 ${full && !idle ? "pb-36" : "pb-5"} ${sheet ? "h-[58%]" : "h-[40%]"}`
            }
          >
            {lyricStage}
          </div>
        </div>
        {full && (
          <div
            data-no-swipe
            className={`absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-background via-background/90 to-transparent px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-8 transition-opacity duration-500 ${idle ? "pointer-events-none opacity-0" : "opacity-100"}`}
          >
            <div className="mx-auto flex max-w-xl flex-col gap-2">
              <SeekBar />
              <div className="flex items-center justify-center gap-6">
                <IconButton label="Previous" onClick={() => playerCommands.step(-1)}>
                  <SkipBack className="h-6 w-6" />
                </IconButton>
                <IconButton
                  label={playing ? "Pause" : "Play"}
                  large
                  disabled={!song}
                  onClick={() => {
                    act(playing ? "pause" : "resume", playing ? {} : { device: DEVICE });
                  }}
                >
                  {playing ? <Pause className="h-7 w-7" /> : <Play className="h-7 w-7" />}
                </IconButton>
                <IconButton label="Next" onClick={() => playerCommands.step(1)}>
                  <SkipForward className="h-6 w-6" />
                </IconButton>
              </div>
            </div>
          </div>
        )}
      </div>
      {/* the options stay at the bottom of the card while the stage scrolls under them; on a
          phone one row (the visual, the lyrics, a switch for the rest) so the stage keeps the screen */}
      <div
        className={`sticky bottom-0 z-10 mt-auto flex flex-wrap items-center justify-center border-t border-border bg-background/95 px-2.5 py-2 backdrop-blur ${compact ? "gap-x-2.5 gap-y-2" : "gap-x-2.5 gap-y-1.5"}`}
      >
        {compact ? (
          <div className="flex w-full items-center gap-1.5 pb-[env(safe-area-inset-bottom)]">
            <div className="inline-flex min-w-0 flex-1 items-center gap-0.5 rounded-md border border-border bg-card p-0.5">
              <button
                type="button"
                aria-label="Previous visual"
                onClick={() => {
                  const at = VISUALS.indexOf(stage.visual);
                  const prev = VISUALS[(at - 1 + VISUALS.length) % VISUALS.length] ?? stage.visual;
                  setStage("visual", prev);
                }}
                className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <select
                aria-label="Visual"
                value={stage.visual}
                onChange={(e) => {
                  setStage("visual", e.target.value);
                }}
                className="min-w-0 flex-1 bg-transparent px-1 py-1 text-center text-xs font-medium capitalize text-foreground focus:outline-none"
              >
                {VISUALS.map((m) => (
                  <option key={m} value={m} className="bg-popover text-popover-foreground">
                    {VIZ_NAMES[m]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label="Next visual"
                onClick={() => {
                  const at = VISUALS.indexOf(stage.visual);
                  const next = VISUALS[(at + 1) % VISUALS.length] ?? stage.visual;
                  setStage("visual", next);
                }}
                className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <Select
              label="Lyrics"
              value={stage.lyricStyle}
              options={LYRIC_STYLES}
              names={LINES_NAMES}
              onPick={(value) => {
                setStage("lyricStyle", value);
              }}
            />
            <IconButton
              label={more ? "Fewer stage options" : "More stage options"}
              active={more}
              onClick={() => {
                setMore((open) => !open);
              }}
            >
              <SlidersHorizontal className="h-4 w-4" />
            </IconButton>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <div className="inline-flex items-center gap-0.5 rounded-md border border-border bg-card p-0.5">
                <button
                  type="button"
                  aria-label="Previous visual"
                  onClick={() => {
                    const at = VISUALS.indexOf(stage.visual);
                    const prev = VISUALS[(at - 1 + VISUALS.length) % VISUALS.length] ?? stage.visual;
                    setStage("visual", prev);
                  }}
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="min-w-[4.75rem] px-1 text-center text-xs font-medium capitalize text-foreground">
                  {VIZ_NAMES[stage.visual]}
                </span>
                <button
                  type="button"
                  aria-label="Next visual"
                  onClick={() => {
                    const at = VISUALS.indexOf(stage.visual);
                    const next = VISUALS[(at + 1) % VISUALS.length] ?? stage.visual;
                    setStage("visual", next);
                  }}
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Visual modes">
                {VISUAL_GROUPS.map((group) => (
                  <div key={group.id} className="inline-flex items-center gap-1 border-r border-border/60 pr-1.5 last:border-r-0 last:pr-0">
                    <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                      {group.label}
                    </span>
                    <select
                      aria-label={`${group.label} visualizers`}
                      value={(group.modes as readonly Visual[]).includes(stage.visual) ? stage.visual : ""}
                      onChange={(e) => {
                        if (e.target.value) setStage("visual", e.target.value);
                      }}
                      className={`rounded-md border px-1.5 py-0.5 text-xs capitalize ${
                        (group.modes as readonly Visual[]).includes(stage.visual)
                          ? "border-primary/60 bg-primary/10 font-medium text-primary"
                          : "border-border bg-background text-muted-foreground"
                      }`}
                    >
                      <option value="" disabled>
                        Pick…
                      </option>
                      {group.modes.map((m) => (
                        <option key={m} value={m}>
                          {VIZ_NAMES[m]}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
              <div className="inline-flex items-center gap-1" role="radiogroup" aria-label="Color palette">
                {PALETTES_IDS.map((pid) => {
                  const stops = PALETTES[pid];
                  const active = stage.palette === pid;
                  return (
                    <button
                      key={pid}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      title={`Palette: ${pid}`}
                      aria-label={`Palette ${pid}`}
                      onClick={() => {
                        setStage("palette", pid);
                      }}
                      className={`h-3.5 w-3.5 rounded-full transition-transform ${
                        active ? "scale-110 ring-2 ring-primary ring-offset-1 ring-offset-background" : "opacity-80 hover:scale-105 hover:opacity-100"
                      }`}
                      style={{
                        background: `linear-gradient(135deg, ${stops[0]}, ${stops[1]}, ${stops[2]})`,
                      }}
                    />
                  );
                })}
              </div>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                Lyrics
                <Select
                  label="Lyrics"
                  value={stage.lyricStyle}
                  options={LYRIC_STYLES}
                  names={LINES_NAMES}
                  onPick={(value) => {
                    setStage("lyricStyle", value);
                  }}
                />
              </label>
            </div>
          </>
        )}
        {(!compact || more) && (
          <div
            className={`flex flex-wrap items-center justify-center gap-x-4 gap-y-2.5 ${compact ? "w-full border-t border-border/60 pt-2" : "contents"}`}
          >
            {compact && (
              <div className="flex w-full items-center justify-center gap-2" role="radiogroup" aria-label="Color palette">
                <span className="text-xs text-muted-foreground">Palette</span>
                <div className="inline-flex items-center gap-2">
                  {PALETTES_IDS.map((pid) => {
                    const stops = PALETTES[pid];
                    const active = stage.palette === pid;
                    return (
                      <button
                        key={pid}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        title={`Palette: ${pid}`}
                        aria-label={`Palette ${pid}`}
                        onClick={() => {
                          setStage("palette", pid);
                        }}
                        className={`h-5 w-5 rounded-full transition-transform ${
                          active
                            ? "scale-110 ring-2 ring-primary ring-offset-2 ring-offset-background"
                            : "opacity-80 hover:opacity-100"
                        }`}
                        style={{
                          background: `linear-gradient(135deg, ${stops[0]}, ${stops[1]}, ${stops[2]})`,
                        }}
                      />
                    );
                  })}
                </div>
              </div>
            )}
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              HUD
              <Toggle
                label="Visualizer HUD"
                on={stage.hud}
                onChange={(on) => {
                  setStage("hud", on);
                }}
              />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              Transition
              <Select
                label="Lyric transition"
                value={stage.transition as TransitionId}
                options={TRANSITION_IDS as readonly TransitionId[]}
                names={TRANSITION_NAMES}
                onPick={(value) => {
                  setStage("transition", value);
                }}
              />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              OLED
              <Select
                label="OLED mode on this device"
                value={oled.pref}
                options={OLED_PREFS}
                names={OLED_NAMES}
                onPick={setOledPref}
              />
            </label>
            {motionAvailable() && (
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                Motion
                <Toggle
                  label="Tilt steers the picture, a shake changes the visual (this device)"
                  on={motion}
                  onChange={setMotionPref}
                />
              </label>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** Tile: the visualizer and the live lyric stage inside the card tile. */
export function StageThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const data = usePlayerData();
  const stage = useStage();
  const song = data?.now?.ref;
  const lyrics = useSongLyrics(ctx, song);
  const oled = useOled();
  useMotion(useMotionPref());

  return (
    <div
      className={`flex h-full min-h-[260px] w-full flex-col gap-2 pb-1 ${oled.on ? "dark oled rounded-md bg-background text-foreground" : ""}`}
    >
      <Visualizer
        mode={stage.visual}
        palette={stage.palette}
        sparks={stage.sparks}
        hud={stage.hud}
        oled={oled.on}
        className="min-h-[140px] flex-1 w-full rounded-md"
      />
      <LyricStage
        lines={lyrics.lines}
        live
        look={{
          transition: lyrics.transition || stage.transition,
          lines: stage.lyricStyle === "focus" ? "focus" : "three",
          font: stage.font,
          align: stage.align,
          scale: Math.min(1.1, stage.scale),
          upper: stage.upper,
          stamps: false,
          palette: stage.palette,
          offset: lyrics.offset,
        }}
        className="h-28 w-full"
        empty={<NoLyrics song={song} open={(id) => ctx.navigate(id)} />}
      />
    </div>
  );
}

/**
 * The stage card's settings (the shell's Settings dialog): how the visualizer and the lyrics look.
 * Every row is the player card's `setStage` action; the stage's own switches change the same options.
 */
export function StageSettings({ ctx }: { ctx: FullContext }) {
  const stage = useStage();
  const off = ctx.readOnly;
  return (
    <div className="flex flex-col gap-4">
      <Section title="Visualizer">
        <Row label="Mode" hint="What the sound is drawn as">
          <Select
            value={stage.visual}
            options={VISUALS}
            names={VIZ_NAMES}
            disabled={off}
            onPick={(value) => {
              setStage("visual", value);
            }}
          />
        </Row>
        <Row label="Colours" hint="Of the visualizer and the sung words">
          <Select
            value={stage.palette}
            options={PALETTES_IDS}
            disabled={off}
            onPick={(value) => {
              setStage("palette", value);
            }}
          />
        </Row>
        <Row label="Sparks on beats">
          <Toggle
            on={stage.sparks}
            disabled={off}
            onChange={(on) => {
              setStage("sparks", on);
            }}
          />
        </Row>
        <Row label="HUD" hint="Scales, channel names and readings drawn over the visualizer">
          <Toggle
            on={stage.hud}
            disabled={off}
            onChange={(on) => {
              setStage("hud", on);
            }}
          />
        </Row>
      </Section>
      <Section title="Lyrics">
        <Row
          label="Transition"
          hint="How words arrive and leave; a song's lyrics card can set its own"
        >
          <Select
            value={stage.transition as TransitionId}
            options={TRANSITION_IDS as readonly TransitionId[]}
            names={TRANSITION_NAMES}
            disabled={off}
            onPick={(value) => {
              setStage("transition", value);
            }}
          />
        </Row>
        <Row label="Lines shown">
          <Select
            value={stage.lyricStyle}
            options={LYRIC_STYLES}
            names={LINES_NAMES}
            disabled={off}
            onPick={(value) => {
              setStage("lyricStyle", value);
            }}
          />
        </Row>
        <Row label="Font">
          <Select
            value={stage.font}
            options={LYRIC_FONTS}
            disabled={off}
            onPick={(value) => {
              setStage("font", value);
            }}
          />
        </Row>
        <Row label="Alignment">
          <Select
            value={stage.align}
            options={LYRIC_ALIGNS}
            disabled={off}
            onPick={(value) => {
              setStage("align", value);
            }}
          />
        </Row>
        <Row label="Text size">
          <Slider
            value={stage.scale}
            min={0.6}
            max={1.8}
            step={0.05}
            unit="×"
            disabled={off}
            onChange={(value) => {
              setStage("scale", value);
            }}
          />
        </Row>
        <Row label="Upper case">
          <Toggle
            on={stage.upper}
            disabled={off}
            onChange={(on) => {
              setStage("upper", on);
            }}
          />
        </Row>
        <Row label="Show each line's time">
          <Toggle
            on={stage.stamps}
            disabled={off}
            onChange={(on) => {
              setStage("stamps", on);
            }}
          />
        </Row>
      </Section>
    </div>
  );
}

/** Hz as a short label: `125`, `1k`, `16k`. */
const bandLabel = (frequency: number): string =>
  frequency >= 1000 ? `${String(frequency / 1000)}k` : String(frequency);

/** Speed, the ten-band equaliser, the filter and loudness normalization: each change is an action on the player card. */
export function SoundFull() {
  const data: Partial<PlayerData> = usePlayerData() ?? {};
  const speed = data.speed ?? 1;
  const gains = eqOf(data);
  const filter = filterOf(data);
  const [eqOpen, setEqOpen] = useState(false);
  const [fineOpen, setFineOpen] = useState(false);

  const activePreset = EQ_PRESETS.find((preset) =>
    preset.gains.every((val, i) => (gains[i] ?? 0) === val),
  );
  const hasEqChange = gains.some((gain) => gain !== 0);
  const hasFilter = filter.kind !== "off";

  return (
    <section className="flex w-full flex-col gap-4 text-sm sm:gap-6" aria-label="Sound">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Playback speed
          </span>
          <div className="flex items-center gap-1">
            {SPEED_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  act("setSpeed", { value: preset });
                }}
                className={`rounded-md border px-2.5 py-1 text-xs tabular-nums transition-colors sm:px-2 sm:py-0.5 ${
                  Math.abs(speed - preset) < 0.01
                    ? "border-primary/60 bg-primary/15 font-medium text-primary"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                }`}
              >
                {preset}×
              </button>
            ))}
          </div>
        </div>
        <label className="hidden items-center gap-3 sm:flex">
          <span className="w-16 text-xs font-medium tabular-nums text-foreground">
            {speed.toFixed(2)}×
          </span>
          <input
            type="range"
            min={0.5}
            max={2}
            step={0.05}
            value={speed}
            onChange={(event) => {
              act("setSpeed", { value: Number(event.target.value) });
            }}
            aria-label="Playback speed"
            className="h-1.5 min-w-0 flex-1 touch-none cursor-pointer accent-primary"
          />
          <span className="hidden text-[11px] text-muted-foreground sm:inline">Pitch preserved</span>
        </label>
      </div>

      <div className="flex flex-col gap-2.5 border-t border-border pt-3 sm:gap-3 sm:pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Equaliser
          </span>
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-1">
            {EQ_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  act("setEqPreset", { gains: [...preset.gains] });
                }}
                className={`rounded-md border px-2.5 py-1 text-xs transition-colors sm:px-2 sm:py-0.5 ${
                  activePreset?.id === preset.id
                    ? "border-primary/60 bg-primary/15 font-medium text-primary"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
        {/* Mobile progressive reveal trigger for the 10-band fader rack */}
        <button
          type="button"
          aria-expanded={eqOpen}
          onClick={() => setEqOpen((open) => !open)}
          className="flex w-full items-center justify-between rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted sm:hidden"
        >
          <span className="inline-flex items-center gap-2">
            <span>Custom 10-band EQ</span>
            {hasEqChange && (
              <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                {activePreset ? activePreset.label : "Custom"}
              </span>
            )}
          </span>
          {eqOpen ? (
            <ChevronUp className="h-4 w-4 text-muted-foreground" aria-hidden />
          ) : (
            <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden />
          )}
        </button>
        <div
          className={`${
            eqOpen ? "grid" : "hidden sm:grid"
          } grid-cols-5 gap-1.5 sm:grid-cols-10 sm:gap-2`}
        >
          {EQ_BANDS.map((frequency, band) => {
            const gain = gains[band] ?? 0;
            const pct = ((gain + 12) / 24) * 100;
            const barBottom = gain >= 0 ? 50 : pct;
            const barHeight = Math.abs(pct - 50);
            return (
              <label
                key={frequency}
                className="flex flex-col items-center gap-1 rounded-lg border border-border/70 bg-card px-1 py-2 text-xs sm:gap-2 sm:px-2 sm:py-3"
              >
                <span
                  className={`whitespace-nowrap text-[10px] font-medium tabular-nums sm:text-[11px] ${
                    gain === 0 ? "text-muted-foreground" : "text-primary"
                  }`}
                >
                  {gain > 0 ? `+${String(gain)}` : String(gain)} dB
                </span>
                <div className="relative flex h-20 w-8 items-center justify-center sm:h-28">
                  {/* Track */}
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-y-1 w-1.5 rounded-full bg-secondary"
                  />
                  {/* Center 0 dB hairline */}
                  <span
                    aria-hidden
                    className="pointer-events-none absolute inset-x-1 top-1/2 h-px -translate-y-1/2 bg-border"
                  />
                  {/* Active bipolar fill */}
                  <span
                    aria-hidden
                    className={`pointer-events-none absolute w-1.5 rounded-full ${
                      gain >= 0 ? "bg-primary" : "bg-primary/60"
                    }`}
                    style={{
                      bottom: `${String(barBottom)}%`,
                      height: `${String(barHeight)}%`,
                    }}
                  />
                  {/* Thumb indicator */}
                  <span
                    aria-hidden
                    className="pointer-events-none absolute h-2.5 w-4 rounded-full bg-primary shadow-sm ring-1 ring-background/50"
                    style={{ bottom: `calc(${String(pct)}% - 5px)` }}
                  />
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={1}
                    value={gain}
                    onChange={(event) => {
                      act("setEq", { band, gain: Number(event.target.value) });
                    }}
                    aria-label={`Equaliser ${bandLabel(frequency)} Hz`}
                    className="absolute h-8 w-20 -rotate-90 touch-none cursor-pointer opacity-0 sm:w-28"
                  />
                </div>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {bandLabel(frequency)}
                </span>
              </label>
            );
          })}
        </div>
      </div>

      {/* Mobile progressive reveal trigger for fine speed & tone filter */}
      <div className="flex flex-col gap-2.5 border-t border-border pt-3 sm:pt-4">
        <button
          type="button"
          aria-expanded={fineOpen}
          onClick={() => setFineOpen((open) => !open)}
          className="flex w-full items-center justify-between rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted sm:hidden"
        >
          <span className="inline-flex items-center gap-2">
            <span>Fine speed & filter</span>
            {hasFilter && (
              <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                {filter.kind === "lowpass" ? "Low-pass" : "High-pass"}
              </span>
            )}
          </span>
          {fineOpen ? (
            <ChevronUp className="h-4 w-4 text-muted-foreground" aria-hidden />
          ) : (
            <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden />
          )}
        </button>
        <div
          className={`${
            fineOpen ? "flex" : "hidden sm:flex"
          } flex-col gap-3 rounded-lg border border-border/70 bg-card/60 p-3 sm:flex-row sm:flex-wrap sm:items-center sm:rounded-none sm:border-0 sm:bg-transparent sm:p-0`}
        >
          <label className="flex w-full items-center gap-3 text-xs text-muted-foreground sm:hidden">
            <span className="w-14 shrink-0 font-medium tabular-nums text-foreground">
              {speed.toFixed(2)}×
            </span>
            <input
              type="range"
              min={0.5}
              max={2}
              step={0.05}
              value={speed}
              onChange={(event) => {
                act("setSpeed", { value: Number(event.target.value) });
              }}
              aria-label="Fine playback speed"
              className="h-1.5 min-w-0 flex-1 touch-none cursor-pointer accent-primary"
            />
          </label>
          <div className="flex flex-wrap items-center gap-3 sm:w-full">
            <Choice
              label="Filter"
              options={FILTERS}
              value={filter.kind}
              names={{ lowpass: "low-pass", highpass: "high-pass" }}
              onPick={(kind) => {
                act("setFilter", { kind, cutoff: filter.cutoff });
              }}
            />
            <label className="flex w-full min-w-0 basis-full flex-1 items-center gap-2 text-xs text-muted-foreground sm:w-auto sm:min-w-[200px] sm:basis-auto">
              <span className="w-20 tabular-nums text-foreground">
                {filter.cutoff >= 1000
                  ? `${(filter.cutoff / 1000).toFixed(1)} kHz`
                  : `${String(Math.round(filter.cutoff))} Hz`}
              </span>
              <input
                type="range"
                min={Math.log2(40)}
                max={Math.log2(16000)}
                step={0.05}
                value={Math.log2(filter.cutoff)}
                disabled={filter.kind === "off"}
                onChange={(event) => {
                  act("setFilter", {
                    kind: filter.kind,
                    cutoff: Math.round(Math.pow(2, Number(event.target.value))),
                  });
                }}
                aria-label="Filter cutoff"
                className="h-1.5 min-w-0 flex-1 touch-none cursor-pointer accent-primary disabled:opacity-40"
              />
            </label>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <label className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">Normalize loudness (ReplayGain)</span>
          <Toggle
            on={data.replayGain === true}
            onChange={(on) => {
              act("setReplayGain", { enabled: on });
            }}
          />
        </label>
        <button
          type="button"
          onClick={() => {
            act("resetSound");
          }}
          className="rounded-md border border-border bg-secondary px-3 py-1.5 text-sm font-medium hover:bg-secondary/80"
        >
          Reset sound
        </button>
      </div>
    </section>
  );
}

/** Tile: what is changed from plain playback. */
export function SoundThumbnail() {
  const data: Partial<PlayerData> = usePlayerData() ?? {};
  const speed = data.speed ?? 1;
  const filter = filterOf(data);
  const parts = [
    speed !== 1 ? `${speed.toFixed(2)}×` : "",
    eqOf(data).some((gain) => gain !== 0) ? "equaliser on" : "",
    filter.kind !== "off" ? `${filter.kind === "lowpass" ? "low-pass" : "high-pass"} filter` : "",
    data.replayGain === true ? "normalized" : "",
  ].filter(Boolean);
  return <p className="text-sm text-muted-foreground">{parts.join(" · ") || "Flat"}</p>;
}
