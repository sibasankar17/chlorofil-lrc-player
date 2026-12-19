/**
 * `player`: the one player card. Its data is what is playing and how (the song as a reference,
 * the place in the queue, play / pause, shuffle, repeat, volume); the queue itself is the `queue`
 * card's children. Every control is an action here, so the buttons, the
 * media keys, the palette and the assistant all drive playback the same way; the page's audio
 * engine (`../player/engine`) only follows this card. The stage card (visualizer and lyrics) and
 * the sound card show and change this card's stage and sound options through the same actions.
 */
import {
  cardAction,
  type CardActionDef,
  type CardId,
  type CardRef,
  type CardTypeDef,
  IDEMPOTENT,
  isCardRef,
  type JsonValue,
  LINK_TYPE,
  type ObjectSchema,
} from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { FACT, textFact } from "../music/data";
import {
  EQ_BANDS,
  eqOf,
  FILTERS,
  type FilterState,
  type LyricAlign,
  type LyricFont,
  type LyricStyle,
  type PaletteName,
  type Source,
  SOURCES,
  STAGE_DEFAULTS,
  STAGE_FIELDS,
  stageOf,
  type StageOptions,
  type Visual,
} from "../player/sound";
import { TRANSITION_IDS } from "../lyrics/transitions";
import { PlayerFull, PlayerSettings, PlayerThumbnail } from "../views/PlayerViews";

export type Repeat = "off" | "all" | "one";

export interface PlayerData {
  /** The song card that is loaded; null before the first play. */
  readonly now: CardRef | null;
  /** The queue entry (a link card) playback came from; null for a song played outside the queue. */
  readonly cursor: CardId | null;
  readonly playing: boolean;
  readonly shuffle: boolean;
  readonly repeat: Repeat;
  /** 0..1. */
  readonly volume: number;
  /**
   * The page that plays (`../player/device`): the workspace is shared by every open page, and only
   * this one sounds. Set by whoever starts playback; absent = nobody yet.
   */
  readonly device?: string | null;
  /** Playback rate, 0.5 to 2, pitch kept; absent = 1. */
  readonly speed?: number;
  /** Equaliser gains in dB, -12 to 12, one per band of `EQ_BANDS`; absent = flat. */
  readonly eq?: readonly number[];
  /** The mix, or one separated track of a song that has them; absent = the mix. */
  readonly source?: Source;
  /** The visualizer's mode; absent = bars. */
  readonly visual?: Visual;
  /** How many lines the lyric stage shows; absent = the whole sheet. */
  readonly lyricStyle?: LyricStyle;
  /** The lyric transition (`../lyrics/transitions`); absent = glide. */
  readonly transition?: string;
  readonly lyricFont?: LyricFont;
  readonly lyricAlign?: LyricAlign;
  /** Lyric text size factor, 0.6 to 1.8; absent = 1. */
  readonly lyricScale?: number;
  readonly lyricUpper?: boolean;
  /** Show each line's time beside it. */
  readonly lyricStamps?: boolean;
  /** The colours of the visualizer and the sung words; absent = sunset. */
  readonly palette?: PaletteName;
  /** Beats throw sparks on the visualizer; absent = on. */
  readonly sparks?: boolean;
  /** The visualizer's text overlays; absent = shown. */
  readonly hud?: boolean;
  /** A low-pass or high-pass filter on the output; absent = off. */
  readonly filter?: FilterState;
  /** A-B loop points in seconds; absent = no loop. */
  readonly loop?: LoopState;
  /** Sleep timer target epoch ms timestamp, or 'track' for end-of-track, or null; absent = off. */
  readonly sleepUntil?: number | "track" | null;
  /** Loudness normalization based on dynamics/ReplayGain; absent = off. */
  readonly replayGain?: boolean;
  /** Gapless track preloading; absent = true (on by default). */
  readonly gapless?: boolean;
  /** How several open pages share playback (`PlayMode`); absent = handoff. */
  readonly mode?: PlayMode;
  /**
   * In `together` mode, the pages that sound along with `device` (the leader, whose clock they
   * follow); absent = none.
   */
  readonly also?: readonly string[];
}

/**
 * How several open pages share playback. `handoff`: one page sounds, Play on another moves it
 * there. `together`: the page in `device` leads and the pages in `also` sound in step with it.
 */
export type PlayMode = "handoff" | "together";

export const PLAY_MODES: readonly PlayMode[] = ["handoff", "together"];

