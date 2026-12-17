/**
 * The lrc-sync service's event stream (`/lrc-api/events`, server-sent events): job updates plus
 * live playhead / clock / remote-seek events for parallel lyric rendering across devices. The
 * page keeps one EventSource connection for all listeners, opened with the first subscriber and
 * closed with the last; the browser reconnects automatically.
 */
import { DEVICE } from "../player/device";
import type { Job } from "./service";

export interface JobEvent {
  readonly kind: "align" | "stems" | "raag";
  /** The song's Navidrome id. */
  readonly id: string;
  readonly title: string;
  readonly state: Job["state"];
  readonly log: readonly string[];
  readonly started?: number;
  readonly ended?: number;
}

export interface PlayheadEvent {
  readonly device: string;
  readonly songId: string | null;
  readonly position: number;
  readonly playing: boolean;
  readonly speed: number;
  readonly duration: number;
  readonly serverAt: number;
}

export interface SeekEvent {
  readonly targetDevice: string;
  readonly songId: string | null;
  readonly position: number;
}

export interface ClockEvent {
  readonly serverAt: number;
}

export interface MotionEvent {
  readonly d: string;
  readonly b: number;
  readonly m: number;
  readonly h: number;
  readonly p: number;
  readonly k: boolean;
  readonly t: number;
  readonly w?: number;
  readonly a?: number;
  readonly v: readonly number[];
  readonly i?: readonly number[];
  readonly o?: readonly number[];
  readonly ib?: number;
}

export interface PlayheadHandlers {
  readonly onPlayhead?: (event: PlayheadEvent) => void;
  readonly onSeek?: (event: SeekEvent) => void;
  readonly onClock?: (event: ClockEvent) => void;
  readonly onMotion?: (event: MotionEvent) => void;
}

const jobListeners = new Set<(event: JobEvent) => void>();
const playheadListeners = new Set<PlayheadHandlers>();
let stream: EventSource | null = null;
/**
 * How many other devices have the event stream open, from the service's `presence` events; null
 * while the stream is closed or reconnecting, or when the service sends no presence.
 */
let otherDevices: number | null = null;
let connected: readonly string[] | null = null;

/** The device ids with an open event stream, this page's among them; null while that is unknown. */
export const connectedDevices = (): readonly string[] | null => connected;

function listenJson(source: EventSource, name: string, dispatch: (event: unknown) => void): void {
  source.addEventListener(name, (message) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse((message as MessageEvent<string>).data);
    } catch {
      return;
    }
    dispatch(parsed);
  });
}

function ensureStream(): void {
  if (stream || typeof EventSource === "undefined") return;
  stream = new EventSource(`/lrc-api/events?device=${encodeURIComponent(DEVICE)}`);
  listenJson(stream, "job", (event) => {
    for (const each of jobListeners) each(event as JobEvent);
  });
  listenJson(stream, "playhead", (event) => {
    for (const each of playheadListeners) each.onPlayhead?.(event as PlayheadEvent);
  });
  listenJson(stream, "seek", (event) => {
    for (const each of playheadListeners) each.onSeek?.(event as SeekEvent);
  });
  listenJson(stream, "clock", (event) => {
    for (const each of playheadListeners) each.onClock?.(event as ClockEvent);
  });
  listenJson(stream, "presence", (event) => {
    const devices = (event as { devices?: unknown }).devices;
    if (!Array.isArray(devices)) return;
    otherDevices = devices.filter((each) => each !== DEVICE).length;
    connected = devices.filter((each): each is string => typeof each === "string");
  });
  stream.addEventListener("error", () => {
    otherDevices = null;
    connected = null;
  });
  listenJson(stream, "motion", (event) => {
    for (const each of playheadListeners) each.onMotion?.(event as MotionEvent);
  });
}

function maybeCloseStream(): void {
  if (jobListeners.size === 0 && playheadListeners.size === 0) {
    stream?.close();
    stream = null;
    otherDevices = null;
    connected = null;
  }
}

/** Calls `listener` for every job event until the returned function is called. */
export function watchJobs(listener: (event: JobEvent) => void): () => void {
  jobListeners.add(listener);
  ensureStream();
  return () => {
    jobListeners.delete(listener);
    maybeCloseStream();
  };
}

/** Subscribes to live playhead, clock, and remote seek events from `/lrc-api/events`. */
export function watchPlayhead(handlers: PlayheadHandlers): () => void {
  playheadListeners.add(handlers);
  ensureStream();
  return () => {
    playheadListeners.delete(handlers);
    maybeCloseStream();
  };
}

