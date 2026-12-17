/**
 * `stage` and `sound`: the visualizer with the lyric stage, and the sound panel, each on its own
 * card. Neither holds data: what they show and change are the player card's stage and sound
 * options (`./player`), through its actions, so the player, its settings and these cards stay one
 * state.
 */
import type { CardTypeDef } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import {
  SoundFull,
  SoundThumbnail,
  StageFull,
  StageSettings,
  StageThumbnail,
} from "../views/StageViews";
import { SOUND, STAGE } from "./names";

type NoData = Readonly<Record<string, never>>;

const noData = (data: unknown): data is NoData =>
  typeof data === "object" && data !== null && !Array.isArray(data);

export const stageType: CardTypeDef<NoData> = {
  type: STAGE,
  label: "Stage",
  icon: { name: "audio-waveform" },
  defaultData: () => ({}),
  isValid: noData,
  acceptsChildren: [],
  singleton: true,
  controls: { share: "never", copy: "never", delete: "never" },
  display: { number: false, recommendedActions: false },
  readScope: "parent",
  suggestTitle: () => "Stage",
  summarize: () => ({ text: "Visualizer and lyrics" }),
  describe: () => "The visualizer and the lyrics of the playing song, with a full-screen view",
  views: {
    thumbnail: fromReact(StageThumbnail),
    full: fromReact(StageFull),
    settings: fromReact(StageSettings),
  },
};

export const soundType: CardTypeDef<NoData> = {
  type: SOUND,
  label: "Sound",
  icon: { name: "sliders-horizontal" },
  defaultData: () => ({}),
  isValid: noData,
  acceptsChildren: [],
  singleton: true,
  controls: { share: "never", copy: "never", delete: "never" },
  display: { number: false, recommendedActions: false },
  suggestTitle: () => "Sound",
  summarize: () => ({ text: "Speed, equaliser, filter" }),
  describe: () => "The player's sound: speed, equaliser, filter and loudness normalization",
  views: { thumbnail: fromReact(SoundThumbnail), full: fromReact(SoundFull) },
};