/** Whether the page `device` sounds when the player plays: the leader, or one that plays along. */
export const soundsOn = (data: PlayerData, device: string): boolean =>
  data.device === device || (data.mode === "together" && (data.also ?? []).includes(device));

/**
 * The leader after a play action that names `device`: a page that already plays along leaves the
 * lead where it is; any other page takes it (and is no follower any more).
 */
function led(data: PlayerData, device: string | undefined): Pick<PlayerData, "device" | "also"> {
  const also = data.also ?? [];
  if (device === undefined || (data.mode === "together" && data.device && also.includes(device)))
    return { device: data.device ?? null };
  return { device, ...(data.also ? { also: also.filter((each) => each !== device) } : {}) };
}

export interface LoopState {
  readonly a: number | null;
  readonly b: number | null;
  readonly active: boolean;
}

import { PLAYER } from "./names";

const REPEATS: readonly Repeat[] = ["off", "all", "one"];

function isPlayerData(data: unknown): data is PlayerData {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return false;
  const {
    now,
    cursor,
    playing,
    shuffle,
    repeat,
    volume,
    loop,
    sleepUntil,
    replayGain,
    gapless,
    mode,
    also,
  } = data as Record<string, unknown>;
  if (!(
    (now === null || isCardRef(now)) &&
    (cursor === null || typeof cursor === "string") &&
    typeof playing === "boolean" &&
    typeof shuffle === "boolean" &&
    REPEATS.includes(repeat as Repeat) &&
    typeof volume === "number" &&
    volume >= 0 &&
    volume <= 1
  ))
    return false;
  if (
    loop !== undefined &&
    (typeof loop !== "object" ||
      loop === null ||
      !((loop as LoopState).a === null || typeof (loop as LoopState).a === "number") ||
      !((loop as LoopState).b === null || typeof (loop as LoopState).b === "number") ||
      typeof (loop as LoopState).active !== "boolean")
  )
    return false;
  if (
    sleepUntil !== undefined &&
    sleepUntil !== null &&
    sleepUntil !== "track" &&
    typeof sleepUntil !== "number"
  )
    return false;
  if (replayGain !== undefined && typeof replayGain !== "boolean") return false;
  if (gapless !== undefined && typeof gapless !== "boolean") return false;
  if (mode !== undefined && !PLAY_MODES.includes(mode as PlayMode)) return false;
  if (
    also !== undefined &&
    !(Array.isArray(also) && also.every((each) => typeof each === "string"))
  )
    return false;
  return true;
}

/** `cardAction` for the player type: fixes the data type, so each action's arguments are inferred from its schema. */
const playerAction = <const S extends ObjectSchema>(def: CardActionDef<PlayerData, S>) =>
  cardAction<PlayerData, S>(def);

/** The page that should play, as the play actions take it. */
const DEVICE_ARG = { type: "string", minLength: 1, maxLength: 64 } as const;

const NO_ARGS = { type: "object", properties: {}, additionalProperties: false } as const;

/** An action that only sets fields of the player's data. */
const set = (title: string, description: string, patch: Partial<PlayerData>) =>
  playerAction({
    title,
    description,
    inputSchema: NO_ARGS,
    annotations: IDEMPOTENT,
    audited: false,
    run: (data) => ({
      data: { ...data, ...patch },
      result: { playing: patch.playing ?? data.playing },
    }),
  });

