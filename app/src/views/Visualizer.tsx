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
  sparks: { x: number; y: number; vx: number; vy: number; life: number; r: number; c: string }[];
  ambientDust?: AmbientDust[];
  /** What the scenes of `./scenes3d` keep between frames. */
  scenes?: Scenes;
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

const DRAW: Record<Visual, (g: G, W: number, H: number, t: number, s: Scene, m: Memory) => void> = {
  bars: drawBars,
  radial: drawRadial,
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
