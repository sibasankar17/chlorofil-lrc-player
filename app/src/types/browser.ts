/**
 * `browser`: what this browser is and can do, for the device you are looking from (a phone, a
 * desktop tab). Its data is empty: everything shown is read live from the page, never stored, so
 * each device sees itself.
 */
import type { CardTypeDef } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { BrowserFull, BrowserThumbnail } from "../views/BrowserViews";
import { BROWSER } from "./names";

export type BrowserData = Readonly<Record<string, never>>;

export const browserType: CardTypeDef<BrowserData> = {
  type: BROWSER,
  label: "Browser",
  icon: { name: "monitor-smartphone" },
  defaultData: () => ({}),
  isValid: (data): data is BrowserData =>
    typeof data === "object" && data !== null && !Array.isArray(data),
  acceptsChildren: false,
  singleton: true,
  controls: { share: "never", copy: "never" },
  display: { number: false, recommendedActions: false },
  tileSpan: { cols: 1, rows: 1 },
  suggestTitle: () => "Browser",
  summarize: () => ({ text: "This device's browser, screen and audio" }),
  describe: () =>
    "This browser: name and version, screen and pointer, audio support, storage, and whether it is the device playing",
  views: { thumbnail: fromReact(BrowserThumbnail), full: fromReact(BrowserFull) },
};
