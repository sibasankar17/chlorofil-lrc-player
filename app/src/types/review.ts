/**
 * `song-review`: a song's Review card, sitting under a song alongside Lyrics.
 * Dedicated to interactive word review (timeline, syllable adjustment, accepting words).
 */
import { type CardTypeDef } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { SongReviewFull, SongReviewThumbnail } from "../views/ReviewViews";
import { SONG, SONG_REVIEW } from "./names";

type NoData = Record<string, never>;

const isObject = (data: unknown): data is NoData =>
  typeof data === "object" && data !== null && !Array.isArray(data);

import { REVIEW_CONTROLS } from "../player/tools";

export { REVIEW_CONTROLS };

export const songReviewType: CardTypeDef<NoData> = {
  type: SONG_REVIEW,
  label: "Review",
  icon: { name: "check-check" },
  defaultData: () => ({}),
  isValid: isObject,
  acceptsChildren: false,
  allowedParents: [SONG],
  controls: REVIEW_CONTROLS,
  display: { number: false, recommendedActions: false },
  tileSpan: { cols: 2, rows: 1 },
  readScope: "parent",
  suggestTitle: () => "Review",
  summarize: () => ({
    text: "Review words on the interactive timeline",
  }),
  describe: () => "Review word timings and flags for this song",
  views: {
    thumbnail: fromReact(SongReviewThumbnail),
    full: fromReact(SongReviewFull),
  },
};
