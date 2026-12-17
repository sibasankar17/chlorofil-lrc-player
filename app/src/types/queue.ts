/**
 * `queue`: the one queue card. Its children are the queue, one `link` card per queued song, in
 * play order; the player card only keeps which entry playback is at. The player tools
 * (`../player/tools`) fill, step through and clear it; the shell's tree, drag and Delete work on
 * its entries as on any card.
 */
import { type CardTypeDef, LINK_TYPE } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { QueueFull, QueueThumbnail } from "../views/QueueViews";
import { QUEUE } from "./names";

type NoData = Readonly<Record<string, never>>;

export const queueType: CardTypeDef<NoData> = {
  type: QUEUE,
  label: "Queue",
  icon: { name: "list-music" },
  defaultData: () => ({}),
  isValid: (data): data is NoData =>
    typeof data === "object" && data !== null && !Array.isArray(data),
  acceptsChildren: [LINK_TYPE],
  defaultChildType: LINK_TYPE,
  singleton: true,
  controls: { share: "never", copy: "never", delete: "never" },
  display: { number: false, recommendedActions: false },
  childPreview: () => "list",
  tileSpan: { cols: 1, rows: 2 },
  suggestTitle: () => "Queue",
  summarize: (_data, children) => ({
    text: children.length === 0 ? "Empty" : `${String(children.length)} songs`,
    metrics: [{ label: "Songs", value: children.length }],
  }),
  describe: () => "The play queue: link cards to songs, in play order",
  views: { thumbnail: fromReact(QueueThumbnail), full: fromReact(QueueFull) },
};
