/**
 * Navidrome through the Subsonic API (1.16.1 + OpenSubsonic), always same-origin (`/rest`). The
 * session is the user name, a random salt and `md5(password + salt)`: the password itself is
 * neither stored nor sent. Kept in this browser only, never in card data.
 */
import { md5 } from "./md5";

const SESSION_KEY = "lrc-cards:session";
const CLIENT = "lrc-cards";

export interface Session {
  readonly user: string;
  readonly token: string;
  readonly salt: string;
}

export interface Song {
  readonly id: string;
  readonly title: string;
  readonly album?: string;
  readonly albumId?: string;
  readonly artist?: string;
  readonly track?: number;
  readonly year?: number;
  readonly duration?: number;
  readonly coverArt?: string;
  readonly path?: string;
  readonly suffix?: string;
  readonly starred?: string;
}

export interface Album {
  readonly id: string;
  readonly name: string;
  readonly artist?: string;
  readonly year?: number;
  readonly songCount?: number;
  readonly duration?: number;
  readonly coverArt?: string;
  readonly song?: readonly Song[];
}

export interface ServerInfo {
  readonly version: string;
  readonly serverVersion?: string;
  readonly type?: string;
}

export interface SyncedLine {
  readonly start?: number;
  readonly value: string;
}

export type AlbumListType = "alphabeticalByName" | "newest" | "recent" | "frequent" | "random";

let session: Session | null = readSession();
const listeners = new Set<() => void>();

function readSession(): Session | null {
  try {
    const stored = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null") as Session | null;
    return stored?.user && stored.token && stored.salt ? stored : null;
  } catch {
    return null;
  }
}

function setSession(next: Session | null): void {
  session = next;
  if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
  else localStorage.removeItem(SESSION_KEY);
  for (const listener of listeners) listener();
}

export const getSession = (): Session | null => session;

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function query(params: Record<string, string | number | undefined>, as: Session): string {
  const search = new URLSearchParams({
    u: as.user,
    t: as.token,
    s: as.salt,
    v: "1.16.1",
    c: CLIENT,
    f: "json",
  });
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  return search.toString();
}

async function request<T>(
  method: string,
  params: Record<string, string | number | undefined> = {},
  as: Session | null = session,
): Promise<T> {
  if (!as) throw new Error("Not signed in");
  const response = await fetch(`/rest/${method}.view?${query(params, as)}`);
  if (!response.ok) throw new Error(`Navidrome answered ${response.status}`);
  const body = (await response.json()) as {
    "subsonic-response": { status: string; error?: { code: number; message: string } } & T;
  };
  const answer = body["subsonic-response"];
  if (answer.status !== "ok") {
    if (answer.error?.code === 40 && as === session) setSession(null);
    throw new Error(answer.error?.message ?? "Navidrome refused the request");
  }
  return answer;
}

/** Checks the password with one `ping`, then keeps the token and salt. */
export async function signIn(user: string, password: string): Promise<void> {
  const salt = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const candidate: Session = { user, salt, token: md5(password + salt) };
  await request("ping", {}, candidate);
  setSession(candidate);
}

export const signOut = (): void => setSession(null);

export const ping = (): Promise<ServerInfo> => request<ServerInfo>("ping");

export async function albumList(type: AlbumListType, size: number, offset: number) {
  const answer = await request<{ albumList2?: { album?: Album[] } }>("getAlbumList2", {
    type,
    size,
    offset,
  });
  return answer.albumList2?.album ?? [];
}

export async function album(id: string): Promise<Album> {
  return (await request<{ album: Album }>("getAlbum", { id })).album;
}

export async function search(text: string): Promise<{ songs: Song[]; albums: Album[] }> {
  const answer = await request<{ searchResult3?: { song?: Song[]; album?: Album[] } }>("search3", {
    query: text,
    songCount: 40,
    albumCount: 12,
    artistCount: 0,
  });
  return { songs: answer.searchResult3?.song ?? [], albums: answer.searchResult3?.album ?? [] };
}

/** Synced lines Navidrome itself has for a song (sidecar or embedded), times in seconds. */
export async function serverLyrics(id: string): Promise<SyncedLine[] | null> {
  const answer = await request<{
    lyricsList?: { structuredLyrics?: { synced: boolean; line?: SyncedLine[] }[] };
  }>("getLyricsBySongId", { id });
  const lists = answer.lyricsList?.structuredLyrics ?? [];
  const best = lists.find((list) => list.synced) ?? lists[0];
  if (!best?.line?.length) return null;
  return best.line.map((line) => ({
    value: line.value,
    ...(line.start !== undefined ? { start: line.start / 1000 } : {}),
  }));
}

export const scrobble = (id: string, submission: boolean): Promise<unknown> =>
  request("scrobble", { id, submission: String(submission) });

export interface Playlist {
  readonly id: string;
  readonly name: string;
  readonly songCount?: number;
  readonly entry?: readonly Song[];
}

export async function playlists(): Promise<Playlist[]> {
  const answer = await request<{ playlists?: { playlist?: Playlist[] } }>("getPlaylists");
  return answer.playlists?.playlist ?? [];
}

export async function playlist(id: string): Promise<Playlist> {
  return (await request<{ playlist: Playlist }>("getPlaylist", { id })).playlist;
}

/**
 * Creates a Navidrome playlist named `name` with `songIds`, or with `playlistId` replaces that
 * playlist's songs. Resolves to the playlist's id.
 */
export async function savePlaylist(
  name: string,
  songIds: readonly string[],
  playlistId?: string,
): Promise<string> {
  if (!session) throw new Error("Not signed in");
  const search = new URLSearchParams(query(playlistId ? { playlistId } : { name }, session));
  for (const id of songIds) search.append("songId", id);
  const response = await fetch(`/rest/createPlaylist.view?${search.toString()}`);
  const body = (await response.json()) as {
    "subsonic-response": { status: string; error?: { message: string }; playlist?: { id: string } };
  };
  const answer = body["subsonic-response"];
  if (answer.status !== "ok")
    throw new Error(answer.error?.message ?? "Navidrome refused the playlist");
  return answer.playlist?.id ?? playlistId ?? "";
}

/** Asks Navidrome to rescan the library (admins only; anyone else is refused, which is fine). */
export const startScan = (): Promise<unknown> => request("startScan");

export const setStarred = (id: string, starred: boolean): Promise<unknown> =>
  request(starred ? "star" : "unstar", { id });

/** The original file, unconverted: the browser seeks it with range requests. */
export function streamUrl(id: string): string {
  return session ? `/rest/stream.view?${query({ id, format: "raw" }, session)}` : "";
}

export function coverUrl(coverArt: string | undefined, size: number): string {
  return session && coverArt
    ? `/rest/getCoverArt.view?${query({ id: coverArt, size }, session)}`
    : "";
}
