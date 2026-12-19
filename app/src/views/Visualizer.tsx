/**
 * The visualizers of the page's audio, on one canvas: `bars` (spectrum on a log axis with peak
 * caps, a reflection and a frequency scale), `radial` (mirrored spokes around a breathing ring
 * with the waveform inside), `ridge` (the spectrum's last seconds as receding ridgelines),
 * `spectro` (a circular spectrogram that turns once per song), `scope` (the waveform), `stereo`
 * (left and right), `space3d` (where the sound sits around the listener) and the 3D scenes of
 * `./scenes3d` (`fireworks`, `tunnel`, `terrain`, `globe`, `vortex`, `helix`, `constellation`, `instruments`). Beats
 * throw sparks. Ported from the old LRC Spectrum Player's `DRAW`.
 */
import { useEffect, useRef } from "react";
import { getPlayheadTime, getTrackDuration } from "../player/engine";
import { getTilt } from "../player/motion";
import {
  features,
  levels,
  type PaletteId,
  ramp,
  readAudio,
  sounding,
  soundfield,
  stereoInfo,
  stereoLevels,
  stereoWaveforms,
  waveform,
} from "../player/features";
import type { Visual } from "../player/sound";
import {
  drawConstellation,
  drawFireworks,
  drawGlobe,
  drawHelix,
  drawInstruments,
  drawTerrain,
  drawTunnel,
  drawVortex,
  HUD_TOP,
  newScenes,
  type Scenes,
} from "./scenes3d";

type G = CanvasRenderingContext2D;

