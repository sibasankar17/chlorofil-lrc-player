/**
 * The word review of one song's lyric lines: a waveform timeline with a box per word, a toolbar
 * for the selected word, and every line as word chips.
 *
 * Edits go through `lyrics/wordEdits` and are written with the line's `setTiming` action, so each
 * one can be undone and redone here (the shell's undo is workspace-wide: it would undo the player
 * too). With Draft on, edits stay in this view until Save writes the changed lines; Discard drops
 * them.
 *
 * Timeline: drag the playhead handle to seek, drag a word's edge to move its start or end, drag a
 * word in the lower lane to move it whole, drag anywhere else (or wheel sideways / Shift +
 * wheel) to pan, click a word to hear it, click empty space to seek. Times come from the
 * engine's playhead, which is right also when another device plays.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChildSummary } from "@chlorofil-os/core";
import {
  ArrowLeft,
  AudioWaveform,
  Check,
  HardDrive,
  List,
  LocateFixed,
  WholeWord,
  Wrench,
  HelpCircle,
  AlignStartVertical,
  FilePen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Lightbulb,
  ListMusic,
  Music,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  Save,
  SkipBack,
  SlidersHorizontal,
  Square,
  ZoomIn,
  ZoomOut,
  Stamp,
  Trash2,
  Undo2,
} from "lucide-react";
import { FACT, formatLength, formatStamp, parseStamp, type WordTiming } from "../music/data";
import { joinBetweenLines, musicSections, type Span } from "../lyrics/musicSections";
import { suggestStarts } from "../lyrics/lineSuggest";
import {
  acceptLine as acceptLineEdit,
  acceptWord as acceptWordEdit,
  type LineTiming,
  moveWord,
  sameTiming,
  setWordEnd,
  setWordStart,
  setWordText,
  deleteWord,
  setLineStart,
  shiftLine,
  startAtFirstWord,
} from "../lyrics/wordEdits";
import {
  audio,
  getPlayheadTime,
  holdPlayheadSync,
  lineCommands,
  playerCommands,
  seek,
  subscribeSeek,
} from "../player/engine";
import { isLocalSongId } from "../player/localAudio";
import { usePlayerData } from "../workspace";
import type { Song } from "../subsonic/api";
import { fetchSongFiles, type SongFiles, type StoredFile } from "../lyrics/service";
import { WORKSPACE_ID } from "../types/names";
import { useAudio, usePlayhead } from "./hooks";
import { type Peaks, usePeaks } from "./Waveform";
import type { PeaksTrack } from "../lyrics/service";
import { Badge, Button, IconButton, SectionTitle } from "./ui";
import { LineEditor } from "./LineEditor";
import { SuggestedLines } from "./SuggestedLines";
import { VersionsPanel } from "./VersionsPanel";
import { saveVersion } from "../lyrics/versions";
import type { LyricsVersion } from "../types/lyrics";

const NO_VERSIONS: readonly LyricsVersion[] = [];
const NO_SUGGESTIONS: readonly (number | null)[] = [];

const FLAG_WORDS: Record<string, string> = {
  low: "unsure",
  silent: "no voice",
  short: "very short",
  long: "very long",
  order: "out of order",
};

interface ReviewWord {
  readonly lineId: string;
  readonly lineIndex: number;
  readonly wordIndex: number;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly score?: number | undefined;
  readonly voice?: number | undefined;
  readonly flags?: readonly string[] | undefined;
}

/** A music stretch on the timeline; `marked` when a ♪ line already starts in it. */
interface MusicMark extends Span {
  readonly marked: boolean;
}

/** A line on the timeline: its start, text and first word's start (where its start snaps to). */
interface LineMark {
  readonly start: number | null;
  readonly text: string;
  readonly firstWord: number | null;
}

/**
 * A word still to check: it has flags (the aligner flags low scores as "low"). The same rule as
 * the `lyrics.flagged` fact, and Good / Accept line clear it, so the counts agree and reach 0.
 */
function isWordDoubtful(w: { readonly flags?: readonly string[] | undefined }): boolean {
  return w.flags !== undefined && w.flags.length > 0;
}

function wordColors(w: {
  readonly flags?: readonly string[] | undefined;
  readonly score?: number | undefined;
}): {
  readonly text: string;
  readonly border: string;
  readonly bg: string;
  readonly hex: string;
} {
  if (isWordDoubtful(w)) {
    return {
      text: "text-rose-400",
      border: "border-rose-500/60",
      bg: "bg-rose-500/15",
      hex: "#FF5C7A",
    };
  }
  if (typeof w.score === "number" && w.score < 0.6) {
    return {
      text: "text-amber-400",
      border: "border-amber-500/60",
      bg: "bg-amber-500/15",
      hex: "#FFB43D",
    };
  }
  return {
    text: "text-emerald-400",
    border: "border-emerald-500/50",
    bg: "bg-emerald-500/10",
    hex: "#58E6CF",
  };
}

/** The ruler strip and music lane: ruler holds ticks and the playhead handle; music lane marks stretches with no voice. */
const RULER_H = 20;
const PLAYHEAD_HANDLE_W = 14;
const PLAYHEAD_HANDLE_H = 16;
const PLAYHEAD_HIT = 16;
const BAR_HIT = 10;
const MUSIC_Y = RULER_H;
const MUSIC_H = 16;
const WAVE_TOP = MUSIC_Y + MUSIC_H + 4;
const WAVE_LANE = 48;
const LANE_H = 46;
const LINE_H = 30;

/**
 * The timeline's rows below the music lane for `waves` waveform lanes shown: the waveforms
 * (48 px each), the word lane, then the line lane (each line's full text, start to next start).
 */
function layoutFor(waves: number) {
  const WAVE_H = waves === 0 ? 8 : waves * WAVE_LANE;
  const LANE_Y = WAVE_TOP + WAVE_H + 4;
  const LINE_Y = LANE_Y + LANE_H + 4;
  return { WAVE_H, LANE_Y, LINE_Y, TOTAL_CANVAS_H: LINE_Y + LINE_H + 4 };
}

const TRACKS: readonly PeaksTrack[] = ["mix", "vocals", "music", "left", "right"];
const WAVES_KEY = "lrc.review.waves.v3";
/** Whether the Lines list is open (kept in this browser; folded by default). */
const LINES_OPEN_KEY = "lrc.review.linesOpen";
/** Whether the timeline shows its waveform (kept in this browser; shown by default). */
const WAVE_OPEN_KEY = "lrc.review.waveOpen";
const WAVE_NAMES: Record<PeaksTrack, string> = {
  mix: "mix",
  vocals: "vocals",
  music: "music",
  left: "left channel",
  right: "right channel",
};
const WAVE_COLORS: Record<PeaksTrack, string> = {
  mix: "#94a3b8",
  vocals: "#6366f1",
  music: "#14b8a6",
  left: "#f59e0b",
  right: "#ec4899",
};

/** A waveform lane of the timeline: which track, how it is named and drawn. */
export interface WaveLane {
  readonly key: PeaksTrack;
  readonly label: string;
  readonly color: string;
  readonly peaks: Peaks | null | undefined;
}
/** The narrowest timeline (seconds) and the steps of the width list. */
const ZOOM_MIN = 1;
const ZOOM_STEPS: readonly number[] = [2, 4, 6, 12, 24, 48, 120, 300];

/** How close (px) to a word's edge a press grabs that edge. */
const EDGE = 7;

/** A timeline start kept inside the song: not before 0, not past the last `zoom` seconds. */
function clampView(start: number, zoom: number, duration: number): number {
  const last = duration > 0 ? Math.max(0, duration - zoom) : Number.POSITIVE_INFINITY;
  return Math.min(last, Math.max(0, start));
}

/** The timeline start that puts `t` 30% in from the left. */
function viewFor(t: number, zoom: number, duration: number): number {
  return clampView(t - zoom * 0.3, zoom, duration);
}

/** What a press on the timeline holds. */
type Grab = "start" | "end" | "move" | "line" | "playhead" | "pan";

interface Drag {
  readonly px: number;
  readonly t0: number;
  readonly viewStart: number;
  readonly grab: Grab;
  /** The word pressed on (also for "pan" over a word: a click on it plays it). */
  readonly word: number | null;
  /** The line whose start bar is held ("line"), by its index in `marks`. */
  readonly line: number | null;
  moved: boolean;
}

/** The dragged line start while the pointer is down; `whole` = its words move with it (Shift). */
interface LinePreview {
  readonly line: number;
  readonly start: number;
  readonly whole: boolean;
}

/** The dragged word's times while the pointer is down. */
interface Preview {
  readonly word: number;
  readonly start: number;
  readonly end: number;
}

