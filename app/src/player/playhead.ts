/**
 * Remote playhead interpolation for companion devices: when another device (e.g. a laptop) is the
 * active player, this module tracks its last SSE playhead anchor and server clock offset so views
 * can render synced lyrics and seek progress at 60 fps without streaming audio locally.
 */
import type { PlayheadEvent } from "../lyrics/events";

let remote: PlayheadEvent | null = null;
let clockOffsetMs = 0;
let hasRttSync = false;
let hasClockSync = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Subscribes to changes in the cached remote playhead anchor (duration, state, song). */
export function subscribeRemotePlayhead(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Updates the estimated `serverTime - Date.now()` offset in milliseconds from a live server timestamp. */
export function updateClockOffset(serverAt: number, rttMs?: number): void {
  if (!Number.isFinite(serverAt)) return;
  if (typeof rttMs === "number") {
    clockOffsetMs = serverAt - (Date.now() - rttMs / 2);
    hasRttSync = true;
    hasClockSync = true;
    return;
  }
  const estimate = serverAt - Date.now();
  if (!hasRttSync || Math.abs(estimate - clockOffsetMs) > 250) {
    clockOffsetMs = estimate;
    hasClockSync = true;
  }
}

/** Records a newly arrived remote playhead anchor from the SSE stream or initial fetch. */
export function setRemotePlayhead(event: PlayheadEvent): void {
  // Playhead anchors carry the timestamp of when the anchor was recorded (which may be seconds
  // old on connect or pause), so only seed the clock offset if no live clock sync has arrived yet.
  if (!hasClockSync) updateClockOffset(event.serverAt);
  remote = event;
  notify();
}

export function getRemotePlayhead(): PlayheadEvent | null {
  return remote;
}

/**
 * Current interpolated playhead in seconds from the last remote anchor. Returns 0 if no anchor
 * matches `expectedSongId` (when provided).
 */
export function interpolatedPlayhead(expectedSongId?: string | null): number {
  if (!remote) return 0;
  if (expectedSongId !== undefined && remote.songId !== expectedSongId) return 0;
  if (!remote.playing) return Math.max(0, remote.position);
  const serverNow = Date.now() + clockOffsetMs;
  const elapsed = Math.max(0, (serverNow - remote.serverAt) / 1000) * (remote.speed || 1);
  const time = Math.max(0, remote.position + elapsed);
  return remote.duration > 0 ? Math.min(remote.duration, time) : time;
}
