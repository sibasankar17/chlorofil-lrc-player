/**
 * LRCLIB (lrclib.net): a public, keyless store of synced lyrics. Asked only when the user presses
 * Find lyrics on a song; the request carries the song's title, artist, album and length, nothing
 * else. Its answers are `.lrc` text, which the song's line cards are made from.
 */
const API = "https://lrclib.net/api";

interface Entry {
  readonly duration?: number;
  readonly syncedLyrics?: string | null;
  readonly plainLyrics?: string | null;
}

export interface FoundLyrics {
  /** `.lrc` text with stamps, or the plain text when LRCLIB has no synced one. */
  readonly text: string;
  readonly synced: boolean;
}

export interface LyricsQuery {
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  /** Seconds. */
  readonly duration: number;
}

const found = (entry: Entry | undefined): FoundLyrics | null =>
  entry?.syncedLyrics
    ? { text: entry.syncedLyrics, synced: true }
    : entry?.plainLyrics
      ? { text: entry.plainLyrics, synced: false }
      : null;

/**
 * The lyrics LRCLIB holds for a song: its exact match (title, artist, album, length within two
 * seconds), else the search hit nearest in length, synced ones first. Null when it has none.
 */
export async function findLyrics(song: LyricsQuery): Promise<FoundLyrics | null> {
  const exact = new URLSearchParams({
    track_name: song.title,
    artist_name: song.artist,
    album_name: song.album,
    duration: String(Math.round(song.duration)),
  });
  const direct = await fetch(`${API}/get?${exact.toString()}`);
  if (direct.ok) {
    const hit = found((await direct.json()) as Entry);
    if (hit?.synced) return hit;
  }
  const search = await fetch(
    `${API}/search?${new URLSearchParams({ track_name: song.title }).toString()}`,
  );
  if (!search.ok) throw new Error(`LRCLIB answered ${String(search.status)}`);
  const entries = (await search.json()) as Entry[];
  const near = (entry: Entry) => Math.abs((entry.duration ?? 0) - song.duration);
  const ranked = entries
    .filter((entry) => near(entry) <= 5 && found(entry) !== null)
    .sort(
      (a, b) =>
        Number(Boolean(b.syncedLyrics)) - Number(Boolean(a.syncedLyrics)) || near(a) - near(b),
    );
  return found(ranked[0]);
}
