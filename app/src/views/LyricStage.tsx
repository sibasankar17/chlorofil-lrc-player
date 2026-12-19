/**
 * The lyric stage: a song's lines rolling past an anchor, the sung line large, its words filling
 * as they are sung and arriving and leaving by the chosen transition (`../lyrics/transitions`),
 * all pushed by the live audio (`../player/features`). Ported from the old LRC Spectrum Player.
 * React renders the lines once per lyric change; everything that moves is set on the elements
 * from one animation frame loop, so playback never re-renders the tree. With `live` false (the
 * song is not the one in the audio element) or without any timed line it is a plain sheet.
 */
import { useEffect, useMemo, useRef } from "react";
import { formatStamp, type Line } from "../lyrics/lrc";
import { SPRING, transitionOf } from "../lyrics/transitions";
import { getPlaybackRate, getPlayheadTime, seek } from "../player/engine";
import { energy, features, levels, type PaletteId, ramp, readAudio } from "../player/features";
import type { LyricAlign, LyricFont, LyricStyle } from "../player/sound";
import "../lyrics.css";

export interface LyricLook {
  /** A transition id (`../lyrics/transitions`). */
  readonly transition: string;
  readonly lines: LyricStyle;
  readonly font: LyricFont;
  readonly align: LyricAlign;
  /** Text size factor, 0.6 to 1.8. */
  readonly scale: number;
  readonly upper: boolean;
  readonly stamps: boolean;
  readonly palette: PaletteId;
  /** Seconds the lines show later (positive) or earlier than their times. */
  readonly offset: number;
}

export const DEFAULT_LOOK: LyricLook = {
  transition: "glide",
  lines: "sheet",
  font: "serif",
  align: "center",
  scale: 1,
  upper: false,
  stamps: false,
  palette: "sunset",
  offset: 0,
};