function ReviewWaveform({
  waves,
  overview,
  music,
  duration,
  words,
  marks,
  chosen,
  zoom,
  live,
  playing,
  readOnly,
  viewStartRef,
  followRef,
  onSelect,
  onPlayWord,
  onSetStart,
  onSetEnd,
  onMove,
  onSetLineStart,
  onPickTime,
  onZoom,
  onScrubTime,
  gain,
  suggested,
}: {
  /** The waveform lanes shown, top to bottom (vocals, music, left, right as switched on). */
  waves: readonly WaveLane[];
  /** The waveform of the whole-song strip under the timeline (the vocals). */
  overview: Peaks | null | undefined;
  music: readonly MusicMark[];
  /** Suggested start per line (as `marks`), drawn amber; none when hidden. */
  suggested: readonly (number | null)[];
  duration: number;
  words: readonly ReviewWord[];
  marks: readonly LineMark[];
  chosen: number;
  zoom: number;
  live: boolean;
  playing: boolean;
  readOnly: boolean;
  viewStartRef: React.MutableRefObject<number>;
  followRef: React.MutableRefObject<boolean>;
  onSelect: (index: number) => void;
  onPlayWord: (index: number) => void;
  onSetStart: (index: number, at: number) => void;
  onSetEnd: (index: number, at: number) => void;
  onMove: (index: number, by: number) => void;
  onSetLineStart: (line: number, at: number, whole: boolean) => void;
  /** A press in the line lane at this time: the line that starts last before it is the one to edit. */
  onPickTime: (at: number) => void;
  /** A new timeline width with `at` kept at `frac` of the width (wheel zoom at the pointer). */
  onZoom: (next: number, at: number, frac: number) => void;
  /** Preview timestamp while dragging the playhead handle (null when released). */
  onScrubTime?: (seconds: number | null) => void;
  /** How much taller the waveforms are drawn (quiet tracks, channels). */
  gain: number;
}) {
  const { WAVE_H, LANE_Y, LINE_Y, TOTAL_CANVAS_H } = layoutFor(waves.length);
  const tlCanvas = useRef<HTMLCanvasElement>(null);
  const ovCanvas = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const previewRef = useRef<Preview | null>(null);
  const linePreviewRef = useRef<LinePreview | null>(null);
  const playheadPreviewRef = useRef<number | null>(null);
  const pendingPlayheadRef = useRef<{ target: number; until: number } | null>(null);
  const hoverPlayheadRef = useRef(false);
  const onScrubTimeRef = useRef(onScrubTime);
  onScrubTimeRef.current = onScrubTime;
  const playingRef = useRef(playing);
  playingRef.current = playing;

  /** Current playhead position shown in the canvas (keeps preview/pending target steady during seeks). */
  const shownPlayhead = useCallback((actual: number): number => {
    if (dragRef.current?.grab === "playhead" && playheadPreviewRef.current !== null) {
      return playheadPreviewRef.current;
    }
    const pending = pendingPlayheadRef.current;
    if (pending) {
      if (
        performance.now() >= pending.until ||
        (!audio.seeking && Math.abs(actual - pending.target) <= 0.75)
      ) {
        pendingPlayheadRef.current = null;
      } else {
        return pending.target;
      }
    }
    return actual;
  }, []);

  const songLength = duration || (live ? audio.duration : 0) || 0;

  useEffect(() => {
    const tl = tlCanvas.current;
    const ov = ovCanvas.current;
    if (!tl || !ov) return;
    const g = tl.getContext("2d");
    const og = ov.getContext("2d");
    if (!g || !og) return;

    let frame = requestAnimationFrame(function draw() {
      frame = requestAnimationFrame(draw);

      const dpr = window.devicePixelRatio || 1;
      const W = tl.clientWidth;
      const H = TOTAL_CANVAS_H;
      // Rounded: the backing store is integer-sized, so a fractional dpr would resize it every frame.
      const pixelW = Math.round(W * dpr);
      const pixelH = Math.round(H * dpr);
      if (tl.width !== pixelW || tl.height !== pixelH) {
        tl.width = pixelW;
        tl.height = pixelH;
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);

      const t = live ? getPlayheadTime() : -1;
      // Follow this song's playhead while it plays (paused seeks move the view themselves), never
      // while a word is being dragged: the view must stay under the pointer.
      if (live && playingRef.current && followRef.current && !dragRef.current) {
        viewStartRef.current = viewFor(t, zoom, songLength);
      }
      const viewStart = viewStartRef.current;
      const t1 = viewStart + zoom;
      const X = (s: number) => ((s - viewStart) / zoom) * W;
      const T = (px: number) => viewStart + (px / W) * zoom;

      g.fillStyle = "#120e20";
      g.fillRect(0, 0, W, H);

      // Ruler
      g.fillStyle = "#17122b";
      g.fillRect(0, 0, W, RULER_H);
      g.fillStyle = "#2c2542";
      g.fillRect(0, RULER_H - 1, W, 1);
      g.font = "10px ui-monospace, monospace";
      g.textBaseline = "top";
      // A tick every 1, 2, 5, 10, 15, 30 s or 1, 2, 5 min: at least 70 px apart at any zoom.
      const tick =
        [1, 2, 5, 10, 15, 30, 60, 120, 300].find((step) => (step / zoom) * W >= 70) ?? 600;
      for (let s = Math.ceil(viewStart / tick) * tick; s < t1; s += tick) {
        const x = X(s);
        g.fillStyle = "#3a3158";
        g.fillRect(x, RULER_H - 6, 1, 6);
        g.fillStyle = "#9ca3af";
        g.fillText(formatStamp(s).slice(0, -3), x + 4, 4);
      }

      // Music lane: amber = no ♪ line there yet (Add ♪ fillers), indigo = marked
      g.fillStyle = "#16122a";
      g.fillRect(0, MUSIC_Y, W, MUSIC_H);
      music.forEach((span) => {
        if (span.end < viewStart || span.start > t1) return;
        const x0 = Math.max(0, X(span.start));
        const x1 = Math.min(W, X(span.end));
        const col = span.marked ? "#818cf8" : "#FFB43D";
        g.fillStyle = col + "40";
        g.fillRect(x0, MUSIC_Y, x1 - x0, MUSIC_H);
        g.fillStyle = col;
        g.fillRect(X(span.start), MUSIC_Y, 2, MUSIC_H);
        g.save();
        g.beginPath();
        g.rect(x0, MUSIC_Y, x1 - x0, MUSIC_H);
        g.clip();
        g.font = "10px ui-monospace, monospace";
        g.fillText(
          `♪ ${formatStamp(span.start)}–${formatStamp(span.end)}`,
          Math.max(x0, X(span.start)) + 5,
          MUSIC_Y + 3,
        );
        g.restore();
      });

      // Waveform lanes, as switched on: each track in its own band, named at its left
      g.fillStyle = "#1a1530";
      g.fillRect(0, WAVE_TOP, W, WAVE_H);
      waves.forEach((wave, lane) => {
        const top = WAVE_TOP + lane * WAVE_LANE;
        const height = WAVE_LANE - 1;
        if (lane > 0) {
          g.fillStyle = "#120e20";
          g.fillRect(0, top - 1, W, 1);
        }
        const track = wave.peaks;
        if (track && track.peaks.length > 0) {
          // Per pixel: the loudest peak drawn faint, the average level solid; true scale (×1
          // = full height at full scale), so a loud and a quiet track look different.
          const mid = top + height / 2;
          const half = height / 2;
          for (let px = 0; px < W; px++) {
            const a = Math.floor(T(px) * track.rate);
            const b = Math.max(a + 1, Math.floor(T(px + 1) * track.rate));
            let p = 0;
            let sum = 0;
            let n = 0;
            for (let i = Math.max(0, a); i < b && i < track.peaks.length; i++) {
              const val = track.peaks[i] ?? 0;
              if (val > p) p = val;
              sum += val;
              n += 1;
            }
            if (n === 0) continue;
            const peakH = Math.min(1, (p / 255) * gain) * half;
            const meanH = Math.min(1, (sum / n / 255) * gain) * half;
            g.globalAlpha = 0.35;
            g.fillStyle = wave.color;
            g.fillRect(px, mid - peakH, 1, Math.max(1, peakH * 2));
            g.globalAlpha = 1;
            g.fillRect(px, mid - meanH, 1, Math.max(1, meanH * 2));
          }
        }
        g.font = "10px ui-monospace, monospace";
        g.fillStyle = "#e5e7eb";
        g.fillText(
          wave.peaks === undefined
            ? `${wave.label}: reading…`
            : wave.peaks === null
              ? `${wave.label}: none yet`
              : wave.label,
          4,
          top + 3,
        );
      });

      // Line lane: each timed line as a box to the next line's start, its full text in it; the
      // line under the playhead lit. Its start also as a dashed marker over waveform and words.
      g.fillStyle = "#16122a";
      g.fillRect(0, LINE_Y, W, LINE_H);
      const held = linePreviewRef.current;
      const timedMarks = marks
        .map((mark, index) => ({
          ...mark,
          index,
          start: held?.line === index ? held.start : mark.start,
        }))
        .filter((mark): mark is LineMark & { index: number; start: number } => mark.start !== null)
        .sort((a, b) => a.start - b.start);
      timedMarks.forEach((mark, i) => {
        const next = timedMarks[i + 1]?.start ?? songLength;
        const end = Math.max(mark.start + 0.5, next || mark.start + zoom);
        if (end < viewStart || mark.start > t1) return;
        const x = X(mark.start);
        const x1 = X(end);
        const lit = live && t >= mark.start && t < end;
        g.strokeStyle = "#818cf8";
        g.setLineDash([4, 4]);
        g.beginPath();
        g.moveTo(x, WAVE_TOP);
        g.lineTo(x, LINE_Y);
        g.stroke();
        g.setLineDash([]);
        g.fillStyle = lit ? "#4f46e5" : "#2a2350";
        g.fillRect(x + 1, LINE_Y + 2, Math.max(2, x1 - x - 2), LINE_H - 4);
        // The start bar: a handle to drag (the line's start; Shift: the whole line)
        const dragged = held?.line === mark.index;
        g.fillStyle = dragged ? "#ffffff" : "#a5b4fc";
        g.fillRect(x - 2, LINE_Y + 1, 5, LINE_H - 2);
        g.save();
        g.beginPath();
        g.rect(x + 2, LINE_Y, Math.max(0, x1 - x - 4), LINE_H);
        g.clip();
        g.fillStyle = lit ? "#ffffff" : "#e0e7ff";
        g.font = "600 14px system-ui, sans-serif";
        // Scrolled past the line's start: keep its text at the left edge, readable.
        g.fillText(mark.text || "♪ music", Math.max(x + 8, 6), LINE_Y + 8);
        g.restore();
        if (dragged) {
          g.fillStyle = "#ffffff";
          g.font = "11px ui-monospace, monospace";
          const label = `${held.whole ? "line + words " : "line "}${formatStamp(mark.start)}${
            mark.firstWord !== null && Math.abs(mark.firstWord - mark.start) < 0.005
              ? " = first word"
              : ""
          }`;
          g.fillText(label, x + 6, WAVE_TOP + 4);
        }
      });

      // Suggested line starts (output only): an amber dashed marker per line; a line with no time
      // yet also shows its text faint at the suggestion, to the next suggestion
      const sugg = suggested
        .map((at, index) => ({ at, index }))
        .filter((s): s is { at: number; index: number } => s.at !== null)
        .sort((a, b) => a.at - b.at);
      sugg.forEach(({ at, index }, n) => {
        if (at < viewStart - zoom || at > t1) return;
        const x = X(at);
        g.strokeStyle = "rgba(245, 158, 11, 0.75)";
        g.setLineDash([2, 3]);
        g.beginPath();
        g.moveTo(x, WAVE_TOP);
        g.lineTo(x, LINE_Y + LINE_H);
        g.stroke();
        g.setLineDash([]);
        g.fillStyle = "#f59e0b";
        g.beginPath();
        g.moveTo(x - 4, LINE_Y);
        g.lineTo(x + 4, LINE_Y);
        g.lineTo(x, LINE_Y + 5);
        g.fill();
        const mark = marks[index];
        if (mark?.start === null) {
          const nextAt = sugg[n + 1]?.at ?? at + zoom;
          g.save();
          g.beginPath();
          g.rect(x + 2, LINE_Y, Math.max(0, X(nextAt) - x - 4), LINE_H);
          g.clip();
          g.globalAlpha = 0.6;
          g.fillStyle = "#fcd34d";
          g.font = "italic 13px system-ui, sans-serif";
          g.fillText(mark.text || "♪ music", Math.max(x + 8, 6), LINE_Y + 9);
          g.globalAlpha = 1;
          g.restore();
        }
      });

      // Word boxes (the dragged one at its preview times)
      const preview = previewRef.current;
      words.forEach((w, i) => {
        const start = preview?.word === i ? preview.start : w.start;
        const end = preview?.word === i ? preview.end : w.end;
        if (end < viewStart || start > t1) return;
        const x0 = X(start);
        const x1 = Math.max(x0 + 4, X(end));
        const boxW = x1 - x0;
        const isSel = i === chosen;
        const col = wordColors(w).hex;

        g.fillStyle = col + (isSel ? "38" : "18");
        g.fillRect(x0, WAVE_TOP, boxW, WAVE_H);
        g.fillStyle = col;
        g.fillRect(x0, WAVE_TOP, isSel ? 3 : 2, WAVE_H);

        g.fillStyle = col + (isSel ? "66" : "28");
        g.fillRect(x0, LANE_Y, boxW, LANE_H);
        g.strokeStyle = isSel ? "#ffffff" : col;
        g.lineWidth = isSel ? 2 : 1;
        g.strokeRect(x0 + 0.5, LANE_Y + 0.5, boxW - 1, LANE_H - 1);
        g.lineWidth = 1;

        if (isSel) {
          g.fillStyle = "#ffffff";
          g.fillRect(x0 - 2, LANE_Y + 8, 4, LANE_H - 16);
          g.fillRect(x1 - 2, LANE_Y + 8, 4, LANE_H - 16);
        }

        g.save();
        g.beginPath();
        g.rect(x0, LANE_Y, boxW, LANE_H);
        g.clip();
        g.fillStyle = "#f3f4f6";
        g.font = "bold 13px system-ui, sans-serif";
        g.fillText(w.text + (isWordDoubtful(w) ? "" : " ✓"), x0 + 6, LANE_Y + 6);
        g.fillStyle = "#9ca3af";
        g.font = "10px ui-monospace, monospace";
        g.fillText(w.score !== undefined ? w.score.toFixed(2) : "filler", x0 + 6, LANE_Y + 26);
        g.restore();

        if (preview?.word === i) {
          // The times being dragged to, above the box.
          g.fillStyle = "#ffffff";
          g.font = "11px ui-monospace, monospace";
          g.fillText(`${formatStamp(start)} → ${formatStamp(end)}`, x0 + 4, WAVE_TOP + 4);
        }
      });

      const scrubbing = dragRef.current?.grab === "playhead" && playheadPreviewRef.current !== null;
      const playheadT = live ? shownPlayhead(t) : t;
      if (live && playheadT >= viewStart && playheadT <= t1) {
        const cx = X(playheadT);
        const active = scrubbing || hoverPlayheadRef.current;
        const barW = scrubbing ? 2.5 : 2;
        const barX = Math.max(0, Math.min(W - barW, cx - barW / 2));
        g.fillStyle = "#ffffff";
        g.fillRect(barX, PLAYHEAD_HANDLE_H - 2, barW, H - (PLAYHEAD_HANDLE_H - 2));

        // Top scrub handle seated directly on the vertical playhead bar
        const halfW = PLAYHEAD_HANDLE_W / 2 + (active ? 1 : 0);
        const top = 1;
        const shoulder = 10;
        const tip = PLAYHEAD_HANDLE_H + (active ? 1 : 0);
        const r = 2;
        g.save();
        g.beginPath();
        g.moveTo(cx - halfW + r, top);
        g.lineTo(cx + halfW - r, top);
        g.quadraticCurveTo(cx + halfW, top, cx + halfW, top + r);
        g.lineTo(cx + halfW, shoulder);
        g.lineTo(cx, tip);
        g.lineTo(cx - halfW, shoulder);
        g.lineTo(cx - halfW, top + r);
        g.quadraticCurveTo(cx - halfW, top, cx - halfW + r, top);
        g.closePath();
        g.fillStyle = active ? "#34d399" : "#10b981";
        g.fill();
        g.lineWidth = 1.5;
        g.strokeStyle = "#ffffff";
        g.stroke();
        g.fillStyle = "#062c22";
        g.fillRect(cx - 2.5, 4, 1.5, 4.5);
        g.fillRect(cx + 1, 4, 1.5, 4.5);
        g.restore();

        if (scrubbing && dragRef.current?.moved) {
          const label = formatStamp(playheadT);
          g.font = "600 11px ui-monospace, monospace";
          const textW = g.measureText(label).width;
          const lx = cx + 8 + textW > W - 4 ? Math.max(4, cx - textW - 14) : cx + 6;
          g.fillStyle = "rgba(18, 14, 32, 0.85)";
          g.fillRect(lx - 3, WAVE_TOP + 2, textW + 6, 15);
          g.fillStyle = "#ffffff";
          g.fillText(label, lx, WAVE_TOP + 4);
        }
      }

      // Overview: the whole song, its words and lines, and the part the timeline shows.
      const ovW = ov.clientWidth;
      const ovH = 32;
      const ovPixelW = Math.round(ovW * dpr);
      const ovPixelH = Math.round(ovH * dpr);
      if (ov.width !== ovPixelW || ov.height !== ovPixelH) {
        ov.width = ovPixelW;
        ov.height = ovPixelH;
      }
      og.setTransform(dpr, 0, 0, dpr, 0, 0);
      og.clearRect(0, 0, ovW, ovH);
      og.fillStyle = "#191428";
      og.fillRect(0, 0, ovW, ovH);

      const dur = songLength || 1;
      const peaks = overview;
      if (peaks) {
        og.fillStyle = "#374151";
        for (let px = 0; px < ovW; px++) {
          const a = Math.floor((px / ovW) * dur * peaks.rate);
          const b = Math.max(a + 1, Math.floor(((px + 1) / ovW) * dur * peaks.rate));
          let p = 0;
          for (let i = Math.max(0, a); i < b && i < peaks.peaks.length; i++) {
            const val = peaks.peaks[i] ?? 0;
            if (val > p) p = val;
          }
          const barH = Math.min(1, (p / 255) * 1.5) * (ovH / 2);
          og.fillRect(px, ovH / 2 - barH, 1, Math.max(1, barH * 2));
        }
      }
      words.forEach((w) => {
        og.fillStyle = isWordDoubtful(w) ? "#FF5C7A" : "#58E6CF";
        og.fillRect((w.start / dur) * ovW, 0, 2, 7);
      });
      marks.forEach((mark) => {
        if (mark.start === null) return;
        og.fillStyle = "#818cf8";
        og.fillRect((mark.start / dur) * ovW, ovH - 6, 1, 6);
      });
      const vx = (viewStart / dur) * ovW;
      const vw = (zoom / dur) * ovW;
      og.fillStyle = "rgba(255, 255, 255, 0.18)";
      og.fillRect(vx, 0, vw, ovH);
      og.strokeStyle = "rgba(255, 255, 255, 0.4)";
      og.strokeRect(vx + 0.5, 0.5, vw - 1, ovH - 1);
      if (live) {
        og.fillStyle = "#ffffff";
        og.fillRect((playheadT / dur) * ovW, 0, 2, ovH);
      }
    });

    return () => {
      cancelAnimationFrame(frame);
    };
  }, [
    waves,
    gain,
    suggested,
    overview,
    WAVE_H,
    LANE_Y,
    LINE_Y,
    TOTAL_CANVAS_H,
    music,
    marks,
    words,
    chosen,
    zoom,
    songLength,
    live,
    followRef,
    viewStartRef,
    shownPlayhead,
  ]);

  /** What a press at (px, py) grabs: the playhead handle first, then word edges, bar body, words, or lines. */
  const grabAt = useCallback(
    (px: number, py: number, W: number): { word: number | null; grab: Grab; line?: number } => {
      const X = (s: number) => ((s - viewStartRef.current) / zoom) * W;
      const headPx = live ? X(shownPlayhead(getPlayheadTime())) : null;
      if (
        headPx !== null &&
        py < LANE_Y &&
        (py <= WAVE_TOP
          ? Math.abs(px - headPx) <= PLAYHEAD_HIT
          : playingRef.current && Math.abs(px - headPx) <= BAR_HIT)
      ) {
        return { word: null, grab: "playhead" };
      }
      // The line lane: a line's start bar drags that line's start; elsewhere a press pans, a click seeks.
      if (py >= LINE_Y) {
        let best = -1;
        marks.forEach((mark, index) => {
          if (mark.start === null || Math.abs(px - X(mark.start)) > EDGE + 2) return;
          const near = marks[best]?.start;
          if (best < 0 || (near != null && Math.abs(px - X(mark.start)) < Math.abs(px - X(near)))) {
            best = index;
          }
        });
        return best >= 0 ? { word: null, grab: "line", line: best } : { word: null, grab: "pan" };
      }
      // The edge nearest the pointer, within EDGE px. Where two words touch, the press goes to
      // the word it is inside (just right of the boundary: the next word's start; just left:
      // this word's end); a short word's edges split it at its middle; the selected word wins
      // only a tie.
      let best: { word: number; grab: Grab; score: number } | null = null;
      words.forEach((w, i) => {
        const xs = X(w.start);
        const xe = X(w.end);
        const half = Math.max(1, (xe - xs) / 2);
        const consider = (grab: Grab, x: number, outside: boolean) => {
          const d = Math.abs(px - x);
          // Inside the word an edge reaches at most to its middle; outside, the full EDGE.
          if (d > (outside ? EDGE : Math.min(EDGE, half))) return;
          const score = d + (outside ? EDGE / 2 : 0) - (i === chosen ? 0.25 : 0);
          if (!best || score < best.score) best = { word: i, grab, score };
        };
        consider("start", xs, px < xs);
        consider("end", xe, px > xe);
      });
      const edge = best as { word: number; grab: Grab; score: number } | null;
      if (edge) return { word: edge.word, grab: edge.grab };
      if (headPx !== null && py < LANE_Y && Math.abs(px - headPx) <= BAR_HIT) {
        return { word: null, grab: "playhead" };
      }
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (w && px >= X(w.start) && px <= X(w.end)) {
          // In the word lane a word moves whole; on the waveform it pans (a click still plays it).
          return {
            word: i,
            grab: py >= LANE_Y && py < LANE_Y + LANE_H ? "move" : "pan",
          };
        }
      }
      return { word: null, grab: "pan" };
    },
    [live, words, marks, chosen, zoom, viewStartRef, LANE_Y, LINE_Y, shownPlayhead],
  );

  // Ctrl/⌘ + wheel (a trackpad pinch too) zooms around the pointer; sideways wheel (trackpad, or
  // Shift + wheel) pans; a plain wheel still scrolls the page.
  useEffect(() => {
    const tl = tlCanvas.current;
    if (!tl) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const box = tl.getBoundingClientRect();
        const frac = Math.min(1, Math.max(0, (e.clientX - box.left) / Math.max(1, box.width)));
        const at = viewStartRef.current + frac * zoom;
        onZoom(zoom * Math.exp(e.deltaY * 0.0025), at, frac);
        return;
      }
      const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (!sideways && !e.shiftKey) return;
      const dx = sideways ? e.deltaX : e.deltaY;
      if (dx === 0) return;
      e.preventDefault();
      followRef.current = false;
      const by = (dx / Math.max(1, tl.clientWidth)) * zoom;
      viewStartRef.current = clampView(viewStartRef.current + by, zoom, songLength);
    };
    tl.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      tl.removeEventListener("wheel", onWheel);
    };
  }, [zoom, songLength, followRef, viewStartRef, onZoom]);

  /** The overview was pressed at `t`: seek there if this song is loaded, else just look there. */
  const lookAt = (t: number) => {
    if (live) {
      seek(t);
      followRef.current = true;
    } else {
      followRef.current = false;
    }
    viewStartRef.current = viewFor(t, zoom, songLength);
  };

  const overviewTime = (e: React.PointerEvent<HTMLCanvasElement>): number => {
    const box = e.currentTarget.getBoundingClientRect();
    const dur = songLength || 1;
    return Math.max(0, Math.min(dur, ((e.clientX - box.left) / box.width) * dur));
  };

  const endDrag = () => {
    dragRef.current = null;
    previewRef.current = null;
    linePreviewRef.current = null;
    playheadPreviewRef.current = null;
    onScrubTimeRef.current?.(null);
  };

  const scrubTimeAt = (px: number, width: number): number => {
    const raw = viewStartRef.current + (px / Math.max(1, width)) * zoom;
    const minT = Math.max(0, viewStartRef.current);
    const maxT =
      songLength > 0
        ? Math.min(songLength, viewStartRef.current + zoom)
        : viewStartRef.current + zoom;
    return Math.max(minT, Math.min(Math.max(minT, maxT), raw));
  };

  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border bg-card/60 p-2 shadow-sm">
      <canvas
        ref={tlCanvas}
        role="img"
        aria-label="Timeline: drag the playhead handle to seek, drag a word's edge or body to adjust it, drag elsewhere to pan, click a word to hear it"
        data-no-swipe
        data-no-drag
        style={{ height: TOTAL_CANVAS_H }}
        className="w-full touch-none select-none rounded bg-[#120e20]"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const box = e.currentTarget.getBoundingClientRect();
          const px = e.clientX - box.left;
          const py = e.clientY - box.top;
          const grabbed = grabAt(px, py, box.width);
          if (py >= LINE_Y) onPickTime(viewStartRef.current + (px / box.width) * zoom);
          const grab: Grab =
            readOnly && grabbed.grab !== "pan" && grabbed.grab !== "playhead"
              ? "pan"
              : grabbed.grab;
          // Pressing selects the word, but never plays it or moves the view: it stays under the pointer.
          if (grabbed.word !== null && grab !== "pan") onSelect(grabbed.word);
          if (grab === "playhead") {
            e.stopPropagation();
            e.preventDefault();
            const currentT = Math.max(0, shownPlayhead(getPlayheadTime()));
            pendingPlayheadRef.current = null;
            playheadPreviewRef.current = currentT;
            onScrubTimeRef.current?.(currentT);
            e.currentTarget.style.cursor = "ew-resize";
          }
          dragRef.current = {
            px,
            t0: viewStartRef.current + (px / box.width) * zoom,
            viewStart: viewStartRef.current,
            grab,
            word: grabbed.word,
            line: grab === "line" ? (grabbed.line ?? null) : null,
            moved: false,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = e.clientX - box.left;
          const drag = dragRef.current;
          if (!drag) {
            const { grab } = grabAt(px, e.clientY - box.top, box.width);
            hoverPlayheadRef.current = grab === "playhead";
            e.currentTarget.style.cursor =
              grab === "playhead"
                ? "ew-resize"
                : readOnly
                  ? "grab"
                  : grab === "start" || grab === "end" || grab === "line"
                    ? "ew-resize"
                    : grab === "move"
                      ? "move"
                      : "grab";
            return;
          }
          if (!drag.moved && Math.abs(px - drag.px) <= 3) return;
          drag.moved = true;
          followRef.current = false;
          if (drag.grab === "playhead") {
            const nextT = scrubTimeAt(px, box.width);
            playheadPreviewRef.current = nextT;
            onScrubTimeRef.current?.(nextT);
            e.currentTarget.style.cursor = "ew-resize";
            return;
          }
          const t = viewStartRef.current + (px / box.width) * zoom;
          if (drag.grab === "line" && drag.line !== null) {
            const mark = marks[drag.line];
            const whole = e.shiftKey;
            let start = Math.max(0, t);
            // Near the line's first word (within 8 px), the start snaps onto it.
            if (!whole && mark?.firstWord != null) {
              const snapPx = (Math.abs(start - mark.firstWord) / zoom) * box.width;
              if (snapPx <= 8) start = mark.firstWord;
            }
            linePreviewRef.current = { line: drag.line, start, whole };
            return;
          }
          const w = drag.word !== null ? words[drag.word] : undefined;
          if (drag.grab === "pan" || !w || drag.word === null) {
            e.currentTarget.style.cursor = "grabbing";
            viewStartRef.current = clampView(
              drag.viewStart - ((px - drag.px) / box.width) * zoom,
              zoom,
              songLength,
            );
          } else if (drag.grab === "start") {
            const start = Math.max(0, t);
            previewRef.current = {
              word: drag.word,
              start,
              end: Math.max(w.end, start + 0.05),
            };
          } else if (drag.grab === "end") {
            previewRef.current = {
              word: drag.word,
              start: w.start,
              end: Math.max(w.start + 0.05, t),
            };
          } else {
            const by = Math.max(-w.start, t - drag.t0);
            previewRef.current = {
              word: drag.word,
              start: w.start + by,
              end: w.end + by,
            };
          }
        }}
        onPointerUp={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const drag = dragRef.current;
          const preview = previewRef.current;
          const linePreview = linePreviewRef.current;
          endDrag();
          if (!drag) return;
          if (drag.grab === "playhead") {
            if (live) {
              if (drag.moved) {
                const target = scrubTimeAt(e.clientX - box.left, box.width);
                pendingPlayheadRef.current = { target, until: performance.now() + 1500 };
                seek(target, false);
              }
              followRef.current = true;
            }
            return;
          }
          if (drag.grab === "line") {
            if (drag.moved && linePreview) {
              onSetLineStart(linePreview.line, linePreview.start, linePreview.whole);
            } else if (!drag.moved && live) {
              const at = drag.line !== null ? marks[drag.line]?.start : null;
              if (typeof at === "number") seek(at, false);
            }
            return;
          }
          if (!drag.moved) {
            if (drag.word !== null) onPlayWord(drag.word);
            else if (live) {
              seek(viewStartRef.current + (drag.px / box.width) * zoom, false);
              followRef.current = true;
            }
            return;
          }
          if (!preview || drag.word === null) return;
          const w = words[drag.word];
          if (!w) return;
          if (drag.grab === "start") onSetStart(drag.word, preview.start);
          else if (drag.grab === "end") onSetEnd(drag.word, preview.end);
          else if (drag.grab === "move") onMove(drag.word, preview.start - w.start);
        }}
        onPointerCancel={endDrag}
        onPointerLeave={() => {
          hoverPlayheadRef.current = false;
        }}
      />
      <canvas
        ref={ovCanvas}
        role="img"
        aria-label="Overview of the song with the part the timeline shows"
        title="Whole song: click or drag to go there"
        className="h-8 w-full cursor-pointer touch-none select-none rounded bg-[#191428]"
        onPointerDown={(e) => {
          lookAt(overviewTime(e));
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.buttons === 1) lookAt(overviewTime(e));
        }}
      />
    </div>
  );
}

