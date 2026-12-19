/**
 * The equaliser's shape, shared by the player card (its stored gains), the audio engine (its
 * filters) and the player view (its sliders). Imports nothing, so all three can load it first.
 */

/** The equaliser's bands: centre frequencies in Hz. */
export const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

/** The gains of a player's data, one per band, in dB within -12..12; a missing or malformed list is flat. */
export function eqOf(data: { readonly eq?: readonly number[] }): number[] {
  return EQ_BANDS.map((_, band) => {
    const gain = data.eq?.[band];
    return typeof gain === "number" && Number.isFinite(gain)
      ? Math.max(-12, Math.min(12, gain))
      : 0;
  });
}

/** Which track of a song plays: the mix, or one of its two separated tracks when they exist. */
export const SOURCES = ["mix", "music", "vocals"] as const;
export type Source = (typeof SOURCES)[number];

export const VISUALS = [
  "bars",
  "radial",
  "chlorofil",
  "aurora",
  "kaleido",
  "nebula",
  "synthwave",
  "ribbon",
  "lissajous",
  "waterfall",
  "ridge",
  "spectro",
  "scope",
  "stereo",
  "space3d",
  "fireworks",
  "tunnel",
  "terrain",
  "globe",
  "vortex",
  "helix",
  "constellation",
  "instruments",
] as const;
export type Visual = (typeof VISUALS)[number];

/** Visual modes grouped cleanly for the Stage picker. */
export const VISUAL_GROUPS = [
  { id: "2d", label: "2D", modes: ["bars", "radial", "chlorofil", "aurora", "kaleido", "nebula", "ribbon", "ridge", "waterfall", "spectro", "scope"] },
  { id: "spatial", label: "Stereo", modes: ["lissajous", "stereo", "space3d"] },
  { id: "3d", label: "3D", modes: ["synthwave", "fireworks", "tunnel", "terrain", "globe", "vortex", "helix", "constellation", "instruments"] },
] as const satisfies readonly { readonly id: string; readonly label: string; readonly modes: readonly Visual[] }[];

/** Playback speed quick presets. */
export const SPEED_PRESETS = [0.75, 1, 1.25, 1.5] as const;

/** Ten-band equaliser presets (dB gains corresponding to EQ_BANDS). */
export interface EqPreset {
  readonly id: string;
  readonly label: string;
  readonly gains: readonly [number, number, number, number, number, number, number, number, number, number];
}

export const EQ_PRESETS: readonly EqPreset[] = [
  { id: "flat", label: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: "bass", label: "Bass boost", gains: [6, 5, 4, 2, 0, 0, 0, 1, 2, 2] },
  { id: "vocal", label: "Vocal focus", gains: [-2, -2, -1, 1, 3, 4, 4, 2, 0, -1] },
  { id: "acoustic", label: "Acoustic", gains: [3, 2, 1, 0, 1, 1, 2, 3, 2, 1] },
  { id: "electronic", label: "Electronic", gains: [5, 4, 1, 0, -1, 1, 2, 4, 5, 4] },
  { id: "latenight", label: "Late night", gains: [-3, -2, 0, 1, 2, 2, 1, -1, -2, -3] },
];

/** How many lines the lyric stage shows around the sung one: all of them, three, or it alone. */
export const LYRIC_STYLES = ["sheet", "three", "focus"] as const;
export type LyricStyle = (typeof LYRIC_STYLES)[number];

export const LYRIC_FONTS = ["serif", "sans", "mono"] as const;
export type LyricFont = (typeof LYRIC_FONTS)[number];

export const LYRIC_ALIGNS = ["left", "center", "right"] as const;
export type LyricAlign = (typeof LYRIC_ALIGNS)[number];

export const FILTERS = ["off", "lowpass", "highpass"] as const;
export type FilterKind = (typeof FILTERS)[number];

export interface FilterState {
  readonly kind: FilterKind;
  /** Hz, 40 to 16000. */
  readonly cutoff: number;
}

/** A player's filter; anything missing or malformed is off at 1 kHz. */
export function filterOf(data: { readonly filter?: unknown }): FilterState {
  const given = (data.filter ?? {}) as { kind?: unknown; cutoff?: unknown };
  const kind = FILTERS.find((name) => name === given.kind) ?? "off";
  const cutoff =
    typeof given.cutoff === "number" ? Math.max(40, Math.min(16000, given.cutoff)) : 1000;
  return { kind, cutoff };
}

/** The transitions' ids, as the player's options take them (`../lyrics/transitions` holds the styles). */
export const PALETTES_IDS = [
  "chlorofil",
  "prism",
  "plasma",
  "tropical",
  "sunset",
  "aurora",
  "ember",
  "mono",
] as const;
export type PaletteName = (typeof PALETTES_IDS)[number];

/**
 * How the stage looks: the visualizer and the lyric stage's options, kept on the player card and
 * shown and changed on the stage card.
 */
export interface StageOptions {
  readonly visual: Visual;
  readonly sparks: boolean;
  readonly palette: PaletteName;
  /** A transition id (`../lyrics/transitions`). */
  readonly transition: string;
  readonly lyricStyle: LyricStyle;
  readonly font: LyricFont;
  readonly align: LyricAlign;
  /** Text size factor, 0.6 to 1.8. */
  readonly scale: number;
  readonly upper: boolean;
  readonly stamps: boolean;
  /** The visualizer's text overlays: scales, channel names, readings. */
  readonly hud: boolean;
}

export const STAGE_DEFAULTS: StageOptions = {
  visual: "bars",
  sparks: true,
  palette: "sunset",
  transition: "glide",
  lyricStyle: "sheet",
  font: "serif",
  align: "center",
  scale: 1,
  upper: false,
  stamps: false,
  hud: true,
};

const pick = <T extends string>(options: readonly T[], value: unknown, fallback: T): T =>
  options.find((option) => option === value) ?? fallback;

/** A player's stage options; anything missing or malformed takes its default. */
export function stageOf(data: Readonly<Record<string, unknown>>): StageOptions {
  const scale = data["lyricScale"];
  return {
    visual: pick(VISUALS, data["visual"], STAGE_DEFAULTS.visual),
    sparks: data["sparks"] !== false,
    palette: pick(PALETTES_IDS, data["palette"], STAGE_DEFAULTS.palette),
    transition: typeof data["transition"] === "string" ? data["transition"] : "glide",
    lyricStyle: pick(LYRIC_STYLES, data["lyricStyle"], STAGE_DEFAULTS.lyricStyle),
    font: pick(LYRIC_FONTS, data["lyricFont"], STAGE_DEFAULTS.font),
    align: pick(LYRIC_ALIGNS, data["lyricAlign"], STAGE_DEFAULTS.align),
    scale: typeof scale === "number" ? Math.max(0.6, Math.min(1.8, scale)) : 1,
    upper: data["lyricUpper"] === true,
    stamps: data["lyricStamps"] === true,
    hud: data["hud"] !== false,
  };
}

/** The player-data field each stage option is stored in. */
export const STAGE_FIELDS = {
  visual: "visual",
  sparks: "sparks",
  palette: "palette",
  transition: "transition",
  lyricStyle: "lyricStyle",
  font: "lyricFont",
  align: "lyricAlign",
  scale: "lyricScale",
  upper: "lyricUpper",
  stamps: "lyricStamps",
  hud: "hud",
} as const satisfies Record<keyof StageOptions, string>;
