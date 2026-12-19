/**
 * The app's own handle on the mounted workspace: its store and registry, bound once the mount has
 * booted. Card views reach other cards only through `ctx` (their children, reads, their own
 * actions); what the user does across cards from a view's button (play this song, stamp that line,
 * make a playlist) goes through here as caller `ui`, the same registry calls the shell's menus,
 * tables and bulk bar make.
 */
import {
  type CardId,
  type CardNode,
  type CommandRegistry,
  isLinkData,
  type JsonObject,
  LINK_TYPE,
  ROOT_ID,
  type WorkspaceStore,
} from "@chlorofil-os/core";
import { useSyncExternalStore } from "react";
import { isSongData, type SongData } from "./music/data";
import { slugOf } from "./lyrics/lrc";
import { ALBUM, PLAYER, PLAYLIST, QUEUE, SONG } from "./types/names";
import type { PlayerData } from "./types/player";

let store: WorkspaceStore | null = null;
let registry: CommandRegistry | null = null;

export function bindWorkspace(boundStore: WorkspaceStore, boundRegistry: CommandRegistry): void {
  store = boundStore;
  registry = boundRegistry;
  boundStore.subscribe(() => {
    for (const listener of listeners) listener();
  });
  for (const listener of listeners) listener();
}

/** Current workspace tree, or null before the mount has booted. */
export const getTree = (): CardNode | null => store?.getState().tree ?? null;

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * `pick(tree)` of the bound workspace, re-read on every change of it; `pick` returns a string (or
 * null), so the component re-renders only when what it reads changed. Null before the mount booted.
 */
export function useTree(pick: (tree: CardNode) => string | null): string | null {
  return useSyncExternalStore(subscribe, () => {
    const tree = store?.getState().tree;
    return tree ? pick(tree) : null;
  });
}

function firstOf(node: CardNode, type: string): CardNode | undefined {
  if (node.type === type) return node;
  for (const child of node.children) {
    const found = firstOf(child, type);
    if (found) return found;
  }
  return undefined;
}

/** The queue card: its id and how many entries it holds; null when the workspace has none yet. */
export function useQueue(): { id: CardId; count: number } | null {
  const key = useTree((tree) => {
    const queue = tree.children.find((child) => child.type === QUEUE);
    return queue ? `${queue.id}\n${String(queue.children.length)}` : null;
  });
  if (key === null) return null;
  const [id = "", count] = key.split("\n");
  return { id, count: Number(count) };
}

/** The id of the first card of `type` in the workspace; null when it has none. */
export function useCardOfType(type: string): CardId | null {
  return useTree((tree) => firstOf(tree, type)?.id ?? null);
}

/** The queue entry playback is at (the player card's cursor); null when none. */
export function useCursor(): CardId | null {
  return useTree((tree) => {
    const player = firstOf(tree, PLAYER);
    return ((player?.data as { cursor?: unknown } | undefined)?.cursor as string | null) ?? null;
  });
}

/** The player card's data from the workspace tree; null before boot or when none. */
export function usePlayerData(): PlayerData | null {
  return useSyncExternalStore(subscribe, () => {
    const tree = store?.getState().tree;
    const player = tree ? firstOf(tree, PLAYER) : undefined;
    return (player?.data as PlayerData | undefined) ?? null;
  });
}

/** The song card a card sits under (a song's lyrics card): its id, title and data. */
export function songAbove(card: CardId): { id: CardId; title: string; data: SongData } | null {
  const tree = store?.getState().tree;
  if (!tree) return null;
  let found: { id: CardId; title: string; data: SongData } | null = null;
  const visit = (node: CardNode, song: CardNode | null): boolean => {
    if (node.id === card) {
      if (song && isSongData(song.data))
        found = { id: song.id, title: song.title, data: song.data };
      return true;
    }
    const above = node.type === SONG ? node : song;
    return node.children.some((child) => visit(child, above));
  };
  visit(tree, null);
  return found;
}

/** Finds a song card anywhere in the workspace matching a title or slug. */
export function findSongInTree(slug: string): { id: CardId; title: string; data: SongData } | null {
  const tree = store?.getState().tree;
  if (!tree) return null;
  const norm = slug.trim().toLowerCase();
  const slugified = slugOf(slug);
  let found: { id: CardId; title: string; data: SongData } | null = null;
  const visit = (node: CardNode): boolean => {
    if (node.type === SONG && isSongData(node.data)) {
      const nodeTitleNorm = node.title.trim().toLowerCase();
      const nodeSlug = slugOf(node.title);
      const path = node.data.path;
      const file = path
        .split("/")
        .pop()
        ?.replace(/\.[^.]+$/, "")
        .replace(/^(\d+\s*[-.]\s*)+/, "");
      if (
        nodeTitleNorm === norm ||
        nodeSlug === slugified ||
        (file && (slugOf(file) === slugified || file.toLowerCase() === norm))
      ) {
        found = { id: node.id, title: node.title, data: node.data };
        return true;
      }
    }
    return node.children.some(visit);
  };
  visit(tree);
  return found;
}

