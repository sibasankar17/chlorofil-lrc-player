/**
 * The app's own registry tools around the player card. A song's commands and the album's buttons
 * cannot name the player card (they only know the card they are shown for), and stepping through
 * the queue needs the player's children, which a card action never sees; these tools find the
 * player in the tree and dispatch its actions or add queue entries. Every caller goes through
 * them: views, the audio engine at a song's end, the media keys, the palette, the assistant. A
 * caller that can sound (a page) passes its `device`, and playback moves to it.
 */
import {
  type CardId,
  type CardNode,
  type CommandRegistry,
  isLinkData,
  LINK_TYPE,
  MUTATING,
  registerCommands,
  selectNode,
  type ToolEnv,
} from "@chlorofil-os/core";
import { regroup } from "../music/regroup";
import { LINE, LYRICS, PLAY_TOOL, PLAYER, QUEUE, REGROUP_TOOL, SONG, STAGE } from "../types/names";
import type { PlayerData } from "../types/player";

type Controls = Partial<Record<"rename" | "move" | "copy" | "delete" | "share", "never">>;

export const LYRICS_CONTROLS: Controls = {
  rename: "never",
  move: "never",
  copy: "never",
  delete: "never",
  share: "never",
};

export const REVIEW_CONTROLS: Controls = {
  rename: "never",
  move: "never",
  copy: "never",
  delete: "never",
  share: "never",
};

export const STEP_TOOL = "lrc.player.step";
export const ENQUEUE_TOOL = "lrc.player.enqueue";
export const TOGGLE_TOOL = "lrc.player.toggle";
export const PLAY_LINKS_TOOL = "lrc.player.playLinks";
export const CLEAR_TOOL = "lrc.player.clear";
export const REMOVE_TOOL = "lrc.player.remove";
export const MIGRATE_TOOL = "lrc.migrate";
export const PLAY_PAUSE_TOOL = "lrc.player.playPause";
export const NEXT_TOOL = "lrc.player.next";
export const PREVIOUS_TOOL = "lrc.player.previous";
export const SHUFFLE_TOOL = "lrc.player.shuffle";
export const REPEAT_TOOL = "lrc.player.repeat";
export const LOUDER_TOOL = "lrc.player.louder";
export const QUIETER_TOOL = "lrc.player.quieter";

/** The page that should play (`./device`), on every tool that can start playback. */
const DEVICE_ARG = { type: "string", minLength: 1, maxLength: 64 } as const;

/** The first card of `type` under `node`, depth first. */
function findType(node: CardNode, type: string): CardNode | undefined {
  if (node.type === type) return node;
  for (const child of node.children) {
    const found = findType(child, type);
    if (found) return found;
  }
  return undefined;
}

/** The player card of a workspace tree. */
export const findPlayer = (tree: CardNode): CardNode | undefined => findType(tree, PLAYER);

/** The queue card of a workspace tree: the holder of the queue's link cards. */
export const findQueue = (tree: CardNode): CardNode | undefined => findType(tree, QUEUE);

/** The entries of a queue (or playlist) card: its link children with the song each points to, in order. */
export function queueOf(player: CardNode): { entry: CardId; song: CardId }[] {
  const queue: { entry: CardId; song: CardId }[] = [];
  for (const child of player.children) {
    if (child.type === LINK_TYPE && isLinkData(child.data)) {
      queue.push({ entry: child.id, song: child.data.target.ref });
    }
  }
  return queue;
}

function requirePlayer(env: ToolEnv): CardNode {
  const player = findPlayer(env.state.tree);
  if (!player) throw new Error("This workspace has no player card");
  return player;
}

function requireQueue(env: ToolEnv): CardNode {
  const queue = findQueue(env.state.tree);
  if (!queue) throw new Error("This workspace has no queue card");
  return queue;
}

/** Runs a player action; a `device` that is undefined is left out. */
function run(
  env: ToolEnv,
  player: CardNode,
  name: string,
  given: Record<string, string | undefined>,
): void {
  const args = Object.fromEntries(
    Object.entries(given).filter((pair): pair is [string, string] => pair[1] !== undefined),
  );
  env.dispatch({ type: "runCardAction", ids: [player.id], name, args, stamp: env.stamp() });
}

/** Adds a queue entry for `song`; returns the queue card as it is after that. */
function addEntry(env: ToolEnv, queue: CardNode, song: CardId, index?: number): CardNode {
  const next = env.dispatch({
    type: "addChild",
    id: env.newId(),
    parentId: queue.id,
    cardType: LINK_TYPE,
    data: { target: { ref: song } },
    ...(index === undefined ? {} : { index }),
    stamp: env.stamp(),
  });
  return findQueue(next.tree) ?? queue;
}

