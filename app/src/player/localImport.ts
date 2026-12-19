/**
 * Imports local audio files (and optional matching `.lrc` / `.txt` lyric files) directly into the
 * workspace's "Local files" album card and starts playback without requiring Navidrome.
 */
import type { CardId, CardNode } from "@chlorofil-os/core";
import { lineDataOfLrc } from "../lyrics/lrc";
import { isAlbumData, isSongData, type AlbumData, type SongData } from "../music/data";
import { ALBUM, ALBUM_GROUP, LIBRARY, LINE, LYRICS, SONG } from "../types/names";
import { createCard, getTree, userCallSync } from "../workspace";
import { playerCommands } from "./engine";
import {
  baseStem,
  deleteLocalAudio,
  isLocalAudioFile,
  isLyricsFile,
  LOCAL_ALBUM_ID,
  localSongIdForFile,
  parseAudioFilename,
  storeLocalFile,
} from "./localAudio";
import { deleteLocalStems } from "./localDsp";

function findLibrary(tree: CardNode): CardNode | undefined {
  if (tree.type === LIBRARY) return tree;
  for (const child of tree.children) {
    const found = findLibrary(child);
    if (found) return found;
  }
  return undefined;
}

function findLocalAlbum(library: CardNode): CardNode | undefined {
  for (const child of library.children) {
    if (child.type === ALBUM && isAlbumData(child.data) && child.data.albumId === LOCAL_ALBUM_ID) {
      return child;
    }
    if (child.type === ALBUM_GROUP) {
      for (const nested of child.children) {
        if (
          nested.type === ALBUM &&
          isAlbumData(nested.data) &&
          nested.data.albumId === LOCAL_ALBUM_ID
        ) {
          return nested;
        }
      }
    }
  }
  return undefined;
}

function ensureLocalAlbum(): CardNode | null {
  const tree = getTree();
  if (!tree) return null;
  const library = findLibrary(tree);
  if (!library) return null;
  const existing = findLocalAlbum(library);
  if (existing) return existing;

  const data: AlbumData = {
    albumId: LOCAL_ALBUM_ID,
    artist: "Local files",
    title: "Local files",
    year: null,
    cover: null,
    songCount: 0,
  };
  const createdId = createCard({
    parentId: library.id,
    type: ALBUM,
    title: "Local files",
    data,
  });
  if (!createdId) return null;
  const updatedTree = getTree();
  if (!updatedTree) return null;
  const updatedLib = findLibrary(updatedTree);
  return updatedLib ? (findLocalAlbum(updatedLib) ?? null) : null;
}

function findSongInAlbum(album: CardNode, songId: string): CardNode | undefined {
  return album.children.find(
    (child) => child.type === SONG && isSongData(child.data) && child.data.songId === songId,
  );
}

export interface LocalImportResult {
  readonly added: number;
  readonly queued: number;
  readonly lyricsLoaded: number;
}

const inFlightImports = new Map<string, Promise<CardId | null>>();

/** Removes a local song card from the workspace along with its cached browser audio & stems. */
export async function removeLocalSongFromWorkspace(
  songCardId: CardId,
  songId: string,
): Promise<void> {
  await Promise.all([deleteLocalAudio(songId), deleteLocalStems(songId)]);
  const trashed = userCallSync("workspace.card.trash", { cardId: songCardId });
  if (trashed === null) {
    userCallSync("workspace.card.delete", { cardId: songCardId });
  }
}

/**
 * Stores picked audio files locally, creates/reuses their Song cards in the "Local files" album,
 * attaches any matching `.lrc` sidecars, and optionally queues & plays them immediately.
 */
export async function addLocalFilesToWorkspace(
  fileList: FileList | readonly File[],
  options: { readonly play?: boolean } = {},
): Promise<LocalImportResult> {
  const files = Array.from(fileList);
  const audioFiles = files.filter(isLocalAudioFile);
  if (audioFiles.length === 0) return { added: 0, queued: 0, lyricsLoaded: 0 };

  const lyricFiles = new Map<string, File>();
  for (const file of files) {
    if (isLyricsFile(file)) {
      lyricFiles.set(baseStem(file.name), file);
    }
  }

  const album = ensureLocalAlbum();
  if (!album) {
    throw new Error("Could not find the Library card in this workspace");
  }

  const songCardIds: CardId[] = [];
  let added = 0;
  let lyricsLoaded = 0;

  for (const file of audioFiles) {
    const expectedSongId = localSongIdForFile(file);
    const pending = inFlightImports.get(expectedSongId);
    let songCardId: CardId | null;
    if (pending) {
      songCardId = await pending;
    } else {
      const work = (async (): Promise<CardId | null> => {
        const { songId, duration } = await storeLocalFile(file);
        const parsed = parseAudioFilename(file.name);
        const freshTree = getTree();
        const freshLib = freshTree ? findLibrary(freshTree) : undefined;
        const freshAlbum = freshLib ? findLocalAlbum(freshLib) : undefined;
        const existing = freshAlbum ? findSongInAlbum(freshAlbum, songId) : undefined;

        if (existing) return existing.id;

        const data: SongData = {
          songId,
          albumId: LOCAL_ALBUM_ID,
          album: "Local files",
          artist: parsed.artist,
          path: file.name,
          track: parsed.track,
          year: null,
          duration,
          cover: null,
          reviewed: false,
        };
        const created = createCard({
          parentId: freshAlbum?.id ?? album.id,
          type: SONG,
          title: parsed.title,
          data,
        });
        if (created) added += 1;
        return created;
      })();
      inFlightImports.set(expectedSongId, work);
      try {
        songCardId = await work;
      } finally {
        inFlightImports.delete(expectedSongId);
      }
    }

    if (!songCardId) continue;
    if (!songCardIds.includes(songCardId)) songCardIds.push(songCardId);

    const sidecar = lyricFiles.get(baseStem(file.name));
    if (sidecar) {
      const freshTree = getTree();
      const freshLib = freshTree ? findLibrary(freshTree) : undefined;
      const freshAlbum = freshLib ? findLocalAlbum(freshLib) : undefined;
      const cardNode = freshAlbum?.children.find((child) => child.id === songCardId);
      const hasLyrics = cardNode?.children.some(
        (child) => child.type === LYRICS && child.children.length > 0,
      );
      if (!hasLyrics) {
        const text = await sidecar.text().catch(() => "");
        const lineItems = text.trim() ? lineDataOfLrc(text) : [];
        if (lineItems.length > 0) {
          const existingLyrics = cardNode?.children.find((child) => child.type === LYRICS);
          const lyricsId =
            existingLyrics?.id ??
            createCard({
              parentId: songCardId,
              type: LYRICS,
              title: "Lyrics",
            });
          if (lyricsId) {
            for (const line of lineItems) {
              createCard({
                parentId: lyricsId,
                type: LINE,
                title: line.music ? "♪" : line.text.slice(0, 80) || "Line",
                data: line,
              });
            }
            lyricsLoaded += 1;
          }
        }
      }
    }
  }

  if (options.play !== false && songCardIds.length > 0) {
    playerCommands.enqueue(songCardIds, true, 0);
  }

  return { added, queued: songCardIds.length, lyricsLoaded };
}
