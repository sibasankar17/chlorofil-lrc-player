/**
 * `library`, `album`, `song`: the Navidrome library as cards. The library holds albums, an album
 * holds its songs; they are created only by the library's and the album's own views from what
 * Navidrome lists, mirror it and cannot be renamed, moved, copied or deleted by hand. A song publishes what every other card needs of it as
 * facts; albums and the library roll the lyric counts up into their progress.
 */
import {
  cardAction,
  type CardActionDef,
  type CardTypeDef,
  type ChildSummary,
  IDEMPOTENT,
  type ObjectSchema,
} from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import {
  type AlbumData,
  type AlbumGroupData,
  FACT,
  formatLength,
  isAlbumData,
  isAlbumGroupData,
  isAnalysis,
  isRaag,
  raagLane,
  isLibraryData,
  isSongData,
  type LibraryData,
  LYRICS_LABEL,
  type LyricsState,
  numberFact,
  type SongData,
  ZONES,
} from "../music/data";
import {
  AlbumFull,
  AlbumGroupFull,
  AlbumGroupThumbnail,
  AlbumSettings,
  AlbumThumbnail,
  LibraryFull,
  LibrarySettings,
  LibraryThumbnail,
  SongThumbnail,
} from "../views/MusicViews";
import { SongFull, SongSettings } from "../views/SongViews";

import { ALBUM_CONTROLS, GROUP_CONTROLS } from "../music/regroup";
import { ALBUM, ALBUM_GROUP, LIBRARY, LINE, LYRICS, PLAY_TOOL, SONG, SONG_REVIEW } from "./names";

/**
 * Cards that mirror Navidrome: nothing the user does by hand can change where or what they are.
 * Albums and songs arrive only through the parent's own view (`ctx.addChild`), which reads
 * Navidrome; a song's lyric lines are added by the song's view the same way.
 */
const MIRRORED = {
  rename: "never",
  move: "never",
  copy: "never",
  delete: "never",
  share: "never",
  add: "never",
} as const;

/** `cardAction` for the song type: fixes the data type, so each action's arguments are inferred from its schema. */
const songAction = <const S extends ObjectSchema>(def: CardActionDef<SongData, S>) =>
  cardAction<SongData, S>(def);

/** Lyric counts summed over `children`: songs with lyrics, and songs in all. */
function coverage(children: readonly ChildSummary[]): { synced: number; total: number } {
  let synced = 0;
  let total = 0;
  for (const child of children) {
    synced += numberFact(child.summary.facts, FACT.synced);
    total += numberFact(child.summary.facts, FACT.total);
  }
  return { synced, total };
}

const ORDER = {
  type: "object",
  properties: { value: { type: "string", enum: ["track", "title"] } },
  required: ["value"],
  additionalProperties: false,
} as const;

const ON = {
  type: "object",
  properties: { on: { type: "boolean" } },
  required: ["on"],
  additionalProperties: false,
} as const;

const SYNCED = {
  type: "object",
  properties: { at: { type: "string", minLength: 1 } },
  required: ["at"],
  additionalProperties: false,
} as const;

const LIBRARY_SORT = {
  type: "object",
  properties: {
    value: {
      type: "string",
      enum: ["title-asc", "title-desc", "year-desc", "year-asc", "artist-asc"],
    },
  },
  required: ["value"],
  additionalProperties: false,
} as const;

const LIBRARY_GROUP = {
  type: "object",
  properties: {
    value: {
      type: "string",
      enum: ["none", "year", "alpha", "artist"],
    },
  },
  required: ["value"],
  additionalProperties: false,
} as const;