interface Scene {
  readonly palette: PaletteId;
  /** Whether the text overlays (scales, channel names, readings) are drawn. */
  readonly hud: boolean;
  /** The theme's foreground, muted foreground and border colours, for axes and labels. */
  readonly text: string;
  readonly muted: string;
  readonly rule: string;
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const MONO = '10px ui-monospace, "DM Mono", monospace';
/** One live query, made on first use: these run many times per frame. */
let reducedQuery: MediaQueryList | null = null;
const reduced = (): boolean =>
  (reducedQuery ??= matchMedia("(prefers-reduced-motion: reduce)")).matches;

function drawBars(g: G, W: number, H: number, t: number, scene: Scene): void {
  const n = clamp(Math.round(W / 13), 28, 96);
  const L = levels(n, t);
  const padX = Math.max(12, W * 0.04);
  const scale = H > 150;
  const base = Math.round(H * (scale ? 0.76 : 0.92));
  const maxH = base - Math.max(6, H * 0.08);
  const slot = (W - padX * 2) / n;
  const bw = Math.max(2, slot * 0.66);
  g.globalCompositeOperation = "lighter";
  for (let i = 0; i < n; i++) {
    const x = padX + i * slot + (slot - bw) / 2;
    const h = Math.max(2, (L.v[i] ?? 0) * maxH);
    g.fillStyle = ramp(scene.palette, i / (n - 1));
    g.globalAlpha = 0.1;
    g.fillRect(x - bw * 0.45, base - h - 4, bw * 1.9, h + 4);
  }
  g.globalCompositeOperation = "source-over";
  for (let i = 0; i < n; i++) {
    const x = padX + i * slot + (slot - bw) / 2;
    const h = Math.max(2, (L.v[i] ?? 0) * maxH);
    g.fillStyle = ramp(scene.palette, i / (n - 1));
    g.globalAlpha = 1;
    g.beginPath();
    g.roundRect(x, base - h, bw, h, [Math.min(bw / 2, 4), Math.min(bw / 2, 4), 0, 0]);
    g.fill();
    g.globalAlpha = 0.85;
    g.fillRect(x, base - (L.pk[i] ?? 0) * maxH - 5, bw, 2);
    if (scale) {
      g.globalAlpha = 0.2;
      g.fillRect(x, base + 5, bw, h * 0.34);
    }
  }
  g.globalAlpha = 1;
  if (!scale) return;
  const fade = g.createLinearGradient(0, base + 5, 0, H);
  fade.addColorStop(0, "rgba(0,0,0,0)");
  fade.addColorStop(0.85, "rgba(0,0,0,1)");
  g.globalCompositeOperation = "destination-out";
  g.fillStyle = fade;
  g.fillRect(0, base + 5, W, H - base - 5);
  g.globalCompositeOperation = "source-over";
  g.fillStyle = scene.rule;
  g.fillRect(padX, base + 1, W - padX * 2, 1);
  if (!scene.hud) return;
  g.font = MONO;
  g.textAlign = "center";
  g.fillStyle = scene.muted;
  for (const [f, label] of [
    [60, "60 Hz"],
    [250, "250"],
    [1000, "1k"],
    [4000, "4k"],
    [12000, "12k"],
  ] as const) {
    const x = padX + (Math.log(f / 32) / Math.log(500)) * (W - padX * 2);
    g.fillRect(x, base + 2, 1, 4);
    g.fillText(label, x, base + 20);
  }
}

function drawRadial(g: G, W: number, H: number, t: number, scene: Scene): void {
  const M = 84;
  const L = levels(M, t);
  const cx = W / 2;
  const cy = H / 2;
  const m = Math.min(W, H);
  const R = m * 0.17 * (1 + features.bass * 0.22 + features.beat * 0.06);
  const maxL = m * 0.28;
  const rot = reduced() ? 0 : t * 0.05;
  g.lineCap = "round";
  g.lineWidth = Math.max(2, ((Math.PI * R) / M) * 0.6);
  for (let i = 0; i < M; i++) {
    const a0 = ((i + 0.5) / M) * Math.PI;
    const len = 3 + (L.v[i] ?? 0) * maxL;
    g.strokeStyle = ramp(scene.palette, i / (M - 1));
    for (const side of [1, -1]) {
      const a = -Math.PI / 2 + side * a0 + rot;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      g.beginPath();
      g.moveTo(cx + ca * (R + 7), cy + sa * (R + 7));
      g.lineTo(cx + ca * (R + 7 + len), cy + sa * (R + 7 + len));
      g.stroke();
    }
  }
  const wave = waveform();
  const live = sounding() && wave.length > 0;
  const P = 160;
  const step = Math.floor(wave.length / P);
  g.beginPath();
  for (let k = 0; k <= P; k++) {
    const a = (k / P) * Math.PI * 2;
    const v = live ? ((wave[(k % P) * step] ?? 128) - 128) / 128 : 0;
    const r = R * 0.76 + v * R * 0.4;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (k) g.lineTo(x, y);
    else g.moveTo(x, y);
  }
  g.closePath();
  g.lineWidth = 1.5;
  g.strokeStyle = scene.text;
  g.globalAlpha = 0.75;
  g.stroke();
  g.globalAlpha = 1;
}

interface AmbientDust {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
}

interface Memory {
  history: Float32Array[];
  tick: number;
  disc: HTMLCanvasElement;
  discSize: number;
  discLast: number | null;
  waterfall?: HTMLCanvasElement;
  waterfallW?: number;
  waterfallH?: number;
  sparks: { x: number; y: number; vx: number; vy: number; life: number; r: number; c: string }[];
  ambientDust?: AmbientDust[];
  /** What the scenes of `./scenes3d` keep between frames. */
  scenes?: Scenes;
  /** Shockwave rings emitted on beats for nebula/kaleido. */
  rings?: { r: number; life: number; u: number }[];
  /** Fixed deterministic starfield positions (0..1) so frames allocate nothing. */
  stars?: { x: number; y: number; s: number; p: number; u: number }[];
}

function drawRidge(g: G, W: number, H: number, t: number, scene: Scene, memory: Memory): void {
  const n = 56;
  const rows = 34;
  const L = levels(n, t);
  if (++memory.tick % 3 === 0 || memory.history.length === 0) {
    memory.history.unshift(Float32Array.from(L.v));
    if (memory.history.length > rows) memory.history.pop();
  }
  const front = H * 0.9;
  const depth = H * 0.6;
  for (let j = memory.history.length - 1; j >= 0; j--) {
    const k = j / rows;
    const y0 = front - k * depth;
    const w = W * (0.92 - k * 0.36);
    const x0 = (W - w) / 2;
    const amp = H * 0.3 * (1 - k * 0.5);
    const row = j === 0 ? L.v : (memory.history[j] ?? L.v);
    g.beginPath();
    g.moveTo(x0, y0);
    for (let i = 0; i < n; i++) g.lineTo(x0 + ((i + 0.5) / n) * w, y0 - (row[i] ?? 0) * amp);
    g.lineTo(x0 + w, y0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = "destination-out";
    g.fill();
    g.globalCompositeOperation = "source-over";
    const gradient = g.createLinearGradient(x0, 0, x0 + w, 0);
    gradient.addColorStop(0, ramp(scene.palette, 0));
    gradient.addColorStop(0.5, ramp(scene.palette, 0.5));
    gradient.addColorStop(1, ramp(scene.palette, 1));
    g.strokeStyle = gradient;
    g.globalAlpha = 0.1 + 0.9 * Math.pow(1 - k, 1.6);
    g.lineWidth = j === 0 ? 2 : 1.2;
    g.lineJoin = "round";
    g.stroke();
  }
  g.globalAlpha = 1;
}

function drawSpectro(g: G, W: number, H: number, t: number, scene: Scene, memory: Memory): void {
  const n = 64;
  const L = levels(n, t);
  const dpr = Math.min(2, devicePixelRatio || 1);
  const d = Math.max(60, Math.min(W, H) - 8);
  const size = Math.floor(d * dpr);
  if (memory.discSize !== size) {
    memory.disc.width = memory.disc.height = size;
    memory.discSize = size;
    memory.discLast = null;
  }
  const sg = memory.disc.getContext("2d");
  if (!sg) return;
  const c = size / 2;
  const r0 = size * 0.13;
  const r1 = size * 0.485;
  const bw = (r1 - r0) / n;
  const duration = getTrackDuration();
  const pos = duration ? getPlayheadTime() / duration : 0;
  const a = -Math.PI / 2 + pos * Math.PI * 2;
  if (sounding()) {
    let a0 = memory.discLast;
    if (a0 === null || a < a0 || a - a0 > 0.15) a0 = a - 0.008;
    sg.globalCompositeOperation = "destination-out";
    sg.globalAlpha = 1;
    sg.beginPath();
    sg.moveTo(c, c);
    sg.arc(c, c, r1 + bw, a0, a + 0.004);
    sg.closePath();
    sg.fill();
    sg.globalCompositeOperation = "source-over";
    sg.lineWidth = bw + 0.7;
    for (let i = 0; i < n; i++) {
      const v = L.v[i] ?? 0;
      if (v < 0.03) continue;
      sg.strokeStyle = ramp(scene.palette, v);
      sg.globalAlpha = Math.min(1, v * 1.5);
      sg.beginPath();
      sg.arc(c, c, r0 + (i + 0.5) * bw, a0, a + 0.004);
      sg.stroke();
    }
    memory.discLast = a;
  } else memory.discLast = null;
  const cx = W / 2;
  const cy = H / 2;
  const R0 = r0 / dpr;
  const R1 = r1 / dpr;
  g.drawImage(memory.disc, cx - d / 2, cy - d / 2, d, d);
  g.strokeStyle = scene.rule;
  g.lineWidth = 1;
  for (const r of [R0, R1]) {
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.stroke();
  }
  g.strokeStyle = scene.text;
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(cx + Math.cos(a) * R0, cy + Math.sin(a) * R0);
  g.lineTo(cx + Math.cos(a) * (R1 + 5), cy + Math.sin(a) * (R1 + 5));
  g.stroke();
}

function drawScope(g: G, W: number, H: number, _t: number, scene: Scene): void {
  const wave = waveform();
  const live = sounding() && wave.length > 0;
  const gradient = g.createLinearGradient(0, 0, W, 0);
  gradient.addColorStop(0, ramp(scene.palette, 0));
  gradient.addColorStop(0.5, ramp(scene.palette, 0.5));
  gradient.addColorStop(1, ramp(scene.palette, 1));
  g.strokeStyle = gradient;
  g.lineWidth = 2;
  g.lineJoin = "round";
  g.beginPath();
  for (let x = 0; x <= W; x += 2) {
    const sample = live ? (wave[Math.floor((x / W) * (wave.length - 1))] ?? 128) : 128;
    const y = H / 2 + ((sample - 128) / 128) * H * 0.45;
    if (x === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.stroke();
}

/** Sparks thrown on each detected beat. */
function drawSparks(g: G, W: number, H: number, dt: number, scene: Scene, memory: Memory): void {
  const { sparks } = memory;
  if (features.hit && sparks.length < 160) {
    for (let i = 0; i < 16; i++) {
      const u = Math.random();
      sparks.push({
        x: u * W,
        y: H * (0.55 + Math.random() * 0.25),
        vx: (Math.random() - 0.5) * 30,
        vy: -(50 + Math.random() * 130),
        life: 1,
        r: 1 + Math.random() * 1.8,
        c: ramp(scene.palette, u),
      });
    }
  }
  g.globalCompositeOperation = "lighter";
  for (let i = sparks.length - 1; i >= 0; i--) {
    const p = sparks[i];
    if (!p) continue;
    p.life -= dt * 0.8;
    if (p.life <= 0) {
      sparks.splice(i, 1);
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy *= 0.985;
    g.globalAlpha = p.life * 0.8;
    g.fillStyle = p.c;
    g.beginPath();
    g.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = "source-over";
}

function drawStereo(g: G, W: number, H: number, t: number, scene: Scene): void {
  const n = clamp(Math.round(W / 14), 24, 64);
  const { left: L, right: R } = stereoLevels(n, t);
  const { left: wL, right: wR } = stereoWaveforms();
  const info = stereoInfo();
  const live = sounding();

  const padX = Math.max(14, W * 0.04);
  const cy = Math.round(H / 2);
  const maxH = Math.max(16, (cy - 22) * 0.88);
  const slot = (W - padX * 2) / n;
  const bw = Math.max(2, slot * 0.62);

  if (scene.hud) {
    // Top/bottom headers & indicators
    g.font = MONO;
    g.textAlign = "left";
    g.fillStyle = scene.muted;
    g.fillText("LEFT CH 1", padX, HUD_TOP);
    g.fillText("RIGHT CH 2", padX, H - 6);

    // Stereo status badge & balance in center/right
    g.textAlign = "right";
    if (live) {
      if (info.isStereo) {
        g.fillStyle = ramp(scene.palette, 0.7);
        g.fillText(`STEREO · ${Math.round(info.width * 100)}% WIDTH`, W - padX, HUD_TOP);
      } else {
        g.fillStyle = scene.muted;
        g.fillText("MONO · PHASE ALIGNED", W - padX, HUD_TOP);
      }
    } else {
      g.fillStyle = scene.muted;
      g.fillText("L / R CHANNELS", W - padX, HUD_TOP);
    }
  }

  // Draw Center divider rule
  g.fillStyle = scene.rule;
  g.fillRect(padX, cy - 1, W - padX * 2, 2);

  // Pan balance dot on center divider: [-1..1]
  const panX = cy ? W / 2 + info.pan * (W * 0.15) : W / 2;
  g.fillStyle = ramp(scene.palette, 0.5);
  g.beginPath();
  g.arc(panX, cy, 3, 0, Math.PI * 2);
  g.fill();

  // Subtle background waveforms for L and R
  if (live && wL.length > 0) {
    g.lineWidth = 1;
    g.globalAlpha = 0.22;
    // Left waveform in top half
    g.strokeStyle = ramp(scene.palette, 0.2);
    g.beginPath();
    for (let x = padX; x <= W - padX; x += 3) {
      const idx = Math.floor(((x - padX) / (W - padX * 2)) * (wL.length - 1));
      const s = ((wL[idx] ?? 128) - 128) / 128;
      const y = cy / 2 + 5 + s * (cy * 0.35);
      if (x === padX) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();

    // Right waveform in bottom half
    g.strokeStyle = ramp(scene.palette, 0.8);
    g.beginPath();
    for (let x = padX; x <= W - padX; x += 3) {
      const idx = Math.floor(((x - padX) / (W - padX * 2)) * (wR.length - 1));
      const s = ((wR[idx] ?? 128) - 128) / 128;
      const y = cy + (H - cy) / 2 + s * ((H - cy) * 0.35);
      if (x === padX) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
    g.globalAlpha = 1;
  }

  // Draw Left Channel bars (growing upwards from cy - 4)
  const baseL = cy - 4;
  for (let i = 0; i < n; i++) {
    const x = padX + i * slot + (slot - bw) / 2;
    const h = Math.max(2, (L.v[i] ?? 0) * maxH);
    g.fillStyle = ramp(scene.palette, (i / (n - 1)) * 0.6);
    g.fillRect(x, baseL - h, bw, h);
    // Peak cap
    g.globalAlpha = 0.85;
    g.fillRect(x, baseL - (L.pk[i] ?? 0) * maxH - 2, bw, 2);
    g.globalAlpha = 1;
  }

  // Draw Right Channel bars (growing downwards from cy + 4)
  const baseR = cy + 4;
  for (let i = 0; i < n; i++) {
    const x = padX + i * slot + (slot - bw) / 2;
    const h = Math.max(2, (R.v[i] ?? 0) * maxH);
    g.fillStyle = ramp(scene.palette, 0.4 + (i / (n - 1)) * 0.6);
    g.fillRect(x, baseR, bw, h);
    // Peak cap
    g.globalAlpha = 0.85;
    g.fillRect(x, baseR + (R.pk[i] ?? 0) * maxH, bw, 2);
    g.globalAlpha = 1;
  }

  if (!scene.hud) return;
  // Frequency tick labels in center
  g.font = MONO;
  g.textAlign = "center";
  g.fillStyle = scene.muted;
  for (const [f, label] of [
    [60, "60"],
    [250, "250"],
    [1000, "1k"],
    [4000, "4k"],
    [12000, "12k"],
  ] as const) {
    const x = padX + (Math.log(f / 32) / Math.log(500)) * (W - padX * 2);
    g.fillRect(x, cy - 3, 1, 6);
    g.fillText(label, x, cy + (H > 220 ? 14 : -6));
  }
}

/**
 * The sound around the listener's place (the middle of the floor rings), seen from behind: an orb wherever the stereo field holds sound
 * (`soundfield`), on a sphere with the front ahead, diffuse sound overhead and opposed channels behind.
 */
function drawSpace3D(g: G, W: number, H: number, t: number, scene: Scene, memory: Memory): void {
  const { left: L, right: R } = stereoLevels(32, t);
  const info = stereoInfo();
  const live = sounding();

  const cx = W / 2;
  const cy = H / 2 + (H > 200 ? 10 : 0);
  const scale3d = Math.min(W / 420, H / 250);
  const fov = 340 * scale3d;
  const camDist = 380 * scale3d;

  // 3D camera: behind and above the listener, swaying slowly, so the listener's left stays on the left
  const camPitch = 0.32 + (reduced() ? 0 : 0.04 * Math.sin(t * 0.35));
  const camYaw = reduced() ? 0.3 : 0.45 * Math.sin(t * 0.18);
  const cosP = Math.cos(camPitch);
  const sinP = Math.sin(camPitch);
  const cosY = Math.cos(camYaw);
  const sinY = Math.sin(camYaw);

  interface Pt3D {
    px: number;
    py: number;
    depth: number;
    scale: number;
  }

  const project = (x: number, y: number, z: number): Pt3D | null => {
    const sx = x * scale3d;
    const sy = y * scale3d;
    const sz = z * scale3d;
    // Rotate around Y (yaw)
    const x1 = sx * cosY - sz * sinY;
    const z1 = sx * sinY + sz * cosY;
    // Rotate around X (pitch)
    const y2 = sy * cosP - z1 * sinP;
    const z2 = sy * sinP + z1 * cosP;
    const depth = z2 + camDist;
    if (depth < 20) return null;
    const scale = fov / depth;
    return { px: cx + x1 * scale, py: cy + y2 * scale, depth, scale };
  };

  // Spatial color mapper: rich neon magenta/cyan on default aurora, or palette ramp
  const spatialColor = (u: number): string => {
    if (scene.palette === "aurora") {
      const SPATIAL_RAMP = [
        "#ff1a8c",
        "#ff3399",
        "#d033ff",
        "#8a2be2",
        "#00d4ff",
        "#00f0ff",
        "#39ff14",
      ];
      const idx = Math.min(
        SPATIAL_RAMP.length - 1,
        Math.max(0, Math.floor(u * SPATIAL_RAMP.length)),
      );
      return SPATIAL_RAMP[idx] ?? "#ff1a8c";
    }
    return ramp(scene.palette, u);
  };

  // Real-time channel and bass energies
  const leftVal = live
    ? clamp(((L.v[2] ?? 0.1) * 0.4 + (L.v[8] ?? 0.1) * 0.4 + (L.v[16] ?? 0.1) * 0.2) * 1.4, 0, 1)
    : 0.15 + 0.1 * Math.sin(t * 1.8);
  const rightVal = live
    ? clamp(((R.v[2] ?? 0.1) * 0.4 + (R.v[8] ?? 0.1) * 0.4 + (R.v[16] ?? 0.1) * 0.2) * 1.4, 0, 1)
    : 0.15 + 0.1 * Math.cos(t * 1.8);
  const bassVal = live
    ? clamp(features.bass * 1.4 + features.beat * 0.4, 0, 1)
    : 0.12 + 0.08 * Math.sin(t * 2);

  // Where the sound is: each place of the stereo field on the sphere around the head. Level
  // difference turns it left or right; phase difference lifts it from the front, over the head
  // (diffuse sound), to behind (opposed channels). Louder is nearer.
  const sources = soundfield(t)
    .filter((place) => place.energy > 0.06)
    .map((place) => {
      const turn = place.pan * 1.4;
      const lift = place.phase * Math.PI;
      const reach = 130 - 50 * place.energy;
      return {
        x: Math.sin(turn) * reach,
        y: -Math.cos(turn) * Math.sin(lift) * reach - 4,
        z: Math.cos(turn) * Math.cos(lift) * reach,
        energy: place.energy,
        u: (place.pan + 1) / 2,
      };
    });

  // Ambient micro-dust particles
  const ambient = (memory.ambientDust ??= Array.from({ length: 24 }, () => ({
    x: (Math.random() - 0.5) * 220,
    y: (Math.random() - 0.5) * 110 - 15,
    z: (Math.random() - 0.5) * 180 + 30,
    vx: (Math.random() - 0.5) * 0.35,
    vy: (Math.random() - 0.5) * 0.25,
    vz: (Math.random() - 0.5) * 0.35,
    size: 0.7 + Math.random() * 0.8,
  })));
  for (const d of ambient) {
    d.x += d.vx + (live ? info.pan * 0.2 : 0);
    d.y += d.vy - (live ? features.high * 0.2 : 0);
    d.z += d.vz;
    if (d.x < -120) d.x = 120;
    else if (d.x > 120) d.x = -120;
    if (d.y < -90) d.y = 45;
    else if (d.y > 45) d.y = -90;
    if (d.z < -40) d.z = 160;
    else if (d.z > 160) d.z = -40;
  }

  interface RenderItem {
    depth: number;
    draw: () => void;
  }
  const items: RenderItem[] = [];

  // 1. Acoustic Dome and Soundstage Floor Rings (Image 1 & 2)
  const floorDepth = (project(0, 52, 0)?.depth ?? camDist) + 20;
  items.push({
    depth: floorDepth,
    draw: () => {
      // Concentric floor rings
      for (const rad of [75, 120, 150]) {
        g.beginPath();
        let started = false;
        for (let a = 0; a <= 36; a++) {
          const ang = (a / 36) * Math.PI * 2;
          const pt = project(Math.cos(ang) * rad, 52, Math.sin(ang) * rad);
          if (!pt) continue;
          if (!started) {
            g.moveTo(pt.px, pt.py);
            started = true;
          } else {
            g.lineTo(pt.px, pt.py);
          }
        }
        if (started) {
          g.strokeStyle = scene.rule;
          g.globalAlpha = rad === 120 ? 0.25 : 0.12;
          g.lineWidth = 1;
          g.stroke();
        }
      }

      // Translucent dome ceiling arches
      for (const domeY of [-30, -75]) {
        const rad = domeY === -30 ? 125 : 85;
        g.beginPath();
        let started = false;
        for (let a = 0; a <= 36; a++) {
          const ang = (a / 36) * Math.PI * 2;
          const pt = project(Math.cos(ang) * rad, domeY, Math.sin(ang) * rad);
          if (!pt) continue;
          if (!started) {
            g.moveTo(pt.px, pt.py);
            started = true;
          } else {
            g.lineTo(pt.px, pt.py);
          }
        }
        if (started) {
          g.strokeStyle = spatialColor(0.5);
          g.globalAlpha = 0.08 + (live ? features.high * 0.12 : 0.04);
          g.lineWidth = 1;
          g.stroke();
        }
      }

      // Subwoofer bass shockwave on floor (expanding ripple from LFE)
      if (bassVal > 0.12) {
        const shockPhase = (t * 1.5) % 1.0;
        const shockRad = 20 + shockPhase * 130;
        g.beginPath();
        let started = false;
        for (let a = 0; a <= 32; a++) {
          const ang = (a / 32) * Math.PI * 2;
          const pt = project(Math.cos(ang) * shockRad, 52, Math.sin(ang) * shockRad);
          if (!pt) continue;
          if (!started) {
            g.moveTo(pt.px, pt.py);
            started = true;
          } else {
            g.lineTo(pt.px, pt.py);
          }
        }
        if (started) {
          g.strokeStyle = spatialColor(0.02);
          g.globalAlpha = (1 - shockPhase) * bassVal * 0.55;
          g.lineWidth = 2;
          g.stroke();
        }
      }
      g.globalAlpha = 1;
    },
  });

  // 2. Sound sources: a glowing orb where each sound sits, larger and nearer the louder it is
  for (const source of sources) {
    const pt = project(source.x, source.y, source.z);
    if (!pt) continue;
    items.push({
      depth: pt.depth,
      draw: () => {
        const e = source.energy;
        const col = spatialColor(source.u);
        const baseR = (5 + 15 * e) * pt.scale;
        const bloomR = baseR * (2.4 + 1.2 * e);

        g.globalCompositeOperation = "lighter";
        const bloom = g.createRadialGradient(pt.px, pt.py, baseR * 0.3, pt.px, pt.py, bloomR);
        bloom.addColorStop(0, col);
        bloom.addColorStop(0.4, col);
        bloom.addColorStop(1, "rgba(0, 0, 0, 0)");
        g.fillStyle = bloom;
        g.globalAlpha = Math.min(0.8, 0.25 + 0.6 * e);
        g.beginPath();
        g.arc(pt.px, pt.py, bloomR, 0, Math.PI * 2);
        g.fill();

        g.globalCompositeOperation = "source-over";
        const body = g.createRadialGradient(
          pt.px - baseR * 0.3,
          pt.py - baseR * 0.35,
          baseR * 0.05,
          pt.px,
          pt.py,
          baseR,
        );
        body.addColorStop(0, "#ffffff");
        body.addColorStop(0.2, "#ffffff");
        body.addColorStop(0.6, col);
        body.addColorStop(1, col);
        g.fillStyle = body;
        g.globalAlpha = Math.min(1, 0.55 + 0.6 * e);
        g.beginPath();
        g.arc(pt.px, pt.py, baseR, 0, Math.PI * 2);
        g.fill();

        // wavefronts leaving a loud source
        if (e > 0.3 && !reduced()) {
          g.strokeStyle = col;
          g.lineWidth = 1.2;
          for (const offset of [0, 0.5]) {
            const phase = (t * 1.3 + source.u * 3 + offset) % 1;
            g.globalAlpha = (1 - phase) * e * 0.5;
            g.beginPath();
            g.arc(pt.px, pt.py, baseR * (1.2 + phase * 1.8), 0, Math.PI * 2);
            g.stroke();
          }
        }
        g.globalAlpha = 1;
      },
    });
  }

  // 3. Which way the listener faces, on the floor ring
  if (scene.hud && H > 180) {
    for (const [text, x, z] of [
      ["FRONT", 0, 150],
      ["L", -150, 0],
      ["R", 150, 0],
      ["BEHIND", 0, -150],
    ] as const) {
      const pt = project(x, 52, z);
      // not over the stats line at the bottom
      if (!pt || pt.py > H - 22) continue;
      items.push({
        depth: pt.depth,
        draw: () => {
          g.font = MONO;
          g.textAlign = "center";
          g.fillStyle = scene.muted;
          g.globalAlpha = 0.6;
          g.fillText(text, pt.px, pt.py);
          g.globalAlpha = 1;
        },
      });
    }
  }

  // 5. Ambient Micro-particles (Dust / Stars in sound space)
  for (const d of ambient) {
    const pt = project(d.x, d.y, d.z);
    if (!pt) continue;
    items.push({
      depth: pt.depth,
      draw: () => {
        const s = pt.scale;
        const r = Math.max(0.7, d.size * s);
        const alpha = clamp(
          0.15 + 0.3 * Math.sin(t * 2.5 + d.x) + (live ? features.high * 0.2 : 0),
          0,
          0.6,
        );
        g.fillStyle = spatialColor(0.5);
        g.globalAlpha = alpha;
        g.beginPath();
        g.arc(pt.px, pt.py, r, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = 1;
      },
    });
  }

  // 6. Draw 3D elements sorted back-to-front
  items.sort((a, b) => b.depth - a.depth);
  for (const item of items) {
    item.draw();
  }

  if (!scene.hud) return;
  // 7. 2D Spatial Audio HUD Overlay
  g.font = MONO;
  g.textAlign = "left";
  g.fillStyle = scene.muted;
  g.fillText("SPATIAL 3D SOUNDFIELD", 14, HUD_TOP);

  g.textAlign = "right";
  if (live) {
    if (info.isStereo) {
      g.fillStyle = spatialColor(0.2);
      g.fillText(`● 3D IMMERSIVE SPACE · ${Math.round(info.width * 100)}% WIDTH`, W - 14, HUD_TOP);
    } else {
      g.fillStyle = scene.muted;
      g.fillText("○ 3D MONO SOURCE · CENTERED", W - 14, HUD_TOP);
    }
  } else {
    g.fillStyle = scene.muted;
    g.fillText("3D SOUNDFIELD · LISTENER TRACKING", W - 14, HUD_TOP);
  }

  // Bottom HUD: Stereo metrics
  g.textAlign = "left";
  const bottomY = H - 8;
  const panLabel =
    Math.abs(info.pan) < 0.05
      ? "PAN: C"
      : info.pan < 0
        ? `PAN: L ${Math.round(-info.pan * 100)}%`
        : `PAN: R ${Math.round(info.pan * 100)}%`;
  const stats = [
    `L ${Math.round(leftVal * 100)}%`,
    panLabel,
    `R ${Math.round(rightVal * 100)}%`,
    `WIDTH ${Math.round(info.width * 100)}%`,
    `${String(sources.length)} ${sources.length === 1 ? "SOURCE" : "SOURCES"}`,
  ];
  let curX = 14;
  for (const [idx, text] of stats.entries()) {
    g.fillStyle = idx === 1 ? spatialColor(0.5) : scene.muted;
    g.globalAlpha = 0.8;
    g.fillText(text, curX, bottomY);
    curX += g.measureText(text).width + 12;
  }
  g.globalAlpha = 1;
}

/** Botanical radial harmonic petals inspired by ChloroFil: organic layered bloom pulsing with frequency bands. */
function drawChlorofil(g: G, W: number, H: number, t: number, scene: Scene): void {
  const n = 48;
  const L = levels(n, t);
  const cx = W / 2;
  const cy = H / 2;
  const minDim = Math.min(W, H);
  const baseR = minDim * 0.14;
  const maxR = minDim * 0.43;
  const layers = 3;
  const spin = reduced() ? 0 : t * 0.16;

  // Soft ambient halo
  const halo = g.createRadialGradient(cx, cy, baseR * 0.3, cx, cy, maxR * 1.12);
  halo.addColorStop(0, ramp(scene.palette, 0.55));
  halo.addColorStop(1, "rgba(0,0,0,0)");
  g.save();
  g.globalAlpha = 0.08 + features.beat * 0.08;
  g.fillStyle = halo;
  g.beginPath();
  g.arc(cx, cy, maxR * 1.12, 0, Math.PI * 2);
  g.fill();
  g.restore();

  // Concentric botanical harmonic rings
  for (let layer = layers - 1; layer >= 0; layer--) {
    const k = layer / (layers - 1 || 1);
    const petals = 6 + layer * 4;
    const radiusScale = 0.62 + k * 0.38;
    const rot = spin * (layer % 2 === 0 ? 1 : -0.65) + layer * 0.45;
    g.beginPath();
    const steps = 160;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const angle = u * Math.PI * 2 + rot;
      const bandIdx = Math.min(n - 1, Math.floor(Math.abs(Math.sin(u * Math.PI * petals)) * (n - 1)));
      const amp = L.v[bandIdx] ?? 0;
      const petalWave = Math.pow(0.5 + 0.5 * Math.cos(u * Math.PI * 2 * petals), 1.4);
      const r = baseR * radiusScale + (maxR - baseR) * radiusScale * (0.28 + petalWave * 0.48) * (0.26 + amp * 0.92 + features.beat * 0.14);
      const x = cx + Math.cos(angle) * r;
      const y = cy + Math.sin(angle) * r;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
    const grad = g.createRadialGradient(cx, cy, baseR * 0.25, cx, cy, maxR);
    grad.addColorStop(0, ramp(scene.palette, k * 0.4));
    grad.addColorStop(1, ramp(scene.palette, 0.35 + k * 0.65));
    g.fillStyle = grad;
    g.globalAlpha = 0.11 + (1 - k) * 0.08;
    g.fill();
    g.strokeStyle = ramp(scene.palette, 0.2 + k * 0.75);
    g.lineWidth = 1.5 - k * 0.35;
    g.globalAlpha = 0.72 - k * 0.18;
    g.stroke();
  }

  // Delicate radial vein spokes on the inner ring
  const spokes = 24;
  g.globalAlpha = 0.35;
  g.lineWidth = 1;
  for (let i = 0; i < spokes; i++) {
    const u = i / spokes;
    const angle = u * Math.PI * 2 + spin * 0.5;
    const amp = L.v[Math.floor(u * (n - 1))] ?? 0;
    const r0 = baseR * 0.55;
    const r1 = r0 + minDim * (0.04 + amp * 0.16);
    g.strokeStyle = ramp(scene.palette, u);
    g.beginPath();
    g.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0);
    g.lineTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
    g.stroke();
  }

  // Crisp center nucleus
  const coreR = baseR * (0.42 + features.bass * 0.16 + features.beat * 0.08);
  g.globalAlpha = 0.9;
  g.strokeStyle = ramp(scene.palette, 0.95);
  g.lineWidth = 1.6;
  g.beginPath();
  g.arc(cx, cy, coreR, 0, Math.PI * 2);
  g.stroke();
  g.globalAlpha = 0.18;
  g.fillStyle = ramp(scene.palette, 0.65);
  g.fill();
  g.globalAlpha = 1;

  if (scene.hud && minDim > 160) {
    g.font = MONO;
    g.fillStyle = scene.muted;
    g.textAlign = "center";
    g.globalAlpha = 0.75;
    g.fillText(
      `BASS ${Math.round(features.bass * 100)}  ·  MID ${Math.round(features.mid * 100)}  ·  HIGH ${Math.round(features.high * 100)}`,
      cx,
      H - 12,
    );
    g.globalAlpha = 1;
  }
}

/** Layered harmonic silk ribbons flowing across the stage with subtle spectral fill. */
function drawRibbon(g: G, W: number, H: number, t: number, scene: Scene): void {
  const n = 48;
  const L = levels(n, t);
  const wv = waveform();
  const layers = 5;
  const midY = H * 0.5;
  const ampScale = H * 0.34;
  const phase = reduced() ? 0 : t * 1.15;

  // Baseline hairline
  g.fillStyle = scene.rule;
  g.globalAlpha = 0.45;
  g.fillRect(0, midY, W, 1);

  for (let layer = 0; layer < layers; layer++) {
    const k = layer / (layers - 1);
    const freq = 1.4 + layer * 0.55;
    const speed = (layer % 2 === 0 ? 1 : -0.8) * (0.6 + k * 0.5);
    const points = 96;

    g.beginPath();
    for (let i = 0; i <= points; i++) {
      const u = i / points;
      const env = Math.sin(u * Math.PI); // taper edges gracefully
      const specIdx = Math.min(n - 1, Math.floor(u * (n - 1)));
      const specVal = L.v[specIdx] ?? 0;
      const waveIdx = wv.length > 0 ? Math.min(wv.length - 1, Math.floor(u * (wv.length - 1))) : 0;
      const waveVal = wv.length > 0 ? ((wv[waveIdx] ?? 128) - 128) / 128 : 0;
      const harmonic =
        Math.sin(u * Math.PI * 2 * freq + phase * speed + layer * 0.9) * (0.18 + specVal * 0.85) +
        waveVal * (0.45 - k * 0.15);
      const y = midY + harmonic * ampScale * (0.45 + 0.55 * env) * (0.55 + k * 0.45);
      const x = u * W;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }

    const grad = g.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, ramp(scene.palette, k * 0.25));
    grad.addColorStop(0.5, ramp(scene.palette, 0.35 + k * 0.45));
    grad.addColorStop(1, ramp(scene.palette, Math.min(1, 0.65 + k * 0.35)));

    g.strokeStyle = grad;
    g.lineWidth = layer === 0 ? 2.4 : 1.5;
    g.lineJoin = "round";
    g.globalAlpha = 0.35 + (1 - k) * 0.6;
    g.stroke();

    // Soft translucent ribbon body toward baseline
    g.lineTo(W, midY);
    g.lineTo(0, midY);
    g.closePath();
    g.fillStyle = grad;
    g.globalAlpha = 0.045 + (1 - k) * 0.04;
    g.fill();
  }
  g.globalAlpha = 1;
}

/** Stereo X–Y Lissajous phase goniometer showing left/right correlation and stereo width. */
function drawLissajous(g: G, W: number, H: number, _t: number, scene: Scene): void {
  const { left, right } = stereoWaveforms();
  const info = stereoInfo();
  const cx = W / 2;
  const cy = H / 2;
  const r = Math.min(W, H) * 0.41;

  // Hairline rotated M/S axes (+45° L, -45° R)
  g.strokeStyle = scene.rule;
  g.lineWidth = 1;
  g.globalAlpha = 0.45;
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.moveTo(cx - r, cy);
  g.lineTo(cx + r, cy);
  g.moveTo(cx, cy - r);
  g.lineTo(cx, cy + r);
  const d = r * Math.SQRT1_2;
  g.moveTo(cx - d, cy - d);
  g.lineTo(cx + d, cy + d);
  g.moveTo(cx + d, cy - d);
  g.lineTo(cx - d, cy + d);
  g.stroke();

  const len = Math.min(left.length, right.length);
  if (len > 2) {
    const grad = g.createLinearGradient(cx - r, cy + r, cx + r, cy - r);
    grad.addColorStop(0, ramp(scene.palette, 0.1));
    grad.addColorStop(0.5, ramp(scene.palette, 0.55));
    grad.addColorStop(1, ramp(scene.palette, 0.95));

    // Faint glow pass
    g.save();
    g.globalCompositeOperation = "lighter";
    g.strokeStyle = grad;
    g.lineWidth = 3.2;
    g.globalAlpha = 0.22;
    g.beginPath();
    const step = Math.max(1, Math.floor(len / 512));
    for (let i = 0; i < len; i += step) {
      const l = ((left[i] ?? 128) - 128) / 128;
      const rr = ((right[i] ?? 128) - 128) / 128;
      // Rotate 45° so mono sits vertically along M axis, stereo spreads horizontally along S axis
      const x = cx + (rr - l) * Math.SQRT1_2 * r * 1.35;
      const y = cy - (l + rr) * Math.SQRT1_2 * r * 1.35;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
    g.restore();

    // Crisp trace pass
    g.strokeStyle = grad;
    g.lineWidth = 1.4;
    g.globalAlpha = 0.95;
    g.stroke();
  }

  if (scene.hud && Math.min(W, H) > 150) {
    g.font = MONO;
    g.fillStyle = scene.muted;
    g.globalAlpha = 0.8;
    g.textAlign = "center";
    g.fillText("M", cx, cy - r - 6);
    g.fillText("S", cx + r + 10, cy + 3);
    g.textAlign = "left";
    g.fillText("L", cx - d - 10, cy - d - 4);
    g.textAlign = "right";
    g.fillText("R", cx + d + 10, cy - d - 4);
    g.textAlign = "center";
    g.fillText(`WIDTH ${Math.round(info.width * 100)}%`, cx, H - 10);
    g.globalAlpha = 1;
  }
}

/** Scrolling horizontal spectral waterfall heatmap showing frequencies over recent time. */
function drawWaterfall(g: G, W: number, H: number, t: number, scene: Scene, memory: Memory): void {
  const n = 72;
  const L = levels(n, t);
  const wInt = Math.max(64, Math.floor(W));
  const hInt = Math.max(64, Math.floor(H));
  memory.waterfall ??= document.createElement("canvas");
  if (memory.waterfallW !== wInt || memory.waterfallH !== hInt) {
    memory.waterfall.width = wInt;
    memory.waterfall.height = hInt;
    memory.waterfallW = wInt;
    memory.waterfallH = hInt;
  }
  const wg = memory.waterfall.getContext("2d");
  if (!wg) return;

  // Shift existing spectrum left by 2px and paint newest column at the right edge.
  const shift = reduced() ? 0 : 2;
  if (shift > 0) {
    wg.drawImage(memory.waterfall, -shift, 0);
  }
  wg.clearRect(wInt - Math.max(2, shift), 0, Math.max(2, shift), hInt);

  const rowH = hInt / n;
  for (let i = 0; i < n; i++) {
    const val = L.v[i] ?? 0;
    const y = hInt - (i + 1) * rowH;
    const alpha = Math.min(1, Math.pow(val, 1.15) * 1.1);
    wg.fillStyle = ramp(scene.palette, clamp(val * 1.05, 0, 1));
    wg.globalAlpha = alpha;
    wg.fillRect(wInt - Math.max(2, shift), y, Math.max(2, shift), Math.ceil(rowH));
  }
  wg.globalAlpha = 1;

  g.drawImage(memory.waterfall, 0, 0, W, H);

  // Subtle frequency axis ticks
  if (scene.hud && H > 140) {
    g.font = MONO;
    g.fillStyle = scene.muted;
    g.textAlign = "left";
    g.globalAlpha = 0.78;
    for (const [f, label] of [
      [60, "60 Hz"],
      [250, "250"],
      [1000, "1k"],
      [4000, "4k"],
      [12000, "12k"],
    ] as const) {
      const frac = Math.log(f / 32) / Math.log(500);
      const y = H - frac * H;
      g.fillRect(0, y, 6, 1);
      g.fillText(label, 10, Math.max(10, Math.min(H - 4, y + 3)));
    }
    g.globalAlpha = 1;
  }
}

/** Deterministic lightweight starfield shared by aurora, nebula, and synthwave. */
function ensureStars(memory: Memory): readonly { x: number; y: number; s: number; p: number; u: number }[] {
  if (memory.stars) return memory.stars;
  const list: { x: number; y: number; s: number; p: number; u: number }[] = [];
  for (let i = 0; i < 64; i++) {
    const a = Math.sin(i * 12.9898) * 43758.5453;
    const b = Math.sin(i * 78.233 + 1.3) * 24634.6345;
    const c = Math.sin(i * 39.425 + 4.7) * 19283.4712;
    list.push({
      x: a - Math.floor(a),
      y: b - Math.floor(b),
      s: 0.7 + (c - Math.floor(c)) * 1.9,
      p: i * 1.37,
      u: (i % 16) / 15,
    });
  }
  memory.stars = list;
  return list;
}

/** Luminous multi-curtain aurora borealis waving dynamically to the spectrum with shimmering stars. */
function drawAurora(g: G, W: number, H: number, t: number, scene: Scene, memory: Memory): void {
  const n = 48;
  const L = levels(n, t);
  const phase = reduced() ? 0 : t;
  const stars = ensureStars(memory);

  // Atmospheric deep glow backdrop
  const bg = g.createRadialGradient(W * 0.5, H * 0.36, 0, W * 0.5, H * 0.42, Math.max(W, H) * 0.75);
  bg.addColorStop(0, ramp(scene.palette, 0.5));
  bg.addColorStop(0.45, ramp(scene.palette, 0.1));
  bg.addColorStop(1, "rgba(0,0,0,0)");
  g.save();
  g.globalAlpha = 0.18 + features.bass * 0.14 + features.beat * 0.08;
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  g.restore();

  // Twinkling starlight
  g.save();
  g.globalCompositeOperation = "lighter";
  for (const star of stars) {
    const twinkle = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(phase * 1.8 + star.p), 2);
    const boost = 1 + features.high * 0.9;
    g.globalAlpha = Math.min(1, twinkle * (0.28 + features.high * 0.42));
    g.fillStyle = ramp(scene.palette, star.u);
    g.beginPath();
    g.arc(star.x * W, star.y * H * 0.78, star.s * (0.85 + 0.25 * boost), 0, Math.PI * 2);
    g.fill();
  }

  // Sweeping northern-lights curtains
  const curtains = 4;
  const steps = 64;
  for (let c = 0; c < curtains; c++) {
    const k = c / (curtains - 1);
    const baseY = H * (0.24 + k * 0.36);
    const curtainH = H * (0.28 + (1 - k) * 0.18 + features.bass * 0.1);
    const colorU = (k * 0.85 + Math.sin(phase * 0.22 + c) * 0.12 + 1) % 1;

    g.beginPath();
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const band = L.v[Math.min(n - 1, Math.floor(u * (n - 1)))] ?? 0;
      const wave =
        Math.sin(u * Math.PI * (2.2 + c * 0.55) + phase * (0.55 + k * 0.28) + c * 1.4) * H * 0.08 +
        Math.cos(u * Math.PI * 4.5 - phase * 0.35 + c) * H * 0.028 * (1 + band * 1.8);
      const y = baseY + wave - band * H * 0.14;
      if (i === 0) g.moveTo(u * W, y);
      else g.lineTo(u * W, y);
    }

    const strokeGrad = g.createLinearGradient(0, 0, W, 0);
    strokeGrad.addColorStop(0, ramp(scene.palette, colorU));
    strokeGrad.addColorStop(0.5, ramp(scene.palette, (colorU + 0.45) % 1));
    strokeGrad.addColorStop(1, ramp(scene.palette, (colorU + 0.82) % 1));

    // Luminous rim crest
    g.strokeStyle = strokeGrad;
    g.lineWidth = 2.6 + features.beat * 1.6;
    g.globalAlpha = 0.65 - k * 0.12;
    g.stroke();

    // Vertical ribbon fade below crest
    g.lineTo(W, baseY + curtainH);
    g.lineTo(0, baseY + curtainH);
    g.closePath();

    const fillGrad = g.createLinearGradient(0, baseY - H * 0.14, 0, baseY + curtainH);
    fillGrad.addColorStop(0, ramp(scene.palette, (colorU + 0.35) % 1));
    fillGrad.addColorStop(0.42, ramp(scene.palette, colorU));
    fillGrad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = fillGrad;
    g.globalAlpha = 0.3 + (1 - k) * 0.14 + features.mid * 0.16;
    g.fill();
  }

  // Rising vertical aurora rays
  const rays = 28;
  for (let i = 0; i < rays; i++) {
    const u = (i + 0.5) / rays;
    const band = L.v[Math.min(n - 1, Math.floor(u * (n - 1)))] ?? 0;
    const x = u * W + Math.sin(phase * 0.4 + i) * 14;
    const top = H * (0.08 + 0.14 * Math.sin(phase * 0.5 + i * 0.7));
    const bot = top + H * (0.35 + band * 0.42);
    const rg = g.createLinearGradient(x, top, x, bot);
    rg.addColorStop(0, "rgba(0,0,0,0)");
    rg.addColorStop(0.35, ramp(scene.palette, u));
    rg.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = rg;
    g.globalAlpha = 0.08 + band * 0.28 + features.beat * 0.06;
    g.fillRect(x - 1.5, top, 3 + band * 4, bot - top);
  }
  g.restore();

  if (scene.hud && Math.min(W, H) > 160) {
    g.font = MONO;
    g.fillStyle = scene.muted;
    g.textAlign = "center";
    g.globalAlpha = 0.75;
    g.fillText(
      `AURORA  ·  LOW ${Math.round(features.bass * 100)}  MID ${Math.round(features.mid * 100)}  HIGH ${Math.round(features.high * 100)}`,
      W / 2,
      H - 12,
    );
    g.globalAlpha = 1;
  }
}

/** Hypnotic 8-fold radial kaleidoscope mandala with glowing frequency arcs and diamond shards. */
function drawKaleido(g: G, W: number, H: number, t: number, scene: Scene, memory: Memory): void {
  const n = 36;
  const L = levels(n, t);
  const cx = W / 2;
  const cy = H / 2;
  const minDim = Math.min(W, H);
  const maxR = minDim * 0.46;
  const phase = reduced() ? 0 : t;
  const slices = 8;
  const angleStep = (Math.PI * 2) / slices;

  // Beat shockwave rings
  const rings = (memory.rings ??= []);
  if (features.hit && !reduced()) {
    rings.push({ r: maxR * 0.1, life: 1, u: (phase * 0.35) % 1 });
    if (rings.length > 6) rings.shift();
  }

  g.save();
  g.globalCompositeOperation = "lighter";

  // Vibrant core bloom
  const bloom = g.createRadialGradient(cx, cy, 0, cx, cy, maxR * 1.1);
  bloom.addColorStop(0, ramp(scene.palette, 0.95));
  bloom.addColorStop(0.28, ramp(scene.palette, 0.52));
  bloom.addColorStop(0.65, ramp(scene.palette, 0.08));
  bloom.addColorStop(1, "rgba(0,0,0,0)");
  g.globalAlpha = 0.24 + features.bass * 0.22 + features.beat * 0.18;
  g.fillStyle = bloom;
  g.beginPath();
  g.arc(cx, cy, maxR * 1.1, 0, Math.PI * 2);
  g.fill();

  // Symmetric mandala wedges
  g.translate(cx, cy);
  g.rotate(phase * 0.22);

  for (let s = 0; s < slices; s++) {
    g.save();
    g.rotate(s * angleStep);
    for (const mirror of [1, -1] as const) {
      g.save();
      g.scale(1, mirror);

      // Layered glowing ribbons inside wedge
      for (let i = 0; i < 6; i++) {
        const u = i / 5;
        const band = L.v[Math.min(n - 1, Math.floor(u * (n - 1)))] ?? 0;
        const r0 = maxR * (0.12 + u * 0.58) * (1 + features.beat * 0.08);
        const r1 = r0 + maxR * (0.08 + band * 0.22);
        const spread = angleStep * (0.18 + 0.28 * Math.sin(phase * 0.8 + i * 0.9));

        g.beginPath();
        g.moveTo(Math.cos(0) * r0, 0);
        g.quadraticCurveTo(
          Math.cos(spread * 0.7) * (r0 + r1) * 0.52,
          Math.sin(spread * 0.7) * (r0 + r1) * 0.52,
          Math.cos(spread) * r1,
          Math.sin(spread) * r1,
        );
        g.quadraticCurveTo(
          Math.cos(spread * 0.25) * r1 * 0.92,
          Math.sin(spread * 0.25) * r1 * 0.35,
          Math.cos(0) * r0,
          0,
        );
        g.closePath();

        const color = ramp(scene.palette, (u * 0.8 + phase * 0.08 + s * 0.06) % 1);
        g.fillStyle = color;
        g.globalAlpha = 0.16 + band * 0.34;
        g.fill();
        g.strokeStyle = color;
        g.lineWidth = 1.6 + band * 1.4;
        g.globalAlpha = 0.6 + band * 0.35;
        g.stroke();
      }

      // Luminous outer diamond shard
      const hi = L.v[Math.min(n - 1, 24)] ?? 0;
      const tipR = maxR * (0.72 + hi * 0.26 + features.beat * 0.06);
      const midR = tipR - maxR * 0.16;
      const a = angleStep * 0.24;
      g.beginPath();
      g.moveTo(Math.cos(0) * midR, 0);
      g.lineTo(Math.cos(a) * (midR + tipR) * 0.5, Math.sin(a) * (midR + tipR) * 0.5);
      g.lineTo(Math.cos(0) * tipR, 0);
      g.lineTo(Math.cos(a * 0.1) * (midR + tipR) * 0.5, -Math.sin(a * 0.1) * 6);
      g.closePath();
      g.fillStyle = ramp(scene.palette, 0.88);
      g.globalAlpha = 0.32 + hi * 0.55;
      g.fill();

      g.restore();
    }
    g.restore();
  }

  // Center jewel core
  const coreR = maxR * (0.09 + features.bass * 0.08 + features.beat * 0.06);
  g.globalAlpha = 0.9;
  g.fillStyle = ramp(scene.palette, 0.95);
  g.beginPath();
  g.arc(0, 0, coreR, 0, Math.PI * 2);
  g.fill();

  g.restore();

  // Render expanding beat shockwaves
  g.save();
  g.globalCompositeOperation = "lighter";
  for (let i = rings.length - 1; i >= 0; i--) {
    const ring = rings[i];
    if (!ring) continue;
    ring.r += maxR * 0.018;
    ring.life -= 0.025;
    if (ring.life <= 0) {
      rings.splice(i, 1);
      continue;
    }
    g.strokeStyle = ramp(scene.palette, ring.u);
    g.lineWidth = 2.5 * ring.life;
    g.globalAlpha = ring.life * 0.65;
    g.beginPath();
    g.arc(cx, cy, ring.r, 0, Math.PI * 2);
    g.stroke();
  }
  g.restore();
}

/** Audio-reactive cosmic nebula with volumetric additive clouds, orbital filaments, and beat pulse. */
function drawNebula(g: G, W: number, H: number, t: number, scene: Scene, memory: Memory): void {
  const n = 48;
  const L = levels(n, t);
  const wv = waveform();
  const phase = reduced() ? 0 : t;
  const minDim = Math.min(W, H);
  const cx = W / 2;
  const cy = H / 2;
  const stars = ensureStars(memory);

  g.save();
  g.globalCompositeOperation = "lighter";

  // Volumetric drifting gas clouds spanning the palette
  const clouds = 7;
  for (let i = 0; i < clouds; i++) {
    const k = i / (clouds - 1);
    const band = L.v[Math.min(n - 1, Math.floor(k * (n - 1)))] ?? 0;
    const orbit = minDim * (0.14 + 0.16 * Math.sin(phase * 0.27 + i * 1.4));
    const x = cx + Math.cos(phase * (0.18 + k * 0.14) + i * 1.9) * orbit * 1.35;
    const y = cy + Math.sin(phase * (0.22 - k * 0.09) + i * 2.3) * orbit * 0.8;
    const r = minDim * (0.28 + band * 0.24 + features.bass * 0.14);
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    const c1 = ramp(scene.palette, (k + phase * 0.03) % 1);
    const c2 = ramp(scene.palette, (k + 0.35 + phase * 0.03) % 1);
    grad.addColorStop(0, c1);
    grad.addColorStop(0.45, c2);
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.globalAlpha = 0.17 + band * 0.22 + features.beat * 0.06;
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }

  // Orbital waveform energy rings
  for (let ring = 0; ring < 3; ring++) {
    const rk = ring / 2;
    const baseR = minDim * (0.18 + rk * 0.11 + features.bass * 0.05);
    g.beginPath();
    const segs = 128;
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const angle = u * Math.PI * 2 + phase * (0.3 + ring * 0.18) * (ring % 2 === 0 ? 1 : -1);
      const spec = L.v[Math.min(n - 1, Math.floor(u * (n - 1)))] ?? 0;
      const wIdx = wv.length > 0 ? Math.min(wv.length - 1, Math.floor(u * (wv.length - 1))) : 0;
      const wVal = wv.length > 0 ? ((wv[wIdx] ?? 128) - 128) / 128 : 0;
      const wobble = Math.sin(angle * (3 + ring * 2) + phase * 1.6) * minDim * 0.025;
      const r = baseR + wobble + spec * minDim * 0.11 + wVal * minDim * 0.045;
      const x = cx + Math.cos(angle) * r;
      const y = cy + Math.sin(angle) * r * 0.72;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
    g.strokeStyle = ramp(scene.palette, rk * 0.8 + 0.1);
    g.lineWidth = 2.2 - rk * 0.5 + features.beat * 1.1;
    g.globalAlpha = 0.55 - rk * 0.12 + features.mid * 0.25;
    g.stroke();
  }

  // Luminous starfield sparkle
  for (const star of stars) {
    const twinkle = 0.3 + 0.7 * Math.pow(0.5 + 0.5 * Math.sin(phase * 2.4 + star.p), 2);
    g.globalAlpha = twinkle * (0.35 + features.high * 0.55);
    g.fillStyle = ramp(scene.palette, star.u);
    g.beginPath();
    g.arc(star.x * W, star.y * H, star.s * (0.8 + features.high * 0.8), 0, Math.PI * 2);
    g.fill();
  }

  // Radiant central pulsar
  const pulseR = minDim * (0.045 + features.bass * 0.055 + features.beat * 0.06);
  const core = g.createRadialGradient(cx, cy, 0, cx, cy, pulseR * 3);
  core.addColorStop(0, "#ffffff");
  core.addColorStop(0.28, ramp(scene.palette, 0.9));
  core.addColorStop(0.65, ramp(scene.palette, 0.45));
  core.addColorStop(1, "rgba(0,0,0,0)");
  g.globalAlpha = 0.72 + features.beat * 0.28;
  g.fillStyle = core;
  g.beginPath();
  g.arc(cx, cy, pulseR * 3, 0, Math.PI * 2);
  g.fill();

  g.restore();
}

/** Retro-futuristic neon synthwave horizon with banded sun, reactive mountains, and scrolling grid. */
function drawSynthwave(g: G, W: number, H: number, t: number, scene: Scene): void {
  const n = 48;
  const L = levels(n, t);
  const phase = reduced() ? 0 : t;
  const horizonY = H * 0.56;
  const cx = W / 2;
  const sunR = Math.min(W, H) * (0.21 + features.bass * 0.03 + features.beat * 0.025);

  // Horizon sky glow
  const sky = g.createLinearGradient(0, 0, 0, horizonY);
  sky.addColorStop(0, "rgba(0,0,0,0)");
  sky.addColorStop(0.55, ramp(scene.palette, 0.15));
  sky.addColorStop(1, ramp(scene.palette, 0.85));
  g.save();
  g.globalAlpha = 0.28 + features.bass * 0.16;
  g.fillStyle = sky;
  g.fillRect(0, 0, W, horizonY);
  g.restore();

  // Glowing banded synthwave sun
  g.save();
  g.globalCompositeOperation = "lighter";
  const sunGlow = g.createRadialGradient(cx, horizonY - sunR * 0.15, sunR * 0.2, cx, horizonY - sunR * 0.15, sunR * 1.9);
  sunGlow.addColorStop(0, ramp(scene.palette, 0.8));
  sunGlow.addColorStop(0.4, ramp(scene.palette, 0.35));
  sunGlow.addColorStop(1, "rgba(0,0,0,0)");
  g.globalAlpha = 0.42 + features.beat * 0.22;
  g.fillStyle = sunGlow;
  g.beginPath();
  g.arc(cx, horizonY - sunR * 0.15, sunR * 1.9, 0, Math.PI * 2);
  g.fill();
  g.restore();

  g.save();
  g.beginPath();
  g.arc(cx, horizonY - sunR * 0.15, sunR, 0, Math.PI * 2);
  g.clip();
  const sunGrad = g.createLinearGradient(cx, horizonY - sunR * 1.15, cx, horizonY + sunR * 0.6);
  sunGrad.addColorStop(0, ramp(scene.palette, 0.98));
  sunGrad.addColorStop(0.55, ramp(scene.palette, 0.52));
  sunGrad.addColorStop(1, ramp(scene.palette, 0.05));
  g.fillStyle = sunGrad;
  g.fillRect(cx - sunR, horizonY - sunR * 1.2, sunR * 2, sunR * 2);
  // Classic horizontal sun scanline cutouts near horizon
  g.fillStyle = "#09090b";
  for (let i = 0; i < 6; i++) {
    const k = i / 5;
    const stripeY = horizonY - sunR * (0.02 + k * 0.58) + ((phase * 14) % 10) * 0.6;
    const stripeH = Math.max(1.5, (1 - k) * sunR * 0.065);
    g.globalAlpha = 0.72;
    g.fillRect(cx - sunR, stripeY, sunR * 2, stripeH);
  }
  g.restore();

  // Audio-reactive neon mountain silhouette along the horizon
  g.save();
  g.beginPath();
  g.moveTo(0, horizonY);
  const peaks = 44;
  for (let i = 0; i <= peaks; i++) {
    const u = i / peaks;
    const distFromCenter = Math.abs(u - 0.5) * 2;
    const band = L.v[Math.min(n - 1, Math.floor(distFromCenter * (n - 1)))] ?? 0;
    const ridge = Math.pow(distFromCenter, 1.15) * H * 0.14 * (0.45 + 0.55 * Math.sin(i * 1.9 + 0.5));
    const lift = band * H * 0.18 * (0.35 + distFromCenter * 0.65);
    g.lineTo(u * W, horizonY - ridge - lift);
  }
  g.lineTo(W, horizonY);
  g.closePath();
  g.fillStyle = "#09090b";
  g.fill();
  g.strokeStyle = ramp(scene.palette, 0.92);
  g.lineWidth = 2;
  g.globalAlpha = 0.9;
  g.stroke();
  g.restore();

  // Scrolling neon perspective floor grid
  const groundH = H - horizonY;
  g.save();
  g.globalCompositeOperation = "lighter";

  // Floor atmospheric wash
  const floorWash = g.createLinearGradient(0, horizonY, 0, H);
  floorWash.addColorStop(0, ramp(scene.palette, 0.45));
  floorWash.addColorStop(0.3, ramp(scene.palette, 0.12));
  floorWash.addColorStop(1, "rgba(0,0,0,0)");
  g.globalAlpha = 0.25 + features.bass * 0.16;
  g.fillStyle = floorWash;
  g.fillRect(0, horizonY, W, groundH);

  // Perspective vertical rays
  const cols = 18;
  g.strokeStyle = ramp(scene.palette, 0.65);
  g.lineWidth = 1.3;
  for (let i = -cols; i <= cols; i++) {
    const spread = i / 8;
    g.globalAlpha = Math.max(0.12, 0.65 - Math.abs(i) / (cols * 1.4));
    g.beginPath();
    g.moveTo(cx + spread * W * 0.04, horizonY);
    g.lineTo(cx + spread * W * 0.68, H);
    g.stroke();
  }

  // Scrolling horizontal depth lines
  const rows = 14;
  const scroll = (phase * (0.65 + features.bass * 0.55)) % 1;
  for (let i = 0; i < rows; i++) {
    const z = (i + scroll) / rows;
    const p = z * z;
    const y = horizonY + p * groundH;
    g.strokeStyle = ramp(scene.palette, 0.2 + p * 0.78);
    g.lineWidth = 0.9 + p * 2.2;
    g.globalAlpha = Math.min(1, 0.16 + p * 0.8 + features.beat * 0.12);
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(W, y);
    g.stroke();
  }

  // Radiant horizon laser line
  g.strokeStyle = ramp(scene.palette, 0.95);
  g.lineWidth = 2.4 + features.beat * 1.8;
  g.globalAlpha = 0.95;
  g.beginPath();
  g.moveTo(0, horizonY);
  g.lineTo(W, horizonY);
  g.stroke();

  g.restore();
}

const DRAW: Record<Visual, (g: G, W: number, H: number, t: number, s: Scene, m: Memory) => void> = {
  bars: drawBars,
  radial: drawRadial,
  chlorofil: drawChlorofil,
  aurora: drawAurora,
  kaleido: drawKaleido,
  nebula: drawNebula,
  synthwave: drawSynthwave,
  ribbon: drawRibbon,
  lissajous: drawLissajous,
  waterfall: drawWaterfall,
  ridge: drawRidge,
  spectro: drawSpectro,
  scope: drawScope,
  stereo: drawStereo,
  space3d: drawSpace3D,
  fireworks: (g, W, H, t, s, m) => {
    drawFireworks(g, W, H, t, s, (m.scenes ??= newScenes()));
  },
  tunnel: (g, W, H, t, s, m) => {
    drawTunnel(g, W, H, t, s, (m.scenes ??= newScenes()));
  },
  terrain: (g, W, H, t, s, m) => {
    drawTerrain(g, W, H, t, s, (m.scenes ??= newScenes()));
  },
  globe: (g, W, H, t, s, m) => {
    drawGlobe(g, W, H, t, s, (m.scenes ??= newScenes()));
  },
  vortex: (g, W, H, t, s, m) => {
    drawVortex(g, W, H, t, s, (m.scenes ??= newScenes()));
  },
  helix: (g, W, H, t, s, m) => {
    drawHelix(g, W, H, t, s, (m.scenes ??= newScenes()));
  },
  constellation: (g, W, H, t, s, m) => {
    drawConstellation(g, W, H, t, s, (m.scenes ??= newScenes()));
  },
  instruments: (g, W, H, t, s, m) => {
    drawInstruments(g, W, H, t, s, (m.scenes ??= newScenes()));
  },
};

/** The scenes whose 3D camera follows the tilt itself (`scenes3d` camera). */
const CAMERA_SCENES: ReadonlySet<Visual> = new Set([
  "fireworks",
  "terrain",
  "globe",
  "vortex",
  "helix",
  "constellation",
  "instruments",
]);

export function Visualizer({
  mode,
  palette,
  sparks,
  hud = true,
  oled = false,
  className,
}: {
  mode: Visual;
  palette: PaletteId;
  sparks: boolean;
  /** Draw the text overlays: scales, channel names, readings. */
  hud?: boolean;
  /** OLED mode: the picture a little dimmer, so the lit pixels run cooler (a composited opacity, no repaint). */
  oled?: boolean;
  className: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const shown = useRef({ mode, palette, sparks, hud });
  shown.current = { mode, palette, sparks, hud };
  useEffect(() => {
    const element = canvas.current;
    const g = element?.getContext("2d");
    if (!element || !g) return;
    const memory: Memory = {
      history: [],
      tick: 0,
      disc: document.createElement("canvas"),
      discSize: 0,
      discLast: null,
      sparks: [],
    };
    let before = performance.now();
    let frame = requestAnimationFrame(function draw(ms) {
      frame = requestAnimationFrame(draw);
      const dpr = Math.min(2, devicePixelRatio || 1);
      const W = element.clientWidth;
      const H = element.clientHeight;
      if (W === 0 || H === 0) return;
      if (element.width !== Math.round(W * dpr) || element.height !== Math.round(H * dpr)) {
        element.width = Math.round(W * dpr);
        element.height = Math.round(H * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      readAudio(ms);
      const style = getComputedStyle(element);
      const scene: Scene = {
        palette: shown.current.palette,
        hud: shown.current.hud,
        text: style.color,
        muted: style.getPropertyValue("--viz-muted") || style.color,
        rule: style.getPropertyValue("--viz-rule") || style.color,
      };
      const dt = Math.min(0.1, (ms - before) / 1000);
      before = ms;
      // the 3D scenes turn their camera with the phone's tilt; the flat ones shift a little
      if (!CAMERA_SCENES.has(shown.current.mode)) {
        const tilt = getTilt();
        g.translate(tilt.x * W * 0.025, tilt.y * H * 0.025);
      }
      DRAW[shown.current.mode](g, W, H, ms / 1000, scene, memory);
      if (shown.current.sparks && !reduced()) drawSparks(g, W, H, dt, scene, memory);
      else memory.sparks.length = 0;
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <canvas
      ref={canvas}
      aria-hidden
      className={`w-full text-foreground [--viz-muted:hsl(var(--muted-foreground))] [--viz-rule:hsl(var(--border))] ${oled ? "opacity-[0.88]" : ""} ${className}`}
    />
  );
}
