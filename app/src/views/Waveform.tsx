/**
 * The waveform lane of the word review: the vocal stem's level around one line, each word's start
 * as a handle on it, and the playhead. Dragging a handle moves that word's start; the move is
 * handed back once, on release, for the line's `nudgeWord` action.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { fetchPeaks, type PeaksTrack } from "../lyrics/service";
import { formatStamp, type WordTiming } from "../music/data";
import { audio, seek } from "../player/engine";
import { computeLocalPeaks, isLocalSongId } from "../player/localAudio";
import { getLocalPeaks } from "../player/localDsp";
import type { Song } from "../subsonic/api";

export interface Peaks {
  readonly rate: number;
  readonly peaks: readonly number[];
}

const held = new Map<string, Promise<Peaks | null>>();

/** Bumped per song when its waveforms change (separation, word sync): open lanes read again. */
const versions = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * A track's waveform, read from browser storage (for local songs) or the service once per page:
 * the vocals (default), mix, separated music, or left / right channel; null when not ready yet.
 */
export function usePeaks(
  song: Song,
  track: PeaksTrack = "vocals",
  /** Off: nothing is read (a hidden lane: the channels cost the service a decode). */
  enabled = true,
): Peaks | null | undefined {
  const [peaks, setPeaks] = useState<Peaks | null | undefined>(undefined);
  const version = useSyncExternalStore(subscribe, () => versions.get(song.id) ?? 0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const key = `${song.id}\n${track}`;
    let asked = held.get(key);
    if (!asked) {
      asked = isLocalSongId(song.id)
        ? getLocalPeaks(song.id, track)
            .then((cached) =>
              cached ?? (track === "mix" ? computeLocalPeaks(song.id).catch(() => null) : null),
            )
            .catch(() => null)
        : fetchPeaks(song, track).catch(() => null);
      held.set(key, asked);
    }
    void asked.then((found) => {
      // None yet is not kept: a later look finds the stem once vocals are separated.
      if (!found && held.get(key) === asked) held.delete(key);
      if (live) setPeaks(found);
    });
    return () => {
      live = false;
    };
  }, [song, track, enabled, version]);
  return enabled ? peaks : undefined;
}

/**
 * Forgets a song's waveforms (after word sync, separation): every lane open on it reads its
 * track again, so the new vocals and music show without a reload.
 */
export function forgetPeaks(songId: string): void {
  for (const track of ["mix", "vocals", "music", "left", "right"]) {
    held.delete(`${songId}\n${track}`);
  }
  versions.set(songId, (versions.get(songId) ?? 0) + 1);
  listeners.forEach((listener) => {
    listener();
  });
}

const PAD = 0.6;
const GRAB = 14;

