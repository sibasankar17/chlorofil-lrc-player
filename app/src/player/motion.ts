/**
 * The phone's motion, for the visualizer: tilt and shake from the devicemotion event (every phone
 * browser, ~60/s; the Generic Sensor API is Chromium-only and slower, so not used). Read by the
 * drawing loops every frame (`getTilt`), not React state.
 *
 * Tilt is the change from how the phone is held: a baseline follows the raw angles over a few
 * seconds, so any grip is neutral and the picture answers movement, then settles. From gravity in
 * the screen's axes (portrait or landscape), ±25° is full scale, smoothed. Shake: two jolts of the
 * gravity-free acceleration above 14 m/s² within 0.7 s, then 1.5 s of rest.
 *
 * Per device (`localStorage`), on by default for touch screens; sensors run only while some view
 * holds them (`useMotion`). iOS asks permission once per page, from a tap (`setMotionPref`).
 */
import { useEffect, useSyncExternalStore } from "react";

const KEY = "lrc-cards:motion";
const FULL_SCALE = 25; // degrees of tilt for the whole effect
// measured at rest (2026-11-17, Android, lying flat): roll jitters ±0.4° in 0.59° steps, pitch ±0.2°;
// changes under this many degrees count as none, so a still phone draws a still picture
const DEAD_ZONE = 1.5;
const FOLLOW = 0.004; // the baseline's step toward the raw angle per event (~4 s at 60/s)
const SMOOTH = 0.2;
const JOLT = 14; // m/s², gravity-free
const SHAKE_WINDOW = 700;
const SHAKE_REST = 1500;

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

/** Degrees off the baseline to -1..1: nothing inside the dead zone, full at FULL_SCALE. */
function shaped(degrees: number): number {
  const beyond = Math.max(0, Math.abs(degrees) - DEAD_ZONE);
  return clamp((Math.sign(degrees) * beyond) / (FULL_SCALE - DEAD_ZONE));
}

let tiltX = 0;
let tiltY = 0;
let base: { x: number; y: number } | null = null;
let holders = 0;
let lastJolt = 0;
let quietUntil = 0;
const shakeListeners = new Set<() => void>();
const prefListeners = new Set<() => void>();
let reducedQuery: MediaQueryList | null = null;

// The tilt now, each axis -1..1 in screen terms (x right, y down); zero when off or still.
export function getTilt(): { x: number; y: number } {
  if ((reducedQuery ??= matchMedia("(prefers-reduced-motion: reduce)")).matches) {
    return { x: 0, y: 0 };
  }
  return { x: tiltX, y: tiltY };
}

/** iOS reports gravity with the opposite sign of Android (and the spec). */
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent);

/**
 * The tilt angles, in degrees, from gravity in the device's axes: turned to the screen's axes by
 * its rotation, then sideways (roll, + = right edge down) and front-back (+ = top away from you,
 * 0 upright, 90 lying flat). Gravity has no gimbal jump, unlike beta and gamma near upright in
 * landscape, so holding the phone either way is smooth.
 */
function anglesOf(x: number, y: number, z: number): { roll: number; pitch: number } {
  const sign = IOS ? -1 : 1;
  const angle = (screen.orientation.angle * Math.PI) / 180;
  const across = sign * (x * Math.cos(angle) - y * Math.sin(angle));
  const up = sign * (x * Math.sin(angle) + y * Math.cos(angle));
  const out = sign * z;
  const degrees = 180 / Math.PI;
  return {
    roll: -Math.atan2(across, Math.hypot(up, out)) * degrees,
    pitch: Math.atan2(out, up) * degrees,
  };
}

function onMotion(event: DeviceMotionEvent): void {
  const g = event.accelerationIncludingGravity;
  const [gx, gy, gz] = [g?.x, g?.y, g?.z];
  if (typeof gx === "number" && typeof gy === "number" && typeof gz === "number") {
    const { roll, pitch } = anglesOf(gx, gy, gz);
    base ??= { x: roll, y: pitch };
    base.x += (roll - base.x) * FOLLOW;
    base.y += (pitch - base.y) * FOLLOW;
    tiltX += (shaped(roll - base.x) - tiltX) * SMOOTH;
    tiltY += (shaped(pitch - base.y) - tiltY) * SMOOTH;
  }
  const a = event.acceleration;
  const [ax, ay, az] = [a?.x, a?.y, a?.z];
  if (typeof ax !== "number" || typeof ay !== "number" || typeof az !== "number") return;
  const now = event.timeStamp;
  if (now < quietUntil || Math.hypot(ax, ay, az) < JOLT) return;
  if (now - lastJolt > 120 && now - lastJolt < SHAKE_WINDOW) {
    quietUntil = now + SHAKE_REST;
    lastJolt = 0;
    for (const listener of shakeListeners) listener();
  } else if (now - lastJolt >= 120) {
    lastJolt = now;
  }
}

function attach(): void {
  base = null;
  tiltX = 0;
  tiltY = 0;
  window.addEventListener("devicemotion", onMotion);
}

function detach(): void {
  window.removeEventListener("devicemotion", onMotion);
  tiltX = 0;
  tiltY = 0;
}

/** Whether this device can tell its motion at all. */
export const motionAvailable = (): boolean =>
  "DeviceMotionEvent" in window && matchMedia("(pointer: coarse)").matches;

function readPref(): boolean {
  try {
    const held = localStorage.getItem(KEY);
    return held === null ? motionAvailable() : held === "on";
  } catch {
    return motionAvailable();
  }
}

function subscribePref(listener: () => void): () => void {
  prefListeners.add(listener);
  return () => {
    prefListeners.delete(listener);
  };
}

/** This device's choice: whether the stage follows the phone's motion. */
export function useMotionPref(): boolean {
  return useSyncExternalStore(subscribePref, readPref);
}

interface PermissionEvent {
  requestPermission?: () => Promise<"granted" | "denied">;
}

/** Sets the choice; turning it on from a tap asks iOS for motion access. */
/**
 * Makes the phone's pose right now the neutral one, at once (the baseline otherwise follows
 * the grip over a few seconds): the next reading sets it.
 */
export function calibrateMotion(): void {
  base = null;
  tiltX = 0;
  tiltY = 0;
}

export function setMotionPref(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // private mode: the choice lasts until the page closes
  }
  if (on) {
    calibrateMotion();
    for (const name of ["DeviceOrientationEvent", "DeviceMotionEvent"]) {
      const ask = (window as unknown as Record<string, PermissionEvent | undefined>)[name]
        ?.requestPermission;
      if (ask) void ask().catch(() => undefined);
    }
  }
  for (const listener of prefListeners) listener();
}

/** Runs the sensors while `active` (and some other view does not already). */
export function useMotion(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    holders += 1;
    if (holders === 1) attach();
    return () => {
      holders -= 1;
      if (holders === 0) detach();
    };
  }, [active]);
}

/** Calls `listener` on each shake while it is subscribed. */
export function onShake(listener: () => void): () => void {
  shakeListeners.add(listener);
  return () => {
    shakeListeners.delete(listener);
  };
}
