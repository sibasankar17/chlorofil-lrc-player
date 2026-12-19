/**
 * Browser storage for local audio files (IndexedDB raw-byte persistence + playback Object URLs)
 * so uploaded audio files are stored in the browser and played back directly from browser storage
 * without requiring Navidrome.
 */

export const LOCAL_ALBUM_ID = "local-files";
export const LOCAL_PREFIX = "local:";

export const isLocalSongId = (songId: string | null | undefined): boolean =>
  typeof songId === "string" && songId.startsWith(LOCAL_PREFIX);

const AUDIO_EXTENSIONS = /\.(mp3|wav|flac|m4a|aac|ogg|opus|webm|mp4)$/i;
const LYRICS_EXTENSIONS = /\.(lrc|txt)$/i;

const MIME_BY_EXT: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  opus: "audio/opus",
  webm: "audio/webm",
};

export function inferAudioMimeType(file: Pick<File, "name" | "type">): string {
  if (file.type.startsWith("audio/")) return file.type;
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function isLocalAudioFile(file: Pick<File, "name" | "type">): boolean {
  return file.type.startsWith("audio/") || AUDIO_EXTENSIONS.test(file.name);
}

export function isLyricsFile(file: Pick<File, "name">): boolean {
  return LYRICS_EXTENSIONS.test(file.name);
}

export function baseStem(filename: string): string {
  return filename.replace(/\.[^.]+$/, "").trim().toLowerCase();
}

export function parseAudioFilename(filename: string): {
  title: string;
  artist: string;
  track: number | null;
} {
  const stem = filename.replace(/\.[^.]+$/, "").trim();
  let rest = stem;
  let track: number | null = null;
  const trackMatch = /^(\d{1,3})\s*[-.)_]\s*(.+)$/.exec(rest);
  if (trackMatch) {
    track = Number(trackMatch[1]);
    rest = (trackMatch[2] ?? "").trim();
  }
  const artistMatch = /^(.+?)\s+-\s+(.+)$/.exec(rest);
  if (artistMatch) {
    return {
      artist: (artistMatch[1] ?? "").trim() || "Local file",
      title: (artistMatch[2] ?? "").trim() || rest || filename,
      track,
    };
  }
  return {
    artist: "Local file",
    title: rest || filename,
    track,
  };
}

export function localSongIdForFile(file: Pick<File, "name" | "size" | "lastModified">): string {
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
  return `${LOCAL_PREFIX}${safeName}:${String(file.size)}:${String(file.lastModified)}`;
}

export interface StoredAudioRecord {
  readonly bytes: ArrayBuffer;
  readonly type: string;
  readonly name: string;
  readonly size: number;
  readonly lastModified: number;
  readonly storedAt: number;
}

export interface LocalStorageStats {
  readonly count: number;
  readonly bytes: number;
}

const DB_NAME = "lrc-cards:local-audio";
const DB_VERSION = 1;
const STORE_NAME = "files";

const objectUrls = new Map<string, string>();
const inFlightLoads = new Map<string, Promise<string | null>>();
const missingInStorage = new Set<string>();
const changeListeners = new Set<(songId: string | null) => void>();
let persistRequested = false;

function notifyChanged(songId: string | null): void {
  for (const listener of changeListeners) listener(songId);
}

/** Subscribes to additions/removals in browser audio storage. */
export function subscribeLocalAudio(listener: (songId: string | null) => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/** Whether we already checked browser storage for `songId` and found no stored bytes. */
export const isMissingFromBrowserStorage = (songId: string | null | undefined): boolean =>
  typeof songId === "string" && missingInStorage.has(songId);

function requestPersistentStorage(): void {
  if (persistRequested) return;
  persistRequested = true;
  if (typeof navigator !== "undefined" && typeof navigator.storage.persist === "function") {
    void navigator.storage.persist().catch(() => false);
  }
}

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("Browser IndexedDB storage is unavailable"));
  }
  return new Promise((resolve, reject) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Could not open browser audio storage"));
    } catch (cause) {
      reject(cause instanceof Error ? cause : new Error("Could not open browser audio storage"));
    }
  });
}

async function putRecord(songId: string, record: StoredAudioRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(record, songId);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        const err = tx.error ?? new Error("Could not write file to browser storage");
        db.close();
        reject(err);
      };
      tx.onabort = () => {
        const err = tx.error ?? new Error("Browser storage write was aborted");
        db.close();
        reject(err);
      };
    } catch (cause) {
      db.close();
      reject(
        cause instanceof Error ? cause : new Error("Could not write file to browser storage"),
      );
    }
  });
}

function recordToBlob(value: unknown): Blob | null {
  if (value instanceof Blob) return value.size > 0 ? value : null;
  if (value && typeof value === "object") {
    const rec = value as Partial<StoredAudioRecord>;
    const mime = typeof rec.type === "string" && rec.type.length > 0 ? rec.type : "application/octet-stream";
    if (rec.bytes instanceof ArrayBuffer && rec.bytes.byteLength > 0) {
      return new Blob([rec.bytes], { type: mime });
    }
    if (ArrayBuffer.isView(rec.bytes) && rec.bytes.byteLength > 0) {
      const copy = new Uint8Array(rec.bytes.byteLength);
      copy.set(new Uint8Array(rec.bytes.buffer, rec.bytes.byteOffset, rec.bytes.byteLength));
      return new Blob([copy.buffer], { type: mime });
    }
  }
  return null;
}