interface TimedWord {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/**
 * The words of each line with times: the line's own word timing, else its text spread over the
 * line's span (to the next line, at most eight seconds) by the length of each word, so a
 * line-synced song still fills and moves word by word.
 */
function timedWords(lines: readonly Line[]): TimedWord[][] {
  return lines.map((line, index) => {
    if (line.music || line.start === null) return [];
    if (line.words.length > 0)
      return line.words.map(({ text, start, end }) => ({ text, start, end }));
    const parts = line.text.split(/\s+/).filter(Boolean);
    let next = line.start + 5;
    for (let later = index + 1; later < lines.length; later++) {
      const start = lines[later]?.start ?? null;
      if (start !== null && start > line.start) {
        next = start;
        break;
      }
    }
    const span = Math.max(0.6, Math.min(8, next - line.start)) * 0.92;
    const total = parts.reduce((sum, part) => sum + part.length + 1, 0) || 1;
    let at = line.start;
    return parts.map((text) => {
      const length = ((text.length + 1) / total) * span;
      const word = { text, start: at, end: at + length };
      at += length;
      return word;
    });
  });
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

export function LyricStage({
  lines,
  live,
  look,
  empty,
  className = "h-[46vh]",
}: {
  lines: readonly Line[];
  live: boolean;
  look: LyricLook;
  empty: React.ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const words = useMemo(() => timedWords(lines), [lines]);
  const synced = lines.some((line) => line.start !== null);
  const rolling = live && synced;
  const { id: styleId, style } = transitionOf(look.transition);
  const latest = useRef({ lines, words, look, style });
  latest.current = { lines, words, look, style };

  useEffect(() => {
    const host = box.current;
    if (!host || !rolling) return;
    const lineEls = Array.from(host.querySelectorAll<HTMLElement>(".lrc-line"));
    const wordEls = lineEls.map((el) => Array.from(el.querySelectorAll<HTMLElement>(".w")));
    const last: number[][] = wordEls.map((row) => row.map(() => -1));
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let active = -2;
    let stagger = 20;
    const enterAnims: Animation[] = [];
    const exitAnims: Animation[] = [];
    let signature = "";

    const place = (instant = false) => {
      const index = clamp(active, 0, lineEls.length - 1);
      const el = lineEls[index];
      if (!el) return;
      const y = Math.round(host.clientHeight * 0.45 - el.offsetTop - el.offsetHeight / 2);
      lineEls.forEach((line, at) => {
        const distance = at - index;
        line.style.transitionDelay =
          instant || distance <= 0 || still
            ? "0ms"
            : `${String(Math.round(Math.min(distance, 5) * stagger))}ms`;
        line.style.translate = `0 ${String(y)}px`;
        line.style.setProperty("--d", String(Math.min(6, Math.abs(distance))));
        line.classList.toggle("far", Math.abs(distance) > 10);
      });
    };

    const resetWordRow = (index: number) => {
      const row = wordEls[index];
      const held = last[index];
      if (!row) return;
      row.forEach((el, k) => {
        if (held) held[k] = -1;
        el.classList.remove("now", "sung");
        el.style.removeProperty("--wp");
        el.style.removeProperty("--lift");
        el.style.removeProperty("--fx");
      });
    };

    // Initialize line 0 at anchor so the upcoming lyric is immediately visible
    lineEls.forEach((el, at) => {
      el.classList.toggle("on", at === 0);
      el.classList.toggle("past", false);
    });
    place(true);

    const runWords = (index: number, which: "enter" | "exit", time: number) => {
      const { style: now, words: timed } = latest.current;
      const motion = now[which];
      const row = wordEls[index];
      if (still || !motion || !row) return;
      const e = energy();
      const speed = clamp(0.85 + features.mid * 0.85, 0.85, 1.35);
      const bucket = which === "enter" ? enterAnims : exitAnims;
      row.forEach((el, k) => {
        const word = timed[index]?.[k];
        const start = word?.start ?? time;
        // Skip dropping already-passed words when seeking into the middle of a line.
        if (which === "enter" && now.timed !== undefined && time > start + 0.4) return;
        const made = motion(k, e);
        const delay =
          which === "enter" && now.timed !== undefined
            ? Math.max(0, (start - time) * 1000 - now.timed)
            : (made.delay ?? 0);
        const animation = el.animate(made.kf, {
          duration: made.duration / speed,
          delay,
          easing: made.easing ?? SPRING,
          fill: which === "enter" ? "backwards" : "none",
        });
        animation.playbackRate = getPlaybackRate();
        bucket.push(animation);
        if (which === "exit") {
          animation.finished
            .then(() => {
              const i = exitAnims.indexOf(animation);
              if (i >= 0) exitAnims.splice(i, 1);
            })
            .catch(() => {
              /* canceled */
            });
        }
      });
    };

    const cancelList = (list: Animation[]) => {
      for (const animation of list) animation.cancel();
      list.length = 0;
    };

    let frame = requestAnimationFrame(function tick(ms) {
      frame = requestAnimationFrame(tick);
      readAudio(ms);
      const { lines: shown, words: timed, look: now } = latest.current;
      const time = getPlayheadTime() - now.offset;
      let index = -1;
      for (let i = 0; i < shown.length; i++) {
        const start = shown[i]?.start ?? null;
        if (start !== null && start <= time + 1e-6) index = i;
      }
      if (index !== active) {
        const previous = active;
        const jumped = Math.abs(index - previous) > 1;
        active = index;
        cancelList(enterAnims);
        if (jumped) cancelList(exitAnims);
        if (previous >= 0) {
          resetWordRow(previous);
          if (index === previous + 1) runWords(previous, "exit", time);
        }
        if (index >= 0) resetWordRow(index);
        const target = index >= 0 ? index : 0;
        lineEls.forEach((el, at) => {
          el.classList.toggle("on", at === target);
          el.classList.toggle("past", index >= 0 ? at < index : false);
        });
        const push = clamp(features.bass * 1.1 + features.beat * 0.35, 0, 1);
        host.style.setProperty("--roll", `${(jumped ? 0.42 : 0.72 - 0.28 * push).toFixed(2)}s`);
        stagger = jumped ? 0 : 12 + (1 - push) * 16;
        signature = "";
        place(jumped);
        if (index >= 0) runWords(index, "enter", time);
      }
      if (index < 0) return;
      const el = lineEls[index];
      const row = wordEls[index] ?? [];
      const line = shown[index];
      const began = line?.start ?? null;
      if (!el || began === null) return;
      if (row.length === 0) {
        let next = began + 5;
        for (let later = index + 1; later < shown.length; later++) {
          const start = shown[later]?.start ?? null;
          if (start !== null) {
            next = start;
            break;
          }
        }
        el.style.setProperty(
          "--p",
          clamp((time - began) / Math.max(0.5, next - began), 0, 1).toFixed(3),
        );
      }
      const bands = row.length > 0 ? levels(16, ms / 1000).v : null;
      row.forEach((wordEl, k) => {
        const word = timed[index]?.[k];
        if (!word) return;
        const progress = clamp((time - word.start) / Math.max(0.05, word.end - word.start), 0, 1);
        // 0.5% resolution gives silky gradient sweeps with minimal DOM churn.
        const step = Math.round(progress * 200);
        const held = last[index];
        if (held && step !== held[k]) {
          held[k] = step;
          wordEl.style.setProperty("--wp", `${(progress * 104).toFixed(1)}%`);
          wordEl.style.setProperty("--lift", Math.sin(Math.PI * progress).toFixed(3));
          wordEl.classList.toggle("now", progress > 0 && progress < 1);
          wordEl.classList.toggle("sung", progress >= 1);
        }
        if (bands) {
          const band = bands[Math.min(15, Math.floor(((k + 0.5) / row.length) * 16))] ?? 0;
          wordEl.style.setProperty("--fx", (Math.round(band * 40) / 40).toFixed(3));
        }
      });
      const next = `${String(Math.round(features.bass * 25))}|${String(Math.round(features.high * 25))}|${String(Math.round(features.tone * 50))}|${String(Math.round(features.beat * 20))}|${now.palette}`;
      if (next !== signature) {
        signature = next;
        el.style.setProperty("--bass", features.bass.toFixed(2));
        el.style.setProperty("--high", features.high.toFixed(2));
        el.style.setProperty("--beat", (Math.round(features.beat * 20) / 20).toFixed(2));
        el.style.setProperty("--tone", ramp(now.palette, features.tone));
      }
    });
    let resizeFrame = 0;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        place(true);
      });
    });
    resize.observe(host);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(resizeFrame);
      resize.disconnect();
      cancelList(enterAnims);
      cancelList(exitAnims);
      for (const el of lineEls) {
        el.classList.remove("on", "past", "far");
        el.style.translate = "";
      }
    };
  }, [rolling, lines, styleId, look.scale, look.font, look.stamps]);

  if (lines.length === 0) return <>{empty}</>;
  return (
    <div
      ref={box}
      className={`lrc-lines ${rolling ? "" : "plain"} ${className}`}
      data-style={styleId}
      data-lines={rolling ? look.lines : "sheet"}
      data-font={look.font}
      data-align={look.align}
      data-upper={look.upper}
      data-stamps={look.stamps}
      style={
        {
          "--lyr-scale": String(look.scale),
          "--lrc-lo": ramp(look.palette, 0),
          "--lrc-mid": ramp(look.palette, 0.5),
          "--lrc-hi": ramp(look.palette, 1),
        } as React.CSSProperties
      }
    >
      {lines.map((line, index) => {
        const row = words[index] ?? [];
        return (
          <button
            key={index}
            type="button"
            className="lrc-line"
            disabled={!live || line.start === null}
            onClick={() => {
              if (line.start !== null) seek(line.start + look.offset);
            }}
          >
            <span className="ts">{line.start === null ? "" : formatStamp(line.start)}</span>
            <span className="tx">
              {line.music || (row.length === 0 && line.text === "") ? (
                <span className="lrc-dots" aria-label="music">
                  <i />
                  <i />
                  <i />
                </span>
              ) : row.length === 0 ? (
                line.text
              ) : (
                row.map((word, k) => (
                  <span key={k}>
                    <span
                      className="w"
                      style={
                        {
                          "--k": k,
                          "--wc": ramp(look.palette, row.length > 1 ? k / (row.length - 1) : 0.5),
                        } as React.CSSProperties
                      }
                    >
                      {word.text}
                    </span>
                    {k < row.length - 1 ? " " : ""}
                  </span>
                ))
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