/** Finds an album card anywhere in the workspace matching an album title or albumId. */
export function findAlbumInTree(
  album: string,
  albumId?: string,
): { id: CardId; title: string } | null {
  const tree = store?.getState().tree;
  if (!tree) return null;
  const norm = album.trim().toLowerCase();
  let found: { id: CardId; title: string } | null = null;
  const visit = (node: CardNode): boolean => {
    if (node.type === ALBUM) {
      const idMatch = albumId && (node.data as { albumId?: string }).albumId === albumId;
      if (idMatch || node.title.trim().toLowerCase() === norm) {
        found = { id: node.id, title: node.title };
        return true;
      }
    }
    return node.children.some(visit);
  };
  visit(tree);
  return found;
}

/** One registry call as the user; nothing happens before the mount has booted. */
export function userCall(tool: string, args: JsonObject): void {
  void registry?.callTool(tool, args, "ui");
}

/** A synchronous registry call as the user; the result's structured content, or null. */
export function userCallSync(tool: string, args: JsonObject): JsonObject | null {
  const result = registry?.callToolSync(tool, args, "ui");
  if (!result || result.isError) return null;
  return (result.structuredContent ?? null) as JsonObject | null;
}

/** Creates a card synchronously under parentId, optionally at index; returns new card id or null. */
export function createCard(args: {
  parentId: string;
  type?: string;
  data?: unknown;
  index?: number;
  title?: string;
}): string | null {
  const result = userCallSync("workspace.card.create", args as unknown as JsonObject);
  return typeof result?.["id"] === "string" ? result["id"] : null;
}

function walk(node: CardNode, visit: (node: CardNode) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

function find(node: CardNode, id: CardId): CardNode | undefined {
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = find(child, id);
    if (found) return found;
  }
  return undefined;
}

/** The song cards of the workspace by their Navidrome id. */
export function songCardsById(): Map<string, CardId> {
  const cards = new Map<string, CardId>();
  const tree = store?.getState().tree;
  if (tree) {
    walk(tree, (node) => {
      if (node.type === SONG && isSongData(node.data)) cards.set(node.data.songId, node.id);
    });
  }
  return cards;
}

/** The Navidrome ids of the songs a card's link children point to, in order. */
export function linkedSongIds(card: CardId): string[] {
  const tree = store?.getState().tree;
  const holder = tree && find(tree, card);
  if (!tree || !holder) return [];
  const ids: string[] = [];
  for (const child of holder.children) {
    if (child.type !== LINK_TYPE || !isLinkData(child.data)) continue;
    const song = find(tree, child.data.target.ref);
    if (song && isSongData(song.data)) ids.push(song.data.songId);
  }
  return ids;
}

/** A queue or playlist entry as a row shows it: the link card and the song it points to. */
export interface LinkedSong {
  readonly entry: CardId;
  readonly song: CardId;
  readonly songId: string;
  readonly title: string;
  readonly artist: string;
  /** Seconds. */
  readonly duration: number;
  readonly cover: string | null;
}

/** The songs a card's link children point to, in order, with what a row shows of each. */
export function linkedSongs(card: CardId): LinkedSong[] {
  const tree = store?.getState().tree;
  const holder = tree && find(tree, card);
  if (!tree || !holder) return [];
  const rows: LinkedSong[] = [];
  for (const child of holder.children) {
    if (child.type !== LINK_TYPE || !isLinkData(child.data)) continue;
    const song = find(tree, child.data.target.ref);
    if (!song || !isSongData(song.data)) continue;
    const { songId, artist, duration, cover } = song.data;
    rows.push({
      entry: child.id,
      song: song.id,
      songId,
      title: song.title,
      artist,
      duration,
      cover,
    });
  }
  return rows;
}

/**
 * Makes a playlist card titled `title` with one link per song card, under the "Playlists" group
 * when the workspace has one, else under the root. Returns the new card's id, or null when the
 * shell refused.
 */
export function createPlaylist(
  title: string,
  songs: readonly CardId[],
  navidromeId: string | null = null,
): CardId | null {
  const tree = store?.getState().tree;
  const group = tree?.children.find(
    (child) => child.type === "container" && child.title === "Playlists",
  );
  const made = userCallSync("workspace.card.create", {
    parentId: group?.id ?? ROOT_ID,
    type: PLAYLIST,
    title,
    data: { navidromeId },
  });
  const id = typeof made?.["id"] === "string" ? made["id"] : null;
  if (id === null) return null;
  for (const song of songs) {
    userCallSync("workspace.card.create", {
      parentId: id,
      type: LINK_TYPE,
      data: { target: { ref: song } },
    });
  }
  return id;
}

/** The playlist cards of the workspace that came from Navidrome, by its playlist id. */
export function playlistCardsByNavidromeId(): Map<string, CardId> {
  const cards = new Map<string, CardId>();
  const tree = store?.getState().tree;
  if (tree) {
    walk(tree, (node) => {
      const id = (node.data as { navidromeId?: unknown } | null)?.navidromeId;
      if (node.type === PLAYLIST && typeof id === "string") cards.set(id, node.id);
    });
  }
  return cards;
}