/** Removes every queue entry; returns the queue card as it is after that. */
function clearEntries(env: ToolEnv, queue: CardNode): CardNode {
  let tree = env.state.tree;
  for (const { entry } of queueOf(queue)) tree = env.dispatch({ type: "delete", id: entry }).tree;
  return findQueue(tree) ?? queue;
}

/**
 * Queues `songs` and, with `play`, starts the one at `start`. Playing replaces the queue (the
 * songs become the queue, as an album or a playlist does in any player); without `play` they go to
 * the end, and a song the queue already holds is not added a second time. `env.state` is the
 * state the call began with, so the entries are read from the queue the dispatches return.
 */
function queueAndPlay(
  env: ToolEnv,
  songs: readonly CardId[],
  play: boolean,
  device: string | undefined,
  start = 0,
): number {
  const player = requirePlayer(env);
  let queue = requireQueue(env);
  if (play) queue = clearEntries(env, queue);
  const held = new Set(queueOf(queue).map((item) => item.song));
  let added = 0;
  for (const song of songs) {
    if (held.has(song)) continue;
    held.add(song);
    queue = addEntry(env, queue, song);
    added += 1;
  }
  const first = songs[Math.max(0, Math.min(start, songs.length - 1))];
  if (play && first !== undefined) {
    const entry = queueOf(queue).find((item) => item.song === first);
    if (entry) run(env, player, "playEntry", { ...entry, device });
  }
  return added;
}

/**
 * Brings a workspace made by an earlier version to today's shape, once: the queue's entries move
 * from under the player to the queue card, and a song's lyric lines move from under the song into
 * its lyrics card (made here when the song has none). Returns how many cards moved.
 */
export function migrate(env: ToolEnv): number {
  let tree = env.state.tree;
  let moved = 0;
  const move = (id: CardId, to: CardNode, index: number) => {
    tree = env.dispatch({ type: "move", id, newParentId: to.id, index, stamp: env.stamp() }).tree;
    moved += 1;
  };
  const player = findPlayer(tree);
  const queue = findQueue(tree);
  if (player && queue) {
    let at = queue.children.length;
    for (const child of player.children) if (child.type === LINK_TYPE) move(child.id, queue, at++);
  }
  const songs: CardNode[] = [];
  const collect = (node: CardNode) => {
    if (node.type === SONG && node.children.some((child) => child.type === LINE)) songs.push(node);
    else for (const child of node.children) collect(child);
  };
  collect(tree);
  for (const song of songs) {
    let lyrics = song.children.find((child) => child.type === LYRICS);
    if (!lyrics) {
      const id = env.newId();
      tree = env.dispatch({
        type: "addChild",
        id,
        parentId: song.id,
        cardType: LYRICS,
        stamp: env.stamp(),
      }).tree;
      lyrics = selectNode(tree, id);
      if (!lyrics) continue;
      tree = env.dispatch({ type: "rename", id, title: "Lyrics", stamp: env.stamp() }).tree;
    }
    let at = lyrics.children.length;
    for (const child of song.children) if (child.type === LINE) move(child.id, lyrics, at++);
  }
  // Nothing is pruned any more: an empty Lyrics card is the song's lyrics page (lines come later),
  // and a Review card opens it; links to both must keep working.
  return moved;
}

const isSong = (env: ToolEnv, id: CardId): boolean => selectNode(env.state.tree, id)?.type === SONG;

/**
 * Moves through the queue: by 1 to the next entry (a random one with shuffle, the first again with
 * repeat all), by -1 to the one before; pauses when there is none. Returns the entry now playing.
 */
function step(env: ToolEnv, by: 1 | -1, device: string | undefined): CardId | null {
  const player = requirePlayer(env);
  const { cursor, shuffle, repeat } = player.data as PlayerData;
  const queue = queueOf(requireQueue(env));
  const at = queue.findIndex((item) => item.entry === cursor);
  let to = at + by;
  if (shuffle && by === 1 && queue.length > 1) {
    do to = Math.floor(Math.random() * queue.length);
    while (to === at);
  } else if (repeat === "all" && queue.length > 0) to = (to + queue.length) % queue.length;
  const target = queue[to];
  if (target) run(env, player, "playEntry", { ...target, device });
  else run(env, player, "pause", {});
  return target?.entry ?? null;
}

/** The arguments of the one-click player tools: only the page that should play. */
const DEVICE_ONLY = {
  type: "object",
  properties: { device: DEVICE_ARG },
  additionalProperties: false,
} as const;

/** The repeat modes in the order "Repeat" steps through them. */
const REPEAT_CYCLE = ["off", "all", "one"] as const;

