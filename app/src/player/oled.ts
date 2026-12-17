/**
 * The stage's OLED mode, a per-device choice (kept in `localStorage`, never in the shared player
 * card: the phone wants it, the desktop showing the same player does not). `auto` turns it on for
 * phones, a touch screen whose short side is at most 600 px. On: a true-black stage, a dimmer
 * picture, a slow pixel shift against burn-in, and full-screen controls that hide when idle.
 */
import { useEffect, useState, useSyncExternalStore } from "react";

export const OLED_PREFS = ["auto", "on", "off"] as const;
export type OledPref = (typeof OLED_PREFS)[number];

const KEY = "lrc-cards:oled";
const PHONE = "(pointer: coarse) and (max-width: 600px), (pointer: coarse) and (max-height: 600px)";
const listeners = new Set<() => void>();
let phoneQuery: MediaQueryList | null = null;

function readPref(): OledPref {
  try {
    const held = localStorage.getItem(KEY);
    return OLED_PREFS.find((pref) => pref === held) ?? "auto";
  } catch {
    return "auto";
  }
}

function phone(): boolean {
  phoneQuery ??= matchMedia(PHONE);
  return phoneQuery.matches;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  phoneQuery ??= matchMedia(PHONE);
  phoneQuery.addEventListener("change", listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    phoneQuery?.removeEventListener("change", listener);
    window.removeEventListener("storage", listener);
  };
}

/** Sets this device's OLED choice. */
export function setOledPref(pref: OledPref): void {
  try {
    localStorage.setItem(KEY, pref);
  } catch {
    // private mode: the choice lasts until the page closes
  }
  for (const listener of listeners) listener();
}

const snapshot = () => `${readPref()}\n${String(phone())}`;

/** This device's choice and whether the stage is in OLED mode now. */
export function useOled(): { pref: OledPref; on: boolean } {
  const [pref, isPhone] = useSyncExternalStore(subscribe, snapshot).split("\n");
  const chosen = (pref as OledPref | undefined) ?? "auto";
  return { pref: chosen, on: chosen === "on" || (chosen === "auto" && isPhone === "true") };
}

const SHIFTS = [
  [0, 0],
  [3, 1],
  [1, 4],
  [-2, 3],
  [-4, -1],
  [-1, -3],
  [2, -4],
] as const;

/**
 * A few pixels of slow drift for the stage while `active`, so the HUD's scales, the lyric sheet's
 * edges and the controls never sit on the same pixels long enough to burn in. A CSS transform:
 * no repaint of the canvas.
 */
export function usePixelShift(active: boolean, everyMs = 40_000): string | undefined {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      setStep((at) => (at + 1) % SHIFTS.length);
    }, everyMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [active, everyMs]);
  if (!active) return undefined;
  const [x, y] = SHIFTS[step] ?? [0, 0];
  return `translate(${String(x)}px, ${String(y)}px)`;
}

/** Whether the pointer has rested `ms` while `active`; any move, touch or key wakes it. */
export function useIdle(active: boolean, ms = 3000): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!active) {
      setIdle(false);
      return;
    }
    let timer = window.setTimeout(() => setIdle(true), ms);
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), ms);
    };
    const events = ["pointermove", "pointerdown", "keydown"] as const;
    for (const name of events) window.addEventListener(name, wake, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, wake);
    };
  }, [active, ms]);
  return idle;
}
