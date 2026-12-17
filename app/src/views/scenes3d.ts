/**
 * The visualizer's 3D scenes beside `space3d`, drawn on its 2D canvas through one small camera:
 * `fireworks` (beats launch rockets that burst into shells), `tunnel` (rings of the spectrum and
 * stars flying past, faster the louder it is), `terrain` (the spectrum's last seconds as a
 * landscape rolling away), `globe` (a turning sphere whose spikes are the spectrum),
 * `vortex` (a swirling tornado of particles spiralling upward along a funnel), `helix` (a DNA-like
 * double helix of stereo spectrum data with depth-sorted rungs), `constellation` (a 3D starfield of
 * asterisms pulsing with frequency bands and nebula clouds) and `instruments` (a 3D soundstage of 7 musical
 * instruments driven across the frequency spectrum). World units as in `space3d`:
 * x right, y down, z away from the camera. With reduced motion each scene stands still.
 */
import {
  features,
  levels,
  type PaletteId,
  ramp,
  sounding,
  stereoInfo,
  stereoLevels,
} from "../player/features";
import { type Instrument, INSTRUMENTS, instruments } from "../player/instruments";
import { getTilt } from "../player/motion";

type G = CanvasRenderingContext2D;

/** What a scene needs of the visualizer's scene: the palette, rule colour, and optional text styles. */
export interface Look {
  readonly palette: PaletteId;
  readonly rule: string;
  readonly hud?: boolean;
  readonly text?: string;
  readonly muted?: string;
}

interface Rocket {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  fuse: number;
  u: number;
  power: number;
}

interface Ember {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  fade: number;
  u: number;
  size: number;
}

interface Star {
  x: number;
  y: number;
  z: number;
  u: number;
}

interface Ring {
  z: number;
  u: number;
  v: Float32Array;
}

interface VortexParticle {
  angle: number;
  height: number;
  speed: number;
  band: number;
  u: number;
  burst?: boolean;
}

interface ConstellationStar {
  x: number;
  y: number;
  z: number;
  band: number;
  u: number;
  base: number;
  /** The instrument whose asterism it belongs to; none for a lone background star. */
  part?: Instrument;
}

interface ConstellationLink {
  a: number;
  b: number;
  u: number;
}

interface Ripple {
  cx: number;
  cy: number;
  cz: number;
  age: number;
  u: number;
}

interface StageDust {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
}

/** What the scenes keep between frames, one per canvas. */
export interface Scenes {
  last: number;
  rockets: Rocket[];
  embers: Ember[];
  nextLaunch: number;
  stars: Star[];
  rings: Ring[];
  ringClock: number;
  rows: Float32Array[];
  rowClock: number;
  vortex: VortexParticle[];
  cStars: ConstellationStar[];
  cLinks: ConstellationLink[];
  ripples: Ripple[];
  instDust: StageDust[];
}

export const newScenes = (): Scenes => ({
  last: 0,
  rockets: [],
  embers: [],
  nextLaunch: 0,
  stars: [],
  rings: [],
  ringClock: 0,
  rows: [],
  rowClock: 0,
  vortex: [],
  cStars: [],
  cLinks: [],
  ripples: [],
  instDust: [],
});

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
/** One live query, made on first use: these run many times per frame. */
let reducedQuery: MediaQueryList | null = null;
const reduced = (): boolean =>
  (reducedQuery ??= matchMedia("(prefers-reduced-motion: reduce)")).matches;
const spread = (width: number) => (Math.random() - 0.5) * width;

/** Seconds since the scene's last frame, at most 50 ms; 0 with reduced motion. */
function step(state: Scenes, t: number): number {
  const dt = reduced() ? 0 : clamp(t - state.last, 0, 0.05);
  state.last = t;
  return dt;
}

interface Point {
  x: number;
  y: number;
  depth: number;
  scale: number;
}

/** Pixels per world unit of `camera` (before perspective). */
function cameraUnit(W: number, H: number, span: number): number {
  // a tall (portrait phone) canvas frames a narrower slice of the scene, so it fills the height
  // instead of drawing small in the middle; the sides may crop a little
  return Math.min(W / (H > W * 1.2 ? 300 : 420), H / span);
}

/** A camera looking at the origin, turned by `yaw` and tilted by `pitch`; `span` world units fill the height. */
function camera(W: number, H: number, yaw: number, pitch: number, span = 260) {
  const portrait = H > W * 1.2;
  const unit = cameraUnit(W, H, span);
  // portrait: the centre sits a little high, clear of the lyrics laid over the lower part
  const cy = portrait ? H * 0.42 : H / 2;
  const fov = 340 * unit;
  const distance = 380 * unit;
  // the phone's tilt turns the view a little, as if looking into the scene through the screen
  const tilt = getTilt();
  const turned = yaw + tilt.x * 0.6;
  const tipped = pitch + tilt.y * 0.35;
  const cosY = Math.cos(turned);
  const sinY = Math.sin(turned);
  const cosP = Math.cos(tipped);
  const sinP = Math.sin(tipped);
  return (x: number, y: number, z: number): Point | null => {
    const x1 = (x * cosY - z * sinY) * unit;
    const z1 = (x * sinY + z * cosY) * unit;
    const y2 = y * unit * cosP - z1 * sinP;
    const depth = y * unit * sinP + z1 * cosP + distance;
    if (depth < 20) return null;
    const scale = fov / depth;
    return { x: W / 2 + x1 * scale, y: cy + y2 * scale, depth, scale };
  };
}

/** Where each detected instrument sits on the palette ramp, low to high. */
const INSTRUMENT_U: Readonly<Record<Instrument, number>> = {
  kick: 0.05,
  bass: 0.18,
  keys: 0.35,
  vocal: 0.52,
  brass: 0.7,
  snare: 0.85,
  cymbal: 0.98,
};

/** An instrument's level for the frame at `t` (`player/instruments`); 0 while nothing sounds. */
const heard = (t: number, name: Instrument): number =>
  sounding() ? (instruments(t).level[INSTRUMENTS.indexOf(name)] ?? 0) : 0;

/** Whether an instrument came in on the frame at `t`. */
const cameIn = (t: number, name: Instrument): boolean =>
  sounding() && instruments(t).onset[INSTRUMENTS.indexOf(name)] === 1;

/** The palette position of the instrument that fits best at `t`, or `fallback` when none does. */
const bestU = (t: number, fallback: number): number => {
  const best = sounding() ? instruments(t).best : null;
  return best ? INSTRUMENT_U[best] : fallback;
};

const GRAVITY = 420;
const FLOOR = 95;

function launch(state: Scenes, power: number, pan: number, u = Math.random()): void {
  const up = 300 + 110 * power + Math.random() * 40;
  state.rockets.push({
    x: pan * 110 + spread(90),
    y: FLOOR,
    z: spread(110),
    vx: spread(30),
    vy: -up,
    vz: spread(30),
    fuse: (up / GRAVITY) * (0.82 + Math.random() * 0.12),
    u,
    power,
  });
}

/** A rocket's shell: a sphere, a ring in a random plane, or two spheres one inside the other. */
function burst(state: Scenes, rocket: Rocket): void {
  if (state.embers.length > 1200) return;
  const kind = Math.random();
  const count = Math.round(70 + 80 * rocket.power);
  const speed = 150 + 120 * rocket.power;
  const tilt = Math.random() * Math.PI;
  const lean = Math.random() * Math.PI;
  for (let i = 0; i < count; i++) {
    let dx: number;
    let dy: number;
    let dz: number;
    if (kind < 0.25) {
      const a = (i / count) * Math.PI * 2;
      const rx = Math.cos(a);
      const ry = Math.sin(a) * Math.cos(tilt);
      const rz = Math.sin(a) * Math.sin(tilt);
      dx = rx * Math.cos(lean) - rz * Math.sin(lean);
      dy = ry;
      dz = rx * Math.sin(lean) + rz * Math.cos(lean);
    } else {
      const lift = Math.acos(1 - 2 * Math.random());
      const turn = Math.random() * Math.PI * 2;
      dx = Math.sin(lift) * Math.cos(turn);
      dy = Math.cos(lift);
      dz = Math.sin(lift) * Math.sin(turn);
    }
    const inner = kind > 0.75 && i % 2 === 0;
    const pace = speed * (inner ? 0.5 : 1) * (0.88 + Math.random() * 0.24);
    state.embers.push({
      x: rocket.x,
      y: rocket.y,
      z: rocket.z,
      vx: dx * pace + rocket.vx * 0.3,
      vy: dy * pace,
      vz: dz * pace + rocket.vz * 0.3,
      life: 1,
      fade: 1 / (1.4 + Math.random() * 0.9),
      u: clamp(rocket.u + (inner ? 0.35 : 0) + spread(0.16), 0, 1),
      size: 1.6 + Math.random() * 1.6,
    });
  }
}

function fly(state: Scenes, dt: number): void {
  for (let i = state.rockets.length - 1; i >= 0; i--) {
    const rocket = state.rockets[i];
    if (!rocket) continue;
    rocket.vy += GRAVITY * dt;
    rocket.x += rocket.vx * dt;
    rocket.y += rocket.vy * dt;
    rocket.z += rocket.vz * dt;
    rocket.fuse -= dt;
    if (rocket.fuse <= 0) {
      burst(state, rocket);
      state.rockets.splice(i, 1);
    }
  }
  const drag = Math.max(0, 1 - 1.5 * dt);
  for (let i = state.embers.length - 1; i >= 0; i--) {
    const ember = state.embers[i];
    if (!ember) continue;
    ember.life -= ember.fade * dt;
    if (ember.life <= 0) {
      state.embers.splice(i, 1);
      continue;
    }
    ember.vx *= drag;
    ember.vy = ember.vy * drag + 62 * dt;
    ember.vz *= drag;
    ember.x += ember.vx * dt;
    ember.y += ember.vy * dt;
    ember.z += ember.vz * dt;
  }
}

/**
 * Rockets when an instrument comes in (kick, snare, the voice, the horns), each in its own colour;
 * one now and then without any. They burst where the sound leans, left or right.
 */