/** What lyrics a song has, from its line cards: none, lines, words on every sung line, or reviewed. */
function lyricsOf(data: SongData, children: readonly ChildSummary[]) {
  let lines = 0;
  let stamped = 0;
  let worded = 0;
  let flagged = 0;
  for (const child of children) {
    lines += numberFact(child.summary.facts, FACT.lines);
    stamped += numberFact(child.summary.facts, FACT.stamped);
    worded += numberFact(child.summary.facts, FACT.worded);
    flagged += numberFact(child.summary.facts, FACT.flagged);
  }
  const state: LyricsState =
    lines === 0 ? "none" : worded < lines ? "lines" : data.reviewed ? "reviewed" : "words";
  return { lines, stamped, worded, flagged, state };
}

export const songType: CardTypeDef<SongData> = {
  type: SONG,
  label: "Song",
  icon: { name: "music" },
  defaultData: () => ({
    songId: "",
    albumId: "",
    album: "",
    artist: "",
    path: "",
    track: null,
    year: null,
    duration: 0,
    cover: null,
    reviewed: false,
  }),
  isValid: isSongData,
  acceptsChildren: [LYRICS, SONG_REVIEW, LINE],
  defaultChildType: LYRICS,
  allowedParents: [ALBUM],
  controls: MIRRORED,
  display: { number: false, recommendedActions: false },
  tileSpan: { cols: 1, rows: 1 },
  summarize: (data, children) => {
    const { lines, stamped, flagged, state } = lyricsOf(data, children);
    const sound = data.analysis ?? null;
    const zone = data.zone ?? sound?.zone ?? null;
    return {
      text: data.artist,
      status: {
        label: LYRICS_LABEL[state],
        tone: state === "none" ? "neutral" : state === "reviewed" ? "success" : "info",
      },
      metrics: [
        { label: "Length", value: formatLength(data.duration) },
        ...(lines > 0
          ? [{ label: "Lines timed", value: `${String(stamped)} / ${String(lines)}` }]
          : []),
      ],
      ...(lines > 0 ? { progress: stamped / lines } : {}),
      ...(flagged > 0 ? { badge: { value: flagged, tone: "warning" as const } } : {}),
      facts: {
        [FACT.flagged]: flagged,
        [FACT.published]: data.publishedAt ? 1 : 0,
        [FACT.stems]: data.stems === true,
        [FACT.cues]: [0, 1, 2].map((slot) => data.cues?.[slot] ?? null),
        ...(zone === null ? {} : { [FACT.zone]: zone }),
        ...(data.raag ? { [FACT.raag]: raagLane(data.raag), [FACT.sa]: data.raag.tonic } : {}),
        ...(sound === null
          ? {}
          : {
              [FACT.key]: sound.key,
              [FACT.camelot]: sound.camelot,
              [FACT.bpm]: sound.bpm,
              [FACT.texture]: sound.texture,
              [FACT.brightness]: sound.brightness,
              [FACT.dynamics]: sound.dynamics,
            }),
        [FACT.songId]: data.songId,
        [FACT.albumId]: data.albumId,
        [FACT.album]: data.album,
        [FACT.artist]: data.artist,
        [FACT.path]: data.path,
        [FACT.duration]: data.duration,
        [FACT.length]: formatLength(data.duration),
        [FACT.lyricsState]: state,
        [FACT.lyricsLabel]: LYRICS_LABEL[state],
        [FACT.synced]: state === "none" ? 0 : 1,
        [FACT.total]: 1,
        [FACT.lines]: lines,
        [FACT.stamped]: stamped,
        ...(data.track === null ? {} : { [FACT.track]: data.track }),
        ...(data.year === null ? {} : { [FACT.year]: data.year }),
        ...(data.cover === null ? {} : { [FACT.cover]: data.cover }),
      },
    };
  },
  describe: (data) => `Song by ${data.artist} on ${data.album}, ${formatLength(data.duration)}`,
  actions: {
    setAnalysis: songAction({
      title: "Set analysis",
      description:
        "Records what the song sounds like (zone, key, Camelot code, tempo, texture, brightness, dynamics), as the lrc-sync service analysed it.",
      inputSchema: {
        type: "object",
        properties: { analysis: { type: "object" } },
        required: ["analysis"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { analysis }) => {
        if (!isAnalysis(analysis)) return { data, result: { ok: false } };
        const { zone, key, camelot, bpm, texture, brightness, centroid, dynamics } = analysis;
        return {
          data: {
            ...data,
            analysis: { zone, key, camelot, bpm, texture, brightness, centroid, dynamics },
          },
          result: { ok: true },
        };
      },
    }),
    setRaag: songAction({
      title: "Set raag",
      description:
        "Records the song's melodic analysis (Sa, swaras, the closest reference raag and how sure it is), as the lrc-sync service read it.",
      inputSchema: {
        type: "object",
        properties: { raag: { type: "object" } },
        required: ["raag"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { raag }) => {
        if (!isRaag(raag)) return { data, result: { ok: false } };
        const { tonic, tonicConfidence, tonicSource, classification, reason, name, confidence } =
          raag;
        return {
          data: {
            ...data,
            raag: {
              tonic,
              tonicConfidence,
              tonicSource,
              classification,
              reason,
              name,
              confidence,
              swaras: [...raag.swaras],
            },
          },
          result: { ok: true },
        };
      },
    }),
    setZone: songAction({
      title: "Set zone",
      description:
        "Files the song under an instrument zone by hand (Sub & Kick, Bass, Mids, Presence, Air), over the analysed one; an empty value takes the analysed zone again.",
      inputSchema: {
        type: "object",
        properties: { value: { type: "string" } },
        required: ["value"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      run: (data, { value }) => {
        const zone = (ZONES as readonly string[]).includes(value) ? value : null;
        return { data: { ...data, zone }, result: { zone } };
      },
    }),
    markPublished: songAction({
      title: "Mark published",
      description: "Records when the song's lines were written to the library as an .lrc file.",
      inputSchema: {
        type: "object",
        properties: { at: { type: "string", minLength: 1 } },
        required: ["at"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { at }) => ({ data: { ...data, publishedAt: at }, result: { at } }),
    }),
    markStems: songAction({
      title: "Mark stems",
      description: "Records that the service holds the song's vocals and music as separate tracks.",
      inputSchema: {
        type: "object",
        properties: { on: { type: "boolean" } },
        required: ["on"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { on }) => ({ data: { ...data, stems: on }, result: { on } }),
    }),
    setCue: songAction({
      title: "Set hot cue",
      description:
        "Sets one of the song's three hot cues (slot 0 to 2) to a time in seconds; a negative time clears it.",
      inputSchema: {
        type: "object",
        properties: {
          slot: { type: "integer", minimum: 0, maximum: 2 },
          at: { type: "number" },
        },
        required: ["slot", "at"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      run: (data, { slot, at }) => ({
        data: {
          ...data,
          cues: [0, 1, 2].map((index) =>
            index === slot
              ? at < 0
                ? null
                : Math.round(at * 100) / 100
              : (data.cues?.[index] ?? null),
          ),
        },
        result: { slot, at },
      }),
    }),
    markReviewed: songAction({
      title: "Mark reviewed",
      description: "Records that the word timing of the song was checked (on), or takes that back.",
      inputSchema: {
        type: "object",
        properties: { on: { type: "boolean" } },
        required: ["on"],
        additionalProperties: false,
      },
      annotations: IDEMPOTENT,
      run: (data, { on }) => ({ data: { ...data, reviewed: on }, result: { on } }),
    }),
  },
  commands: {
    toolbar: [
      {
        label: "Play",
        icon: { name: "play" },
        tool: { name: PLAY_TOOL, args: (cardId) => ({ song: cardId, mode: "now" }) },
      },
    ],
    menu: [
      {
        label: "Play",
        icon: { name: "play" },
        tool: { name: PLAY_TOOL, args: (cardId) => ({ song: cardId, mode: "now" }) },
      },
      {
        label: "Play next",
        icon: { name: "list-start" },
        tool: { name: PLAY_TOOL, args: (cardId) => ({ song: cardId, mode: "next" }) },
      },
      {
        label: "Add to queue",
        icon: { name: "list-plus" },
        tool: { name: PLAY_TOOL, args: (cardId) => ({ song: cardId, mode: "last" }) },
      },
    ],
    palette: [
      {
        label: "Play this song",
        icon: { name: "play" },
        tool: { name: PLAY_TOOL, args: (cardId) => ({ song: cardId, mode: "now" }) },
      },
    ],
  },
  views: {
    thumbnail: fromReact(SongThumbnail),
    full: fromReact(SongFull),
    settings: fromReact(SongSettings),
  },
};

export const albumType: CardTypeDef<AlbumData> = {
  type: ALBUM,
  label: "Album",
  icon: { name: "disc-3" },
  defaultData: () => ({ albumId: "", artist: "", year: null, cover: null, songCount: 0 }),
  isValid: isAlbumData,
  acceptsChildren: [SONG],
  defaultChildType: SONG,
  allowedParents: [LIBRARY, ALBUM_GROUP],
  controls: ALBUM_CONTROLS,
  display: { number: false, recommendedActions: false },
  tileSpan: { cols: 2, rows: 2 },
  childPreview: () => "list",
  summarize: (data, children) => {
    const { synced, total } = coverage(children);
    const songs = total || data.songCount;
    const title = data.title ?? data.artist;
    const firstChar = title.trim().charAt(0).toUpperCase();
    const initial = /^[A-Z]$/.test(firstChar) ? firstChar : firstChar ? "#" : undefined;
    return {
      text: [data.artist, data.year].filter(Boolean).join(" · "),
      metrics: [
        { label: "Songs", value: songs },
        ...(total > 0 ? [{ label: "With lyrics", value: synced }] : []),
      ],
      ...(total > 0 ? { progress: synced / total } : {}),
      facts: {
        [FACT.albumId]: data.albumId,
        [FACT.artist]: data.artist,
        [FACT.synced]: synced,
        [FACT.total]: songs,
        ...(data.year === null ? {} : { [FACT.year]: data.year }),
        ...(data.cover === null ? {} : { [FACT.cover]: data.cover }),
        ...(initial ? { [FACT.initial]: initial } : {}),
      },
    };
  },
  describe: (data) => `Album by ${data.artist}${data.year ? `, ${data.year}` : ""}`,
  actions: {
    setOrder: cardAction<AlbumData, typeof ORDER>({
      title: "Track order",
      description: "Lists and plays the album's songs by track number (track) or by title (title).",
      inputSchema: ORDER,
      annotations: IDEMPOTENT,
      run: (data, { value }) => ({ data: { ...data, order: value }, result: { value } }),
    }),
    setAutoAnalyse: cardAction<AlbumData, typeof ON>({
      title: "Analyse when opened",
      description:
        "Turns on or off analysing the album's songs (key, tempo, zone) whenever it is opened.",
      inputSchema: ON,
      annotations: IDEMPOTENT,
      run: (data, { on }) => ({ data: { ...data, autoAnalyse: on }, result: { on } }),
    }),
  },
  views: {
    thumbnail: fromReact(AlbumThumbnail),
    full: fromReact(AlbumFull),
    settings: fromReact(AlbumSettings),
  },
};

/** How many albums a library child stands for: an album one, a group its own count. */
const albumsOf = (children: readonly ChildSummary[]): number =>
  children.reduce(
    (sum, child) =>
      sum + (child.meta.type === ALBUM_GROUP ? numberFact(child.summary.facts, FACT.albums) : 1),
    0,
  );

/** A year, an initial or an artist in the library, holding its albums (`../music/regroup`). */
export const albumGroupType: CardTypeDef<AlbumGroupData> = {
  type: ALBUM_GROUP,
  label: "Album group",
  icon: { name: "folder-open" },
  defaultData: () => ({ key: "year", value: "" }),
  isValid: isAlbumGroupData,
  acceptsChildren: [ALBUM],
  defaultChildType: ALBUM,
  allowedParents: [LIBRARY],
  controls: GROUP_CONTROLS,
  display: { number: false, recommendedActions: false },
  tileSpan: { cols: 2, rows: 2 },
  summarize: (data, children) => {
    const { synced, total } = coverage(children);
    const year = data.key === "year" ? Number(data.value) : NaN;
    return {
      text: `${String(children.length)} ${children.length === 1 ? "album" : "albums"}`,
      metrics: [
        { label: "Albums", value: children.length },
        { label: "Songs", value: total },
        { label: "With lyrics", value: synced },
      ],
      ...(total > 0 ? { progress: synced / total } : {}),
      facts: {
        [FACT.albums]: children.length,
        [FACT.synced]: synced,
        [FACT.total]: total,
        ...(Number.isFinite(year) ? { [FACT.year]: year } : {}),
        ...(data.key === "artist" ? { [FACT.artist]: data.value } : {}),
        ...(data.key === "alpha" ? { [FACT.initial]: data.value } : {}),
      },
    };
  },
  describe: (data) =>
    data.key === "year"
      ? `Albums from ${data.value}`
      : data.key === "artist"
        ? `Albums by ${data.value}`
        : `Albums under ${data.value}`,
  views: {
    thumbnail: fromReact(AlbumGroupThumbnail),
    full: fromReact(AlbumGroupFull),
  },
};

export const libraryType: CardTypeDef<LibraryData> = {
  type: LIBRARY,
  label: "Library",
  icon: { name: "library" },
  defaultData: () => ({ syncedAt: null, sort: "title-asc", group: "none" }),
  isValid: isLibraryData,
  acceptsChildren: [ALBUM, ALBUM_GROUP],
  defaultChildType: ALBUM,
  singleton: true,
  controls: { ...MIRRORED, rename: "hide" },
  display: { recommendedActions: false },
  tileSpan: { cols: 2, rows: 2 },
  summarize: (data, children) => {
    const { synced, total } = coverage(children);
    const albums = albumsOf(children);
    return {
      text:
        data.syncedAt === null && albums === 0
          ? "Local or Navidrome"
          : `${String(albums)} ${albums === 1 ? "album" : "albums"}`,
      metrics: [
        { label: "Albums", value: albums },
        { label: "Songs", value: total },
        { label: "With lyrics", value: synced },
      ],
      ...(total > 0 ? { progress: synced / total } : {}),
      facts: { [FACT.synced]: synced, [FACT.total]: total },
    };
  },
  describe: () =>
    "The Navidrome library: its albums, each holding its songs; grouped, a card per year, initial or artist holds the albums",
  actions: {
    markSynced: cardAction<LibraryData, typeof SYNCED>({
      title: "Mark synced",
      description: "Stamps the time of a sync from Navidrome.",
      inputSchema: SYNCED,
      annotations: IDEMPOTENT,
      audited: false,
      run: (data, { at }) => ({ data: { ...data, syncedAt: at }, result: { at } }),
    }),
    setSort: cardAction<LibraryData, typeof LIBRARY_SORT>({
      title: "Sort albums",
      description: "Sets the sort order of albums in the library grid.",
      inputSchema: LIBRARY_SORT,
      annotations: IDEMPOTENT,
      run: (data, { value }) => ({ data: { ...data, sort: value }, result: { value } }),
    }),
    setGroup: cardAction<LibraryData, typeof LIBRARY_GROUP>({
      title: "Group albums",
      description: "Groups albums by year, alphabetically, or by artist in the library.",
      inputSchema: LIBRARY_GROUP,
      annotations: IDEMPOTENT,
      run: (data, { value }) => ({ data: { ...data, group: value }, result: { value } }),
    }),
  },
  views: {
    thumbnail: fromReact(LibraryThumbnail),
    full: fromReact(LibraryFull),
    settings: fromReact(LibrarySettings),
  },
};