export const playerType: CardTypeDef<PlayerData> = {
  type: PLAYER,
  label: "Now playing",
  icon: { name: "audio-lines" },
  defaultData: () => ({
    now: null,
    cursor: null,
    playing: false,
    shuffle: false,
    repeat: "off",
    volume: 1,
  }),
  isValid: isPlayerData,
  acceptsChildren: [LINK_TYPE],
  defaultChildType: LINK_TYPE,
  singleton: true,
  controls: { share: "never", copy: "never", delete: "never" },
  display: { number: false, recommendedActions: false },
  childPreview: () => "list",
  readScope: "parent",
  reads: ["refs"],
  summarize: (data, _children, env) => {
    const read = data.now ? env.refs?.get(data.now.ref) : undefined;
    const song = read?.state === "ok" ? read.card : undefined;
    const songFacts = song?.summary.facts;
    return {
      text: song ? song.meta.title : "Nothing playing",
      ...(song
        ? {
            status: {
              label: data.playing ? "Playing" : "Paused",
              tone: data.playing ? "success" : "neutral",
            },
            facts: {
              songId: song.meta.id,
              songRef: data.now?.ref ?? "",
              title: song.meta.title,
              artist: textFact(songFacts, FACT.artist) || "",
              album: textFact(songFacts, FACT.album) || "",
              cover: textFact(songFacts, FACT.cover) || "",
              stems: songFacts?.[FACT.stems] === true,
              playing: data.playing,
              device: data.device ?? "",
              shuffle: data.shuffle,
              repeat: data.repeat,
              volume: data.volume,
              source: data.source ?? "mix",
              visual: data.visual ?? "bars",
              palette: data.palette ?? "aurora",
              sparks: data.sparks !== false,
              lyricStyle: data.lyricStyle ?? "sheet",
              transition: data.transition ?? "typewriter",
              font: data.lyricFont ?? "serif",
              align: data.lyricAlign ?? "center",
              scale: data.lyricScale ?? 1,
              upper: data.lyricUpper === true,
              stamps: data.lyricStamps !== false,
              loop: (data.loop as unknown as JsonValue) ?? null,
              sleepUntil: data.sleepUntil ?? null,
            },
          }
        : {
            facts: {
              playing: false,
              visual: data.visual ?? "bars",
              palette: data.palette ?? "aurora",
              sparks: data.sparks !== false,
            },
          }),
    };
  },
  describe: (data) =>
    data.now ? `Player, ${data.playing ? "playing" : "paused"}` : "Player, idle",
  actions: {
    playSong: playerAction({
      title: "Play song",
      description: "Loads a song card and plays it, outside the queue order.",
      inputSchema: {
        type: "object",
        properties: { song: { type: "string", minLength: 1 }, device: DEVICE_ARG },
        required: ["song"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { song, device }) => ({
        data: {
          ...data,
          now: { ref: song },
          cursor: null,
          playing: true,
          ...led(data, device),
        },
        result: { song },
      }),
    }),
    playEntry: playerAction({
      title: "Play queue entry",
      description: "Plays the song a queue entry (a link card of the queue card) points to.",
      inputSchema: {
        type: "object",
        properties: {
          entry: { type: "string", minLength: 1 },
          song: { type: "string", minLength: 1 },
          device: DEVICE_ARG,
        },
        required: ["entry", "song"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { entry, song, device }) => ({
        data: {
          ...data,
          now: { ref: song },
          cursor: entry,
          playing: true,
          ...led(data, device),
        },
        result: { entry, song },
      }),
    }),
    resume: playerAction({
      title: "Play",
      description:
        "Resumes the loaded song; with device, on that page (it takes playback over from the page that had it).",
      inputSchema: {
        type: "object",
        properties: { device: DEVICE_ARG },
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { device }) => ({
        data: { ...data, playing: true, ...led(data, device) },
        result: { playing: true },
      }),
    }),
    setMode: playerAction({
      title: "Several devices",
      description:
        "Sets how open pages share playback: handoff (one sounds, Play moves it) or together (others play along in step).",
      inputSchema: {
        type: "object",
        properties: { mode: { type: "string", enum: PLAY_MODES } },
        required: ["mode"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { mode }) => ({ data: { ...data, mode, also: [] }, result: { mode } }),
    }),
    join: playerAction({
      title: "Play here too",
      description: "In together mode, the page `device` plays along with the leader.",
      inputSchema: {
        type: "object",
        properties: { device: DEVICE_ARG },
        required: ["device"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { device }) => {
        const also = data.also ?? [];
        const joins = data.mode === "together" && data.device !== device && !also.includes(device);
        return {
          data: joins ? { ...data, also: [...also, device].slice(-8) } : data,
          result: { joined: joins },
        };
      },
    }),
    leave: playerAction({
      title: "Stop here",
      description: "The page `device` stops playing along; the others go on.",
      inputSchema: {
        type: "object",
        properties: { device: DEVICE_ARG },
        required: ["device"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { device }) => ({
        data: { ...data, also: (data.also ?? []).filter((each) => each !== device) },
        result: { left: true },
      }),
    }),
    lead: playerAction({
      title: "Lead playback",
      description: "The page `device` becomes the leader (the one it followed is gone).",
      inputSchema: {
        type: "object",
        properties: { device: DEVICE_ARG },
        required: ["device"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { device }) => ({
        data: { ...data, device, also: (data.also ?? []).filter((each) => each !== device) },
        result: { device },
      }),
    }),
    pause: set("Pause", "Pauses playback.", { playing: false }),
    setShuffle: playerAction({
      title: "Shuffle",
      description: "Turns shuffle on or off: with it, the next song is a random queue entry.",
      inputSchema: {
        type: "object",
        properties: { on: { type: "boolean" } },
        required: ["on"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { on }) => ({ data: { ...data, shuffle: on }, result: { on } }),
    }),
    setRepeat: playerAction({
      title: "Repeat",
      description: "Sets repeat: off, all (the queue wraps) or one (the song loops).",
      inputSchema: {
        type: "object",
        properties: { mode: { type: "string", enum: REPEATS } },
        required: ["mode"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { mode }) => ({ data: { ...data, repeat: mode }, result: { mode } }),
    }),
    setSpeed: playerAction({
      title: "Speed",
      description: "Sets the playback speed, 0.5 to 2; the pitch is kept.",
      inputSchema: {
        type: "object",
        properties: { value: { type: "number", minimum: 0.5, maximum: 2 } },
        required: ["value"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { value }) => ({ data: { ...data, speed: value }, result: { value } }),
    }),
    setEq: playerAction({
      title: "Equaliser band",
      description:
        "Sets the gain of one equaliser band in dB (-12 to 12); bands 0 to 9 are 32 Hz to 16 kHz in octaves.",
      inputSchema: {
        type: "object",
        properties: {
          band: { type: "integer", minimum: 0, maximum: 9 },
          gain: { type: "number", minimum: -12, maximum: 12 },
        },
        required: ["band", "gain"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { band, gain }) => ({
        data: { ...data, eq: eqOf(data).map((held, at) => (at === band ? gain : held)) },
        result: { band, gain },
      }),
    }),
    setEqPreset: playerAction({
      title: "Equaliser preset",
      description: "Sets all 10 equaliser band gains in dB (-12 to 12) at once.",
      inputSchema: {
        type: "object",
        properties: {
          gains: {
            type: "array",
            items: { type: "number", minimum: -12, maximum: 12 },
            minItems: 10,
            maxItems: 10,
          },
        },
        required: ["gains"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { gains }) => ({
        data: {
          ...data,
          eq: EQ_BANDS.map((_, i) => Math.max(-12, Math.min(12, gains[i] ?? 0))),
        },
        result: { applied: true },
      }),
    }),
    resetSound: playerAction({
      title: "Reset sound",
      description: "Flattens the equaliser, turns the filter off and sets the speed back to 1.",
      inputSchema: NO_ARGS,
      annotations: IDEMPOTENT,
      audited: false,
      run: (data) => ({
        data: {
          ...data,
          speed: 1,
          eq: EQ_BANDS.map(() => 0),
          filter: { kind: "off", cutoff: 1000 },
          replayGain: false,
        },
        result: { reset: true },
      }),
    }),
    setSource: playerAction({
      title: "Track",
      description:
        "Plays the mix, only the music (vocals off, for karaoke) or only the vocals; the last two need the song to be separated.",
      inputSchema: {
        type: "object",
        properties: { value: { type: "string", enum: SOURCES } },
        required: ["value"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { value }) => ({ data: { ...data, source: value }, result: { value } }),
    }),
    setStage: playerAction({
      title: "Stage option",
      description:
        "Sets a stage option (value as text; true/false for switches): visual, sparks, palette (chlorofil, prism, plasma, tropical, sunset, aurora, ember, mono), transition (id), lyricStyle, font, align, scale (0.6-1.8), upper, stamps, or hud.",
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            enum: [
              "visual",
              "sparks",
              "palette",
              "transition",
              "lyricStyle",
              "font",
              "align",
              "scale",
              "upper",
              "stamps",
              "hud",
            ],
          },
          value: { type: "string" },
        },
        required: ["name", "value"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { name, value }) => {
        const option: keyof StageOptions = name;
        if (option === "transition" && !TRANSITION_IDS.includes(value)) {
          return { data, result: { ok: false } };
        }
        const field = STAGE_FIELDS[option];
        const given =
          option === "scale"
            ? Number(value)
            : option === "sparks" || option === "upper" || option === "stamps" || option === "hud"
              ? value === "true"
              : value;
        const next = stageOf({ ...data, [field]: given });
        return { data: { ...data, [field]: next[option] }, result: { ok: true } };
      },
    }),
    setFilter: playerAction({
      title: "Filter",
      description:
        "Sets the output filter: off, lowpass or highpass, with its cutoff in Hz (40 to 16000).",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: FILTERS },
          cutoff: { type: "number", minimum: 40, maximum: 16000 },
        },
        required: ["kind", "cutoff"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { kind, cutoff }) => ({
        data: { ...data, filter: { kind, cutoff } },
        result: { kind, cutoff },
      }),
    }),
    setVolume: playerAction({
      title: "Volume",
      description: "Sets the volume, 0 to 1.",
      inputSchema: {
        type: "object",
        properties: { value: { type: "number", minimum: 0, maximum: 1 } },
        required: ["value"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { value }) => ({ data: { ...data, volume: value }, result: { value } }),
    }),
    setLoop: playerAction({
      title: "A–B loop",
      description: "Sets the A and B loop points in seconds, or toggles looping.",
      inputSchema: {
        type: "object",
        properties: {
          a: { type: "number", minimum: 0 },
          b: { type: "number", minimum: 0 },
          active: { type: "boolean" },
        },
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { a, b, active }) => {
        const current = data.loop ?? { a: null, b: null, active: false };
        const nextA = a ?? current.a;
        const nextB = b ?? current.b;
        const nextActive = active ?? (nextA !== null && nextB !== null);
        return {
          data: {
            ...data,
            loop: { a: nextA, b: nextB, active: nextActive },
          },
          result: { a: nextA, b: nextB, active: nextActive },
        };
      },
    }),
    clearLoop: set("Clear A–B loop", "Clears the A–B loop points and disables looping.", {
      loop: { a: null, b: null, active: false },
    }),
    setSleepTimer: playerAction({
      title: "Sleep timer",
      description: "Pauses playback after minutes, at track end, or turns the timer off.",
      inputSchema: {
        type: "object",
        properties: {
          minutes: { type: "number", minimum: 0, maximum: 480 },
          mode: { type: "string", enum: ["track", "off", "minutes"] },
        },
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { minutes, mode }) => {
        let sleepUntil: number | "track" | null = null;
        if (mode === "track") {
          sleepUntil = "track";
        } else if (mode === "off" || minutes === 0) {
          sleepUntil = null;
        } else if (typeof minutes === "number" && minutes > 0) {
          sleepUntil = Date.now() + Math.round(minutes * 60 * 1000);
        }
        return {
          data: { ...data, sleepUntil },
          result: { sleepUntil },
        };
      },
    }),
    setReplayGain: playerAction({
      title: "ReplayGain normalization",
      description: "Turns loudness normalization across tracks on or off.",
      inputSchema: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { enabled }) => ({
        data: { ...data, replayGain: enabled },
        result: { enabled },
      }),
    }),
    setGapless: playerAction({
      title: "Gapless playback",
      description: "Preloads upcoming tracks to eliminate gaps between songs.",
      inputSchema: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { enabled }) => ({
        data: { ...data, gapless: enabled },
        result: { enabled },
      }),
    }),
    resetSettings: playerAction({
      title: "Reset settings",
      description:
        "Restores visualizer, lyrics display, sound and playback settings to their defaults.",
      inputSchema: NO_ARGS,
      annotations: IDEMPOTENT,
      audited: false,
      run: (data) => ({
        data: {
          ...data,
          visual: STAGE_DEFAULTS.visual,
          sparks: STAGE_DEFAULTS.sparks,
          palette: STAGE_DEFAULTS.palette,
          transition: STAGE_DEFAULTS.transition,
          lyricStyle: STAGE_DEFAULTS.lyricStyle,
          lyricFont: STAGE_DEFAULTS.font,
          lyricAlign: STAGE_DEFAULTS.align,
          lyricScale: STAGE_DEFAULTS.scale,
          lyricUpper: STAGE_DEFAULTS.upper,
          lyricStamps: STAGE_DEFAULTS.stamps,
          hud: STAGE_DEFAULTS.hud,
          replayGain: false,
          gapless: true,
          speed: 1,
          eq: EQ_BANDS.map(() => 0),
          filter: { kind: "off", cutoff: 1000 },
        },
        result: { reset: true },
      }),
    }),
  },
  commands: {
    palette: [
      {
        label: "Pause",
        icon: { name: "pause" },
        action: "pause",
        when: (data) => (data as PlayerData).playing,
      },
      {
        label: "Play",
        icon: { name: "play" },
        action: "resume",
        when: (data) => !(data as PlayerData).playing,
      },
    ],
  },
  views: {
    thumbnail: fromReact(PlayerThumbnail),
    full: fromReact(PlayerFull),
    settings: fromReact(PlayerSettings),
  },
};