export async function getStoredBlobForSong(songId: string): Promise<Blob | null> {
  let db: IDBDatabase;
  try {
    db = await openDb();
  } catch {
    return null;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(songId);
      req.onsuccess = () => {
        db.close();
        resolve(recordToBlob(req.result));
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

function revokeUrl(songId: string): void {
  const existing = objectUrls.get(songId);
  if (existing) {
    URL.revokeObjectURL(existing);
    objectUrls.delete(songId);
  }
}

function readDuration(url: string): Promise<number> {
  if (typeof Audio === "undefined") return Promise.resolve(0);
  return new Promise((resolve) => {
    const probe = new Audio();
    probe.preload = "metadata";
    let settled = false;
    const finish = (seconds: number) => {
      if (settled) return;
      settled = true;
      probe.removeAttribute("src");
      probe.load();
      resolve(Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0);
    };
    const timer = setTimeout(() => finish(0), 4000);
    probe.addEventListener(
      "loadedmetadata",
      () => {
        clearTimeout(timer);
        finish(probe.duration);
      },
      { once: true },
    );
    probe.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        finish(0);
      },
      { once: true },
    );
    probe.src = url;
  });
}

/**
 * Stores an uploaded audio File's raw bytes inside browser storage (IndexedDB), reads the stored
 * Blob back from browser storage to verify persistence, creates its playback Object URL from that
 * stored Blob, and reads its duration.
 */
export async function storeLocalFile(
  file: File,
): Promise<{ songId: string; url: string; duration: number; size: number }> {
  requestPersistentStorage();
  const songId = localSongIdForFile(file);
  const bytes = await file.arrayBuffer();
  const record: StoredAudioRecord = {
    bytes,
    type: inferAudioMimeType(file),
    name: file.name,
    size: bytes.byteLength,
    lastModified: file.lastModified,
    storedAt: Date.now(),
  };

  await putRecord(songId, record);

  // Play back from browser storage (read back the persisted Blob and build an Object URL from it).
  const storedBlob = await getStoredBlobForSong(songId);
  if (!storedBlob) {
    throw new Error(`Could not read "${file.name}" back from browser storage`);
  }

  revokeUrl(songId);
  const url = URL.createObjectURL(storedBlob);
  objectUrls.set(songId, url);
  missingInStorage.delete(songId);

  const duration = await readDuration(url);
  notifyChanged(songId);
  return { songId, url, duration, size: storedBlob.size };
}

/** Synchronously returns a cached Object URL backed by browser storage, or null if not yet loaded. */
export const peekLocalAudioUrl = (songId: string): string | null => objectUrls.get(songId) ?? null;

/** Loads a local song's Blob from browser storage (IndexedDB) and returns an Object URL to play from. */
export function resolveLocalAudioUrl(songId: string): Promise<string | null> {
  const cached = objectUrls.get(songId);
  if (cached) return Promise.resolve(cached);
  const pending = inFlightLoads.get(songId);
  if (pending) return pending;
  const load = getStoredBlobForSong(songId)
    .then((blob) => {
      if (!blob) {
        missingInStorage.add(songId);
        notifyChanged(songId);
        return null;
      }
      missingInStorage.delete(songId);
      const existing = objectUrls.get(songId);
      if (existing) return existing;
      const url = URL.createObjectURL(blob);
      objectUrls.set(songId, url);
      return url;
    })
    .finally(() => {
      inFlightLoads.delete(songId);
    });
  inFlightLoads.set(songId, load);
  return load;
}

/** Removes one stored audio file from browser storage. */
export async function deleteLocalAudio(songId: string): Promise<void> {
  revokeUrl(songId);
  missingInStorage.add(songId);
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(songId);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    });
  } catch {
    // storage unavailable
  }
  notifyChanged(songId);
}

/** Clears all stored local audio files from browser storage. */
export async function clearLocalAudio(): Promise<void> {
  for (const id of Array.from(objectUrls.keys())) {
    revokeUrl(id);
    missingInStorage.add(id);
  }
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    });
  } catch {
    // storage unavailable
  }
  notifyChanged(null);
}

/** Returns how many local audio files and total bytes are stored in browser storage. */
export async function getLocalStorageStats(): Promise<LocalStorageStats> {
  let db: IDBDatabase;
  try {
    db = await openDb();
  } catch {
    return { count: 0, bytes: 0 };
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        db.close();
        const rows = Array.isArray(req.result) ? req.result : [];
        let bytes = 0;
        let count = 0;
        for (const row of rows) {
          const blob = recordToBlob(row);
          if (blob) {
            count += 1;
            bytes += blob.size;
          }
        }
        resolve({ count, bytes });
      };
      req.onerror = () => {
        db.close();
        resolve({ count: 0, bytes: 0 });
      };
    } catch {
      db.close();
      resolve({ count: 0, bytes: 0 });
    }
  });
}

/** Formats a byte count cleanly for display in the browser storage summary. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${String(Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Computes waveform peaks (0..255) directly from browser storage for a local audio file. */
export async function computeLocalPeaks(
  songId: string,
  rate = 100,
): Promise<{ rate: number; peaks: number[] } | null> {
  if (typeof AudioContext === "undefined") return null;
  const blob = await getStoredBlobForSong(songId);
  if (!blob) return null;
  const ctx = new AudioContext();
  try {
    const bytes = await blob.arrayBuffer();
    const buffer = await ctx.decodeAudioData(bytes);
    const channel = buffer.getChannelData(0);
    const step = Math.max(1, Math.floor(buffer.sampleRate / rate));
    const count = Math.ceil(channel.length / step);
    const peaks = new Array<number>(count);
    for (let i = 0; i < count; i++) {
      let peak = 0;
      const start = i * step;
      const end = Math.min(channel.length, start + step);
      for (let j = start; j < end; j++) {
        const v = Math.abs(channel[j] ?? 0);
        if (v > peak) peak = v;
      }
      peaks[i] = Math.min(255, Math.round(peak * 255));
    }
    return { rate, peaks };
  } catch {
    return null;
  } finally {
    await ctx.close().catch(() => undefined);
  }
}