/** Registers the player tools; returns the function that unregisters them. */
export function registerPlayerTools(registry: CommandRegistry): () => void {
  const offs = [
    registry.register({
      name: PLAY_TOOL,
      title: "Play song",
      description:
        'Plays a song card now (mode "now", the default; from its queue entry when it has one), or queues it right after the playing entry ("next") or at the end of the queue ("last").',
      inputSchema: {
        type: "object",
        properties: {
          song: { type: "string", minLength: 1 },
          mode: { type: "string", enum: ["now", "next", "last"] },
          device: DEVICE_ARG,
        },
        required: ["song"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: ({ song, mode, device }, env) => {
        const player = requirePlayer(env);
        if (!isSong(env, song)) throw new Error("That card is not a song");
        if (mode === "next" || mode === "last") {
          const { cursor } = player.data as PlayerData;
          let queue = requireQueue(env);
          for (const item of queueOf(queue)) {
            if (item.song === song && item.entry !== cursor) {
              queue = findQueue(env.dispatch({ type: "delete", id: item.entry }).tree) ?? queue;
            }
          }
          if (!queueOf(queue).some((item) => item.song === song)) {
            const at = queue.children.findIndex((child) => child.id === cursor);
            addEntry(env, queue, song, mode === "next" && at >= 0 ? at + 1 : undefined);
          }
        } else {
          const entry = queueOf(requireQueue(env)).find((item) => item.song === song);
          if (entry) run(env, player, "playEntry", { ...entry, device });
          else run(env, player, "playSong", { song, device });
        }
        return { song, mode: mode ?? "now" };
      },
    }),
    registry.register({
      name: ENQUEUE_TOOL,
      title: "Queue songs",
      description:
        "Adds song cards to the end of the queue, in the order given (a song already queued is not added again); with play, they replace the queue and the one at start (default the first) plays.",
      inputSchema: {
        type: "object",
        properties: {
          songs: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 },
          play: { type: "boolean" },
          start: { type: "integer", minimum: 0 },
          device: DEVICE_ARG,
        },
        required: ["songs"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: ({ songs, play, start, device }, env) => {
        const queued = songs.filter((song) => isSong(env, song));
        const first = songs[start ?? 0];
        const at = first === undefined ? 0 : Math.max(0, queued.indexOf(first));
        return { queued: queueAndPlay(env, queued, play === true, device, at) };
      },
    }),
    registry.register({
      name: STEP_TOOL,
      title: "Next or previous song",
      description:
        "Moves through the queue: by 1 to the next entry (a random one with shuffle, the first again with repeat all), by -1 to the one before; pauses when there is none.",
      inputSchema: {
        type: "object",
        properties: { by: { type: "integer", enum: [1, -1] }, device: DEVICE_ARG },
        required: ["by"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: ({ by, device }, env) => ({ entry: step(env, by, device) }),
    }),
    registry.register({
      name: PLAY_LINKS_TOOL,
      title: "Play a playlist",
      description:
        "Makes the songs a card's link children point to (a playlist) the queue, in order, and starts the first.",
      inputSchema: {
        type: "object",
        properties: { card: { type: "string", minLength: 1 }, device: DEVICE_ARG },
        required: ["card"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: ({ card, device }, env) => {
        const holder = selectNode(env.state.tree, card);
        const songs = holder ? queueOf(holder).map((item) => item.song) : [];
        const queued = songs.filter((song) => isSong(env, song));
        return { queued: queueAndPlay(env, queued, true, device) };
      },
    }),
    registry.register({
      name: CLEAR_TOOL,
      title: "Clear the queue",
      description: "Removes every entry from the queue; the loaded song stays loaded.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: (_args, env) => {
        const queue = requireQueue(env);
        const removed = queueOf(queue).length;
        clearEntries(env, queue);
        return { removed };
      },
    }),
    registry.register({
      name: REMOVE_TOOL,
      title: "Remove from the queue",
      description: "Removes one queue entry (a link card of the queue card).",
      inputSchema: {
        type: "object",
        properties: { entry: { type: "string", minLength: 1 } },
        required: ["entry"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: ({ entry }, env) => {
        const held = queueOf(requireQueue(env)).some((item) => item.entry === entry);
        if (held) env.dispatch({ type: "delete", id: entry });
        return { removed: held };
      },
    }),
    registry.register({
      name: MIGRATE_TOOL,
      title: "Update the workspace",
      description:
        "Moves the queue's entries to the queue card and each song's lyric lines into its lyrics card, for a workspace made by an earlier version.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: MUTATING,
      exposedTo: ["ui"],
      sync: true,
      handler: (_args, env) => ({ moved: migrate(env) }),
    }),
    registry.register({
      name: REGROUP_TOOL,
      title: "Arrange the library",
      description:
        "Puts the library's albums into a card per year, initial or artist, as its grouping says, or back into the library with no grouping.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: MUTATING,
      exposedTo: ["ui"],
      sync: true,
      handler: (_args, env) => ({ moved: regroup(env) }),
    }),
    registry.register({
      name: TOGGLE_TOOL,
      title: "Play or pause",
      description: "Resumes the loaded song (on: true) or pauses it (on: false).",
      inputSchema: {
        type: "object",
        properties: { on: { type: "boolean" }, device: DEVICE_ARG },
        required: ["on"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: ({ on, device }, env) => {
        run(env, requirePlayer(env), on ? "resume" : "pause", on ? { device } : {});
        return { on };
      },
    }),
    // one click each, no arguments to fill in: the palette (Ctrl+K) and the cards' top bars
    registry.register({
      name: PLAY_PAUSE_TOOL,
      title: "Play / pause",
      description: "Pauses the song that plays, or plays the loaded one.",
      inputSchema: DEVICE_ONLY,
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: ({ device }, env) => {
        const player = requirePlayer(env);
        const on = !(player.data as PlayerData).playing;
        run(env, player, on ? "resume" : "pause", on ? { device } : {});
        return { on };
      },
    }),
    registry.register({
      name: NEXT_TOOL,
      title: "Next song",
      description: "Plays the next queue entry (a random one with shuffle).",
      inputSchema: DEVICE_ONLY,
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: ({ device }, env) => ({ entry: step(env, 1, device) }),
    }),
    registry.register({
      name: PREVIOUS_TOOL,
      title: "Previous song",
      description: "Plays the queue entry before the playing one.",
      inputSchema: DEVICE_ONLY,
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: ({ device }, env) => ({ entry: step(env, -1, device) }),
    }),
    registry.register({
      name: SHUFFLE_TOOL,
      title: "Shuffle on / off",
      description: "Turns shuffle on, or off when it is on.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: (_args, env) => {
        const player = requirePlayer(env);
        const on = !(player.data as PlayerData).shuffle;
        env.dispatch({
          type: "runCardAction",
          ids: [player.id],
          name: "setShuffle",
          args: { on },
          stamp: env.stamp(),
        });
        return { on };
      },
    }),
    registry.register({
      name: REPEAT_TOOL,
      title: "Repeat: off, all, one",
      description:
        "Steps repeat to its next mode: off, then all (the queue wraps), then one (the song loops).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: MUTATING,
      exposedTo: ["ui", "assistant"],
      sync: true,
      handler: (_args, env) => {
        const player = requirePlayer(env);
        const now = REPEAT_CYCLE.indexOf((player.data as PlayerData).repeat);
        const mode = REPEAT_CYCLE[(now + 1) % REPEAT_CYCLE.length] ?? "off";
        run(env, player, "setRepeat", { mode });
        return { mode };
      },
    }),
    ...(
      [
        [LOUDER_TOOL, "Volume up", 0.1],
        [QUIETER_TOOL, "Volume down", -0.1],
      ] as const
    ).map(([name, title, by]) =>
      registry.register({
        name,
        title,
        description: `${by > 0 ? "Raises" : "Lowers"} the volume by a tenth.`,
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: MUTATING,
        exposedTo: ["ui", "assistant"],
        sync: true,
        handler: (_args, env) => {
          const player = requirePlayer(env);
          const value =
            Math.round(Math.max(0, Math.min(1, (player.data as PlayerData).volume + by)) * 10) / 10;
          env.dispatch({
            type: "runCardAction",
            ids: [player.id],
            name: "setVolume",
            args: { value },
            stamp: env.stamp(),
          });
          return { value };
        },
      }),
    ),
  ];
  return () => {
    for (const off of offs) off();
  };
}

/**
 * Play / pause, previous and next in the top bar of home, the groups and the Stage (a thumbnail
 * shows the first, the rest go to its menu), playing on `device`; returns the function that
 * removes them.
 */
export function registerPlayerCommands(device: string): () => void {
  const here = { device };
  // only where no card has its own Play: home, groups and the Stage
  return registerCommands({
    types: ["container", STAGE],
    toolbar: [
      {
        label: "Play / pause",
        icon: { name: "play" },
        tool: { name: PLAY_PAUSE_TOOL, args: here },
      },
      {
        label: "Previous song",
        icon: { name: "skip-back" },
        tool: { name: PREVIOUS_TOOL, args: here },
      },
      { label: "Next song", icon: { name: "skip-forward" }, tool: { name: NEXT_TOOL, args: here } },
    ],
  });
}