/** A line's timing from its card's facts. */
function timingOf(line: ChildSummary): LineTiming {
  const facts = line.summary.facts;
  const start = facts?.[FACT.start];
  const text = facts?.[FACT.text];
  return {
    start: typeof start === "number" ? start : null,
    // a music stretch's text fact is "♪"; its data text is empty
    text: facts?.[FACT.music] === true || typeof text !== "string" ? "" : text,
    words: (facts?.[FACT.words] ?? []) as unknown as WordTiming[],
  };
}

const isMusicLine = (line: ChildSummary): boolean => line.summary.facts?.[FACT.music] === true;

/** A time typed as mm:ss.cc, m:ss or seconds; null when it is none of those. */
function typedTime(text: string): number | null {
  const value = text.trim();
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value);
  return parseStamp(value);
}

/** A line's timing before and after an edit. */
interface Change {
  readonly line: string;
  readonly before: LineTiming;
  readonly after: LineTiming;
}

/** One step of the review's history: one line's change, or several at once (line starts → words). */
type Edit = readonly Change[];

const KBD =
  "ml-1 rounded border border-border/80 bg-muted/60 px-1 py-0.5 font-mono text-[10px] text-muted-foreground";

const size = (bytes: number): string =>
  bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(1)} MB`
    : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;

/** One stored file: what it is, its path (copyable), and its size and time or "not yet". */
function StoredRow({ label, what, file }: { label: string; what: string; file: StoredFile }) {
  return (
    <li className="flex flex-col gap-0.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-foreground">{label}</span>
        {file.missing ? (
          <Badge tone="neutral">not yet</Badge>
        ) : (
          <span className="tabular-nums">
            {size(file.size ?? 0)} · {new Date((file.mtime ?? 0) * 1000).toLocaleString()}
          </span>
        )}
        <span className="text-muted-foreground">{what}</span>
      </div>
      <div className="flex items-center gap-2">
        <code
          className="min-w-0 flex-1 truncate rounded bg-muted/40 px-1.5 py-0.5 font-mono text-[11px]"
          title={file.path}
        >
          {file.path}
        </code>
        <button
          type="button"
          className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-primary hover:bg-primary/10"
          onClick={() => void navigator.clipboard.writeText(file.path)}
          title="Copy the path"
        >
          Copy
        </button>
      </div>
    </li>
  );
}

/**
 * Where this song's data lives on the service (paths from `/api/songs/<id>/files`, read when
 * opened): the edited words in the workspace file, the word sync's output, the stems, the audio,
 * and the published `.lrc`.
 */
function StoragePanel({
  song,
  lines,
  words,
  lyricsCard,
}: {
  song: Song;
  lines: number;
  words: number;
  lyricsCard: string | undefined;
}) {
  const [files, setFiles] = useState<SongFiles | null | undefined>(undefined);
  const local = isLocalSongId(song.id);
  const read = () => {
    if (local) return;
    setFiles(undefined);
    fetchSongFiles(song, WORKSPACE_ID)
      .then(setFiles)
      .catch(() => {
        setFiles(null);
      });
  };
  return (
    <details
      className="rounded-lg border border-border bg-card/40 px-3 py-2 text-xs text-muted-foreground"
      onToggle={(e) => {
        if (e.currentTarget.open) read();
      }}
    >
      <summary className="cursor-pointer">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-primary">
          <HardDrive /> Where it&apos;s stored
        </span>
      </summary>
      {local ? (
        <p className="py-2">
          Stored in browser storage (IndexedDB audio bytes + workspace lyric cards) and played
          directly from there.
        </p>
      ) : files === undefined ? (
        <p className="py-2">Asking the service…</p>
      ) : files === null ? (
        <p className="py-2">The service did not answer.</p>
      ) : (
        <ul className="divide-y divide-border/40">
          {files.workspace && (
            <StoredRow
              label="Your edits"
              what={`the lyric line cards (${String(lines)} lines, ${String(words)} words${
                lyricsCard ? `, lyrics card ${lyricsCard}` : ""
              }) in the workspace file, saved on every change; Review edits, Save and Publish read and write here`}
              file={files.workspace}
            />
          )}
          <StoredRow
            label="Word sync result"
            what="the aligner's word timing, imported into the cards; a new Word sync overwrites it, your edits never go back here"
            file={files.wordSync.align}
          />
          <StoredRow
            label="Word sync vocals"
            what="the vocal stem the aligner used (and its waveform, peaks.json, beside it)"
            file={files.wordSync.vocals}
          />
          <StoredRow
            label="Separated vocals"
            what="Separate vocals: the voice (waveform and music stretches come from here without a word sync)"
            file={files.stems.vocals}
          />
          <StoredRow
            label="Separated music"
            what="Separate vocals: the music without the voice (the player's Karaoke)"
            file={files.stems.music}
          />
          <StoredRow label="Song audio" what="the file in the music library" file={files.audio} />
          <StoredRow
            label="Published .lrc"
            what="written by Publish beside the audio, from the cards"
            file={files.published}
          />
          <li className="py-2">
            Stored on the backend server. Back up store/workspaces/ to keep your corrections.
          </li>
        </ul>
      )}
    </details>
  );
}

/** The selected word's text, start and end as fields (Enter or leaving a field applies it), and Delete. */
/** A labelled group of tool buttons. */
function ToolGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="px-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/** A nudge pair (◀ ▶) for one edge of the selected word. */
function Nudge({
  label,
  keys,
  disabled,
  onNudge,
}: {
  label: string;
  keys: readonly [string, string];
  disabled: boolean;
  onNudge: (by: number) => void;
}) {
  const cls = "rounded px-1.5 py-1 text-xs hover:bg-muted active:bg-muted/80 disabled:opacity-40";
  return (
    <span className="flex items-center rounded-md border border-border bg-muted/30 p-0.5">
      <button
        type="button"
        disabled={disabled}
        onClick={() => onNudge(-0.05)}
        title={`Move the ${label} 50 ms earlier [${keys[0]}]`}
        className={cls}
      >
        ◀ <kbd className="text-[10px] text-muted-foreground">{keys[0]}</kbd>
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onNudge(0.05)}
        title={`Move the ${label} 50 ms later [${keys[1]}]`}
        className={cls}
      >
        ▶ <kbd className="text-[10px] text-muted-foreground">{keys[1]}</kbd>
      </button>
    </span>
  );
}

/**
 * The Word panel: the selected word's text, start and end (typed or nudged), and the review's
 * word tools. Every change is one step of the review's undo (and goes into its draft).
 */
function WordEditor({
  word,
  at,
  total,
  doubtful,
  readOnly,
  onStep,
  onText,
  onStart,
  onEnd,
  onNudgeStart,
  onNudgeEnd,
  onDelete,
  onTap,
  onReplay,
  onGood,
  onAcceptLine,
  onNextCheck,
}: {
  word: ReviewWord;
  at: number;
  total: number;
  /** Words left to check, in the whole song. */
  doubtful: number;
  readOnly: boolean;
  onStep: (by: -1 | 1) => void;
  onText: (text: string) => void;
  onStart: (at: number) => void;
  onEnd: (at: number) => void;
  onNudgeStart: (by: number) => void;
  onNudgeEnd: (by: number) => void;
  onDelete: () => void;
  onTap: () => void;
  onReplay: () => void;
  onGood: () => void;
  onAcceptLine: () => void;
  onNextCheck: () => void;
}) {
  const field =
    "rounded border border-input bg-background px-2 py-1 font-mono text-xs text-foreground disabled:opacity-50";
  /** Applies a field on Enter or blur; Escape puts the value back. */
  const apply =
    (commit: (value: string) => void, shown: string) =>
    (e: React.FocusEvent<HTMLInputElement> | React.KeyboardEvent<HTMLInputElement>) => {
      const input = e.currentTarget;
      if ("key" in e) {
        if (e.key === "Escape") {
          input.value = shown;
          input.blur();
        }
        if (e.key !== "Enter") return;
        input.blur();
        return;
      }
      if (input.value.trim() !== shown) commit(input.value);
    };
  const time = (set: (at: number) => void) => (value: string) => {
    const at = typedTime(value);
    if (at !== null) set(at);
  };
  const checked = !isWordDoubtful(word);
  return (
    <section
      id="lyrics-word"
      aria-label="Word"
      className="flex flex-col gap-1.5 rounded-lg border border-border bg-card/80 p-2 text-xs text-muted-foreground"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="w-16 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-primary">
          <WholeWord /> Word
        </h3>
        <IconButton label="Word before (↑)" disabled={at <= 0} onClick={() => onStep(-1)}>
          <ChevronLeft className="h-4 w-4" />
        </IconButton>
        <span className="min-w-[4.5rem] text-center tabular-nums">
          {at + 1} / {total}
        </span>
        <IconButton label="Word after (↓)" disabled={at >= total - 1} onClick={() => onStep(1)}>
          <ChevronRight className="h-4 w-4" />
        </IconButton>
        <input
          className={`${field} w-40 font-sans text-sm`}
          defaultValue={word.text}
          disabled={readOnly}
          aria-label="Word text"
          title="Enter applies, Esc puts it back"
          onBlur={apply(onText, word.text)}
          onKeyDown={apply(onText, word.text)}
        />
        <label className="flex items-center gap-1">
          start
          <input
            className={`${field} w-24`}
            defaultValue={formatStamp(word.start)}
            disabled={readOnly}
            aria-label="Word start (mm:ss.cc or seconds)"
            onBlur={apply(time(onStart), formatStamp(word.start))}
            onKeyDown={apply(time(onStart), formatStamp(word.start))}
          />
          <Nudge label="start" keys={["[", "]"]} disabled={readOnly} onNudge={onNudgeStart} />
        </label>
        <label className="flex items-center gap-1">
          end
          <input
            className={`${field} w-24`}
            defaultValue={formatStamp(word.end)}
            disabled={readOnly}
            aria-label="Word end (mm:ss.cc or seconds)"
            onBlur={apply(time(onEnd), formatStamp(word.end))}
            onKeyDown={apply(time(onEnd), formatStamp(word.end))}
          />
          <Nudge label="end" keys={["{", "}"]} disabled={readOnly} onNudge={onNudgeEnd} />
        </label>
        <span className="font-mono">
          {(word.end - word.start).toFixed(2)} s ·{" "}
          {word.score !== undefined ? `score ${word.score.toFixed(2)}` : "filler"}
        </span>
        {checked ? <Badge tone="success">✓ checked</Badge> : <Badge tone="warning">to check</Badge>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pl-[4.5rem]">
        <Button
          size="sm"
          variant="primary"
          disabled={readOnly}
          onClick={onTap}
          title="The selected word starts at the playhead (less the delay); then the next word [T]"
        >
          <Stamp className="h-4 w-4" /> Tap = starts now <kbd className={KBD}>T</kbd>
        </Button>
        <Button size="sm" onClick={onReplay} title="Play the selected word [R]">
          <RotateCcw className="h-3.5 w-3.5" /> Replay <kbd className={KBD}>R</kbd>
        </Button>
        <Button
          size="sm"
          disabled={readOnly}
          onClick={onGood}
          title="Mark as right and go to the next word to check [G]"
        >
          <Check className="h-3.5 w-3.5 text-emerald-400" /> Good <kbd className={KBD}>G</kbd>
        </Button>
        <Button
          size="sm"
          disabled={readOnly}
          onClick={onAcceptLine}
          title="Mark every word of this line as right"
        >
          Good line
        </Button>
        <Button
          size="sm"
          disabled={doubtful === 0}
          onClick={onNextCheck}
          title="Jump to the next word to check [N]"
        >
          Next to check ({doubtful}) <kbd className={KBD}>N</kbd>
        </Button>
        <Button
          size="sm"
          disabled={readOnly}
          onClick={onDelete}
          title="Take this word out of the line (its text too)"
        >
          <Trash2 className="h-3.5 w-3.5" /> Delete word
        </Button>
      </div>
    </section>
  );
}

export function ReviewWords({
  lines,
  live,
  song,
  songCard,
  duration,
  readOnly,
  onBackToSync,
  showTitle = true,
  onOpenSong,
  lyricsCard,
  separated = false,
  makeLyricsCard,
  lineOrder,
  versions = NO_VERSIONS,
  top,
  after,
  last,
}: {
  lines: readonly ChildSummary[];
  live: boolean;
  song: Song;
  songCard: string;
  duration: number;
  readOnly: boolean;
  /** A "Line sync" button back to another editor; none when the review is the whole page. */
  onBackToSync?: (() => void) | undefined;
  /** The song's title in the header; off when the page around it shows it already. */
  showTitle?: boolean;
  /** Makes the song title a link to the song card. */
  onOpenSong?: () => void;
  /** The song's vocals and music are separated: the Hear switch can pick one. */
  separated?: boolean;
  /** The lyrics card the lines live in: where Add ♪ fillers puts its music lines. */
  lyricsCard?: string | undefined;
  /** Makes the song's lyrics card when it has none (a song with no lyrics yet). */
  makeLyricsCard?: (() => string | undefined) | undefined;
  /** The lines' ids in the lyrics card's order (`lines` may be sorted by time); default `lines`. */
  lineOrder?: readonly string[] | undefined;
  /** Sections of the page around it that go below the lines, above the editor dock. */
  /** The lyrics card's saved versions of the lines (point-in-time restore). */
  versions?: readonly LyricsVersion[];
  /** Sections of the page around it that go right below the timeline (the steps). */
  top?: React.ReactNode;
  after?: React.ReactNode;
  /** Sections that go last, below where it's stored. */
  last?: React.ReactNode;
}) {
  const [chosen, setChosen] = useState(0);
  const [zoom, setZoom] = useState(12);
  const [rate, setRate] = useState(1);
  const [reactDelay, setReactDelay] = useState(0.1);
  const [drafting, setDrafting] = useState(false);
  /** Off: a clicked word (or Replay) plays just that word. On: playing goes on from it. */
  const [playOn, setPlayOn] = useState(false);
  const [waveOpen, setWaveOpen] = useState(() => localStorage.getItem(WAVE_OPEN_KEY) !== "0");
  const [controlsOpen, setControlsOpen] = useState(false);
  const [linesOpen, setLinesOpen] = useState(() => localStorage.getItem(LINES_OPEN_KEY) === "1");
  const [draft, setDraft] = useState<ReadonlyMap<string, LineTiming>>(() => new Map());
  const [past, setPast] = useState<readonly Edit[]>([]);
  const [future, setFuture] = useState<readonly Edit[]>([]);
  const viewStartRef = useRef(0);
  const followRef = useRef(true);
  const stopAtRef = useRef<number | null>(null);
  const audioState = useAudio();
  const playing = live && audioState.playing;
  const playheadTime = usePlayhead((t) => Math.round(t * 10) / 10);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const handleScrubTime = useCallback((seconds: number | null) => {
    setScrubTime(seconds === null ? null : Math.round(seconds * 10) / 10);
  }, []);
  const songLength = duration || (live ? audioState.duration : 0) || 0;
  // Waveform lanes shown (kept in this browser) and their tracks; a hidden lane is not read.
  const [shown, setShown] = useState<readonly PeaksTrack[]>(() => {
    try {
      const kept = JSON.parse(localStorage.getItem(WAVES_KEY) ?? "null") as unknown;
      if (Array.isArray(kept)) {
        return (kept as unknown[]).filter((key): key is PeaksTrack =>
          TRACKS.includes(key as PeaksTrack),
        );
      }
    } catch {
      // nothing kept
    }
    return ["mix", "vocals", "music"];
  });
  const toggleWave = (key: PeaksTrack) => {
    const next = shown.includes(key) ? shown.filter((k) => k !== key) : [...shown, key];
    setShown(next);
    localStorage.setItem(WAVES_KEY, JSON.stringify(next));
  };
  // The mix and the vocals are always read: the overview strip shows the mix (any song has one),
  // the music stretches come from the vocals (once separated or word-synced).
  const mixPeaks = usePeaks(song, "mix");
  const peaks = usePeaks(song);
  const musicPeaks = usePeaks(song, "music", shown.includes("music"));
  const leftPeaks = usePeaks(song, "left", shown.includes("left"));
  const rightPeaks = usePeaks(song, "right", shown.includes("right"));
  const waves = useMemo<readonly WaveLane[]>(() => {
    const of: Record<PeaksTrack, Peaks | null | undefined> = {
      mix: mixPeaks,
      vocals: peaks,
      music: musicPeaks,
      left: leftPeaks,
      right: rightPeaks,
    };
    return TRACKS.filter((key) => shown.includes(key)).map((key) => ({
      key,
      label: WAVE_NAMES[key],
      color: WAVE_COLORS[key],
      peaks: of[key],
    }));
  }, [shown, mixPeaks, peaks, musicPeaks, leftPeaks, rightPeaks]);
  // What the player plays: the mix, or one of the separated tracks.
  const source = usePlayerData()?.source ?? "mix";

  // No playhead sync with other devices while reviewing: seeks and replays stay on this page.
  useEffect(() => holdPlayheadSync(), []);

  /** Each line's timing as the review shows it: the draft's when it has one, else the card's. */
  const timings = useMemo(
    () => lines.map((line) => draft.get(line.meta.id) ?? timingOf(line)),
    [lines, draft],
  );

  const allWords = useMemo<readonly ReviewWord[]>(() => {
    const list: ReviewWord[] = [];
    lines.forEach((line, lineIndex) => {
      (timings[lineIndex]?.words ?? []).forEach((w, wordIndex) => {
        list.push({
          lineId: line.meta.id,
          lineIndex,
          wordIndex,
          text: w.text,
          start: w.start,
          end: w.end,
          score: w.score,
          voice: w.voice,
          flags: w.flags,
        });
      });
    });
    return list;
  }, [lines, timings]);

  const marks = useMemo<readonly LineMark[]>(
    () =>
      lines.map((line, index) => ({
        start: timings[index]?.start ?? null,
        text: isMusicLine(line) ? "♪ music" : (timings[index]?.text ?? ""),
        firstWord: timings[index]?.words[0]?.start ?? null,
      })),
    [lines, timings],
  );

  const sel = Math.max(0, Math.min(chosen, Math.max(0, allWords.length - 1)));
  const currentWord = allWords[sel];
  const doubtfulCount = useMemo(() => allWords.filter(isWordDoubtful).length, [allWords]);
  // Music stretches from the vocal stem; marked once a ♪ line starts in (or just before) one.
  const music = useMemo<readonly MusicMark[]>(() => {
    if (!peaks) return [];
    const timed = lines.flatMap((line, index) => {
      const start = timings[index]?.start;
      return typeof start === "number" ? [{ start, music: isMusicLine(line) }] : [];
    });
    const starts = timed.filter((line) => line.music).map((line) => line.start);
    const sung = timed.filter((line) => !line.music).map((line) => line.start);
    return joinBetweenLines(musicSections(peaks), sung).map((span) => ({
      ...span,
      marked: starts.some((at) => at >= span.start - 1.5 && at < span.end),
    }));
  }, [peaks, lines, timings]);
  const unmarked = music.filter((span) => !span.marked);

  /** A ♪ line at each unmarked stretch, placed among the lines by time. */
  const addFillers = () => {
    if (readOnly || unmarked.length === 0) return;
    checkpoint("Before adding ♪ fillers");
    // A song with no lyrics yet gets its Lyrics card first.
    const target = lyricsCard ?? makeLyricsCard?.();
    if (!target) return;
    const order = lineOrder ?? lines.map((line) => line.meta.id);
    const startOf = new Map(
      lines.map((line, index) => [line.meta.id, timings[index]?.start ?? null]),
    );
    // Latest first: an insert never moves the places of the earlier ones.
    [...unmarked].reverse().forEach((span) => {
      const after = order.findIndex((id) => {
        const start = startOf.get(id);
        return typeof start === "number" && start > span.start;
      });
      lineCommands.addMusicLine(target, span.start, after < 0 ? order.length : after);
    });
  };

  const draftChanges = useMemo(
    () =>
      lines.filter((line) => {
        const own = draft.get(line.meta.id);
        return own !== undefined && !sameTiming(own, timingOf(line));
      }).length,
    [lines, draft],
  );

  /** Writes a line's timing: into the draft, or to the line card. */
  const write = useCallback(
    (line: string, timing: LineTiming) => {
      if (drafting) {
        setDraft((now) => new Map(now).set(line, timing));
      } else {
        lineCommands.setTiming(line, timing);
      }
    },
    [drafting],
  );

  /** Applies `change` to each given line's timing, all as one undoable step. */
  const editLines = useCallback(
    (ids: readonly string[], change: (timing: LineTiming, id: string) => LineTiming | null) => {
      if (readOnly) return;
      const step: Change[] = [];
      for (const line of ids) {
        const before = timings[lines.findIndex((item) => item.meta.id === line)];
        const after = before && change(before, line);
        if (before && after && !sameTiming(before, after)) step.push({ line, before, after });
      }
      if (step.length === 0) return;
      setPast((now) => [...now.slice(-199), step]);
      setFuture([]);
      step.forEach(({ line, after }) => write(line, after));
    },
    [readOnly, lines, timings, write],
  );

  /** Applies `change` to one line's timing as one undoable step. */
  const edit = useCallback(
    (line: string, change: (timing: LineTiming) => LineTiming | null) => editLines([line], change),
    [editLines],
  );

  const undo = useCallback(() => {
    const last = past[past.length - 1];
    if (!last || readOnly) return;
    setPast(past.slice(0, -1));
    setFuture([last, ...future]);
    last.forEach(({ line, before }) => write(line, before));
  }, [past, future, readOnly, write]);

  const redo = useCallback(() => {
    const next = future[0];
    if (!next || readOnly) return;
    setFuture(future.slice(1));
    setPast([...past, next]);
    next.forEach(({ line, after }) => write(line, after));
  }, [past, future, readOnly, write]);

  /** A line's start dragged on the timeline: just the start, or (Shift) the line with its words. */
  // Line stamping: the lines in the lyrics card's order, and the one the next stamp sets.
  const ordered = useMemo(() => {
    if (!lineOrder) return lines;
    const byId = new Map(lines.map((line) => [line.meta.id, line]));
    const inOrder = lineOrder.flatMap((id) => {
      const line = byId.get(id);
      return line ? [line] : [];
    });
    return inOrder.length === lines.length ? inOrder : lines;
  }, [lines, lineOrder]);
  const [stampTarget, setStampTarget] = useState<string | null>(null);
  const startOfLine = (id: string): number | null =>
    timings[lines.findIndex((line) => line.meta.id === id)]?.start ?? null;
  // Default target: the first line with no time yet, else the first line.
  const target =
    ordered.find((line) => line.meta.id === stampTarget) ??
    ordered.find((line) => startOfLine(line.meta.id) === null) ??
    ordered[0];
  const targetAt = target ? ordered.indexOf(target) : -1;
  const targetId = target?.meta.id;
  /**
   * Saves the lines as they are as a version before a change to many of them (with Draft off:
   * the cards are what a draft would be saved over).
   */
  const checkpoint = (label: string) => {
    if (!drafting) saveVersion(lyricsCard, ordered, label, true, versions);
  };
  /** A line's timing as the review shows it (its draft's, else its card's). */
  const shownTiming = useCallback(
    (line: ChildSummary) => timings[lines.indexOf(line)] ?? timingOf(line),
    [timings, lines],
  );
  // The Word panel follows the line being edited: its first word when the selected word is elsewhere.
  useEffect(() => {
    if (!targetId || allWords[sel]?.lineId === targetId) return;
    const first = allWords.findIndex((w) => w.lineId === targetId);
    if (first >= 0) setChosen(first);
  }, [targetId, allWords, sel]);
  /** The selected word, when it is in the line being edited. */
  const lineWord = currentWord && currentWord.lineId === targetId ? currentWord : undefined;
  const panelLines = useMemo(
    () =>
      ordered.map((line) => ({
        card: line,
        timing: timings[lines.indexOf(line)] ?? timingOf(line),
        music: isMusicLine(line),
      })),
    [ordered, lines, timings],
  );
  /** The target line starts at the playhead (less the reaction delay); the next line is next. */
  const stampLine = useCallback(() => {
    if (!target || !live || readOnly) return;
    const at = Math.max(0, getPlayheadTime() - reactDelay);
    edit(target.meta.id, (timing) => setLineStart(timing, at));
    const next = ordered[targetAt + 1];
    setStampTarget(next ? next.meta.id : target.meta.id);
  }, [target, live, readOnly, reactDelay, edit, ordered, targetAt]);

  // Suggested line starts from the vocals' pauses: output only, recomputed from the audio, never
  // saved; a line's time changes only when a suggestion is used (or the line stamped / dragged).
  const [showSuggest, setShowSuggest] = useState(true);
  const suggestions = useMemo<ReadonlyMap<string, number>>(() => {
    const out = new Map<string, number>();
    if (!peaks) return out;
    const sung = ordered.filter((line) => !isMusicLine(line));
    const starts = suggestStarts(peaks, sung.length);
    sung.forEach((line, i) => {
      const at = starts[i];
      if (at != null) out.set(line.meta.id, at);
    });
    // a ♪ line: the music stretch that starts between its neighbours' suggestions
    ordered.forEach((line, i) => {
      if (!isMusicLine(line)) return;
      const before = ordered
        .slice(0, i)
        .reverse()
        .map((other) => out.get(other.meta.id))
        .find((at) => at !== undefined);
      const after = ordered
        .slice(i + 1)
        .map((other) => out.get(other.meta.id))
        .find((at) => at !== undefined);
      const span = music.find(
        (m) => m.start >= (before ?? 0) - 1 && m.start < (after ?? Number.POSITIVE_INFINITY),
      );
      if (span) out.set(line.meta.id, span.start);
    });
    return out;
  }, [peaks, ordered, music]);
  const suggestedStarts = useMemo(
    () =>
      showSuggest ? lines.map((line) => suggestions.get(line.meta.id) ?? null) : NO_SUGGESTIONS,
    [showSuggest, lines, suggestions],
  );
  /** Lines whose suggestion differs from their time (all), and those with no time yet. */
  const suggestDiff = lines.filter((line, index) => {
    const at = suggestions.get(line.meta.id);
    const now = timings[index]?.start ?? null;
    return at !== undefined && (now === null || Math.abs(now - at) >= 0.05);
  });
  const suggestUntimed = suggestDiff.filter(
    (line) => (timings[lines.indexOf(line)]?.start ?? null) === null,
  );
  /** Takes the suggestions for these lines as their start (one undo step); the words stay. */
  const takeSuggestions = (pick: readonly ChildSummary[]) => {
    if (pick.length > 1) checkpoint("Before using suggestions");
    editLines(
      pick.map((line) => line.meta.id),
      (timing, id) => {
        const at = suggestions.get(id);
        return at === undefined ? null : setLineStart(timing, at);
      },
    );
  };

  const onSetLineStart = (index: number, at: number, whole: boolean) => {
    const line = lines[index];
    if (!line) return;
    edit(line.meta.id, (timing) =>
      whole ? shiftLine(timing, at - (timing.start ?? at)) : setLineStart(timing, at),
    );
  };

  /** Lines whose start is not their first word's (after word corrections). */
  const offStart = lines.filter((_, index) => {
    const timing = timings[index];
    return timing !== undefined && startAtFirstWord(timing) !== null;
  });
  const startsToWords = () => {
    checkpoint("Before starts → first words");
    editLines(
      offStart.map((line) => line.meta.id),
      startAtFirstWord,
    );
  };

  const saveDraft = useCallback(() => {
    lines.forEach((line) => {
      const own = draft.get(line.meta.id);
      if (own && !sameTiming(own, timingOf(line))) {
        lineCommands.setTiming(line.meta.id, own);
      }
    });
    setDraft(new Map());
    setPast([]);
    setFuture([]);
  }, [lines, draft]);

  const discardDraft = useCallback(() => {
    setDraft(new Map());
    setPast([]);
    setFuture([]);
  }, []);

  /** Draft on or off; the history belongs to one mode, so it starts over. */
  const toggleDraft = () => {
    if (drafting && draftChanges > 0) return;
    setDrafting(!drafting);
    setDraft(new Map());
    setPast([]);
    setFuture([]);
  };

  /** Shows the word, moving the view only when it is not already in it. */
  const reveal = useCallback(
    (w: ReviewWord) => {
      const from = viewStartRef.current;
      if (w.start < from || w.end > from + zoom)
        viewStartRef.current = viewFor(w.start, zoom, duration);
    },
    [zoom, duration],
  );

  /**
   * Plays from word `w`. Going on (no stop) while the song already plays through (Play, Space,
   * Play on) or with Play on; just the word otherwise (paused, or one word already playing), and
   * always for Replay (`only`).
   */
  const playWord = useCallback(
    (w: ReviewWord, only = false) => {
      reveal(w);
      const through = live && audioState.playing && stopAtRef.current === null;
      const goOn = !only && (playOn || through);
      // One word: the view holds still (it was revealed above). Going on: it follows the playhead.
      followRef.current = goOn;
      if (!live) {
        // Another song is loaded: start this one; seeking now would move that song's playhead.
        stopAtRef.current = null;
        playerCommands.play(songCard);
        return;
      }
      seek(Math.max(0, w.start - (goOn ? 0.1 : 0.4)), goOn);
      stopAtRef.current = goOn ? null : w.end + 0.4;
      if (!audioState.playing) playerCommands.toggle(true);
    },
    [live, songCard, reveal, audioState.playing, playOn],
  );

  const selectWord = useCallback(
    (index: number, play: boolean) => {
      const idx = Math.max(0, Math.min(allWords.length - 1, index));
      setChosen(idx);
      const w = allWords[idx];
      if (!w) return;
      setStampTarget(w.lineId);
      if (play) playWord(w);
      else reveal(w);
    },
    [allWords, playWord, reveal],
  );

  // Open the timeline at this song's playhead whenever it is live (even before word timing exists).
  const placedViewRef = useRef(false);
  useEffect(() => {
    if (placedViewRef.current || !live) return;
    placedViewRef.current = true;
    viewStartRef.current = viewFor(getPlayheadTime(), zoom, songLength);
    followRef.current = true;
  }, [live, zoom, songLength]);

  // Follow external seeks (player SeekBar, cues, A–B loop, lyric stage, remote handoff) on the waveform.
  useEffect(() => {
    if (!live) return;
    return subscribeSeek((seconds) => {
      viewStartRef.current = viewFor(seconds, zoom, songLength);
      followRef.current = true;
    });
  }, [live, zoom, songLength]);

  // Open on the word under this song's playhead, else the first word to check, and show it.
  const placedRef = useRef(false);
  useEffect(() => {
    if (placedRef.current || allWords.length === 0) return;
    placedRef.current = true;
    const t = getPlayheadTime();
    const index = live
      ? allWords.reduce((found, w, i) => (w.start <= t ? i : found), 0)
      : Math.max(0, allWords.findIndex(isWordDoubtful));
    setChosen(index);
    const w = allWords[index];
    if (!live && w) viewStartRef.current = viewFor(w.start, zoom, songLength);
  }, [allWords, live, zoom, songLength]);

  const [gain, setGain] = useState(1);
  /** The widest view: the whole song (or 10 min when its length is unknown). */
  const widest = Math.max(ZOOM_MIN, duration || 600);
  /** A new timeline width with the moment `at` kept at `frac` of it (default: 30% in). */
  const zoomAround = useCallback(
    (next: number, at?: number, frac = 0.3) => {
      const width = Math.min(widest, Math.max(ZOOM_MIN, next));
      const anchor = at ?? viewStartRef.current + zoom * frac;
      setZoom(width);
      viewStartRef.current = clampView(anchor - width * frac, width, duration);
    },
    [widest, zoom, duration],
  );
  const changeZoom = (next: number) => zoomAround(next);
  /** Zoom in or out a step around this song's playhead (else the view's 30% point). */
  const zoomStep = useCallback(
    (by: number) => {
      const t = live ? getPlayheadTime() : undefined;
      const from = viewStartRef.current;
      const inView = t !== undefined && t >= from && t <= from + zoom;
      zoomAround(zoom * by, inView ? t : undefined, inView ? (t - from) / zoom : 0.3);
    },
    [live, zoom, zoomAround],
  );

  // Replay stops just after the word (by the engine's playhead, right also for another device).
  useEffect(() => {
    let frame = requestAnimationFrame(function checkStop() {
      frame = requestAnimationFrame(checkStop);
      if (stopAtRef.current !== null && getPlayheadTime() >= stopAtRef.current) {
        stopAtRef.current = null;
        playerCommands.toggle(false);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);

  const tap = useCallback(() => {
    if (!currentWord) return;
    const t = Math.max(0, getPlayheadTime() - reactDelay);
    edit(currentWord.lineId, (line) => setWordStart(line, currentWord.wordIndex, t));
    if (sel + 1 < allWords.length) setChosen(sel + 1);
  }, [currentWord, reactDelay, sel, allWords.length, edit]);

  const nudgeStart = useCallback(
    (delta: number) => {
      if (!currentWord) return;
      const w = currentWord;
      edit(w.lineId, (line) => setWordStart(line, w.wordIndex, w.start + delta));
    },
    [currentWord, edit],
  );

  const nudgeEnd = useCallback(
    (delta: number) => {
      if (!currentWord) return;
      const w = currentWord;
      edit(w.lineId, (line) => setWordEnd(line, w.wordIndex, w.end + delta));
    },
    [currentWord, edit],
  );

  const nextCheck = useCallback(() => {
    const next = allWords.findIndex((w, i) => i > sel && isWordDoubtful(w));
    const target = next >= 0 ? next : allWords.findIndex(isWordDoubtful);
    if (target >= 0) selectWord(target, true);
  }, [allWords, sel, selectWord]);

  const good = useCallback(() => {
    if (!currentWord) return;
    const w = currentWord;
    edit(w.lineId, (line) => acceptWordEdit(line, w.wordIndex));
    nextCheck();
  }, [currentWord, edit, nextCheck]);

  const acceptLine = useCallback(() => {
    if (!currentWord) return;
    edit(currentWord.lineId, acceptLineEdit);
    nextCheck();
  }, [currentWord, edit, nextCheck]);

  const wordAt = (index: number) => allWords[index];
  const onSetStart = (index: number, at: number) => {
    const w = wordAt(index);
    if (w) edit(w.lineId, (line) => setWordStart(line, w.wordIndex, at));
  };
  const onSetEnd = (index: number, at: number) => {
    const w = wordAt(index);
    if (w) edit(w.lineId, (line) => setWordEnd(line, w.wordIndex, at));
  };
  const onMove = (index: number, by: number) => {
    const w = wordAt(index);
    if (w) edit(w.lineId, (line) => moveWord(line, w.wordIndex, by));
  };

  /** Plays from `start` to `end` (a suggested line), the view on it. */
  const playSpan = useCallback(
    (start: number, end: number) => {
      stopAtRef.current = null;
      if (!live) {
        // Another song is loaded: start this one; seeking now would move that song's playhead.
        playerCommands.play(songCard);
        return;
      }
      viewStartRef.current = viewFor(start, zoom, duration);
      followRef.current = false;
      seek(Math.max(0, start - 0.15), false);
      stopAtRef.current = end;
      if (!audioState.playing) playerCommands.toggle(true);
    },
    [live, songCard, zoom, duration, audioState.playing],
  );

  /** Stop: paused, playhead and view back at 0:00. */
  const stop = useCallback(() => {
    stopAtRef.current = null;
    followRef.current = true;
    viewStartRef.current = 0;
    if (!live) return;
    if (audioState.playing) playerCommands.toggle(false);
    seek(0, false);
  }, [live, audioState.playing]);

  /** Back to 0:00: the view always; the playhead too when this song is loaded (playing on if it plays). */
  const toStart = useCallback(() => {
    stopAtRef.current = null;
    viewStartRef.current = 0;
    followRef.current = live;
    if (live) seek(0, false);
  }, [live]);

  /** Centers the waveform on the player's current seek location and follows it while playing. */
  const toPlayhead = useCallback(() => {
    if (!live) return;
    stopAtRef.current = null;
    followRef.current = true;
    viewStartRef.current = viewFor(getPlayheadTime(), zoom, songLength);
  }, [live, zoom, songLength]);

  const togglePlay = useCallback(() => {
    stopAtRef.current = null;
    followRef.current = true;
    if (live) playerCommands.toggle(!audioState.playing);
    else playerCommands.play(songCard);
  }, [live, audioState.playing, songCard]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      // Undo / redo of the review's own edits; taken before the shell's workspace-wide undo.
      if (mod && (e.key === "z" || e.key === "Z" || e.key === "y" || e.key === "Y")) {
        const back = (e.key === "z" || e.key === "Z") && !e.shiftKey;
        if (back ? past.length === 0 : future.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        if (back) undo();
        else redo();
        return;
      }
      if (mod || e.altKey) return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        tap();
      } else if (e.key === "[") {
        e.preventDefault();
        nudgeStart(-0.05);
      } else if (e.key === "]") {
        e.preventDefault();
        nudgeStart(0.05);
      } else if (e.key === "{") {
        e.preventDefault();
        nudgeEnd(-0.05);
      } else if (e.key === "}") {
        e.preventDefault();
        nudgeEnd(0.05);
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        if (currentWord) playWord(currentWord, true);
      } else if (e.key === "g" || e.key === "G") {
        e.preventDefault();
        good();
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        nextCheck();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const by = e.key === "ArrowLeft" ? -2 : 2;
        if (live) {
          const to = Math.max(0, getPlayheadTime() + by);
          followRef.current = true;
          seek(to, false);
          // Paused, the view does not follow by itself: bring it along when the playhead leaves it.
          const from = viewStartRef.current;
          if (to < from || to > from + zoom) viewStartRef.current = viewFor(to, zoom, duration);
        } else {
          followRef.current = false;
          viewStartRef.current = clampView(viewStartRef.current + by, zoom, duration);
        }
      } else if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        toPlayhead();
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        stampLine();
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        zoomStep(1 / 1.5);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        zoomStep(1.5);
      } else if (e.key === "Home") {
        e.preventDefault();
        toStart();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        selectWord(sel - 1, true);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        selectWord(sel + 1, true);
      }
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, [
    togglePlay,
    toStart,
    toPlayhead,
    stampLine,
    zoomStep,
    tap,
    nudgeStart,
    nudgeEnd,
    currentWord,
    playWord,
    good,
    nextCheck,
    selectWord,
    sel,
    live,
    zoom,
    duration,
    past.length,
    future.length,
    undo,
    redo,
  ]);

  const activeLineIdx = useMemo(() => {
    if (!live) return -1;
    let found = -1;
    timings.forEach((timing, idx) => {
      if (timing.start !== null && timing.start <= playheadTime) found = idx;
    });
    return found;
  }, [timings, live, playheadTime]);

  const editable = !readOnly && currentWord !== undefined;

  return (
    <div className="flex flex-col gap-3">
      {/* The timeline, pinned at the top on tall desktop screens while the tools and lines below scroll */}
      <section
        id="lyrics-timeline"
        aria-label="Timeline"
        className="z-20 -mx-1 flex flex-col gap-2 bg-background/95 px-1 pb-2 pt-1 backdrop-blur md:[@media(min-height:820px)]:sticky md:[@media(min-height:820px)]:-top-6 md:[@media(min-height:820px)]:-mt-6 md:[@media(min-height:820px)]:pt-7"
      >
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2 sm:gap-2 sm:pb-2.5">
          <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-primary">
            <AudioWaveform /> Timeline
          </h3>
          <IconButton
            label={waveOpen ? "Hide the waveform" : "Show the waveform"}
            active={waveOpen}
            onClick={() => {
              setWaveOpen(!waveOpen);
              localStorage.setItem(WAVE_OPEN_KEY, waveOpen ? "0" : "1");
            }}
          >
            {waveOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </IconButton>
          {onBackToSync && (
            <Button variant="secondary" onClick={onBackToSync} title="Return to line sync editor">
              <ArrowLeft className="h-4 w-4" /> Line sync
            </Button>
          )}
          {!showTitle ? null : onOpenSong ? (
            <button
              type="button"
              onClick={onOpenSong}
              className="min-w-0 truncate text-left text-sm hover:underline"
              title="Go to song card"
            >
              <span className="font-semibold">{song.title}</span>
              <span className="text-muted-foreground"> · {song.artist}</span>
            </button>
          ) : (
            <span className="text-sm font-semibold">{song.title}</span>
          )}
          <Badge tone={doubtfulCount > 0 ? "warning" : "success"}>
            {allWords.length} words · {doubtfulCount} to review
          </Badge>
          <span
            className="hidden text-xs text-muted-foreground sm:inline"
            title="While the review is open, this page's playhead is not shared with other devices"
          >
            Sync off
          </span>
          <div className="flex w-full flex-wrap items-center gap-1 sm:ml-auto sm:w-auto sm:gap-2">
            <IconButton
              label="Undo (Ctrl+Z)"
              disabled={readOnly || past.length === 0}
              onClick={undo}
            >
              <Undo2 className="h-4 w-4" />
            </IconButton>
            <span className="hidden sm:inline-flex">
              <IconButton
                label="Redo (Ctrl+Shift+Z)"
                disabled={readOnly || future.length === 0}
                onClick={redo}
              >
                <Redo2 className="h-4 w-4" />
              </IconButton>
            </span>
            <span className="mx-0.5 hidden h-5 w-px bg-border sm:mx-1 sm:block" aria-hidden />
            <span className="hidden sm:inline-flex">
              <IconButton label="Go to start (Home)" onClick={toStart}>
                <SkipBack className="h-4 w-4" />
              </IconButton>
            </span>
            <IconButton label={playing ? "Pause (Space)" : "Play (Space)"} onClick={togglePlay}>
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </IconButton>
            <span className="hidden sm:inline-flex">
              <IconButton label="Stop: pause and back to the start" disabled={!live} onClick={stop}>
                <Square className="h-4 w-4" />
              </IconButton>
            </span>
            <IconButton label="Go to playhead (C)" disabled={!live} onClick={toPlayhead}>
              <LocateFixed className="h-4 w-4" />
            </IconButton>
            <div className="hidden flex-wrap items-center gap-2 sm:flex">
              <select
                value={rate}
                onChange={(e) => {
                  const r = Number(e.target.value);
                  setRate(r);
                  audio.playbackRate = r;
                }}
                title="Playback speed"
                className="rounded border border-input bg-background px-2 py-1 text-xs text-foreground"
              >
                <option value={1}>1×</option>
                <option value={0.75}>0.75×</option>
                <option value={0.5}>0.5×</option>
              </select>
              <IconButton label="Zoom out (−)" onClick={() => zoomStep(1.5)}>
                <ZoomOut className="h-4 w-4" />
              </IconButton>
              <select
                value={ZOOM_STEPS.includes(zoom) ? zoom : "custom"}
                onChange={(e) =>
                  changeZoom(e.target.value === "fit" ? widest : Number(e.target.value))
                }
                title="Timeline width (Ctrl/⌘ + wheel or pinch zooms at the pointer)"
                className="rounded border border-input bg-background px-2 py-1 text-xs text-foreground"
              >
                {!ZOOM_STEPS.includes(zoom) && (
                  <option value="custom">
                    {zoom >= 60 ? formatLength(zoom) : `${zoom.toFixed(1)} s`}
                  </option>
                )}
                {ZOOM_STEPS.map((step) => (
                  <option key={step} value={step}>
                    {step >= 60 ? `${String(step / 60)} min` : `${String(step)} s`}
                  </option>
                ))}
                <option value="fit">Fit song</option>
              </select>
              <IconButton label="Zoom in (+)" onClick={() => zoomStep(1 / 1.5)}>
                <ZoomIn className="h-4 w-4" />
              </IconButton>
              <select
                value={gain}
                onChange={(e) => setGain(Number(e.target.value))}
                title="Waveform height: taller for quiet tracks and channels"
                className="rounded border border-input bg-background px-2 py-1 text-xs text-foreground"
              >
                {[1, 2, 4, 8].map((g) => (
                  <option key={g} value={g}>
                    height ×{g}
                  </option>
                ))}
              </select>
            </div>
            <span className="ml-auto min-w-[76px] text-right font-mono text-[11px] tabular-nums text-muted-foreground sm:ml-0 sm:min-w-[90px] sm:text-xs">
              {formatStamp(live ? (scrubTime ?? playheadTime) : 0)} / {formatLength(duration)}
            </span>
            <span className="inline-flex sm:hidden">
              <IconButton
                label={controlsOpen ? "Hide timeline options" : "Timeline options"}
                active={controlsOpen}
                onClick={() => setControlsOpen((open) => !open)}
              >
                <SlidersHorizontal className="h-4 w-4" />
              </IconButton>
            </span>
          </div>
        </div>

        {waveOpen && (
          <>
            {/* Mobile progressive reveal options drawer */}
            {controlsOpen && (
              <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-card/60 p-2 sm:hidden">
                <div className="flex flex-wrap items-center gap-1.5">
                  <IconButton
                    label="Redo (Ctrl+Shift+Z)"
                    disabled={readOnly || future.length === 0}
                    onClick={redo}
                  >
                    <Redo2 className="h-4 w-4" />
                  </IconButton>
                  <IconButton label="Go to start (Home)" onClick={toStart}>
                    <SkipBack className="h-4 w-4" />
                  </IconButton>
                  <IconButton label="Stop: pause and back to the start" disabled={!live} onClick={stop}>
                    <Square className="h-4 w-4" />
                  </IconButton>
                  <select
                    value={rate}
                    onChange={(e) => {
                      const r = Number(e.target.value);
                      setRate(r);
                      audio.playbackRate = r;
                    }}
                    title="Playback speed"
                    className="ml-auto rounded border border-input bg-background px-2 py-1 text-xs text-foreground"
                  >
                    <option value={1}>1×</option>
                    <option value={0.75}>0.75×</option>
                    <option value={0.5}>0.5×</option>
                  </select>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="flex items-center gap-1">
                    <IconButton label="Zoom out (−)" onClick={() => zoomStep(1.5)}>
                      <ZoomOut className="h-4 w-4" />
                    </IconButton>
                    <select
                      value={ZOOM_STEPS.includes(zoom) ? zoom : "custom"}
                      onChange={(e) =>
                        changeZoom(e.target.value === "fit" ? widest : Number(e.target.value))
                      }
                      title="Timeline width"
                      className="rounded border border-input bg-background px-2 py-1 text-xs text-foreground"
                    >
                      {!ZOOM_STEPS.includes(zoom) && (
                        <option value="custom">
                          {zoom >= 60 ? formatLength(zoom) : `${zoom.toFixed(1)} s`}
                        </option>
                      )}
                      {ZOOM_STEPS.map((step) => (
                        <option key={step} value={step}>
                          {step >= 60 ? `${String(step / 60)} min` : `${String(step)} s`}
                        </option>
                      ))}
                      <option value="fit">Fit song</option>
                    </select>
                    <IconButton label="Zoom in (+)" onClick={() => zoomStep(1 / 1.5)}>
                      <ZoomIn className="h-4 w-4" />
                    </IconButton>
                  </div>
                  <select
                    value={gain}
                    onChange={(e) => setGain(Number(e.target.value))}
                    title="Waveform height"
                    className="ml-auto rounded border border-input bg-background px-2 py-1 text-xs text-foreground"
                  >
                    {[1, 2, 4, 8].map((g) => (
                      <option key={g} value={g}>
                        height ×{g}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* What the timeline shows and what you hear (collapsible on mobile) */}
            <div
              className={`${
                controlsOpen ? "flex" : "hidden sm:flex"
              } flex-wrap items-center gap-1.5 text-xs text-muted-foreground sm:gap-2`}
            >
              <span className="font-semibold text-foreground">Show</span>
              {TRACKS.map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={shown.includes(key)}
                  onClick={() => toggleWave(key)}
                  className={`rounded-full border px-2 py-0.5 transition-colors sm:px-2.5 ${
                    shown.includes(key)
                      ? "border-transparent text-background"
                      : "border-border text-muted-foreground hover:text-foreground"
                  }`}
                  style={shown.includes(key) ? { backgroundColor: WAVE_COLORS[key] } : undefined}
                  title={`${shown.includes(key) ? "Hide" : "Show"} the ${WAVE_NAMES[key]} waveform`}
                >
                  {WAVE_NAMES[key]}
                </button>
              ))}
              <button
                type="button"
                aria-pressed={showSuggest}
                onClick={() => setShowSuggest(!showSuggest)}
                className={`rounded-full border px-2 py-0.5 transition-colors sm:px-2.5 ${
                  showSuggest
                    ? "border-transparent bg-amber-500 text-background"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
                title="Show or hide the suggested line starts (amber, from the vocals' pauses; nothing is saved until you use one)"
              >
                suggestions
              </button>
              <span className="basis-full sm:hidden" aria-hidden />
              <span className="font-semibold text-foreground sm:ml-4">Hear</span>
              {(["mix", "vocals", "music"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={source === value}
                  disabled={value !== "mix" && !separated}
                  onClick={() => playerCommands.act("setSource", { value })}
                  className={`rounded-full border px-2 py-0.5 transition-colors disabled:opacity-40 sm:px-2.5 ${
                    source === value
                      ? "border-transparent bg-primary text-primary-foreground"
                      : "border-border hover:text-foreground"
                  }`}
                  title={
                    value === "mix"
                      ? "Play the song as it is"
                      : separated
                        ? `Play only the ${value === "vocals" ? "vocals" : "music (karaoke)"}`
                        : "Separate vocals first"
                  }
                >
                  {value === "mix" ? "Mix" : value === "vocals" ? "Vocals" : "Music"}
                </button>
              ))}
            </div>

            <ReviewWaveform
              waves={waves}
              overview={mixPeaks ?? peaks}
              music={music}
              suggested={suggestedStarts}
              duration={duration}
              words={allWords}
              marks={marks}
              chosen={sel}
              zoom={zoom}
              live={live}
              playing={playing}
              readOnly={readOnly}
              viewStartRef={viewStartRef}
              followRef={followRef}
              onSelect={setChosen}
              onPlayWord={(index) => selectWord(index, true)}
              onSetStart={onSetStart}
              onSetEnd={onSetEnd}
              onMove={onMove}
              onSetLineStart={onSetLineStart}
              onPickTime={(at) => {
                let best: ChildSummary | undefined;
                let bestStart = -1;
                for (const line of ordered) {
                  const start = startOfLine(line.meta.id);
                  if (start !== null && start <= at && start > bestStart) {
                    best = line;
                    bestStart = start;
                  }
                }
                if (best) setStampTarget(best.meta.id);
              }}
              onZoom={zoomAround}
              onScrubTime={handleScrubTime}
              gain={gain}
            />
          </>
        )}
      </section>

      {top}

      {/* The tools, in groups: how edits are kept, how words play, fixes for all lines at once */}
      <section
        id="lyrics-tools"
        aria-label="Tools"
        className="flex flex-wrap items-end gap-x-5 gap-y-2 rounded-lg border border-border bg-card/60 p-2.5"
      >
        <div className="basis-full">
          <SectionTitle icon={<Wrench />} title="Tools" note="for the whole song" />
        </div>
        <ToolGroup label="Edits">
          <Button
            variant={drafting ? "primary" : "secondary"}
            disabled={readOnly || (drafting && draftChanges > 0)}
            onClick={toggleDraft}
            title={
              drafting
                ? draftChanges > 0
                  ? "Save or discard the draft first"
                  : "Edits go straight to the lyric lines again"
                : "Keep text and timing edits in a draft until you save them (lines can't be split, moved or deleted meanwhile)"
            }
          >
            <FilePen className="h-4 w-4" /> Draft {drafting ? "on" : "off"}
          </Button>
          {drafting && (
            <>
              <Badge tone={draftChanges > 0 ? "warning" : "neutral"}>
                {draftChanges === 0
                  ? "No changes yet"
                  : `${draftChanges} line${draftChanges === 1 ? "" : "s"} changed`}
              </Badge>
              <Button
                variant="primary"
                disabled={draftChanges === 0}
                onClick={saveDraft}
                title="Write the draft to the lyric lines"
              >
                <Save className="h-4 w-4" /> Save
              </Button>
              <Button disabled={draftChanges === 0} onClick={discardDraft} title="Drop the draft">
                <Trash2 className="h-4 w-4" /> Discard
              </Button>
            </>
          )}
        </ToolGroup>
        <ToolGroup label="Playing words">
          <Button
            variant={playOn ? "primary" : "secondary"}
            onClick={() => {
              setPlayOn(!playOn);
              // Switched on while a word plays: let it go on.
              if (!playOn) stopAtRef.current = null;
            }}
            title={
              playOn
                ? "A clicked word plays on from there, also from pause (Replay still plays just the word)"
                : "While the song plays, a clicked word plays on; paused, it plays just that word. On: always plays on"
            }
          >
            <ListMusic className="h-4 w-4" /> Play on {playOn ? "on" : "off"}
          </Button>
          <label
            className="flex items-center gap-1 text-xs text-muted-foreground"
            title="Your reaction time: Stamp (L) and Tap (T) set the playhead less this"
          >
            delay
            <select
              value={reactDelay}
              onChange={(e) => setReactDelay(Number(e.target.value))}
              aria-label="Reaction time delay"
              className="rounded border border-input bg-background px-1 py-1 text-xs text-foreground"
            >
              <option value={0}>0 ms</option>
              <option value={0.05}>50 ms</option>
              <option value={0.1}>100 ms</option>
              <option value={0.15}>150 ms</option>
              <option value={0.2}>200 ms</option>
            </select>
          </label>
        </ToolGroup>
        <ToolGroup label="Fix all lines">
          <Button
            disabled={readOnly || (!lyricsCard && !makeLyricsCard) || unmarked.length === 0}
            onClick={addFillers}
            title={
              peaks
                ? "Adds a ♪ music line at each stretch with no voice (amber in the top lane) that has none yet"
                : "Needs a vocal stem: Separate vocals (or Word sync) on the song card"
            }
          >
            <Music className="h-4 w-4" /> Add ♪ fillers
            {unmarked.length > 0 ? ` (${unmarked.length})` : ""}
          </Button>
          <Button
            disabled={readOnly || offStart.length === 0}
            onClick={startsToWords}
            title="Sets each line's start to its first word's start, as the word corrections say (one undo step). One line: click its offset in the list, or drag its start bar in the bottom lane (Shift: the line with its words)"
          >
            <AlignStartVertical className="h-4 w-4" /> Starts → first words
            {offStart.length > 0 ? ` (${offStart.length})` : ""}
          </Button>
          <Button
            disabled={readOnly || suggestUntimed.length === 0}
            onClick={() => takeSuggestions(suggestUntimed)}
            title="Gives each line with no time yet its suggested start (from the vocals' pauses); one undo step. The suggestions themselves never change"
          >
            <Lightbulb className="h-4 w-4" /> Suggestions → untimed
            {suggestUntimed.length > 0 ? ` (${suggestUntimed.length})` : ""}
          </Button>
          <Button
            disabled={readOnly || suggestDiff.length === 0}
            onClick={() => takeSuggestions(suggestDiff)}
            title="Sets every line whose time differs from its suggestion to the suggestion, stamped lines too; one undo step"
          >
            Suggestions → all
            {suggestDiff.length > 0 ? ` (${suggestDiff.length})` : ""}
          </Button>
        </ToolGroup>
        <span
          className="ml-auto flex cursor-help items-center gap-1 self-center text-xs text-muted-foreground"
          title="On the timeline: drag a word's edge or the word · drag a line's start bar in the bottom lane (Shift: with its words) · drag elsewhere or Shift + wheel to pan · click a word to hear it · click in the line lane to pick that line"
        >
          <HelpCircle className="h-3.5 w-3.5" /> Mouse
        </span>
      </section>

      {/* All lines with their words: folded unless opened (kept in this browser) */}
      <details
        id="lyrics-lines"
        open={linesOpen}
        onToggle={(e) => {
          const open = e.currentTarget.open;
          setLinesOpen(open);
          localStorage.setItem(LINES_OPEN_KEY, open ? "1" : "0");
        }}
        className="rounded-lg border border-border bg-card/40 p-2 text-sm"
      >
        <summary className="cursor-pointer px-1">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-primary">
            <List /> Lines ({lines.length})
          </span>{" "}
          <span className="text-xs text-muted-foreground">
            click a line to edit it · its time plays from there · ≈ uses the suggested start · ±
            sets the start to the first word
          </span>
        </summary>
        <div className="mt-2 divide-y divide-border/40">
          {lines.map((line, lineIdx) => {
            const timing = timings[lineIdx];
            const lineWords = timing?.words ?? [];
            const lineStart = timing?.start ?? null;
            const isMusic = line.summary.facts?.[FACT.music] === true;
            const firstWord = lineWords[0];
            const delta = lineStart !== null && firstWord ? firstWord.start - lineStart : null;
            const deltaColor =
              delta === null
                ? "text-muted-foreground"
                : Math.abs(delta) > 0.5
                  ? "text-rose-400 font-medium"
                  : Math.abs(delta) > 0.25
                    ? "text-amber-400"
                    : "text-muted-foreground";
            const changed = drafting && draft.has(line.meta.id);
            return (
              <div
                key={line.meta.id}
                onClick={() => {
                  setStampTarget(line.meta.id);
                  const first = allWords.findIndex((w) => w.lineId === line.meta.id);
                  if (first >= 0) {
                    setChosen(first);
                    const w = allWords[first];
                    if (w) reveal(w);
                  }
                }}
                className={`flex cursor-pointer items-start gap-3 rounded-md px-2 py-1.5 transition-colors ${
                  lineIdx === activeLineIdx ? "bg-muted/40" : "hover:bg-muted/20"
                } ${changed ? "border-l-2 border-amber-400" : ""} ${
                  target?.meta.id === line.meta.id ? "ring-1 ring-amber-400/70" : ""
                }`}
                title="Click: edit this line (and the next Stamp, L, sets it)"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (lineStart === null) return;
                    stopAtRef.current = null;
                    followRef.current = true;
                    if (!live) {
                      // Another song is loaded: start this one rather than seek that one.
                      playerCommands.play(songCard);
                      return;
                    }
                    seek(Math.max(0, lineStart - 0.5));
                    if (!audioState.playing) playerCommands.toggle(true);
                  }}
                  title="Play this line"
                  className="min-w-[60px] pt-1 text-left font-mono text-xs text-indigo-400 hover:underline"
                >
                  {lineStart !== null ? formatStamp(lineStart) : "—"}
                </button>
                {(() => {
                  const at = suggestions.get(line.meta.id);
                  if (at === undefined || (lineStart !== null && Math.abs(lineStart - at) < 0.05)) {
                    return <span className="min-w-[78px]" />;
                  }
                  return (
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={(e) => {
                        e.stopPropagation();
                        takeSuggestions([line]);
                      }}
                      title="Suggested start (from the vocals' pauses): click to use it for this line"
                      className="min-w-[78px] pt-1 text-left font-mono text-xs text-amber-400 enabled:hover:underline"
                    >
                      ≈ {formatStamp(at)}
                    </button>
                  );
                })()}
                <button
                  type="button"
                  disabled={readOnly || delta === null || Math.abs(delta) < 0.005}
                  onClick={() => edit(line.meta.id, startAtFirstWord)}
                  title="First word minus line start: click to start the line at its first word"
                  className={`min-w-[48px] pt-1 text-right font-mono text-xs enabled:hover:underline ${deltaColor}`}
                >
                  {delta !== null ? (delta >= 0 ? "+" : "") + delta.toFixed(2) : ""}
                </button>
                <div className="flex flex-1 flex-wrap items-center gap-1.5">
                  {lineWords.length === 0 ? (
                    <span className="text-xs italic text-muted-foreground">
                      {isMusic
                        ? "♪ music break"
                        : (line.summary.facts?.[FACT.text] as string) || "—"}
                    </span>
                  ) : (
                    lineWords.map((word, wIdx) => {
                      const globalIdx = allWords.findIndex(
                        (w) => w.lineId === line.meta.id && w.wordIndex === wIdx,
                      );
                      const isSel = globalIdx === sel;
                      const isSinging =
                        live && playheadTime >= word.start && playheadTime < word.end;
                      const flags = word.flags ?? [];
                      const colors = wordColors(word);
                      return (
                        <button
                          key={wIdx}
                          type="button"
                          onClick={() => {
                            if (globalIdx >= 0) selectWord(globalIdx, true);
                          }}
                          title={
                            flags.map((flag) => FLAG_WORDS[flag] ?? flag).join(", ") ||
                            `${word.text} · ${word.start.toFixed(2)}s → ${word.end.toFixed(2)}s · score ${word.score !== undefined ? word.score.toFixed(2) : "filler"}`
                          }
                          className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs transition-all ${
                            isSinging
                              ? "border-foreground bg-foreground font-bold text-background shadow-sm"
                              : isSel
                                ? `border-foreground font-semibold ring-2 ring-foreground ${colors.bg} ${colors.text}`
                                : `${colors.border} ${colors.bg} ${colors.text} hover:border-foreground/60`
                          }`}
                        >
                          <span>{word.text}</span>
                          <span className="font-mono text-[10px] opacity-70">
                            {formatStamp(word.start)}
                          </span>
                          {flags.length === 0 && (
                            <span className="text-[10px] font-bold text-emerald-400">✓</span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </details>

      <SuggestedLines
        lines={ordered}
        timingOf={shownTiming}
        isMusic={isMusicLine}
        voice={peaks}
        lyricsCard={lyricsCard}
        readOnly={readOnly}
        drafting={drafting}
        live={live}
        playhead={playheadTime}
        onPlay={playSpan}
        onApplied={() => {
          setPast([]);
          setFuture([]);
        }}
        onCheckpoint={checkpoint}
        draftKey={lyricsCard}
      />
      <VersionsPanel
        lines={ordered}
        versions={versions}
        lyricsCard={lyricsCard}
        readOnly={readOnly}
        drafting={drafting}
        onRestored={() => {
          setPast([]);
          setFuture([]);
        }}
      />

      {after}
      <StoragePanel
        song={song}
        lines={lines.length}
        words={allWords.length}
        lyricsCard={lyricsCard}
      />
      {last}

      {/* The editor dock: the line and the word being edited, pinned to the bottom on desktop/tablet screens */}
      <div
        id="lyrics-editor"
        aria-label="Line and word editor"
        className="z-30 -mx-1 flex flex-col gap-1.5 border-t border-border bg-background/95 px-1 pt-2 md:sticky md:-bottom-6 md:-mb-6 md:pb-6 md:shadow-lg md:backdrop-blur"
      >
        {/* The line the next stamp sets, and what can be done to it */}
        {target && (
          <LineEditor
            lines={panelLines}
            at={targetAt}
            lyricsCard={lyricsCard}
            suggestion={suggestions.get(target.meta.id)}
            playhead={playheadTime}
            live={live}
            readOnly={readOnly}
            drafting={drafting}
            onEdit={(change) => edit(target.meta.id, change)}
            onStamp={stampLine}
            onUseSuggestion={() => {
              takeSuggestions([target]);
              const next = ordered[targetAt + 1];
              if (next) setStampTarget(next.meta.id);
            }}
            onSelect={setStampTarget}
            onCheckpoint={checkpoint}
            onStructure={() => {
              setPast([]);
              setFuture([]);
            }}
          />
        )}

        {/* The selected word */}
        {allWords.length === 0 ? (
          <div className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
            {lines.length === 0
              ? "No lyrics yet: the vocal waveform and its music stretches show on the timeline (Add ♪ fillers marks them); add lines with 1 · Add text."
              : "No word timing yet: the lines and the music stretches show on the timeline; 4 · Word sync adds the words."}
            {peaks === null && " No vocal stem yet: 2 · Separate vocals for the waveform."}
          </div>
        ) : !lineWord ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border px-2.5 py-2 text-xs text-muted-foreground">
            <span className="font-semibold uppercase tracking-wide text-foreground">Word</span>
            This line has no word timing yet: 4 · Word sync times its words (once it has its start).
          </div>
        ) : (
          currentWord && (
            <WordEditor
              key={`${currentWord.lineId}:${currentWord.wordIndex}:${currentWord.text}:${currentWord.start}:${currentWord.end}`}
              word={currentWord}
              at={sel}
              total={allWords.length}
              doubtful={doubtfulCount}
              readOnly={!editable}
              onStep={(by) => selectWord(sel + by, true)}
              onText={(text) => {
                const w = currentWord;
                edit(w.lineId, (line) => setWordText(line, w.wordIndex, text));
              }}
              onStart={(at) => onSetStart(sel, at)}
              onEnd={(at) => onSetEnd(sel, at)}
              onNudgeStart={nudgeStart}
              onNudgeEnd={nudgeEnd}
              onDelete={() => {
                const w = currentWord;
                edit(w.lineId, (line) => deleteWord(line, w.wordIndex));
              }}
              onTap={tap}
              onReplay={() => playWord(currentWord, true)}
              onGood={good}
              onAcceptLine={acceptLine}
              onNextCheck={nextCheck}
            />
          )
        )}
      </div>
    </div>
  );
}
