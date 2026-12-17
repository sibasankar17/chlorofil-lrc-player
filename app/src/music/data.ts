/**
 * What the music cards hold and publish: the data of `library`, `album` and `song` cards (a song's
 * and an album's identity in Navidrome plus what the app derived), their validators, and the fact
 * names their summaries expose (`<domain>.<name>`, ChloroFilOS spec 04-facts-query §1.1). Other
 * cards read a song only through those facts, never through its data.
 */
import type { JsonValue } from "@chlorofil-os/core";

export type LyricsState = "none" | "lines" | "words" | "reviewed";

export type LibrarySort = "title-asc" | "title-desc" | "year-desc" | "year-asc" | "artist-asc";
export type LibraryGroup = "none" | "year" | "alpha" | "artist";

export interface LibraryData {
  /** ISO time of the last sync from Navidrome; null before the first. */
  readonly syncedAt: string | null;
  /** How albums are sorted in the library grid: title A-Z, year desc, etc. */
  readonly sort?: LibrarySort;
  /** How albums are grouped in the library grid: none, by year, alphabetically, or by artist. */
  readonly group?: LibraryGroup;
}

/** A group card in the library: the albums of one year, one initial or one artist. */
export interface AlbumGroupData {
  readonly key: Exclude<LibraryGroup, "none">;
  /** The year, the initial or the artist the group holds; also its title. */
  readonly value: string;
}

export interface AlbumData {
  readonly albumId: string;
  readonly artist: string;
  readonly year: number | null;
  readonly cover: string | null;
  readonly songCount: number;
  readonly title?: string;
  /** The order of the track list and of Play album: by track number (absent) or by title. */
  readonly order?: "track" | "title";
  /** Analyse the songs (key, tempo, zone) when the album is opened, without asking. */
  readonly autoAnalyse?: boolean;
}

export interface SongData {
  readonly songId: string;
  readonly albumId: string;
  readonly album: string;
  readonly artist: string;
  /** The file name Navidrome reports, for the lrc-sync service to find the audio. */
  readonly path: string;
  readonly track: number | null;
  readonly year: number | null;
  /** Seconds. */
  readonly duration: number;
  readonly cover: string | null;
  /** The user checked the word timing of every line. */
  readonly reviewed: boolean;
  /** What the song sounds like, from the service's analysis; absent until it was read. */
  readonly analysis?: Analysis | null;
  /** The user's own zone for the song, over the analysed one. */
  readonly zone?: string | null;
  /** The song's melody as the service's raag analysis read it; absent until it ran. */
  readonly raag?: Raag | null;
  /** ISO time the lines were last written to the library as `.lrc`. */
  readonly publishedAt?: string | null;
  /** The song is separated into vocals and music on the service. */
  readonly stems?: boolean;
  /** Up to three hot cues, seconds; null = unset. */
  readonly cues?: readonly (number | null)[];
}

/** The service's analysis of a song's sound (`lrc-analyze`); only the fields the app shows. */
export interface Analysis {
  readonly zone: string;
  readonly key: string;
  readonly camelot: string;
  readonly bpm: number;
  readonly texture: string;
  readonly brightness: string;
  readonly centroid: number;
  readonly dynamics: number;
}

/** The service's melodic analysis of a song (`lrc-raag`); only the fields the app shows. */
export interface Raag {
  /** Sa as a note name (`D`, `A#`); "" when nothing was sung. */
  readonly tonic: string;
  readonly tonicConfidence: number;
  readonly tonicSource: string;
  /** `raag`, `raag-inspired`, `similar-scale` or `unclassified`. */
  readonly classification: string;
  readonly reason: string;
  /** The closest reference raag; "" when none was scored. */
  readonly name: string;
  readonly confidence: number;
  readonly swaras: readonly string[];
}

/** Where the Sorter files a song by raag: never a raag's own lane without the phrases to back it. */
export function raagLane(raag: Raag): string {
  if (!raag.name || raag.classification === "unclassified") return "Unclassified";
  if (raag.classification === "raag") return raag.name;
  if (raag.classification === "raag-inspired") return `${raag.name} (inspired)`;
  return `Scale of ${raag.name}`;
}

export const ZONES = ["Sub & Kick", "Bass", "Mids", "Presence", "Air"] as const;

export type WordFlag = "low" | "silent" | "short" | "long" | "order";

/** One word of a line: when it starts and ends, and how sure the aligner was (0..1). */
export interface WordTiming {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly score?: number;
  /** Share of the word's span with vocal energy, 0..1, from the aligner. */
  readonly voice?: number;
  /** Why the timing needs a look; absent or empty when it does not. */
  readonly flags?: readonly WordFlag[];
}

/** A lyric line: its time, its text and, once word-synced, its words. */
export interface LineData {
  /** Seconds; null until the line is stamped. */
  readonly start: number | null;
  readonly text: string;
  /** A music stretch (intro, break, outro), not sung text. */
  readonly music: boolean;
  readonly words: readonly WordTiming[];
}

