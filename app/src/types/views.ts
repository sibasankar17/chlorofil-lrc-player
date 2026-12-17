/**
 * The app's saved views and small tool cards: `review` (every lyric line with flagged words),
 * `sorter` (songs on a board by what they sound like), `sync-jobs` (the service's word-sync queue)
 * and `playlist` (songs as link cards, played in order). `review` and `sorter` are fixed queries
 * over the workspace (ChloroFilOS spec 04-facts-query §5: domain views are application types), so
 * they sit under the root and read from there.
 */
import { cardAction, type CardTypeDef, IDEMPOTENT, LINK_TYPE } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { FACT } from "../music/data";
import { FLAGGED_LINES, type GroupingId, GROUPINGS, SORTER_BY } from "../music/queries";
import {
  JobsFull,
  JobsThumbnail,
  PlaylistFull,
  ReviewFull,
  ReviewThumbnail,
  SorterFull,
  SorterThumbnail,
  TextThumbnail,
} from "../views/ToolViews";
import { JOBS, PLAYLIST, REVIEW, SONG, SORTER } from "./names";

type NoData = Readonly<Record<string, never>>;

const isObject = (data: unknown): data is Record<string, unknown> =>
  typeof data === "object" && data !== null && !Array.isArray(data);

export const reviewType: CardTypeDef<NoData> = {
  type: REVIEW,
  label: "To review",
  icon: { name: "list-checks" },
  defaultData: () => ({}),
  isValid: (data): data is NoData => isObject(data),
  acceptsChildren: false,
  singleton: true,
  controls: { share: "never", copy: "never" },
  display: { number: false, recommendedActions: false },
  tileSpan: { cols: 1, rows: 1 },
  readScope: "parent",
  reads: ["query"],
  queryOf: () => FLAGGED_LINES,
  suggestTitle: () => "To review",
  summarize: (_data, _children, env) => {
    const count = env.matches?.length ?? 0;
    return {
      text: count === 0 ? "Nothing to review" : `${String(count)} lines with flagged words`,
      ...(count > 0 ? { badge: { value: count, tone: "warning" as const } } : {}),
    };
  },
  describe: () => "Lyric lines whose word timing is flagged for review, across the library",
  views: { thumbnail: fromReact(ReviewThumbnail), full: fromReact(ReviewFull) },
};

export interface SorterData {
  readonly by: GroupingId;
}

const GROUP_IDS: readonly string[] = GROUPINGS.map((grouping) => grouping.id);

const GROUP_ARGS = {
  type: "object",
  properties: {
    by: {
      type: "string",
      enum: ["zone", "camelot", "texture", "brightness", "raag", "lyrics", "year"],
    },
  },
  required: ["by"],
  additionalProperties: false,
} as const;

export const sorterType: CardTypeDef<SorterData> = {
  type: SORTER,
  label: "Sorter",
  icon: { name: "kanban" },
  defaultData: () => ({ by: "zone" }),
  isValid: (data): data is SorterData => isObject(data) && GROUP_IDS.includes(data["by"] as string),
  acceptsChildren: false,
  controls: { share: "never" },
  display: { number: false, recommendedActions: false },
  tileSpan: { cols: 1, rows: 1 },
  readScope: "parent",
  reads: ["query"],
  queryOf: () => ({ types: [SONG], where: [{ fact: FACT.zone, op: "exists" }], limit: 500 }),
  suggestTitle: () => "Sorter",
  summarize: (data, _children, env) => ({
    text: `By ${GROUPINGS.find((grouping) => grouping.id === data.by)?.label.toLowerCase() ?? data.by} · ${String(env.matches?.length ?? 0)} analysed songs`,
    // The tile has no data, only the summary: it needs the grouping to draw the lanes.
    facts: { [SORTER_BY]: data.by },
  }),
  describe: (data) => `Songs on a board, grouped by ${data.by}`,
  actions: {
    setGroup: cardAction<SorterData, typeof GROUP_ARGS>({
      title: "Group by",
      description:
        "Sets what the board's lanes are: zone, camelot, texture, brightness, raag, lyrics or year.",
      inputSchema: GROUP_ARGS,
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { by }) => ({ data: { ...data, by: by }, result: { by } }),
    }),
  },
  views: { thumbnail: fromReact(SorterThumbnail), full: fromReact(SorterFull) },
};

export const jobsType: CardTypeDef<NoData> = {
  type: JOBS,
  label: "Word sync",
  icon: { name: "wand-sparkles" },
  defaultData: () => ({}),
  isValid: (data): data is NoData => isObject(data),
  acceptsChildren: false,
  singleton: true,
  controls: { share: "never", copy: "never" },
  display: { number: false, recommendedActions: false },
  tileSpan: { cols: 1, rows: 1 },
  readScope: "parent",
  suggestTitle: () => "Word sync",
  summarize: () => ({ text: "The service's jobs: word sync, stems, raag" }),
  describe: () => "The lrc-sync service's jobs (word sync, stems, raag): running, done and failed",
  views: { thumbnail: fromReact(JobsThumbnail), full: fromReact(JobsFull) },
};

export interface PlaylistData {
  /** The Navidrome playlist this card mirrors; null for one made here and not saved there. */
  readonly navidromeId: string | null;
}

const NAVIDROME_ID = {
  type: "object",
  properties: { id: { type: "string", minLength: 1 } },
  required: ["id"],
  additionalProperties: false,
} as const;

export const playlistType: CardTypeDef<PlaylistData> = {
  type: PLAYLIST,
  label: "Playlist",
  icon: { name: "list-music" },
  defaultData: () => ({ navidromeId: null }),
  isValid: (data): data is PlaylistData =>
    isObject(data) &&
    (data["navidromeId"] === undefined ||
      data["navidromeId"] === null ||
      typeof data["navidromeId"] === "string"),
  acceptsChildren: [LINK_TYPE],
  defaultChildType: LINK_TYPE,
  controls: { share: "never" },
  display: { number: false },
  childPreview: () => "list",
  summarize: (data, children) => ({
    text: children.length === 0 ? "Empty playlist" : `${String(children.length)} songs`,
    metrics: [{ label: "Songs", value: children.length }],
    ...(data.navidromeId ? { status: { label: "In Navidrome", tone: "info" as const } } : {}),
  }),
  describe: () => "A playlist: link cards to songs, played in order",
  actions: {
    setNavidromeId: cardAction<PlaylistData, typeof NAVIDROME_ID>({
      title: "Set Navidrome playlist",
      description: "Records which Navidrome playlist this card was saved to.",
      inputSchema: NAVIDROME_ID,
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { id }) => ({ data: { ...data, navidromeId: id }, result: { id } }),
    }),
  },
  views: { thumbnail: fromReact(TextThumbnail), full: fromReact(PlaylistFull) },
};