export function Waveform({
  song,
  words,
  chosen,
  live,
  onChoose,
  onMove,
}: {
  song: Song;
  words: readonly WordTiming[];
  chosen: number;
  /** The song is the one in the audio element: the playhead is drawn. */
  live: boolean;
  onChoose: (word: number) => void;
  /** A word's start was dragged by `by` seconds. */
  onMove: (word: number, by: number) => void;
}) {
  const vocalsPeaks = usePeaks(song, "vocals");
  const mixPeaks = usePeaks(song, "mix", vocalsPeaks === null);
  const peaks = vocalsPeaks ?? mixPeaks;
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ word: number; from: number; at: number } | null>(null);
  const hover = useRef<number | null>(null);
  const [zoom, setZoom] = useState(1);

  const first = words[0];
  const last = words[words.length - 1];
  const baseFrom = Math.max(0, (first?.start ?? 0) - PAD);
  const baseTo = Math.max(baseFrom + 0.5, (last?.end ?? 1) + PAD);
  const center = (baseFrom + baseTo) * 0.5;
  const halfSpan = ((baseTo - baseFrom) * 0.5) / zoom;
  const from = Math.max(0, center - halfSpan);
  const to = from + halfSpan * 2;

  const state = useRef({ words, chosen, live, from, to, peaks });
  state.current = { words, chosen, live, from, to, peaks };

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    let frame = requestAnimationFrame(function draw() {
      frame = requestAnimationFrame(draw);
      const now = state.current;
      const dpr = Math.min(2, devicePixelRatio || 1);
      const width = Math.round(element.clientWidth * dpr);
      const height = Math.round(element.clientHeight * dpr);
      if (element.width !== width || element.height !== height) {
        element.width = width;
        element.height = height;
      }
      const style = getComputedStyle(element);
      const span = Math.max(0.1, now.to - now.from);
      const x = (time: number) => ((time - now.from) / span) * width;
      context.clearRect(0, 0, width, height);

      // Center zero hairline
      context.fillStyle = style.color;
      context.globalAlpha = 0.14;
      context.fillRect(0, height / 2, width, dpr);

      if (now.peaks) {
        context.fillStyle = style.color;
        context.globalAlpha = 0.5;
        const start = Math.floor(now.from * now.peaks.rate);
        const end = Math.max(start + 1, Math.ceil(now.to * now.peaks.rate));
        const bar = Math.max(dpr, width / (end - start));
        for (let index = start; index < end; index++) {
          const level = ((now.peaks.peaks[index] ?? 0) / 255) * (height * 0.86);
          context.fillRect(
            ((index - start) / (end - start)) * width,
            (height - level) / 2,
            bar,
            Math.max(dpr, level),
          );
        }
        context.globalAlpha = 1;
      }

      // Word boundaries and shaded chosen span
      now.words.forEach((word, index) => {
        const moved = drag.current?.word === index ? drag.current.at : word.start;
        const flagged = (word.flags?.length ?? 0) > 0;
        const wx = x(moved);
        const wEnd = x(word.end);
        if (index === now.chosen && wEnd > wx) {
          context.fillStyle = style.accentColor;
          context.globalAlpha = 0.12;
          context.fillRect(wx, 0, wEnd - wx, height);
          context.globalAlpha = 1;
        }
        context.fillStyle =
          index === now.chosen ? style.accentColor : flagged ? "#f59e0b" : style.color;
        context.fillRect(
          wx,
          0,
          index === now.chosen ? 2.5 * dpr : dpr,
          height,
        );
        context.font = `${String(11 * dpr)}px ui-sans-serif, sans-serif`;
        context.fillText(word.text, wx + 4 * dpr, 13 * dpr);
      });

      // Hover crosshair + timestamp readout
      if (hover.current !== null && hover.current >= now.from && hover.current <= now.to) {
        const hx = x(hover.current);
        context.fillStyle = style.color;
        context.globalAlpha = 0.35;
        context.fillRect(hx, 0, dpr, height);
        context.globalAlpha = 0.85;
        context.font = `${String(10 * dpr)}px ui-monospace, monospace`;
        const stamp = formatStamp(hover.current);
        const tw = context.measureText(stamp).width;
        const labelX = Math.min(width - tw - 6 * dpr, Math.max(4 * dpr, hx + 4 * dpr));
        context.fillText(stamp, labelX, height - 6 * dpr);
        context.globalAlpha = 1;
      }

      // Playhead marker
      if (now.live && audio.currentTime >= now.from && audio.currentTime <= now.to) {
        const px = x(audio.currentTime);
        context.fillStyle = "#22d39a";
        context.fillRect(px, 0, 2 * dpr, height);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);

  const timeAt = (clientX: number): number => {
    const box = canvas.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return from;
    return from + Math.max(0, Math.min(1, (clientX - box.left) / box.width)) * (to - from);
  };
  const nearest = (clientX: number): number => {
    const box = canvas.current?.getBoundingClientRect();
    if (!box) return -1;
    let best = -1;
    let distance = GRAB;
    words.forEach((word, index) => {
      const at = box.left + ((word.start - from) / (to - from)) * box.width;
      if (Math.abs(at - clientX) <= distance) {
        best = index;
        distance = Math.abs(at - clientX);
      }
    });
    return best;
  };

  if (peaks === null) {
    return (
      <p className="text-xs text-muted-foreground">
        No waveform for this song yet: separate vocals or run word sync to generate it.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[11px] tabular-nums text-muted-foreground">
        <span>
          {vocalsPeaks ? "Vocals" : "Mix"} · {formatStamp(from)} – {formatStamp(to)}
        </span>
        <span className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Math.round((z / 1.4) * 100) / 100))}
            className="rounded border border-border px-2.5 py-1 hover:bg-muted sm:px-1.5 sm:py-0.5"
            aria-label="Zoom out waveform"
          >
            −
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="rounded border border-border px-2.5 py-1 hover:bg-muted sm:px-1.5 sm:py-0.5"
            aria-label="Reset waveform zoom"
          >
            {zoom === 1 ? "Fit" : `${zoom.toFixed(1)}×`}
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(6, Math.round(z * 1.4 * 100) / 100))}
            className="rounded border border-border px-2.5 py-1 hover:bg-muted sm:px-1.5 sm:py-0.5"
            aria-label="Zoom in waveform"
          >
            +
          </button>
        </span>
      </div>
      <canvas
        ref={canvas}
        role="img"
        aria-label="Waveform of the line with draggable word handles and click-to-seek"
        className="h-24 w-full cursor-crosshair touch-none rounded-md border border-border/60 bg-muted/30 text-foreground accent-primary"
        onWheel={(event) => {
          if (Math.abs(event.deltaY) < 4) return;
          event.preventDefault();
          setZoom((z) =>
            Math.max(0.5, Math.min(6, Math.round(z * (event.deltaY < 0 ? 1.15 : 0.87) * 100) / 100)),
          );
        }}
        onPointerDown={(event) => {
          const word = nearest(event.clientX);
          if (word >= 0) {
            event.currentTarget.setPointerCapture(event.pointerId);
            onChoose(word);
            drag.current = { word, from: words[word]?.start ?? 0, at: words[word]?.start ?? 0 };
          } else {
            seek(timeAt(event.clientX));
          }
        }}
        onPointerMove={(event) => {
          const t = timeAt(event.clientX);
          hover.current = t;
          if (drag.current) drag.current.at = t;
        }}
        onPointerLeave={() => {
          if (!drag.current) hover.current = null;
        }}
        onPointerUp={() => {
          const done = drag.current;
          drag.current = null;
          if (done && Math.abs(done.at - done.from) >= 0.01) onMove(done.word, done.at - done.from);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      />
    </div>
  );
}