export function drawFireworks(g: G, W: number, H: number, t: number, look: Look, state: Scenes) {
  const dt = step(state, t);
  const live = sounding();
  const drums = Math.max(heard(t, "kick"), heard(t, "snare"));
  const power = live ? clamp(0.35 + 0.65 * drums, 0.25, 1) : 0.45;
  if (dt > 0) {
    const pan = live ? stereoInfo().pan : spread(1.2);
    let fired = false;
    for (const name of ["kick", "snare", "vocal", "brass"] as const) {
      if (!cameIn(t, name) || state.rockets.length > 14) continue;
      launch(state, name === "kick" ? power : power * 0.8, pan + spread(0.8), INSTRUMENT_U[name]);
      fired = true;
    }
    if (fired || t >= state.nextLaunch) {
      if (!fired) launch(state, power, pan, bestU(t, Math.random()));
      state.nextLaunch = t + (live ? 1.1 - 0.6 * power : 1.5) + Math.random() * 0.5;
    }
    fly(state, dt);
  } else if (state.embers.length === 0) {
    // reduced motion: one shell, opened and still
    burst(state, { x: 0, y: -45, z: 0, vx: 0, vy: 0, vz: 0, fuse: 0, u: 0.3, power: 0.7 });
    for (let i = 0; i < 12; i++) fly(state, 0.05);
    for (const ember of state.embers) ember.life = 0.9;
  }

  const project = camera(W, H, 0.3 * Math.sin(t * 0.13), 0.06, 300);
  g.strokeStyle = look.rule;
  g.lineWidth = 1;
  for (const radius of [70, 130]) {
    g.beginPath();
    for (let a = 0; a <= 40; a++) {
      const at = project(
        Math.cos((a / 40) * Math.PI * 2) * radius,
        FLOOR,
        Math.sin((a / 40) * Math.PI * 2) * radius,
      );
      if (!at) continue;
      if (a === 0) g.moveTo(at.x, at.y);
      else g.lineTo(at.x, at.y);
    }
    g.globalAlpha = 0.2;
    g.stroke();
  }

  g.globalCompositeOperation = "lighter";
  g.lineCap = "round";
  for (const rocket of state.rockets) {
    const at = project(rocket.x, rocket.y, rocket.z);
    const tail = project(
      rocket.x - rocket.vx * 0.05,
      rocket.y - rocket.vy * 0.05,
      rocket.z - rocket.vz * 0.05,
    );
    if (!at || !tail) continue;
    g.strokeStyle = ramp(look.palette, rocket.u);
    g.globalAlpha = 0.8;
    g.lineWidth = 1.6 * at.scale;
    g.beginPath();
    g.moveTo(tail.x, tail.y);
    g.lineTo(at.x, at.y);
    g.stroke();
  }
  for (const ember of state.embers) {
    const at = project(ember.x, ember.y, ember.z);
    // the streak behind it: where it was a twentieth of a second ago
    const from = project(
      ember.x - ember.vx * 0.05,
      ember.y - ember.vy * 0.05,
      ember.z - ember.vz * 0.05,
    );
    if (!at || !from) continue;
    const colour = ramp(look.palette, ember.u);
    g.globalAlpha = clamp(ember.life * 1.2, 0, 1);
    g.strokeStyle = colour;
    g.lineWidth = ember.size * at.scale;
    g.beginPath();
    g.moveTo(from.x, from.y);
    g.lineTo(at.x, at.y);
    g.stroke();
    g.fillStyle = colour;
    g.globalAlpha = clamp(ember.life, 0, 1) * 0.35;
    g.beginPath();
    g.arc(at.x, at.y, ember.size * at.scale * 2.2, 0, Math.PI * 2);
    g.fill();
    if (ember.life > 0.75) {
      // the flash of the fresh shell
      g.fillStyle = "#ffffff";
      g.globalAlpha = (ember.life - 0.75) * 3;
      g.beginPath();
      g.arc(at.x, at.y, ember.size * at.scale * 0.9, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.globalAlpha = 1;
  g.lineCap = "butt";
  g.globalCompositeOperation = "source-over";
}

const FAR = 700;
const RING_BANDS = 24;

/**
 * Flying into the sound: each ring is the spectrum at the moment it left, tinted by the instrument
 * that fits best then; stars streak past, faster the harder the drums and bass play.
 */
export function drawTunnel(g: G, W: number, H: number, t: number, look: Look, state: Scenes) {
  const dt = step(state, t);
  const live = sounding();
  const speed = live
    ? 140 +
      420 * (0.5 * heard(t, "bass") + 0.3 * heard(t, "snare") + 0.2 * heard(t, "cymbal")) +
      380 * heard(t, "kick")
    : 110;
  const focal = Math.min(W, H) * 0.9;
  const cx = W / 2 + (live ? stereoInfo().pan * W * 0.05 : 0);
  const cy = H / 2;
  const spectrum = levels(RING_BANDS, t).v;

  while (state.stars.length < 150) {
    state.stars.push({ x: spread(520), y: spread(520), z: Math.random() * FAR, u: Math.random() });
  }
  state.ringClock += dt;
  if (state.rings.length === 0 || state.ringClock >= 0.2) {
    state.ringClock = 0;
    state.rings.push({ z: FAR, u: bestU(t, features.tone), v: Float32Array.from(spectrum) });
    // reduced motion: a still tunnel, its rings spread along the way
    if (dt === 0) {
      state.rings = Array.from({ length: 12 }, (_, i) => ({
        z: 40 + i * 55,
        u: i / 11,
        v: Float32Array.from(spectrum),
      }));
    }
  }

  g.globalCompositeOperation = "lighter";
  g.lineCap = "round";
  for (const star of state.stars) {
    const before = star.z;
    star.z -= speed * dt;
    if (star.z < 8) {
      star.x = spread(520);
      star.y = spread(520);
      star.z = FAR;
      continue;
    }
    const near = focal / star.z;
    const far = focal / (before + speed * 0.025);
    g.strokeStyle = ramp(look.palette, star.u);
    g.globalAlpha = clamp(1 - star.z / FAR, 0, 1) * 0.9;
    g.lineWidth = clamp(near * 0.6, 0.6, 2.4);
    g.beginPath();
    g.moveTo(cx + star.x * far, cy + star.y * far);
    g.lineTo(cx + star.x * near, cy + star.y * near);
    g.stroke();
  }
  for (let i = state.rings.length - 1; i >= 0; i--) {
    const ring = state.rings[i];
    if (!ring) continue;
    ring.z -= speed * dt;
    if (ring.z < 10) {
      state.rings.splice(i, 1);
      continue;
    }
    const near = focal / ring.z;
    const twist = t * 0.2 + ring.z * 0.0025;
    g.beginPath();
    for (let a = 0; a <= RING_BANDS * 2; a++) {
      const at = a % (RING_BANDS * 2);
      const band = at < RING_BANDS ? at : RING_BANDS * 2 - 1 - at;
      const radius = 95 * (1 + 0.9 * (ring.v[band] ?? 0)) * near;
      const angle = (at / (RING_BANDS * 2)) * Math.PI * 2 + twist;
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius;
      if (a === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.strokeStyle = ramp(look.palette, ring.u);
    g.globalAlpha = Math.pow(clamp(1 - ring.z / FAR, 0, 1), 1.4) * 0.9;
    g.lineWidth = clamp(1 + 50 / ring.z, 1, 4);
    g.stroke();
  }
  g.globalAlpha = 1;
  g.lineCap = "butt";
  g.globalCompositeOperation = "source-over";
}

const COLS = 40;
const ROWS = 34;
const ROW_EVERY = 1 / 24;

/** The spectrum as a landscape: the newest row in front, bass in the middle, each older row further away. */
export function drawTerrain(g: G, W: number, H: number, t: number, look: Look, state: Scenes) {
  const dt = step(state, t);
  const spectrum = levels(COLS / 2, t).v;
  state.rowClock += dt;
  if (state.rows.length < ROWS || state.rowClock >= ROW_EVERY) {
    // Keep only the fraction of a row: below 24 fps a frame spans more than one row, and a
    // growing backlog would pin `slide` at 1 and turn the scroll into jumps.
    state.rowClock = state.rows.length < ROWS ? 0 : state.rowClock % ROW_EVERY;
    do {
      const row = new Float32Array(COLS);
      for (let c = 0; c < COLS; c++) {
        row[c] = spectrum[Math.floor(Math.abs(c - (COLS - 1) / 2))] ?? 0;
      }
      state.rows.unshift(row);
    } while (state.rows.length < ROWS);
    state.rows.length = ROWS;
  }
  const slide = dt === 0 ? 0 : clamp(state.rowClock / ROW_EVERY, 0, 1);
  const project = camera(W, H, 0.22 * Math.sin(t * 0.15), 0.5, 250);
  const place = (c: number, r: number) =>
    project(
      (c - (COLS - 1) / 2) * 9,
      62 - (state.rows[r]?.[c] ?? 0) * 105,
      -150 + (r + slide) * 13,
    );

  g.lineWidth = 1;
  g.strokeStyle = look.rule;
  for (let c = 0; c < COLS; c += 2) {
    g.beginPath();
    for (let r = 0; r < ROWS; r++) {
      const at = place(c, r);
      if (!at) continue;
      if (r === 0) g.moveTo(at.x, at.y);
      else g.lineTo(at.x, at.y);
    }
    g.globalAlpha = 0.35;
    g.stroke();
  }
  g.globalCompositeOperation = "lighter";
  for (let r = ROWS - 1; r >= 0; r--) {
    const fade = Math.pow(1 - r / ROWS, 1.3);
    let before = place(0, r);
    for (let c = 1; c < COLS; c++) {
      const at = place(c, r);
      if (at && before) {
        const height = Math.max(state.rows[r]?.[c] ?? 0, state.rows[r]?.[c - 1] ?? 0);
        g.strokeStyle = ramp(look.palette, clamp(height * 1.15, 0, 1));
        g.globalAlpha = fade * (0.3 + 0.7 * height);
        g.lineWidth = r === 0 ? 2 : 1.2;
        g.beginPath();
        g.moveTo(before.x, before.y);
        g.lineTo(at.x, at.y);
        g.stroke();
      }
      before = at;
    }
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = "source-over";
}

const GLOBE_BANDS = 32;
/** Points spread evenly over a unit sphere (a Fibonacci lattice). */
const GLOBE = Array.from({ length: 380 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 380;
  const ring = Math.sqrt(1 - y * y);
  const turn = i * Math.PI * (3 - Math.sqrt(5));
  return { x: Math.cos(turn) * ring, y, z: Math.sin(turn) * ring };
});

/** A turning sphere: every point's spike is the level of its latitude's band, bass at the bottom. */
export function drawGlobe(g: G, W: number, H: number, t: number, look: Look, state: Scenes) {
  step(state, t);
  const still = reduced();
  const spectrum = levels(GLOBE_BANDS, t).v;
  const project = camera(
    W,
    H,
    still ? 0.6 : t * 0.35,
    0.3 + (still ? 0 : 0.1 * Math.sin(t * 0.4)),
    200,
  );
  const centre = project(0, 0, 0);
  if (!centre) return;
  const base = Math.round(Math.min(W * 0.2, Math.max(76, H * 0.3))) + 10 * heard(t, "kick");
  const spikeMax = Math.round(base * 0.65);

  g.globalCompositeOperation = "lighter";
  const low = sounding() ? heard(t, "bass") : features.bass;
  const glow = (base * 0.4 + 40 * low) * centre.scale;
  const core = g.createRadialGradient(centre.x, centre.y, 0, centre.x, centre.y, glow);
  core.addColorStop(0, ramp(look.palette, 0.1));
  core.addColorStop(1, "rgba(0, 0, 0, 0)");
  g.fillStyle = core;
  g.globalAlpha = 0.35 + 0.4 * low;
  g.beginPath();
  g.arc(centre.x, centre.y, glow, 0, Math.PI * 2);
  g.fill();

  g.lineCap = "round";
  for (const point of GLOBE) {
    const band = Math.round(((1 - point.y) / 2) * (GLOBE_BANDS - 1));
    const level = spectrum[band] ?? 0;
    const reach = base + spikeMax * level;
    const foot = project(point.x * base, point.y * base, point.z * base);
    const tip = project(point.x * reach, point.y * reach, point.z * reach);
    if (!foot || !tip) continue;
    const front = tip.depth <= centre.depth ? 1 : 0.4;
    const colour = ramp(look.palette, 1 - band / (GLOBE_BANDS - 1));
    if (level > 0.08) {
      g.strokeStyle = colour;
      g.globalAlpha = front * clamp(0.25 + level, 0, 0.9);
      g.lineWidth = 1.1 * tip.scale;
      g.beginPath();
      g.moveTo(foot.x, foot.y);
      g.lineTo(tip.x, tip.y);
      g.stroke();
    }
    g.fillStyle = colour;
    g.globalAlpha = front * (0.5 + 0.5 * level);
    g.beginPath();
    g.arc(tip.x, tip.y, (1 + 1.8 * level) * tip.scale, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;
  g.lineCap = "butt";
  g.globalCompositeOperation = "source-over";
}

// ── Vortex ──────────────────────────────────────────────────────────────────

const VORTEX_BASE = 320;
const VORTEX_BANDS = 32;
const VORTEX_H = 190;
const VORTEX_BASE_Y = 85;

/**
 * A 3D swirling tornado whose funnel layers respond to the frequency spectrum;
 * bass drives the inner spin and core glow, mid/treble pulse the funnel, and beats burst sparks.
 */
export function drawVortex(g: G, W: number, H: number, t: number, look: Look, state: Scenes) {
  const dt = step(state, t);
  const still = reduced();
  const live = sounding();
  const pool = state.vortex;
  const spectrum = levels(VORTEX_BANDS, t).v;

  // the kick and the bass spin the core; the melodic instruments lift the funnel
  const bass = live ? Math.max(heard(t, "kick"), heard(t, "bass")) : 0.15;
  const melody = Math.max(heard(t, "keys"), heard(t, "vocal"), heard(t, "brass"));
  const energy = live ? clamp(bass * 0.5 + melody * 0.5, 0.1, 1) : 0.25;
  const kick = heard(t, "kick");

  if (pool.length === 0) {
    for (let i = 0; i < VORTEX_BASE; i++) {
      const frac = i / (VORTEX_BASE - 1);
      pool.push({
        angle: Math.random() * Math.PI * 2,
        height: frac * VORTEX_H,
        speed: 0.7 + Math.random() * 0.6,
        band: Math.floor(frac * (VORTEX_BANDS - 1)),
        u: frac,
      });
    }
  }

  // the snare and the cymbals throw a burst of luminous sparks from the vortex base, in their colour
  const thrown = cameIn(t, "snare") ? "snare" : cameIn(t, "cymbal") ? "cymbal" : null;
  if (dt > 0 && thrown && pool.length < 380) {
    const burstCount = 18 + Math.round(20 * heard(t, thrown));
    for (let i = 0; i < burstCount; i++) {
      pool.push({
        angle: Math.random() * Math.PI * 2,
        height: Math.random() * 15,
        speed: 1.1 + Math.random() * 0.9,
        band: Math.floor(Math.random() * 6),
        u: INSTRUMENT_U[thrown] + spread(0.1),
        burst: true,
      });
    }
  }

  // Update particles
  if (dt > 0) {
    const riseRate = 58 + 75 * energy;
    for (let i = pool.length - 1; i >= 0; i--) {
      const p = pool[i];
      if (!p) continue;
      const frac = clamp(p.height / VORTEX_H, 0, 1);
      // Angular velocity accelerates dramatically near the narrow throat (vortex physics)
      const omega = (1.4 + 4.2 * bass + 2 * kick) * (1 / (0.2 + 0.8 * frac)) * p.speed;
      p.angle += omega * dt;
      p.height += riseRate * p.speed * dt;

      if (p.height >= VORTEX_H) {
        if (p.burst) {
          pool.splice(i, 1);
          continue;
        }
        p.height -= VORTEX_H;
        p.angle = Math.random() * Math.PI * 2;
      }
      const newFrac = clamp(p.height / VORTEX_H, 0, 1);
      if (!p.burst) p.u = newFrac;
      p.band = Math.floor(newFrac * (VORTEX_BANDS - 1));
    }
  }

  const yaw = still ? 0.45 : 0.45 + 0.12 * Math.sin(t * 0.16);
  const pitch = still ? 0.4 : 0.4 + 0.07 * Math.sin(t * 0.11);
  const project = camera(W, H, yaw, pitch, 280);

  // Reference floor circles in rule colour
  g.strokeStyle = look.rule;
  g.lineWidth = 1;
  for (const radius of [50, 100]) {
    g.beginPath();
    for (let a = 0; a <= 36; a++) {
      const ang = (a / 36) * Math.PI * 2;
      const at = project(Math.cos(ang) * radius, VORTEX_BASE_Y, Math.sin(ang) * radius);
      if (!at) continue;
      if (a === 0) g.moveTo(at.x, at.y);
      else g.lineTo(at.x, at.y);
    }
    g.globalAlpha = 0.18;
    g.stroke();
  }

  // Glowing core at the throat of the vortex
  const throat = project(0, VORTEX_BASE_Y - 30, 0);
  if (throat) {
    g.globalCompositeOperation = "lighter";
    const coreR = (25 + 50 * bass + 18 * kick) * throat.scale;
    const core = g.createRadialGradient(throat.x, throat.y, 0, throat.x, throat.y, coreR);
    core.addColorStop(0, ramp(look.palette, 0.1));
    core.addColorStop(0.6, ramp(look.palette, 0.35));
    core.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = core;
    g.globalAlpha = 0.35 + 0.45 * bass;
    g.beginPath();
    g.arc(throat.x, throat.y, coreR, 0, Math.PI * 2);
    g.fill();
  }

  // Draw vortex particles and streaks
  g.globalCompositeOperation = "lighter";
  g.lineCap = "round";

  const rBase = 16 + 10 * bass;
  const rTop = 118;

  for (const p of pool) {
    const frac = clamp(p.height / VORTEX_H, 0, 1);
    const lev = spectrum[p.band] ?? 0;
    // Funnel curve: narrow at throat, flaring out as it rises
    const baseR = rBase + (rTop - rBase) * Math.pow(frac, 1.35);
    const r = baseR * (1 + 0.65 * lev);

    const wy = VORTEX_BASE_Y - p.height;
    const wx = Math.cos(p.angle) * r;
    const wz = Math.sin(p.angle) * r;

    const at = project(wx, wy, wz);
    if (!at) continue;

    // Streak along velocity direction
    const omega = (1.4 + 4.2 * bass) * (1 / (0.2 + 0.8 * frac)) * p.speed;
    const vx = -omega * wz;
    const vz = omega * wx;
    const vy = -60 * p.speed;
    const tail = project(wx - vx * 0.035, wy - vy * 0.035, wz - vz * 0.035);

    const front = wz <= 0 ? 1 : 0.4;
    const colour = ramp(look.palette, p.u);

    if (tail && dt > 0) {
      g.strokeStyle = colour;
      g.globalAlpha = front * (0.35 + 0.5 * lev);
      g.lineWidth = clamp((1.0 + (p.burst ? 1.5 : 0)) * at.scale, 0.6, 2.5);
      g.beginPath();
      g.moveTo(tail.x, tail.y);
      g.lineTo(at.x, at.y);
      g.stroke();
    }

    const dotSize = (1.2 + 1.8 * lev + (p.burst ? 1.8 : 0)) * at.scale;
    g.fillStyle = colour;
    g.globalAlpha = front * (0.45 + 0.55 * lev);
    g.beginPath();
    g.arc(at.x, at.y, dotSize, 0, Math.PI * 2);
    g.fill();

    if (p.burst || lev > 0.5) {
      g.globalAlpha = front * 0.25;
      g.beginPath();
      g.arc(at.x, at.y, dotSize * 2.4, 0, Math.PI * 2);
      g.fill();
    }
  }

  g.globalAlpha = 1;
  g.lineCap = "butt";
  g.globalCompositeOperation = "source-over";
}

// ── Helix ───────────────────────────────────────────────────────────────────

const HELIX_BANDS = 36;
const HELIX_HEIGHT = 190;

/**
 * A DNA-like double helix of spectrum data: two intertwined strands driven by left and
 * right audio channels, connected by vibrating rungs, rendered with true 3D depth.
 */
export function drawHelix(g: G, W: number, H: number, t: number, look: Look, state: Scenes) {
  step(state, t);
  const still = reduced();
  const { left: L, right: R } = stereoLevels(HELIX_BANDS, t);
  const live = sounding();

  const yaw = still ? 0.45 : t * 0.2;
  const pitch = 0.16 + (still ? 0 : 0.07 * Math.sin(t * 0.24));
  const project = camera(W, H, yaw, pitch, 310);

  const bassScale = 1 + (live ? Math.max(heard(t, "bass"), heard(t, "kick")) * 0.65 : 0.15);
  const rot = still ? 0 : t * 0.45;
  const turns = 2.5;

  // Central axis spine in rule colour
  const topSpine = project(0, -HELIX_HEIGHT / 2, 0);
  const botSpine = project(0, HELIX_HEIGHT / 2, 0);
  if (topSpine && botSpine) {
    g.strokeStyle = look.rule;
    g.lineWidth = 1;
    g.globalAlpha = 0.2;
    g.beginPath();
    g.moveTo(topSpine.x, topSpine.y);
    g.lineTo(botSpine.x, botSpine.y);
    g.stroke();
  }

  // Pre-calculate projected points for strand A and strand B
  const ptsA: (Point | null)[] = [];
  const ptsB: (Point | null)[] = [];
  const levA: number[] = [];
  const levB: number[] = [];

  for (let i = 0; i < HELIX_BANDS; i++) {
    const frac = i / (HELIX_BANDS - 1);
    const y = -HELIX_HEIGHT / 2 + frac * HELIX_HEIGHT;
    const angle = frac * turns * Math.PI * 2 + rot;

    const la = L.v[i] ?? 0;
    const lb = R.v[i] ?? 0;
    levA.push(la);
    levB.push(lb);

    const ra = (36 + 26 * la) * bassScale;
    const rb = (36 + 26 * lb) * bassScale;

    ptsA.push(project(Math.cos(angle) * ra, y, Math.sin(angle) * ra));
    ptsB.push(project(Math.cos(angle + Math.PI) * rb, y, Math.sin(angle + Math.PI) * rb));
  }

  g.globalCompositeOperation = "lighter";
  g.lineCap = "round";

  // Step 1: Draw rungs connecting the two strands
  for (let i = 0; i < HELIX_BANDS; i++) {
    const pa = ptsA[i];
    const pb = ptsB[i];
    if (!pa || !pb) continue;

    const frac = i / (HELIX_BANDS - 1);
    const la = levA[i] ?? 0;
    const lb = levB[i] ?? 0;
    const maxLev = Math.max(la, lb);

    g.strokeStyle = ramp(look.palette, frac);
    g.globalAlpha = 0.15 + 0.5 * maxLev;
    g.lineWidth = clamp(1.2 * Math.min(pa.scale, pb.scale), 0.6, 2.8);
    g.beginPath();
    g.moveTo(pa.x, pa.y);
    g.lineTo(pb.x, pb.y);
    g.stroke();
  }

  // Helper to draw strand segments and nodes in depth order
  const drawNode = (p: Point, u: number, level: number, isFront: boolean) => {
    const colour = ramp(look.palette, u);
    const r = (1.2 + 2.2 * level) * p.scale;
    const alpha = isFront ? clamp(0.55 + 0.45 * level, 0, 1) : 0.35 * (0.5 + 0.5 * level);

    g.fillStyle = colour;
    g.globalAlpha = alpha;
    g.beginPath();
    g.arc(p.x, p.y, r, 0, Math.PI * 2);
    g.fill();

    if (isFront && level > 0.25) {
      g.globalAlpha = alpha * 0.35;
      g.beginPath();
      g.arc(p.x, p.y, r * 2.2, 0, Math.PI * 2);
      g.fill();
    }
  };

  // Step 2: Draw strand backbone lines
  for (let i = 1; i < HELIX_BANDS; i++) {
    const frac = i / (HELIX_BANDS - 1);
    const colour = ramp(look.palette, frac);

    const paPrev = ptsA[i - 1];
    const paCurr = ptsA[i];
    if (paPrev && paCurr) {
      const la = Math.max(levA[i - 1] ?? 0, levA[i] ?? 0);
      g.strokeStyle = colour;
      g.globalAlpha = 0.4 + 0.6 * la;
      g.lineWidth = clamp((1.4 + la * 1.8) * paCurr.scale, 0.8, 3.5);
      g.beginPath();
      g.moveTo(paPrev.x, paPrev.y);
      g.lineTo(paCurr.x, paCurr.y);
      g.stroke();
    }

    const pbPrev = ptsB[i - 1];
    const pbCurr = ptsB[i];
    if (pbPrev && pbCurr) {
      const lb = Math.max(levB[i - 1] ?? 0, levB[i] ?? 0);
      g.strokeStyle = colour;
      g.globalAlpha = 0.4 + 0.6 * lb;
      g.lineWidth = clamp((1.4 + lb * 1.8) * pbCurr.scale, 0.8, 3.5);
      g.beginPath();
      g.moveTo(pbPrev.x, pbPrev.y);
      g.lineTo(pbCurr.x, pbCurr.y);
      g.stroke();
    }
  }

  // Step 3: Draw nodes sorted by depth (back first, front second)
  for (let i = 0; i < HELIX_BANDS; i++) {
    const pa = ptsA[i];
    const pb = ptsB[i];
    if (!pa || !pb) continue;
    const frac = i / (HELIX_BANDS - 1);
    const la = levA[i] ?? 0;
    const lb = levB[i] ?? 0;

    if (pa.depth > pb.depth) {
      drawNode(pa, frac, la, false);
      drawNode(pb, frac, lb, true);
    } else {
      drawNode(pb, frac, lb, false);
      drawNode(pa, frac, la, true);
    }
  }

  g.globalAlpha = 1;
  g.lineCap = "butt";
  g.globalCompositeOperation = "source-over";
}

// ── Constellation ───────────────────────────────────────────────────────────

const CONSTELLATION_BANDS = 24;

function initConstellation(): { stars: ConstellationStar[]; links: ConstellationLink[] } {
  const stars: ConstellationStar[] = [];
  const links: ConstellationLink[] = [];

  // 7 distinct constellation asterisms in celestial sphere
  const clusters = [
    { theta: 0.4, phi: 1.25, r: 125 },
    { theta: 1.8, phi: 1.45, r: 130 },
    { theta: 3.2, phi: 1.15, r: 120 },
    { theta: 4.6, phi: 1.6, r: 130 },
    { theta: 5.8, phi: 1.3, r: 125 },
    { theta: 1.0, phi: 0.75, r: 115 },
    { theta: 4.0, phi: 2.15, r: 125 },
  ];

  // one asterism per instrument
  clusters.forEach((c, ci) => {
    const part = INSTRUMENTS[ci % INSTRUMENTS.length] ?? "vocal";
    const cx = c.r * Math.sin(c.phi) * Math.cos(c.theta);
    const cy = c.r * Math.cos(c.phi) * 0.75;
    const cz = c.r * Math.sin(c.phi) * Math.sin(c.theta);
    const clusterStart = stars.length;
    const count = 6;
    for (let i = 0; i < count; i++) {
      stars.push({
        x: cx + spread(44),
        y: cy + spread(34),
        z: cz + spread(44),
        band: (ci * 3 + i) % CONSTELLATION_BANDS,
        u: clamp(INSTRUMENT_U[part] + spread(0.08), 0, 1),
        base: 0.3 + Math.random() * 0.45,
        part,
      });
    }
    // Connect nearest neighbor stars within the cluster
    for (let i = clusterStart; i < stars.length; i++) {
      for (let j = i + 1; j < stars.length; j++) {
        const sa = stars[i];
        const sb = stars[j];
        if (!sa || !sb) continue;
        const dist = Math.hypot(sa.x - sb.x, sa.y - sb.y, sa.z - sb.z);
        if (dist < 28) {
          links.push({ a: i, b: j, u: (sa.u + sb.u) * 0.5 });
        }
      }
    }
  });

  // Background solitary stars
  for (let i = 0; i < 42; i++) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(1 - 2 * Math.random());
    const r = 105 + Math.random() * 40;
    stars.push({
      x: r * Math.sin(phi) * Math.cos(theta),
      y: r * Math.cos(phi) * 0.75,
      z: r * Math.sin(phi) * Math.sin(theta),
      band: Math.floor(Math.random() * CONSTELLATION_BANDS),
      u: Math.random(),
      base: 0.18 + Math.random() * 0.35,
    });
  }

  return { stars, links };
}

interface ProjectedStar {
  px: number;
  py: number;
  depth: number;
  scale: number;
  brightness: number;
}

/**
 * A starfield of seven asterisms, one per instrument the detector hears (`player/instruments`):
 * each shines while its instrument plays, in its colour, and flashes a ripple when it comes in;
 * lone stars twinkle with the spectrum. Nearby stars connect with thin glowing lines. Soft nebula
 * clouds breathe with the bass. With reduced motion: still but fully formed.
 */
export function drawConstellation(
  g: G,
  W: number,
  H: number,
  t: number,
  look: Look,
  state: Scenes,
) {
  const dt = step(state, t);
  const still = reduced();
  const live = sounding();
  const spectrum = levels(CONSTELLATION_BANDS, t).v;

  if (state.cStars.length === 0) {
    const seeded = initConstellation();
    state.cStars = seeded.stars;
    state.cLinks = seeded.links;
  }
  const stars = state.cStars;
  const links = state.cLinks;
  const ripples = state.ripples;

  const yaw = still ? 0.45 : t * 0.08;
  const pitch = 0.18 + (still ? 0 : 0.06 * Math.sin(t * 0.22));
  const project = camera(W, H, yaw, pitch, 280);

  // Soft nebula clouds in the background breathing with bass
  const bassBreath = live ? heard(t, "bass") : 0.12;
  g.globalCompositeOperation = "lighter";
  const nebulae = [
    { theta: 0.8, y: -25, dist: 65, u: 0.2 },
    { theta: 2.9, y: 15, dist: 75, u: 0.5 },
    { theta: 5.0, y: -10, dist: 70, u: 0.8 },
  ];
  for (const neb of nebulae) {
    const nx = Math.cos(neb.theta) * neb.dist;
    const nz = Math.sin(neb.theta) * neb.dist;
    const at = project(nx, neb.y, nz);
    if (!at) continue;
    const nebulaR = (48 + 32 * bassBreath) * at.scale;
    const grad = g.createRadialGradient(at.x, at.y, 0, at.x, at.y, nebulaR);
    grad.addColorStop(0, ramp(look.palette, neb.u));
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.globalAlpha = clamp(0.08 + 0.14 * bassBreath, 0, 0.22);
    g.beginPath();
    g.arc(at.x, at.y, nebulaR, 0, Math.PI * 2);
    g.fill();
  }

  // Project all stars and determine brightness
  const proj: (ProjectedStar | null)[] = [];
  for (const s of stars) {
    const at = project(s.x, s.y, s.z);
    if (!at) {
      proj.push(null);
      continue;
    }
    // an asterism shines with its instrument (a little spectrum twinkle on top); lone stars with the spectrum
    const lev = spectrum[s.band] ?? 0;
    const brightness = s.part
      ? clamp(s.base * 0.35 + (live ? heard(t, s.part) * 0.75 + lev * 0.2 : lev * 0.6), 0, 1)
      : clamp(s.base * 0.6 + lev * 0.85, 0, 1);
    proj.push({ px: at.x, py: at.y, depth: at.depth, scale: at.scale, brightness });
  }

  // an instrument coming in flashes its asterism's brightest star and sends out a ripple
  if (dt > 0 && live) {
    for (const part of INSTRUMENTS) {
      if (!cameIn(t, part)) continue;
      let brightest = -1;
      for (let i = 0; i < stars.length; i++) {
        if (stars[i]?.part !== part) continue;
        if (brightest < 0 || (proj[i]?.brightness ?? 0) > (proj[brightest]?.brightness ?? 0)) {
          brightest = i;
        }
      }
      const star = stars[brightest];
      if (star) ripples.push({ cx: star.x, cy: star.y, cz: star.z, age: 0, u: star.u });
    }
  }
  while (ripples.length > 8) ripples.shift();

  // Constellation geometric links
  g.lineCap = "round";
  for (const link of links) {
    const a = proj[link.a];
    const b = proj[link.b];
    if (!a || !b) continue;
    const lineAlpha = 0.45 * Math.min(a.brightness, b.brightness);
    if (lineAlpha < 0.03) continue;
    g.strokeStyle = ramp(look.palette, link.u);
    g.globalAlpha = lineAlpha;
    g.lineWidth = clamp(0.8 * a.scale, 0.5, 1.8);
    g.beginPath();
    g.moveTo(a.px, a.py);
    g.lineTo(b.px, b.py);
    g.stroke();
  }

  // Stars
  const beatPulse = live ? features.beat : 0;
  for (let i = 0; i < stars.length; i++) {
    const p = proj[i];
    const s = stars[i];
    if (!p || !s) continue;
    const colour = ramp(look.palette, s.u);
    const r = (1.2 + 2.0 * p.brightness + beatPulse * 0.7 * p.brightness) * p.scale;

    g.fillStyle = colour;
    g.globalAlpha = p.brightness * 0.25;
    g.beginPath();
    g.arc(p.px, p.py, r * 2.6, 0, Math.PI * 2);
    g.fill();

    g.globalAlpha = clamp(0.4 + 0.6 * p.brightness, 0, 1);
    g.beginPath();
    g.arc(p.px, p.py, r, 0, Math.PI * 2);
    g.fill();

    if (beatPulse > 0.35 && p.brightness > 0.65) {
      g.fillStyle = "#ffffff";
      g.globalAlpha = beatPulse * p.brightness * 0.65;
      g.beginPath();
      g.arc(p.px, p.py, r * 0.6, 0, Math.PI * 2);
      g.fill();
    }
  }

  // Expanding ripples from beat flashes
  if (dt > 0) {
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      if (!rp) continue;
      rp.age += dt;
      if (rp.age > 1.2) {
        ripples.splice(i, 1);
        continue;
      }
      const at = project(rp.cx, rp.cy, rp.cz);
      if (!at) continue;
      const phase = rp.age / 1.2;
      const rippleR = (10 + phase * 50) * at.scale;
      g.strokeStyle = ramp(look.palette, rp.u);
      g.globalAlpha = (1 - phase) * 0.45;
      g.lineWidth = clamp(1.2 * at.scale, 0.5, 2);
      g.beginPath();
      g.arc(at.x, at.y, rippleR, 0, Math.PI * 2);
      g.stroke();
    }
  }

  g.globalAlpha = 1;
  g.lineCap = "butt";
  g.globalCompositeOperation = "source-over";
}

const MONO = '10px ui-monospace, "DM Mono", monospace';
/** Baseline of the HUD's top row: below the Stage's title bar, which is laid over the picture. */
export const HUD_TOP = 56;

interface InstrumentSpec {
  name: string;
  short: string;
  freqLabel: string;
  /** Which of the detector's instruments (`player/instruments`) drives it. */
  id: Instrument;
  pos: { x: number; y: number; z: number };
  /** How far above `pos` the instrument's top is, where its tag floats. */
  top: number;
}

// Stage layout (z away from the camera): the drum kit and keys at the back, bass and snare in the
// middle, the singer and the horns at the front; no instrument sits behind another from the camera.
const INSTRUMENT_SPECS: readonly InstrumentSpec[] = [
  {
    name: "KICK · SUB",
    short: "KICK",
    id: "kick",
    freqLabel: "50 Hz",
    pos: { x: -35, y: 28, z: 80 },
    top: 26,
  },
  {
    name: "BASS GUITAR",
    short: "BASS",
    id: "bass",
    freqLabel: "110 Hz",
    pos: { x: -85, y: 14, z: 10 },
    top: 38,
  },
  {
    name: "KEYS · GUITAR",
    short: "KEYS",
    id: "keys",
    freqLabel: "330 Hz",
    pos: { x: -150, y: 10, z: 75 },
    top: 14,
  },
  {
    name: "LEAD VOCAL",
    short: "VOCAL",
    id: "vocal",
    freqLabel: "1 kHz",
    pos: { x: 0, y: -12, z: -45 },
    top: 22,
  },
  {
    name: "BRASS · HORNS",
    short: "BRASS",
    id: "brass",
    freqLabel: "2.8 kHz",
    pos: { x: 80, y: -2, z: -25 },
    top: 22,
  },
  {
    name: "SNARE · PERC",
    short: "SNARE",
    id: "snare",
    freqLabel: "5.5 kHz",
    pos: { x: 45, y: 12, z: 40 },
    top: 16,
  },
  {
    name: "CYMBALS · AIR",
    short: "CYMBAL",
    id: "cymbal",
    freqLabel: "11 kHz",
    pos: { x: 135, y: -22, z: 75 },
    top: 14,
  },
];

/**
 * A 3D soundstage with 7 musical instruments arranged across a concert stage,
 * each driven in real time by its acoustic frequency band (from sub-bass kick to sparkling air).
 * Spotlights, resonant strings, acoustic wavefronts, floor shockwaves and 3D floating HUD tags
 * respond to the live spectrum with perspective depth sorting and phone tilt steering.
 */
export function drawInstruments(
  g: G,
  W: number,
  H: number,
  t: number,
  look: Look,
  state: Scenes,
): void {
  const dt = step(state, t);
  const still = reduced();
  const live = sounding();
  const STAGE_Y = 46;

  // Initialize ambient dust if needed
  if (state.instDust.length === 0) {
    state.instDust = Array.from({ length: 24 }, () => ({
      x: (Math.random() - 0.5) * 260,
      y: (Math.random() - 0.5) * 110 - 15,
      z: (Math.random() - 0.5) * 190 + 20,
      vx: (Math.random() - 0.5) * 0.3,
      vy: (Math.random() - 0.5) * 0.2,
      vz: (Math.random() - 0.5) * 0.3,
      size: 0.4 + Math.random() * 0.5,
    }));
  }
  const dust = state.instDust;

  if (dt > 0) {
    for (const d of dust) {
      d.x += d.vx;
      d.y += d.vy;
      d.z += d.vz;
      if (d.x < -140) d.x = 140;
      else if (d.x > 140) d.x = -140;
      if (d.y < -90) d.y = STAGE_Y;
      else if (d.y > STAGE_Y) d.y = -90;
      if (d.z < -75) d.z = 115;
      else if (d.z > 115) d.z = -75;
    }
  }

  // Camera looking down and into the stage, with subtle natural breathing and tilt integration
  const yaw = still ? 0 : 0.12 * Math.sin(t * 0.16);
  const pitch = 0.5 + (still ? 0 : 0.03 * Math.sin(t * 0.2));
  const view = camera(W, H, yaw, pitch, 200);
  // the instruments' sizes are in world units too: `scale` here is pixels per world unit
  const unit = cameraUnit(W, H, 200);
  // a wide canvas spreads the band out instead of leaving the sides empty
  const wide = clamp(W / H / 1.8, 0.85, 1.5);
  const project = (x: number, y: number, z: number): Point | null => {
    const p = view(x * wide, y, z);
    return p && { ...p, scale: p.scale * unit };
  };

  // Each instrument's energy: how sure the detector is that it sounds (see `player/instruments`)
  const found = instruments(t);
  const energies = INSTRUMENT_SPECS.map((s, idx) =>
    live
      ? (found.level[INSTRUMENTS.indexOf(s.id)] ?? 0)
      : still
        ? 0.03
        : 0.03 + 0.02 * Math.sin(t * 1.4 + idx * 0.9),
  );

  interface RenderItem {
    depth: number;
    draw: () => void;
  }
  const items: RenderItem[] = [];

  // 1. Stage Floor: Concentric amphitheater risers and radial guidelines
  const FLOOR_Z = -60;
  const TRUSS_Y = -70;
  const TRUSS_Z = 20;
  const floorCenter = project(0, STAGE_Y, 20);
  if (floorCenter) {
    items.push({
      depth: floorCenter.depth + 40,
      draw: () => {
        // Floor concentric arcs
        for (const radius of [60, 110, 160]) {
          g.beginPath();
          let started = false;
          for (let stepA = -18; stepA <= 18; stepA++) {
            const ang = (stepA / 18) * (Math.PI * 0.45) + Math.PI / 2;
            const pt = project(Math.cos(ang) * radius, STAGE_Y, Math.sin(ang) * radius + FLOOR_Z);
            if (!pt) continue;
            if (!started) {
              g.moveTo(pt.x, pt.y);
              started = true;
            } else {
              g.lineTo(pt.x, pt.y);
            }
          }
          if (started) {
            g.strokeStyle = look.rule;
            g.globalAlpha = radius === 115 ? 0.28 : 0.12;
            g.lineWidth = 1;
            g.stroke();
          }
        }

        // Radial dividing lines from back center
        for (const angleFrac of [-0.4, -0.2, 0, 0.2, 0.4]) {
          const ang = angleFrac * (Math.PI * 0.45) + Math.PI / 2;
          const p1 = project(Math.cos(ang) * 30, STAGE_Y, Math.sin(ang) * 30 + FLOOR_Z);
          const p2 = project(Math.cos(ang) * 165, STAGE_Y, Math.sin(ang) * 165 + FLOOR_Z);
          if (p1 && p2) {
            g.strokeStyle = look.rule;
            g.globalAlpha = 0.08;
            g.lineWidth = 1;
            g.beginPath();
            g.moveTo(p1.x, p1.y);
            g.lineTo(p2.x, p2.y);
            g.stroke();
          }
        }

        // Overhead truss the spotlights hang from
        {
          const p1 = project(-135, TRUSS_Y, TRUSS_Z);
          const p2 = project(135, TRUSS_Y, TRUSS_Z);
          if (p1 && p2) {
            g.strokeStyle = ramp(look.palette, 0.5);
            g.globalAlpha = 0.25;
            g.lineWidth = 1.5;
            g.beginPath();
            g.moveTo(p1.x, p1.y);
            g.lineTo(p2.x, p2.y);
            g.stroke();
          }
        }
        g.globalAlpha = 1;
      },
    });
  }

  // 2. Stage Spotlights from overhead truss to each instrument
  for (const [idx, specItem] of INSTRUMENT_SPECS.entries()) {
    const e = energies[idx] ?? 0;
    const col = ramp(look.palette, INSTRUMENT_U[specItem.id]);
    const topPt = project(specItem.pos.x * 0.85, TRUSS_Y, TRUSS_Z);
    const basePt = project(specItem.pos.x, STAGE_Y, specItem.pos.z);
    if (!topPt || !basePt) continue;

    items.push({
      depth: (topPt.depth + basePt.depth) / 2 + 15,
      draw: () => {
        const beamAlpha = clamp(0.015 + 0.33 * e, 0, 0.4);
        const baseSpread = (22 + 20 * e) * basePt.scale;
        const topSpread = 7 * topPt.scale;

        g.globalCompositeOperation = "lighter";
        const cone = g.createLinearGradient(topPt.x, topPt.y, basePt.x, basePt.y);
        cone.addColorStop(0, col);
        cone.addColorStop(0.3, col);
        cone.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = cone;
        g.globalAlpha = beamAlpha;
        g.beginPath();
        g.moveTo(topPt.x - topSpread, topPt.y);
        g.lineTo(topPt.x + topSpread, topPt.y);
        g.lineTo(basePt.x + baseSpread, basePt.y);
        g.lineTo(basePt.x - baseSpread, basePt.y);
        g.closePath();
        g.fill();

        // Floor acoustic puddle
        const puddleR = (16 + 22 * e) * basePt.scale;
        const puddle = g.createRadialGradient(basePt.x, basePt.y, 0, basePt.x, basePt.y, puddleR);
        puddle.addColorStop(0, col);
        puddle.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = puddle;
        g.globalAlpha = beamAlpha * 0.7;
        g.beginPath();
        g.arc(basePt.x, basePt.y, puddleR, 0, Math.PI * 2);
        g.fill();

        g.globalCompositeOperation = "source-over";
        g.globalAlpha = 1;
      },
    });
  }

  // 3. Ambient stage haze particles
  for (const d of dust) {
    const pt = project(d.x, d.y, d.z);
    if (!pt) continue;
    items.push({
      depth: pt.depth,
      draw: () => {
        const s = pt.scale;
        const r = Math.max(0.6, d.size * s);
        const alpha = clamp(
          0.12 + 0.18 * Math.sin(t * 2 + d.x) + (live ? features.high * 0.15 : 0),
          0,
          0.45,
        );
        g.fillStyle = ramp(look.palette, 0.5);
        g.globalAlpha = alpha;
        g.beginPath();
        g.arc(pt.x, pt.y, r, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = 1;
      },
    });
  }

  // 4. Instrument Models & Animations
  // --- 4.1 Kick Drum / Sub-Bass ---
  const kickSpec = INSTRUMENT_SPECS[0];
  const kickE = energies[0] ?? 0;
  const kickPt = kickSpec ? project(kickSpec.pos.x, kickSpec.pos.y, kickSpec.pos.z) : null;
  if (kickSpec && kickPt) {
    items.push({
      depth: kickPt.depth,
      draw: () => {
        const col = ramp(look.palette, INSTRUMENT_U[kickSpec.id]);
        const r = (14 + 6 * kickE) * kickPt.scale;
        const shellDepth = 12 * kickPt.scale;

        // Bass drum shell cylinder
        g.strokeStyle = col;
        g.lineWidth = clamp(1.8 * kickPt.scale, 1, 3);
        g.globalAlpha = 0.2 + 0.5 * kickE;
        g.beginPath();
        g.ellipse(kickPt.x, kickPt.y + shellDepth, r * 1.1, r * 0.55, 0, 0, Math.PI * 2);
        g.stroke();

        // Drumhead front skin
        g.globalCompositeOperation = "lighter";
        const drumGrad = g.createRadialGradient(
          kickPt.x,
          kickPt.y,
          r * 0.2,
          kickPt.x,
          kickPt.y,
          r * 1.2,
        );
        drumGrad.addColorStop(0, "#ffffff");
        drumGrad.addColorStop(0.3, col);
        drumGrad.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = drumGrad;
        g.globalAlpha = clamp(0.85 * kickE, 0, 1);
        g.beginPath();
        g.arc(kickPt.x, kickPt.y, r, 0, Math.PI * 2);
        g.fill();

        // Rim and lugs
        g.globalCompositeOperation = "source-over";
        g.strokeStyle = col;
        g.globalAlpha = 0.3 + 0.6 * kickE;
        g.lineWidth = clamp(2 * kickPt.scale, 1, 3);
        g.beginPath();
        g.arc(kickPt.x, kickPt.y, r, 0, Math.PI * 2);
        g.stroke();

        // Center punch impact
        if (kickE > 0.2) {
          g.fillStyle = "#ffffff";
          g.globalAlpha = clamp((kickE - 0.2) * 1.25, 0, 1);
          g.beginPath();
          g.arc(kickPt.x, kickPt.y, r * 0.35, 0, Math.PI * 2);
          g.fill();
        }

        // Concentric floor shockwaves
        if (kickE > 0.15 && !still) {
          const phase = (t * 1.6) % 1;
          const waveR = (25 + phase * 95) * kickPt.scale;
          g.strokeStyle = col;
          g.globalAlpha = (1 - phase) * kickE * 0.6;
          g.lineWidth = clamp(2 * kickPt.scale, 1, 3.5);
          g.beginPath();
          const floorPt = project(kickSpec.pos.x, STAGE_Y, kickSpec.pos.z);
          g.ellipse(
            kickPt.x,
            floorPt ? floorPt.y : kickPt.y,
            waveR * 1.3,
            waveR * 0.45,
            0,
            0,
            Math.PI * 2,
          );
          g.stroke();
        }
        g.globalAlpha = 1;
      },
    });
  }

  // --- 4.2 Bass / Upright Bass ---
  const bassSpec = INSTRUMENT_SPECS[1];
  const bassE = energies[1] ?? 0;
  const bassPt = bassSpec ? project(bassSpec.pos.x, bassSpec.pos.y, bassSpec.pos.z) : null;
  if (bassSpec && bassPt) {
    items.push({
      depth: bassPt.depth,
      draw: () => {
        const col = ramp(look.palette, INSTRUMENT_U[bassSpec.id]);
        const s = bassPt.scale;
        const bodyH = 42 * s;
        const bodyW = 20 * s;

        // Endpin to floor
        const floorPt = project(bassSpec.pos.x, STAGE_Y, bassSpec.pos.z);
        if (floorPt) {
          g.strokeStyle = col;
          g.globalAlpha = 0.2 + 0.4 * bassE;
          g.lineWidth = 1.5;
          g.beginPath();
          g.moveTo(bassPt.x, bassPt.y + bodyH * 0.4);
          g.lineTo(floorPt.x, floorPt.y);
          g.stroke();
        }

        // Resonant body glow
        g.globalCompositeOperation = "lighter";
        const glow = g.createRadialGradient(
          bassPt.x,
          bassPt.y,
          bodyW * 0.2,
          bassPt.x,
          bassPt.y,
          bodyW * 1.8,
        );
        glow.addColorStop(0, col);
        glow.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = glow;
        g.globalAlpha = clamp(0.8 * bassE, 0, 0.8);
        g.beginPath();
        g.arc(bassPt.x, bassPt.y, bodyW * 1.6, 0, Math.PI * 2);
        g.fill();

        // Contoured bass body (hourglass curves)
        g.globalCompositeOperation = "source-over";
        g.strokeStyle = col;
        g.lineWidth = clamp(2 * s, 1, 3);
        g.globalAlpha = 0.3 + 0.6 * bassE;
        g.beginPath();
        g.ellipse(bassPt.x, bassPt.y + bodyH * 0.2, bodyW * 0.75, bodyH * 0.35, 0, 0, Math.PI * 2);
        g.stroke();
        g.beginPath();
        g.ellipse(bassPt.x, bassPt.y - bodyH * 0.15, bodyW * 0.5, bodyH * 0.25, 0, 0, Math.PI * 2);
        g.stroke();

        // Neck extending upward
        g.beginPath();
        g.moveTo(bassPt.x, bassPt.y - bodyH * 0.4);
        g.lineTo(bassPt.x, bassPt.y - bodyH * 0.85);
        g.stroke();

        // 4 Vibrating Strings
        const vib = still ? 0 : Math.sin(t * 22) * bassE * 3.5 * s;
        g.strokeStyle = "#ffffff";
        g.lineWidth = 1;
        for (let i = -1.5; i <= 1.5; i += 1) {
          const ox = i * 2.5 * s;
          g.globalAlpha = 0.2 + 0.7 * bassE;
          g.beginPath();
          g.moveTo(bassPt.x + ox, bassPt.y - bodyH * 0.85);
          g.quadraticCurveTo(
            bassPt.x + ox + vib * (i * 0.3 + 0.8),
            bassPt.y - bodyH * 0.2,
            bassPt.x + ox,
            bassPt.y + bodyH * 0.4,
          );
          g.stroke();
        }
        g.globalAlpha = 1;
      },
    });
  }

  // --- 4.3 Keys / Rhythm Guitar ---
  const keysSpec = INSTRUMENT_SPECS[2];
  const keysE = energies[2] ?? 0;
  const keysPt = keysSpec ? project(keysSpec.pos.x, keysSpec.pos.y, keysSpec.pos.z) : null;
  if (keysSpec && keysPt) {
    items.push({
      depth: keysPt.depth,
      draw: () => {
        const col = ramp(look.palette, INSTRUMENT_U[keysSpec.id]);
        const s = keysPt.scale;
        const kw = 34 * s;
        const kh = 14 * s;

        // Keybed body
        g.strokeStyle = col;
        g.lineWidth = clamp(1.6 * s, 1, 3);
        g.globalAlpha = 0.3 + 0.5 * keysE;
        g.strokeRect(keysPt.x - kw / 2, keysPt.y - kh / 2, kw, kh);

        // 6 Illuminated chord keys/bars that bounce with energy
        const numKeys = 6;
        const slotW = kw / numKeys;
        for (let k = 0; k < numKeys; k++) {
          const kx = keysPt.x - kw / 2 + k * slotW + 1;
          const active = clamp(keysE * (0.8 + 0.4 * Math.sin(t * 12 + k * 1.5)), 0, 1);
          g.fillStyle = active > 0.4 ? "#ffffff" : col;
          g.globalAlpha = 0.08 + 0.85 * active;
          const lift = active * 4 * s;
          g.fillRect(kx, keysPt.y - kh / 2 - lift, slotW - 2, kh + lift);
        }

        // Harmonic acoustic arc rising above keys
        if (keysE > 0.2 && !still) {
          const arcPhase = (t * 2) % 1;
          const arcY = keysPt.y - kh / 2 - (10 + arcPhase * 35) * s;
          g.strokeStyle = col;
          g.globalAlpha = (1 - arcPhase) * keysE * 0.7;
          g.lineWidth = 1.2;
          g.beginPath();
          g.ellipse(keysPt.x, arcY, kw * 0.6 * (1 + arcPhase * 0.5), 6 * s, 0, 0, Math.PI * 2);
          g.stroke();
        }
        g.globalAlpha = 1;
      },
    });
  }

  // --- 4.4 Lead Vocal Centerpiece ---
  const vocalSpec = INSTRUMENT_SPECS[3];
  const vocalE = energies[3] ?? 0;
  const vocalPt = vocalSpec ? project(vocalSpec.pos.x, vocalSpec.pos.y, vocalSpec.pos.z) : null;
  if (vocalSpec && vocalPt) {
    items.push({
      depth: vocalPt.depth,
      draw: () => {
        const col = ramp(look.palette, INSTRUMENT_U[vocalSpec.id]);
        const s = vocalPt.scale;
        const micR = (6 + 4 * vocalE) * s;

        // Microphone stand to floor
        const floorPt = project(vocalSpec.pos.x, STAGE_Y, vocalSpec.pos.z);
        if (floorPt) {
          g.strokeStyle = col;
          g.globalAlpha = 0.25 + 0.4 * vocalE;
          g.lineWidth = clamp(2 * s, 1.2, 3);
          g.beginPath();
          g.moveTo(vocalPt.x, vocalPt.y + micR);
          g.lineTo(floorPt.x, floorPt.y);
          g.stroke();
          // Stand round base
          g.beginPath();
          g.ellipse(floorPt.x, floorPt.y, 14 * s, 5 * s, 0, 0, Math.PI * 2);
          g.stroke();
        }

        // Glowing vocal aura bloom
        g.globalCompositeOperation = "lighter";
        const bloomR = micR * (1.8 + 1.2 * vocalE);
        const bloom = g.createRadialGradient(
          vocalPt.x,
          vocalPt.y,
          micR * 0.3,
          vocalPt.x,
          vocalPt.y,
          bloomR,
        );
        bloom.addColorStop(0, "#ffffff");
        bloom.addColorStop(0.3, col);
        bloom.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = bloom;
        g.globalAlpha = clamp(0.9 * vocalE, 0, 0.95);
        g.beginPath();
        g.arc(vocalPt.x, vocalPt.y, bloomR, 0, Math.PI * 2);
        g.fill();

        // Microphone capsule head
        g.globalCompositeOperation = "source-over";
        g.fillStyle = "#ffffff";
        g.globalAlpha = 0.3 + 0.65 * vocalE;
        g.beginPath();
        g.arc(vocalPt.x, vocalPt.y, micR * 0.7, 0, Math.PI * 2);
        g.fill();

        // Spherical vocal wavefront ripples expanding toward listener
        if (vocalE > 0.25 && !still) {
          g.strokeStyle = col;
          g.lineWidth = clamp(1.4 * s, 1, 2.5);
          for (const off of [0, 0.5]) {
            const phase = (t * 1.5 + off) % 1;
            const ripR = micR * (1.2 + phase * 2.8);
            g.globalAlpha = (1 - phase) * vocalE * 0.75;
            g.beginPath();
            g.arc(vocalPt.x, vocalPt.y, ripR, 0, Math.PI * 2);
            g.stroke();
          }
        }

        // Orbiting lyrical sparkle particles
        if (vocalE > 0.2 && !still) {
          for (let p = 0; p < 3; p++) {
            const ang = t * 3 + (p * Math.PI * 2) / 3;
            const px = vocalPt.x + Math.cos(ang) * (micR * 1.8);
            const py = vocalPt.y + Math.sin(ang) * (micR * 0.8) + Math.sin(t * 4 + p) * 4 * s;
            g.fillStyle = "#ffffff";
            g.globalAlpha = vocalE * (0.7 + 0.3 * Math.sin(t * 6 + p));
            g.beginPath();
            g.arc(px, py, 1.8 * s, 0, Math.PI * 2);
            g.fill();
          }
        }
        g.globalAlpha = 1;
      },
    });
  }

  // --- 4.5 Brass / Horns ---
  const brassSpec = INSTRUMENT_SPECS[4];
  const brassE = energies[4] ?? 0;
  const brassPt = brassSpec ? project(brassSpec.pos.x, brassSpec.pos.y, brassSpec.pos.z) : null;
  if (brassSpec && brassPt) {
    items.push({
      depth: brassPt.depth,
      draw: () => {
        const col = ramp(look.palette, INSTRUMENT_U[brassSpec.id]);
        const s = brassPt.scale;
        const bellR = (9 + 6 * brassE) * s;
        const flareLen = 28 * s;

        // Tubing leading up
        g.strokeStyle = col;
        g.lineWidth = clamp(2 * s, 1, 3);
        g.globalAlpha = 0.3 + 0.5 * brassE;
        g.beginPath();
        g.moveTo(brassPt.x + flareLen * 0.6, brassPt.y + flareLen * 0.4);
        g.quadraticCurveTo(
          brassPt.x + flareLen * 0.2,
          brassPt.y + flareLen * 0.6,
          brassPt.x,
          brassPt.y + flareLen * 0.2,
        );
        g.lineTo(brassPt.x - flareLen * 0.3, brassPt.y);
        g.stroke();

        // Expanding flared horn bell
        g.globalCompositeOperation = "lighter";
        const flare = g.createRadialGradient(
          brassPt.x,
          brassPt.y,
          bellR * 0.2,
          brassPt.x,
          brassPt.y,
          bellR * 1.5,
        );
        flare.addColorStop(0, "#ffffff");
        flare.addColorStop(0.35, col);
        flare.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = flare;
        g.globalAlpha = clamp(0.9 * brassE, 0, 0.9);
        g.beginPath();
        g.ellipse(brassPt.x, brassPt.y, bellR * 1.1, bellR * 0.75, Math.PI * 0.15, 0, Math.PI * 2);
        g.fill();

        g.globalCompositeOperation = "source-over";
        g.strokeStyle = col;
        g.lineWidth = clamp(2 * s, 1.2, 3);
        g.globalAlpha = 0.3 + 0.6 * brassE;
        g.beginPath();
        g.ellipse(brassPt.x, brassPt.y, bellR * 1.1, bellR * 0.75, Math.PI * 0.15, 0, Math.PI * 2);
        g.stroke();

        // Directional horn sound cones
        if (brassE > 0.25 && !still) {
          const phase = (t * 2.2) % 1;
          const coneX = brassPt.x - (15 + phase * 35) * s;
          const coneY = brassPt.y - (8 + phase * 20) * s;
          const coneR = bellR * (1 + phase * 1.2);
          g.strokeStyle = col;
          g.globalAlpha = (1 - phase) * brassE * 0.7;
          g.lineWidth = 1.2;
          g.beginPath();
          g.ellipse(coneX, coneY, coneR * 0.6, coneR, Math.PI * 0.15, 0, Math.PI * 2);
          g.stroke();
        }
        g.globalAlpha = 1;
      },
    });
  }

  // --- 4.6 Snare / Percussion ---
  const snareSpec = INSTRUMENT_SPECS[5];
  const snareE = energies[5] ?? 0;
  const snarePt = snareSpec ? project(snareSpec.pos.x, snareSpec.pos.y, snareSpec.pos.z) : null;
  if (snareSpec && snarePt) {
    items.push({
      depth: snarePt.depth,
      draw: () => {
        const col = ramp(look.palette, INSTRUMENT_U[snareSpec.id]);
        const s = snarePt.scale;
        const sr = (14 + 6 * snareE) * s;
        const depthH = 10 * s;

        // Snare stand to floor
        const floorPt = project(snareSpec.pos.x, STAGE_Y, snareSpec.pos.z);
        if (floorPt) {
          g.strokeStyle = col;
          g.globalAlpha = 0.2 + 0.4 * snareE;
          g.lineWidth = 1.5;
          g.beginPath();
          g.moveTo(snarePt.x, snarePt.y + depthH);
          g.lineTo(floorPt.x, floorPt.y);
          g.stroke();
        }

        // Snare drum shell
        g.strokeStyle = col;
        g.lineWidth = clamp(1.8 * s, 1, 3);
        g.globalAlpha = 0.2 + 0.5 * snareE;
        g.beginPath();
        g.ellipse(snarePt.x, snarePt.y + depthH, sr * 1.1, sr * 0.5, 0, 0, Math.PI * 2);
        g.stroke();

        // Top batter head
        const snap = snareE > 0.4 || (features.hit && snareE > 0.15);
        g.fillStyle = snap ? "#ffffff" : col;
        g.globalAlpha = snap ? 0.9 : 0.08 + 0.5 * snareE;
        g.beginPath();
        g.ellipse(snarePt.x, snarePt.y, sr * 1.1, sr * 0.5, 0, 0, Math.PI * 2);
        g.fill();

        g.strokeStyle = col;
        g.lineWidth = clamp(2 * s, 1.2, 3);
        g.globalAlpha = 0.3 + 0.6 * snareE;
        g.stroke();

        // Transient percussion radial spark rays on sharp hits
        if (snap && !still) {
          g.strokeStyle = "#ffffff";
          g.lineWidth = 1.2;
          g.globalAlpha = 0.8;
          for (let ray = 0; ray < 6; ray++) {
            const ang = (ray / 6) * Math.PI * 2;
            const r1 = sr * 1.1;
            const r2 = sr * 1.7;
            g.beginPath();
            g.moveTo(snarePt.x + Math.cos(ang) * r1, snarePt.y + Math.sin(ang) * (r1 * 0.5));
            g.lineTo(snarePt.x + Math.cos(ang) * r2, snarePt.y + Math.sin(ang) * (r2 * 0.5));
            g.stroke();
          }
        }
        g.globalAlpha = 1;
      },
    });
  }

  // --- 4.7 Cymbals / Air ---
  const cymSpec = INSTRUMENT_SPECS[6];
  const cymE = energies[6] ?? 0;
  const cymPt = cymSpec ? project(cymSpec.pos.x, cymSpec.pos.y, cymSpec.pos.z) : null;
  if (cymSpec && cymPt) {
    items.push({
      depth: cymPt.depth,
      draw: () => {
        const col = ramp(look.palette, INSTRUMENT_U[cymSpec.id]);
        const s = cymPt.scale;
        const cr = (16 + 5 * cymE) * s;

        // Boom stand to floor
        const floorPt = project(cymSpec.pos.x, STAGE_Y, cymSpec.pos.z);
        if (floorPt) {
          g.strokeStyle = col;
          g.globalAlpha = 0.2 + 0.4 * cymE;
          g.lineWidth = 1.5;
          g.beginPath();
          g.moveTo(cymPt.x, cymPt.y);
          g.lineTo(floorPt.x, floorPt.y);
          g.stroke();
        }

        // Tilted cymbal disc
        g.globalCompositeOperation = "lighter";
        const cymGrad = g.createRadialGradient(
          cymPt.x,
          cymPt.y,
          cr * 0.1,
          cymPt.x,
          cymPt.y,
          cr * 1.3,
        );
        cymGrad.addColorStop(0, "#ffffff");
        cymGrad.addColorStop(0.4, col);
        cymGrad.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = cymGrad;
        g.globalAlpha = clamp(0.9 * cymE, 0, 0.9);
        g.beginPath();
        g.ellipse(cymPt.x, cymPt.y, cr * 1.2, cr * 0.38, -Math.PI * 0.15, 0, Math.PI * 2);
        g.fill();

        g.globalCompositeOperation = "source-over";
        g.strokeStyle = col;
        g.lineWidth = clamp(1.8 * s, 1, 3);
        g.globalAlpha = 0.3 + 0.6 * cymE;
        g.beginPath();
        g.ellipse(cymPt.x, cymPt.y, cr * 1.2, cr * 0.38, -Math.PI * 0.15, 0, Math.PI * 2);
        g.stroke();

        // Sparkling air glints (golden micro-stars cascading)
        if (cymE > 0.25 && !still) {
          for (let sp = 0; sp < 4; sp++) {
            const spPhase = (t * 2 + sp * 0.25) % 1;
            const spX = cymPt.x + Math.sin(sp * 2.3) * 22 * s;
            const spY = cymPt.y + spPhase * 25 * s;
            g.fillStyle = "#ffffff";
            g.globalAlpha = (1 - spPhase) * 0.75;
            g.beginPath();
            g.arc(spX, spY, 1.2 * s, 0, Math.PI * 2);
            g.fill();
          }
        }
        g.globalAlpha = 1;
      },
    });
  }

  // 5. Sort 3D elements back-to-front and draw
  items.sort((a, b) => b.depth - a.depth);
  for (const item of items) {
    item.draw();
  }

  // 6. Tags floating over each instrument, nearest first; a tag that would cover one already placed moves up
  if (look.hud && H > 160) {
    g.font = MONO;
    g.textAlign = "center";
    const tagH = 16;
    const placed: { x: number; y: number; w: number }[] = [];
    const tags = INSTRUMENT_SPECS.flatMap((specItem, idx) => {
      const at = project(specItem.pos.x, specItem.pos.y - specItem.top, specItem.pos.z);
      return at ? [{ specItem, idx, at }] : [];
    }).sort((a, b) => a.at.depth - b.at.depth);
    for (const { specItem, idx, at } of tags) {
      const e = energies[idx] ?? 0;
      const col = ramp(look.palette, INSTRUMENT_U[specItem.id]);
      const label = W < 560 ? specItem.short : `${specItem.short} · ${specItem.freqLabel}`;
      const tagW = g.measureText(label).width + 12;
      const tx = clamp(at.x, tagW / 2 + 4, W - tagW / 2 - 4);
      let ty = at.y - tagH / 2 - 4;
      for (let tries = 0; tries < 8; tries++) {
        const hit = placed.find(
          (p) => Math.abs(p.x - tx) < (p.w + tagW) / 2 + 4 && Math.abs(p.y - ty) < tagH + 3,
        );
        if (!hit) break;
        ty = hit.y - tagH - 3;
      }
      if (ty < 26 || ty > H - 24) continue;
      placed.push({ x: tx, y: ty, w: tagW });

      // Translucent pill background
      g.fillStyle = "rgba(0, 0, 0, 0.65)";
      g.strokeStyle = col;
      g.lineWidth = 1;
      // a silent instrument's tag stays in the background
      g.globalAlpha = 0.4 + 0.45 * Math.min(1, e * 2);
      g.beginPath();
      g.roundRect(tx - tagW / 2, ty - tagH / 2, tagW, tagH, 4);
      g.fill();
      g.stroke();

      // Text label
      g.fillStyle = look.text ?? "#ffffff";
      g.globalAlpha = 0.5 + 0.45 * Math.min(1, e * 2);
      g.fillText(label, tx, ty + 3.5);

      // Mini level meter line at the bottom of the badge
      if (e > 0.05) {
        g.fillStyle = col;
        g.globalAlpha = 0.85;
        g.fillRect(tx - tagW / 2 + 4, ty + tagH / 2 - 2, (tagW - 8) * e, 1.5);
      }
    }
    g.globalAlpha = 1;
  }

  // 7. 2D HUD Overlays in screen space
  if (!look.hud) return;
  g.font = MONO;
  g.textAlign = "left";
  g.fillStyle = look.muted ?? "#a1a1aa";
  g.globalAlpha = 0.9;
  g.fillText("3D INSTRUMENTS · FREQUENCY SOUNDSTAGE", 14, HUD_TOP);

  g.textAlign = "right";
  if (W < 560) {
    // no room for both headings
  } else if (live) {
    g.fillStyle = ramp(look.palette, 0.5);
    g.fillText("● 7 FREQUENCY REGISTERS · LIVE", W - 14, HUD_TOP);
  } else {
    g.fillStyle = look.muted ?? "#a1a1aa";
    g.fillText("7 FREQUENCY REGISTERS · READY", W - 14, HUD_TOP);
  }

  // Bottom HUD: 7 Instrument Mini-Bands Strip
  if (H > 180) {
    g.textAlign = "left";
    const bottomY = H - 8;
    const itemGap = clamp(W / INSTRUMENT_SPECS.length, 45, 95);
    const startX = Math.max(12, (W - itemGap * INSTRUMENT_SPECS.length) / 2);

    for (const [idx, s] of INSTRUMENT_SPECS.entries()) {
      const e = energies[idx] ?? 0;
      const col = ramp(look.palette, INSTRUMENT_U[s.id]);
      const bx = startX + idx * itemGap;
      const barW = Math.max(20, itemGap - 12);

      g.fillStyle = e > 0.3 ? col : (look.muted ?? "#71717a");
      g.globalAlpha = 0.75;
      g.fillText(s.short, bx, bottomY - 6);

      // Mini level track
      g.fillStyle = "rgba(255, 255, 255, 0.1)";
      g.fillRect(bx, bottomY - 2, barW, 2.5);
      g.fillStyle = col;
      g.globalAlpha = 0.9;
      g.fillRect(bx, bottomY - 2, barW * e, 2.5);
    }
  }
  g.globalAlpha = 1;
}
