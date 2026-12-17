/**
 * Entry of index.html: registers the card types, mounts the ChloroFilOS React shell on the
 * workspace the service keeps (lrc-backend: backend contract with per-card sync and a live stream), and connects the page's
 * audio engine to the player card. Built-in types: the container (root, groups), `link` (queue and
 * playlist entries), `query` (saved views) and the trash. No outline numbers or card IDs, one
 * fixed layout, the bottom dock slot beside the side one, no Share.
 */
import { WORKSPACE_ID } from "./types/names";
import {
  type CardNode,
  type CommandRegistry,
  registerCardType,
  ROOT_ID,
  type WorkspaceStore,
} from "@chlorofil-os/core";
import { containerType, linkType, mountChlorofil, queryType, trashType } from "@chlorofil-os/react";
import { connectPlayer } from "./player/engine";
import { seedWorkspace } from "./seed";
import { lyricLineType } from "./types/lines";
import { lyricsType } from "./types/lyrics";
import { albumGroupType, albumType, libraryType, songType } from "./types/music";
import {
  BROWSER,
  JOBS,
  QUEUE,
  REGROUP_TOOL,
  REVIEW,
  SENSORS,
  SORTER,
  SOUND,
  STAGE,
} from "./types/names";
import { playerType } from "./types/player";
import { queueType } from "./types/queue";
import { MIGRATE_TOOL } from "./player/tools";
import { songReviewType } from "./types/review";
import { soundType, stageType } from "./types/stage";
import { browserType } from "./types/browser";
import { sensorsType } from "./types/sensors";
import { serverType } from "./types/server";
import { jobsType, playlistType, reviewType, sorterType } from "./types/views";
import "@chlorofil-os/react/theme.css";
import "./index.css";

/** The workspace's id on the service. */
const WORKSPACE = WORKSPACE_ID;

/** Whether a card of `type` (and, when given, `title`) is anywhere under `node`. */
function holds(node: CardNode, type: string, title?: string): boolean {
  if (node.type === type && (title === undefined || node.title === title)) return true;
  return node.children.some((child) => holds(child, type, title));
}

/**
 * Adds the cards a workspace seeded by an earlier version of the app lacks (the saved views, the
 * job list, the Playlists group, the queue, stage and sound cards), as the user would with Add card, and brings its
 * queue entries and lyric lines to where they live today (`lrc.migrate`) and its albums into the
 * library's grouping (`lrc.library.regroup`).
 */
function ensureCards(store: WorkspaceStore, commands: CommandRegistry): void {
  const wanted: readonly [type: string, title: string][] = [
    [STAGE, "Stage"],
    [SOUND, "Sound"],
    [QUEUE, "Queue"],
    [REVIEW, "To review"],
    [SORTER, "Sorter"],
    ["container", "Playlists"],
    [JOBS, "Word sync"],
    [BROWSER, "Browser"],
    [SENSORS, "Sensors"],
  ];
  for (const [type, title] of wanted) {
    if (holds(store.getState().tree, type, type === "container" ? title : undefined)) continue;
    commands.callToolSync("workspace.card.create", { parentId: ROOT_ID, type, title }, "ui");
  }
  commands.callToolSync(MIGRATE_TOOL, {}, "ui");
  commands.callToolSync(REGROUP_TOOL, {}, "ui");
}

registerCardType({ ...containerType, controls: { ...containerType.controls, share: "never" } });
registerCardType(linkType);
registerCardType(queryType);
registerCardType(trashType);
registerCardType(libraryType);
registerCardType(albumType);
registerCardType(albumGroupType);
registerCardType(songType);
registerCardType(lyricsType);
registerCardType(songReviewType);
registerCardType(lyricLineType);
registerCardType(playerType);
registerCardType(queueType);
registerCardType(stageType);
registerCardType(soundType);
registerCardType(serverType);
registerCardType(browserType);
registerCardType(sensorsType);
registerCardType(reviewType);
registerCardType(sorterType);
registerCardType(jobsType);
registerCardType(playlistType);

const container = document.getElementById("root");
if (!container) throw new Error("index.html has no #root element");

const mount = mountChlorofil(container, {
  backend: {
    baseUrl: `${location.origin}/lrc-api/chlorofil`,
    workspaceId: WORKSPACE,
    pollSeconds: 15,
  },
  builtInTypes: false,
  layout: { default: "cards", userCanChange: false },
  chrome: { numbers: false, cardIds: false },
  dock: { bottom: true },
  seed: seedWorkspace,
});
connectPlayer(mount, ensureCards);
