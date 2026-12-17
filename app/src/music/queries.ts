/**
 * The fixed queries and groupings of the saved-view cards, shared by their types and their views.
 * A leaf module (it imports only the fact names), so either side can load it first.
 */
import type { CardQuery } from "@chlorofil-os/core";
import { FACT } from "./data";

/** The lyric lines that still have flagged words. */
export const FLAGGED_LINES: CardQuery = {
  types: ["lyric-line"],
  where: [{ fact: FACT.flagged, op: "gt", value: 0 }],
  limit: 500,
};

/** What the sorter can group songs by: the label and the fact. */
export const GROUPINGS = [
  { id: "zone", label: "Instrument zone", fact: FACT.zone },
  { id: "camelot", label: "Key (Camelot)", fact: FACT.camelot },
  { id: "texture", label: "Texture", fact: FACT.texture },
  { id: "brightness", label: "Brightness", fact: FACT.brightness },
  { id: "raag", label: "Raag", fact: FACT.raag },
  { id: "lyrics", label: "Lyrics", fact: FACT.lyricsLabel },
  { id: "year", label: "Year", fact: FACT.year },
] as const;

export type GroupingId = (typeof GROUPINGS)[number]["id"];

/** The sorter's own fact: what its board groups by, so its tile (summary only) can draw the lanes. */
export const SORTER_BY = "sorter.by";
