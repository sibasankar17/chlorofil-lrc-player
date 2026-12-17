/**
 * The library's grouping as cards: with "Group albums by" on year, initial or artist, each group is
 * an `album-group` card in the library holding its albums; with no grouping the albums sit in the
 * library itself. Albums and groups are fixed for every caller (`controls: "never"`); only
 * `regroup`, run by the app, lifts that while it moves them.
 */
import {
  type CardId,
  type CardNode,
  selectNode,
  selectParent,
  type ToolEnv,
} from "@chlorofil-os/core";
import { type AlbumGroupData, isAlbumData, isAlbumGroupData, isLibraryData } from "./data";
import { ALBUM, ALBUM_GROUP, LIBRARY } from "../types/names";

type Controls = Partial<Record<"rename" | "move" | "copy" | "delete" | "share" | "add", "never">>;

const FIXED: Controls = {
  rename: "never",
  move: "never",
  copy: "never",
  delete: "never",
  share: "never",
  add: "never",
};

/** The album type's controls; `regroup` lifts `move` while it runs. */
export const ALBUM_CONTROLS: Controls = { ...FIXED };
/** The group type's controls; `regroup` lifts `delete` while it runs. */
export const GROUP_CONTROLS: Controls = { ...FIXED };

/** The group an album belongs to under `key`: its year, the initial of its title, or its artist. */
export function groupValue(key: AlbumGroupData["key"], album: CardNode): string {
  const data = isAlbumData(album.data) ? album.data : null;
  if (key === "year") return data?.year ? String(data.year) : "Unknown year";
  if (key === "artist") {
    const artist = data?.artist.trim() ?? "";
    return artist === "" ? "Unknown artist" : artist;
  }
  const first = (data?.title ?? album.title).trim().charAt(0).toUpperCase();
  return /^[A-Z]$/.test(first) ? first : "#";
}

/**
 * Puts every album where the library's grouping says: into the group card of its value (made when
 * missing), or into the library with no grouping; then deletes the group cards left empty.
 * Returns how many albums moved.
 */
export function regroup(env: ToolEnv): number {
  let tree = env.state.tree;
  const library = findType(tree, LIBRARY);
  if (!library || !isLibraryData(library.data)) return 0;
  const key = library.data.group ?? "none";
  const albums: CardNode[] = [];
  for (const child of library.children) {
    if (child.type === ALBUM) albums.push(child);
    else if (child.type === ALBUM_GROUP)
      albums.push(...child.children.filter((a) => a.type === ALBUM));
  }
  // one card per value: of duplicates (two runs at once, two devices) the fullest stays, the
  // others give up their albums and are deleted as empty
  const groups = new Map<string, CardId>();
  const most = new Map<string, number>();
  for (const child of library.children) {
    if (child.type !== ALBUM_GROUP || !isAlbumGroupData(child.data) || child.data.key !== key) {
      continue;
    }
    if ((most.get(child.data.value) ?? -1) >= child.children.length) continue;
    groups.set(child.data.value, child.id);
    most.set(child.data.value, child.children.length);
  }
  const groupFor = (value: string): CardId => {
    const held = groups.get(value);
    if (held) return held;
    const id = env.newId();
    const data: AlbumGroupData = { key: key as AlbumGroupData["key"], value };
    tree = env.dispatch({
      type: "addChild",
      id,
      parentId: library.id,
      cardType: ALBUM_GROUP,
      data,
      stamp: env.stamp(),
    }).tree;
    tree = env.dispatch({ type: "rename", id, title: value, stamp: env.stamp() }).tree;
    groups.set(value, id);
    return id;
  };

  let moved = 0;
  delete ALBUM_CONTROLS.move;
  delete GROUP_CONTROLS.delete;
  try {
    for (const album of albums) {
      const target = key === "none" ? library.id : groupFor(groupValue(key, album));
      const parent = selectParent(tree, album.id);
      if (parent?.id === target) continue;
      const into = selectNode(tree, target);
      const next = env.dispatch({
        type: "move",
        id: album.id,
        newParentId: target,
        index: into?.children.length ?? 0,
        stamp: env.stamp(),
      });
      if (next.tree !== tree) moved += 1;
      tree = next.tree;
    }
    const now = findType(tree, LIBRARY);
    for (const child of now?.children ?? []) {
      if (child.type === ALBUM_GROUP && child.children.length === 0) {
        tree = env.dispatch({ type: "delete", id: child.id }).tree;
      }
    }
  } finally {
    ALBUM_CONTROLS.move = "never";
    GROUP_CONTROLS.delete = "never";
  }
  return moved;
}

function findType(node: CardNode, type: string): CardNode | undefined {
  if (node.type === type) return node;
  for (const child of node.children) {
    const found = findType(child, type);
    if (found) return found;
  }
  return undefined;
}