/** Fact names, one place so types, views and queries agree. */
export const FACT = {
  albumId: "music.albumId",
  songId: "music.songId",
  album: "music.album",
  artist: "music.artist",
  year: "music.year",
  initial: "music.initial",
  albums: "music.albums",
  track: "music.track",
  duration: "music.duration",
  length: "music.length",
  cover: "music.cover",
  path: "music.path",
  lyricsState: "lyrics.state",
  lyricsLabel: "lyrics.label",
  synced: "lyrics.synced",
  total: "lyrics.total",
  lines: "lyrics.lines",
  stamped: "lyrics.stamped",
  worded: "lyrics.worded",
  start: "lyrics.start",
  stamp: "lyrics.stamp",
  text: "lyrics.text",
  music: "lyrics.music",
  words: "lyrics.words",
  flagged: "lyrics.flagged",
  published: "lyrics.published",
  zone: "music.zone",
  raag: "music.raag",
  sa: "music.sa",
  key: "music.key",
  camelot: "music.camelot",
  bpm: "music.bpm",
  texture: "music.texture",
  brightness: "music.brightness",
  dynamics: "music.dynamics",
  stems: "music.stems",
  cues: "music.cues",
  offset: "lyrics.offset",
  transition: "lyrics.transition",
} as const;

export const LYRICS_LABEL: Record<LyricsState, string> = {
  none: "No lyrics",
  lines: "Line-synced",
  words: "Word-synced",
  reviewed: "Reviewed",
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === "string";

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const isOptional = <T>(value: unknown, is: (given: unknown) => given is T): value is T | null =>
  value === null || is(value);

export function isAnalysis(value: unknown): value is Analysis {
  return (
    isObject(value) &&
    isText(value["zone"]) &&
    isText(value["key"]) &&
    isText(value["camelot"]) &&
    isCount(value["bpm"]) &&
    isText(value["texture"]) &&
    isText(value["brightness"]) &&
    typeof value["centroid"] === "number" &&
    typeof value["dynamics"] === "number"
  );
}

export function isRaag(value: unknown): value is Raag {
  return (
    isObject(value) &&
    isText(value["tonic"]) &&
    typeof value["tonicConfidence"] === "number" &&
    isText(value["tonicSource"]) &&
    isText(value["classification"]) &&
    isText(value["reason"]) &&
    isText(value["name"]) &&
    typeof value["confidence"] === "number" &&
    Array.isArray(value["swaras"]) &&
    value["swaras"].every(isText)
  );
}

const LIBRARY_SORTS = new Set(["title-asc", "title-desc", "year-desc", "year-asc", "artist-asc"]);
const LIBRARY_GROUPS = new Set(["none", "year", "alpha", "artist"]);

export function isLibraryData(data: unknown): data is LibraryData {
  return (
    isObject(data) &&
    isOptional(data["syncedAt"], isText) &&
    (data["sort"] === undefined ||
      (typeof data["sort"] === "string" && LIBRARY_SORTS.has(data["sort"]))) &&
    (data["group"] === undefined ||
      (typeof data["group"] === "string" && LIBRARY_GROUPS.has(data["group"])))
  );
}

export function isAlbumGroupData(data: unknown): data is AlbumGroupData {
  return (
    isObject(data) &&
    typeof data["key"] === "string" &&
    data["key"] !== "none" &&
    LIBRARY_GROUPS.has(data["key"]) &&
    isText(data["value"])
  );
}

export function isAlbumData(data: unknown): data is AlbumData {
  return (
    isObject(data) &&
    isText(data["albumId"]) &&
    isText(data["artist"]) &&
    isOptional(data["year"], isCount) &&
    isOptional(data["cover"], isText) &&
    isCount(data["songCount"])
  );
}

export function isSongData(data: unknown): data is SongData {
  return (
    isObject(data) &&
    isText(data["songId"]) &&
    isText(data["albumId"]) &&
    isText(data["album"]) &&
    isText(data["artist"]) &&
    isText(data["path"]) &&
    isOptional(data["track"], isCount) &&
    isOptional(data["year"], isCount) &&
    isCount(data["duration"]) &&
    isOptional(data["cover"], isText) &&
    (data["reviewed"] === undefined || typeof data["reviewed"] === "boolean") &&
    (data["analysis"] === undefined || data["analysis"] === null || isAnalysis(data["analysis"])) &&
    (data["raag"] === undefined || data["raag"] === null || isRaag(data["raag"]))
  );
}

function isWord(value: unknown): value is WordTiming {
  return (
    isObject(value) && isText(value["text"]) && isCount(value["start"]) && isCount(value["end"])
  );
}

export function isLineData(data: unknown): data is LineData {
  return (
    isObject(data) &&
    isOptional(data["start"], isCount) &&
    isText(data["text"]) &&
    typeof data["music"] === "boolean" &&
    Array.isArray(data["words"]) &&
    data["words"].every(isWord)
  );
}

/** `mm:ss.cc`, the stamp of an `.lrc` line. */
export function formatStamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds * 100));
  const minutes = Math.floor(total / 6000);
  const rest = (total % 6000) / 100;
  return `${String(minutes).padStart(2, "0")}:${rest.toFixed(2).padStart(5, "0")}`;
}

/** Seconds from `mm:ss.cc`, `m:ss` or plain seconds; null when the text is none of them. */
export function parseStamp(text: string): number | null {
  const match = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!match) return null;
  return Number(match[1] ?? 0) * 60 + Number(match[2]);
}

/** `m:ss`, or `h:mm:ss` from an hour. */
export function formatLength(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** A number fact of a summary; 0 when absent or not a number. */
export function numberFact(
  facts: Readonly<Record<string, JsonValue>> | undefined,
  name: string,
): number {
  const value = facts?.[name];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** A string fact of a summary; "" when absent or not a string. */
export function textFact(
  facts: Readonly<Record<string, JsonValue>> | undefined,
  name: string,
): string {
  const value = facts?.[name];
  return typeof value === "string" ? value : "";
}

/** Typed data as the JSON value a tool argument or a new card takes. */
export const asJson = (value: object): JsonValue => value as unknown as JsonValue;