/** Publishes the active device's playhead anchor to `/lrc-api/playhead`. */
export async function postPlayhead(
  payload: Omit<PlayheadEvent, "serverAt">,
): Promise<{ event: PlayheadEvent; rttMs: number } | null> {
  if (typeof fetch === "undefined") return null;
  const sent = Date.now();
  try {
    const response = await fetch("/lrc-api/playhead", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) return null;
    const event = (await response.json()) as PlayheadEvent;
    return { event, rttMs: Math.max(0, Date.now() - sent) };
  } catch {
    return null;
  }
}

/** Requests the active playing device to seek to `position` seconds. */
export async function postRemoteSeek(payload: SeekEvent): Promise<void> {
  if (typeof fetch === "undefined") return;
  try {
    await fetch("/lrc-api/playhead/seek", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    /* best effort */
  }
}

let motionInFlight = false;
let motionIdleUntil = 0;
/** How long the playing device holds its motion frames after a frame found nobody listening. */
const MOTION_IDLE_MS = 3000;
/** The motion socket closes after this long without a frame (paused, or the listeners left). */
const MOTION_SOCKET_IDLE_MS = 5000;
/** After the socket failed, frames go by POST for this long before it is tried again. */
const MOTION_SOCKET_RETRY_MS = 30000;

let motionSocket: WebSocket | null = null;
let motionSocketRetryAt = 0;
let motionSocketIdle: ReturnType<typeof setTimeout> | undefined;

/** Whether frames go by POST for now: no WebSocket here, or the socket failed a moment ago. */
const motionByPost = (): boolean =>
  typeof WebSocket === "undefined" || Date.now() < motionSocketRetryAt;

function closeMotionSocket(): void {
  clearTimeout(motionSocketIdle);
  const socket = motionSocket;
  motionSocket = null;
  if (socket) {
    socket.onclose = null;
    socket.onerror = null;
    socket.close();
  }
}

/** The open motion socket; opens one (and answers null) when there is none yet. */
function openMotionSocket(): WebSocket | null {
  if (motionSocket) return motionSocket.readyState === WebSocket.OPEN ? motionSocket : null;
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${scheme}//${location.host}/lrc-api/motion/ws`);
  motionSocket = socket;
  const failed = () => {
    if (motionSocket !== socket) return;
    motionSocketRetryAt = Date.now() + MOTION_SOCKET_RETRY_MS;
    closeMotionSocket();
  };
  socket.onerror = failed;
  socket.onclose = failed;
  return null;
}

/**
 * Whether a motion frame would be sent now: another device listens, and (by POST) none is in
 * flight. The service's `presence` events say who listens; without them the answer to the last
 * POSTed frame does.
 */
export const motionWanted = (): boolean => {
  if (otherDevices !== null) return otherDevices > 0 && !(motionByPost() && motionInFlight);
  return motionByPost() ? !motionInFlight && Date.now() >= motionIdleUntil : true;
};

/**
 * Relays compact audio-reactive features/spectrum from the active device to the others. A device
 * playing alone sends none: `presence` tells it when another device opens the stream. Frames go
 * as messages on one WebSocket (`/lrc-api/motion/ws`), opened with the first frame and closed
 * after `MOTION_SOCKET_IDLE_MS` without one; frames are dropped while it connects or is behind.
 * Where the socket fails they go by POST, one at a time, and the service's answer (how many other
 * devices listen) pauses them for `MOTION_IDLE_MS` when it is none.
 */
export function postMotion(payload: MotionEvent): void {
  if (!motionWanted()) return;
  if (!motionByPost()) {
    const socket = openMotionSocket();
    clearTimeout(motionSocketIdle);
    motionSocketIdle = setTimeout(closeMotionSocket, MOTION_SOCKET_IDLE_MS);
    if (socket && socket.bufferedAmount < 8192) socket.send(JSON.stringify(payload));
    return;
  }
  if (typeof fetch === "undefined") return;
  motionInFlight = true;
  void fetch("/lrc-api/motion", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
    .then(async (response) => {
      const answer = response.ok ? ((await response.json()) as { listeners?: number }) : null;
      if (!answer?.listeners) motionIdleUntil = Date.now() + MOTION_IDLE_MS;
    })
    .catch(() => {
      motionIdleUntil = Date.now() + MOTION_IDLE_MS;
    })
    .finally(() => {
      motionInFlight = false;
    });
}

/** Fetches the latest playhead state and server timestamp once. */
export async function fetchPlayhead(): Promise<{
  playhead: PlayheadEvent | null;
  serverAt: number;
  rttMs: number;
} | null> {
  if (typeof fetch === "undefined") return null;
  const sent = Date.now();
  try {
    const response = await fetch("/lrc-api/playhead");
    if (!response.ok) return null;
    const body = (await response.json()) as { playhead: PlayheadEvent | null; serverAt: number };
    return { ...body, rttMs: Math.max(0, Date.now() - sent) };
  } catch {
    return null;
  }
}
