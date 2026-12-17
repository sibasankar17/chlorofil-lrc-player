/**
 * The waveform lane of the word review: the vocal stem's level around one line, each word's start
 * as a handle on it, and the playhead. Dragging a handle moves that word's start; the move is
 * handed back once, on release, for the line's `nudgeWord` action.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { fetchPeaks, type PeaksTrack } from "../lyrics/service";
import type { WordTiming } from "../music/data";
import { audio } from "../player/engine";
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
 * A track's waveform, read from the service once per page: the vocals (default), the song as it
 * is (mix), the separated music, or the song's left / right channel; null when there is none yet.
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
      asked = fetchPeaks(song, track).catch(() => null);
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
const GRAB = 7;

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
  const peaks = usePeaks(song);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ word: number; from: number; at: number } | null>(null);
  const first = words[0];
  const last = words[words.length - 1];
  const from = Math.max(0, (first?.start ?? 0) - PAD);
  const to = (last?.end ?? 1) + PAD;
  const state = useRef({ words, chosen, live, from, to, peaks });
  state.current = { words, chosen, live, from, to, peaks };

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    let frame = requestAnimationFrame(function draw() {
      frame = requestAnimationFrame(draw);
      const now = state.current;
      // Rounded: the backing store is integer-sized, so a fractional ratio would resize it every frame.
      const width = Math.round(element.clientWidth * devicePixelRatio);
      const height = Math.round(element.clientHeight * devicePixelRatio);
      if (element.width !== width || element.height !== height) {
        element.width = width;
        element.height = height;
      }
      const style = getComputedStyle(element);
      const x = (time: number) => ((time - now.from) / (now.to - now.from)) * width;
      context.clearRect(0, 0, width, height);
      if (now.peaks) {
        context.fillStyle = style.color;
        context.globalAlpha = 0.45;
        const start = Math.floor(now.from * now.peaks.rate);
        const end = Math.ceil(now.to * now.peaks.rate);
        const bar = Math.max(1, width / (end - start));
        for (let index = start; index < end; index++) {
          const level = ((now.peaks.peaks[index] ?? 0) / 255) * height;
          context.fillRect(
            ((index - start) / (end - start)) * width,
            (height - level) / 2,
            bar,
            level || 1,
          );
        }
        context.globalAlpha = 1;
      }
      now.words.forEach((word, index) => {
        const moved = drag.current?.word === index ? drag.current.at : word.start;
        const flagged = (word.flags?.length ?? 0) > 0;
        context.fillStyle =
          index === now.chosen ? style.accentColor : flagged ? "#f59e0b" : style.color;
        context.fillRect(
          x(moved),
          0,
          index === now.chosen ? 3 * devicePixelRatio : devicePixelRatio,
          height,
        );
        context.font = `${String(11 * devicePixelRatio)}px sans-serif`;
        context.fillText(word.text, x(moved) + 4 * devicePixelRatio, 12 * devicePixelRatio);
      });
      if (now.live && audio.currentTime >= now.from && audio.currentTime <= now.to) {
        context.fillStyle = "#ffffff";
        context.fillRect(x(audio.currentTime), 0, devicePixelRatio, height);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);

  const timeAt = (clientX: number): number => {
    const box = canvas.current?.getBoundingClientRect();
    if (!box) return from;
    return from + ((clientX - box.left) / box.width) * (to - from);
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
        No waveform for this song yet: it comes with the next word sync.
      </p>
    );
  }
  return (
    <canvas
      ref={canvas}
      role="img"
      aria-label="Vocal waveform of the line with a handle at each word's start"
      className="h-24 w-full cursor-ew-resize touch-none rounded-md bg-muted/40 text-foreground accent-primary"
      onPointerDown={(event) => {
        const word = nearest(event.clientX);
        if (word < 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        onChoose(word);
        drag.current = { word, from: words[word]?.start ?? 0, at: words[word]?.start ?? 0 };
      }}
      onPointerMove={(event) => {
        if (drag.current) drag.current.at = timeAt(event.clientX);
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
  );
}
