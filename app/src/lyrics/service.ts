/**
 * The lrc-sync service (`/lrc-api`, same origin): word sync, analysis, raag, waveform, stems and publish
 * for a song, named by its Navidrome id.
 */
import type { Song } from "../subsonic/api";
import type { AlignDoc } from "./lrc";

export interface Job {
  readonly state: "none" | "queued" | "running" | "done" | "failed";
  readonly log: readonly string[];
}

async function failure(response: Response): Promise<Error> {
  try {
    const body = (await response.json()) as { error?: string };
    if (body.error) return new Error(body.error);
  } catch {
    /* not JSON: fall through to the status */
  }
  return new Error(`The lyrics service answered ${response.status}`);
}

/** A song's routes on the service: by its Navidrome id, with what helps find its file the first time. */
function songUrl(song: Song, what: string): string {
  const hints = new URLSearchParams({
    title: song.title,
    album: song.album ?? "",
    ...(song.year === undefined ? {} : { year: String(song.year) }),
    ...(song.track === undefined ? {} : { track: String(song.track) }),
    // Navidrome's path of the file: the service takes it directly when it is a real one (Report
    // Real Path on), which finds files named unlike their title (e.g. "Unsorted/x/4542.mp3")
    ...(song.path ? { path: song.path } : {}),
  });
  return `/lrc-api/songs/${encodeURIComponent(song.id)}/${what}?${hints.toString()}`;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw await failure(response);
  return (await response.json()) as T;
}

/** Starts the word sync of `lrc` (the song's timed lines) on the service. */
export async function startWordSync(song: Song, lrc: string): Promise<Job> {
  const response = await fetch(songUrl(song, "align"), { method: "POST", body: lrc });
  if (!response.ok) throw await failure(response);
  return (await response.json()) as Job;
}

export const fetchJob = (song: Song): Promise<Job> => getJson(songUrl(song, "job"));

/** The word timing the last word sync of the song wrote. */
export const fetchWords = (song: Song): Promise<AlignDoc> => getJson(songUrl(song, "words"));

/** What the song sounds like, as the service analysed its audio file (computed once, then cached). */
export const fetchAnalysis = (song: Song): Promise<unknown> => getJson(songUrl(song, "analysis"));

/** The vocal stem's waveform: one peak (0..255) per `1 / rate` seconds; only after a word sync. */
/** A waveform the service reads: the song (mix), its vocals or music, or one of its channels. */
export type PeaksTrack = "mix" | "vocals" | "music" | "left" | "right";

/** A track's waveform: the vocals (word sync's or the separated ones), the music, a channel. */
export const fetchPeaks = (
  song: Song,
  track: PeaksTrack = "vocals",
): Promise<{ rate: number; peaks: number[] }> =>
  // `wave`, not `track`: the hints already carry the song's track number as `track`
  getJson(songUrl(song, "peaks") + (track === "vocals" ? "" : `&wave=${track}`));

/** Writes `lrc` beside the song's audio file in the library; resolves to the file's path there. */
export async function publishLrc(song: Song, lrc: string): Promise<string> {
  const response = await fetch(songUrl(song, "publish"), { method: "PUT", body: lrc });
  if (!response.ok) throw await failure(response);
  return ((await response.json()) as { path: string }).path;
}

export interface StemsState {
  readonly state: Job["state"];
  readonly log: readonly string[];
  /** `vocals.mp3` and `no_vocals.mp3` once both exist. */
  readonly files: readonly string[];
}

/** Whether the song is separated into vocals and music, or that job's state. */
export const fetchStems = (song: Song): Promise<StemsState> => getJson(songUrl(song, "stems"));

/** Starts separating the song into vocals and music (minutes of CPU on the service). */
export async function startStems(song: Song): Promise<void> {
  const response = await fetch(songUrl(song, "stems"), { method: "POST" });
  if (!response.ok) throw await failure(response);
}

/** A song's melodic analysis on the service: its job, and the result once there (`isRaag`). */
export interface RaagState {
  readonly state: Job["state"];
  readonly log: readonly string[];
  readonly raag: unknown;
}

/** The song's raag analysis, or the state of its job. */
export const fetchRaag = (song: Song): Promise<RaagState> => getJson(songUrl(song, "raag"));

/**
 * Starts the song's raag analysis (minutes of CPU when it has no vocal stem yet); answers at once
 * with the result when the service already holds it. With `tonic` (a note, or `auto`) Sa is set
 * by hand and the song is analysed again.
 */
export async function startRaag(song: Song, tonic?: string): Promise<RaagState> {
  const url = songUrl(song, "raag") + (tonic ? `&tonic=${encodeURIComponent(tonic)}` : "");
  const response = await fetch(url, { method: "POST" });
  if (!response.ok) throw await failure(response);
  return (await response.json()) as RaagState;
}

/** The result of a started raag analysis once its job has ended, asked every few seconds; null when it failed. */
export async function raagResult(song: Song, started: RaagState): Promise<unknown> {
  let at = started;
  while (at.state === "queued" || at.state === "running") {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    at = await fetchRaag(song);
  }
  return at.state === "done" ? at.raag : null;
}

/** The URL of one of a song's two separated tracks. */
export const stemUrl = (songId: string, track: "vocals" | "no_vocals"): string =>
  `/lrc-stems/${encodeURIComponent(songId)}/${track}.mp3`;

/** Every job of the service's current run, newest first, with its output (last 40 lines). */
export const fetchJobs = (): Promise<
  {
    /** The job's key on the service (song id or slug); with `kind`, unique. */
    id?: string;
    slug: string;
    kind?: string;
    state: Job["state"];
    started?: number;
    ended?: number;
    log?: readonly string[];
  }[]
> => getJson("/lrc-api/jobs");

/** A file of the song's data on the service: its size and time, or `missing` with where it would be. */
export interface StoredFile {
  readonly path: string;
  readonly size?: number;
  readonly mtime?: number;
  readonly missing?: boolean;
}

/** Where the song's data lives on the service (the Review's "Where it's stored"). */
export interface SongFiles {
  readonly workspace: StoredFile | null;
  readonly wordSync: {
    readonly folder: string;
    readonly align: StoredFile;
    readonly vocals: StoredFile;
  };
  readonly stems: { readonly vocals: StoredFile; readonly music: StoredFile };
  readonly audio: StoredFile;
  readonly published: StoredFile;
}

export const fetchSongFiles = (song: Song, workspace: string): Promise<SongFiles> =>
  getJson(`${songUrl(song, "files")}&ws=${encodeURIComponent(workspace)}`);
