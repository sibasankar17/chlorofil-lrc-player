/**
 * `npm run test:migrate`: `lrc.migrate` on a workspace shaped as the earlier version left it (the
 * queue's links under the player, a song's lyric lines under the song), against the framework's
 * own reducer and the app's parent rules. Exits non-zero when a card did not end where it lives
 * today.
 */
import {
  type CardNode,
  type CardTypeDef,
  initialStateFor,
  LINK_TYPE,
  reducer,
  registerCardType,
  selectNode,
  type ToolEnv,
  type WorkspaceAction,
} from "@chlorofil-os/core";
import { ALBUM_CONTROLS, GROUP_CONTROLS, regroup } from "../src/music/regroup";
import { LYRICS_CONTROLS, REVIEW_CONTROLS, migrate } from "../src/player/tools";
import {
  ALBUM,
  ALBUM_GROUP,
  LIBRARY,
  LINE,
  LYRICS,
  PLAYER,
  QUEUE,
  SONG,
  SONG_REVIEW,
} from "../src/types/names";

const view = (() => ({ unmount: () => undefined })) as unknown as CardTypeDef["views"]["full"];

const type = (name: string, rules: Partial<CardTypeDef>): CardTypeDef =>
  ({
    type: name,
    label: name,
    icon: { name: "square" },
    defaultData: () => ({}),
    isValid: (data: unknown): data is object => typeof data === "object" && data !== null,
    summarize: () => ({}),
    views: { thumbnail: view, full: view },
    ...rules,
  }) as CardTypeDef;

const root = type("container", { acceptsChildren: "any" } as Partial<CardTypeDef>);
for (const def of [
  root,
  type(LINK_TYPE, { acceptsChildren: false }),
  type(PLAYER, { acceptsChildren: [LINK_TYPE] }),
  type(QUEUE, { acceptsChildren: [LINK_TYPE] }),
  type(LIBRARY, { acceptsChildren: [ALBUM, ALBUM_GROUP] }),
  type(ALBUM_GROUP, {
    acceptsChildren: [ALBUM],
    allowedParents: [LIBRARY],
    controls: GROUP_CONTROLS,
  }),
  type(ALBUM, {
    acceptsChildren: [SONG],
    allowedParents: [LIBRARY, ALBUM_GROUP],
    controls: ALBUM_CONTROLS,
  }),
  type(SONG, { acceptsChildren: [LYRICS, SONG_REVIEW, LINE], allowedParents: [ALBUM] }),
  type(LYRICS, { acceptsChildren: [LINE], allowedParents: [SONG], controls: LYRICS_CONTROLS }),
  type(SONG_REVIEW, { acceptsChildren: false, allowedParents: [SONG], controls: REVIEW_CONTROLS }),
  type(LINE, { acceptsChildren: false, allowedParents: [LYRICS, SONG] }),
]) {
  registerCardType(def);
}

let state = initialStateFor(root);
const stamp = () => ({ at: new Date().toISOString(), by: "local" });
const dispatch = (action: WorkspaceAction) => {
  state = reducer(state, action);
  return state;
};
const add = (parentId: string, cardType: string, data: unknown = {}): string => {
  const id = crypto.randomUUID();
  dispatch({ type: "addChild", id, parentId, cardType, data, stamp: stamp() });
  if (!selectNode(state.tree, id)) throw new Error(`could not add a ${cardType} card`);
  return id;
};

const player = add(state.tree.id, PLAYER);
const queue = add(state.tree.id, QUEUE);
const library = add(state.tree.id, LIBRARY, { syncedAt: null });
const album = (artist: string, year: number | null) =>
  add(library, ALBUM, { albumId: artist, artist, year, cover: null, songCount: 1 });
const albums = [album("Pritam", 1994), album("Rahman", 1994), album("Rahman", null)];
const song = add(albums[0] ?? "", SONG);
for (let i = 0; i < 3; i++) add(player, LINK_TYPE, { target: { ref: song } });
const lines = [add(song, LINE), add(song, LINE)];

const env = {
  state,
  dispatch,
  newId: () => crypto.randomUUID(),
  stamp,
} as unknown as ToolEnv;
const moved = migrate(env);

const at = (id: string): CardNode => {
  const node = selectNode(state.tree, id);
  if (!node) throw new Error(`card ${id} is gone`);
  return node;
};
const problems: string[] = [];
const expect = (what: string, ok: boolean) => {
  if (!ok) problems.push(what);
};
expect("5 cards moved", moved === 5);
expect("the player holds no queue entries", at(player).children.length === 0);
expect("the queue card holds the 3 entries", at(queue).children.length === 3);
const held = at(song).children;
expect("the song holds one lyrics card", held.length === 1 && held[0]?.type === LYRICS);
expect(
  "the lyrics card holds the 2 lines in order",
  held[0]?.children.map((child) => child.id).join() === lines.join(),
);
env.state = state;
expect("a second run moves nothing", migrate({ ...env, state } as ToolEnv) === 0);

// nothing is pruned: an empty Lyrics card is the song's lyrics page, a Review card opens it
const emptySong = add(albums[1] ?? "", SONG);
add(emptySong, LYRICS);
add(emptySong, SONG_REVIEW);
const pruned = migrate({ ...env, state } as ToolEnv);
expect("an empty lyrics card and a review card stay", pruned === 0);
expect("the empty song keeps both", at(emptySong).children.length === 2);
expect("a subsequent run moves nothing", migrate({ ...env, state } as ToolEnv) === 0);

// a review card under a song with word-synced lines is kept (links to it stay valid)
const syncedSong = add(albums[2] ?? "", SONG);
const syncedLyrics = add(syncedSong, LYRICS);
add(syncedLyrics, LINE, {
  start: 1,
  text: "hello",
  music: false,
  words: [{ text: "hello", start: 1, end: 1.5 }],
});
const keptReview = add(syncedSong, SONG_REVIEW);
expect("a review of a song with lines is not pruned", migrate({ ...env, state } as ToolEnv) === 0);
expect("the kept review is still there", selectNode(state.tree, keptReview) !== undefined);

// the library's grouping as cards
const groupBy = (group: string) => {
  dispatch({ type: "setData", id: library, data: { syncedAt: null, group }, stamp: stamp() });
  return regroup({ ...env, state } as ToolEnv);
};
const groups = () =>
  at(library)
    .children.filter((child) => child.type === ALBUM_GROUP)
    .map((child) => `${child.title}:${String(child.children.length)}`)
    .sort()
    .join();
expect("by year: 3 albums moved", groupBy("year") === 3);
expect("by year: a card per year", groups() === "1994:2,Unknown year:1");
expect("the album keeps its song and lines", at(song).children[0]?.children.length === 2);
const year = at(library).children.find((child) => child.title === "1994")?.id ?? "";
const before = state;
dispatch({ type: "move", id: albums[2] ?? "", newParentId: year, index: 0, stamp: stamp() });
expect("an album cannot be moved by hand", state === before);
dispatch({ type: "delete", id: year });
expect("a group cannot be deleted by hand", state === before);
expect("by artist: the 3 albums moved", groupBy("artist") === 3);
expect("by artist: the year cards are gone", groups() === "Pritam:1,Rahman:2");
expect("again: nothing moves", regroup({ ...env, state } as ToolEnv) === 0);
expect("no grouping: the albums are back", groupBy("none") === 3 && groups() === "");
expect(
  "no grouping: the library holds the 3 albums",
  at(library).children.filter((child) => child.type === ALBUM).length === 3,
);

if (problems.length > 0) {
  console.log(`FAIL  migrate: ${problems.join("; ")}`);
  process.exit(1);
}
console.log("PASS  migrate: queue entries and lyric lines moved to their cards");
console.log("PASS  regroup: albums into year and artist cards and back, fixed by hand");
