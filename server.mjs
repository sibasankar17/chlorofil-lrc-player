import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createLrcBackend } from "./backend/lrc-backend.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const APP_DIR = join(HERE, "app");
const DIST_DIR = join(APP_DIR, "dist");

const PORT = Number(process.env.PORT ?? "3000") || 3000;
const HOST = "0.0.0.0";
const IS_PROD = process.env.NODE_ENV === "production";

function externalUrl(raw) {
  const value = raw?.trim() || "";
  if (!value) return "";
  try {
    const parsed = new URL(value);
    if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1") {
      return "";
    }
    return value;
  } catch {
    return "";
  }
}

const NAVIDROME_URL = externalUrl(process.env.NAVIDROME_URL);
const SERVICE_URL = externalUrl(process.env.LRC_SERVICE_URL);
const BACKEND_URL = externalUrl(process.env.LRC_BACKEND_URL);
const STORE_DIR = process.env.LRC_STORE?.trim() || join(tmpdir(), "lrc-cards-workspaces");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
};

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  res.end(text);
}

function proxyRequest(req, res, targetBase, rewritePath) {
  const target = new URL(targetBase);
  const path = rewritePath ? rewritePath(req.url ?? "/") : req.url ?? "/";
  const requester = target.protocol === "https:" ? httpsRequest : httpRequest;
  const headers = { ...req.headers, host: target.host };
  const upstream = requester(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === "https:" ? 443 : 80),
      path,
      method: req.method,
      headers,
    },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on("error", () => json(res, 502, { error: "Upstream service unreachable" }));
  req.pipe(upstream);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// Built-in Subsonic / Navidrome Demo Server (used when NAVIDROME_URL is unset)
// ---------------------------------------------------------------------------
const DEMO_ALBUMS = [
  {
    id: "al-1",
    name: "First Light",
    artist: "The Fixtures",
    year: 2011,
    songCount: 3,
    coverArt: "al-1",
  },
  {
    id: "al-2",
    name: "Second Wind",
    artist: "The Fixtures",
    year: 2016,
    songCount: 2,
    coverArt: "al-2",
  },
];

const DEMO_SONG_TITLES = {
  "al-1": ["Morning Song", "Noon Song", "Evening Song"],
  "al-2": ["Wind Up", "Wind Down"],
};

const DEMO_LYRICS = {
  "al-1-s1": [
    { start: 0.5, value: "First light breaks across the quiet room" },
    { start: 3.0, value: "Shadows fade into a silver tune" },
    { start: 6.0, value: "Every chord begins the day anew" },
    { start: 9.0, value: "Morning settles soft and clear on you" },
  ],
  "al-1-s2": [
    { start: 0.5, value: "High noon hums along the window sill" },
    { start: 3.5, value: "Warm light resting on the cedar hill" },
    { start: 7.0, value: "Steady rhythm keeping time until" },
    { start: 10.0, value: "Afternoon arrives calm and still" },
  ],
};

function songsForAlbum(album) {
  return (DEMO_SONG_TITLES[album.id] ?? []).map((title, index) => ({
    id: `${album.id}-s${String(index + 1)}`,
    title,
    album: album.name,
    albumId: album.id,
    artist: album.artist,
    track: index + 1,
    year: album.year,
    duration: 14,
    coverArt: album.coverArt,
    path: `${album.artist}/${album.name}/0${String(index + 1)} - ${title}.wav`,
    suffix: "wav",
  }));
}

const ALL_DEMO_SONGS = DEMO_ALBUMS.flatMap(songsForAlbum);

/** Generates a gentle 14-second harmonic chord WAV buffer for preview playback. */
function makeDemoWav(freqBase = 220) {
  const rate = 16000;
  const seconds = 14;
  const samples = rate * seconds;
  const data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0);
  data.writeUInt32LE(36 + samples * 2, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const env = Math.min(1, t / 0.1) * Math.min(1, (seconds - t) / 0.3);
    const pulse = 0.65 + 0.35 * Math.sin(2 * Math.PI * 2 * t);
    const sample =
      (0.5 * Math.sin(2 * Math.PI * freqBase * t) +
        0.3 * Math.sin(2 * Math.PI * (freqBase * 1.25) * t) +
        0.2 * Math.sin(2 * Math.PI * (freqBase * 1.5) * t)) *
      env *
      pulse;
    data.writeInt16LE(Math.round(sample * 4500), 44 + i * 2);
  }
  return data;
}

const DEMO_WAV = makeDemoWav(220);
const DEMO_VOCALS_WAV = makeDemoWav(330);
const DEMO_MUSIC_WAV = makeDemoWav(165);

function coverSvg(id) {
  const palette = id === "al-2" ? ["#0f172a", "#10b981"] : ["#18181b", "#22c55e"];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${palette[0]}"/><stop offset="100%" stop-color="${palette[1]}"/></linearGradient></defs><rect width="256" height="256" rx="24" fill="url(#g)"/><circle cx="128" cy="128" r="56" fill="none" stroke="rgba(255,255,255,0.3)" stroke-width="6"/><circle cx="128" cy="128" r="14" fill="rgba(255,255,255,0.85)"/></svg>`;
}

const subsonicState = {
  starred: new Set(),
  playlists: new Map(),
};

function subsonicOk(res, body = {}) {
  return json(res, 200, {
    "subsonic-response": {
      status: "ok",
      version: "1.16.1",
      type: "navidrome",
      serverVersion: "0.63.2 (demo)",
      openSubsonic: true,
      ...body,
    },
  });
}

function sendRangeAudio(req, res, buffer, contentType) {
  const total = buffer.length;
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
      if (start <= end && start < total) {
        const chunk = buffer.subarray(start, end + 1);
        res.writeHead(206, {
          "Content-Type": contentType,
          "Content-Length": chunk.length,
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Accept-Ranges": "bytes",
        });
        return res.end(chunk);
      }
    }
  }
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": total,
    "Accept-Ranges": "bytes",
  });
  return res.end(buffer);
}

function handleDemoSubsonic(req, url, res) {
  const method = url.pathname.replace(/^\/rest\//, "").replace(/\.view$/, "");
  const id = url.searchParams.get("id") ?? "";

  if (method === "stream") {
    return sendRangeAudio(req, res, DEMO_WAV, "audio/wav");
  }
  if (method === "getCoverArt") {
    const svg = coverSvg(id);
    res.writeHead(200, {
      "Content-Type": "image/svg+xml",
      "Content-Length": Buffer.byteLength(svg),
    });
    return res.end(svg);
  }
  if (method === "getAlbumList2") {
    const offset = Number(url.searchParams.get("offset") ?? "0") || 0;
    return subsonicOk(res, { albumList2: { album: offset === 0 ? DEMO_ALBUMS : [] } });
  }
  if (method === "getAlbum") {
    const album = DEMO_ALBUMS.find((item) => item.id === id);
    if (!album) return json(res, 404, {});
    const song = songsForAlbum(album).map((s) => ({
      ...s,
      ...(subsonicState.starred.has(s.id) ? { starred: new Date().toISOString() } : {}),
    }));
    return subsonicOk(res, { album: { ...album, song } });
  }
  if (method === "search3") {
    const q = (url.searchParams.get("query") ?? "").trim().toLowerCase();
    const albums = DEMO_ALBUMS.filter(
      (a) => !q || a.name.toLowerCase().includes(q) || a.artist.toLowerCase().includes(q),
    );
    const songs = ALL_DEMO_SONGS.filter(
      (s) =>
        !q ||
        s.title.toLowerCase().includes(q) ||
        s.album.toLowerCase().includes(q) ||
        s.artist.toLowerCase().includes(q),
    );
    return subsonicOk(res, { searchResult3: { album: albums, song: songs } });
  }
  if (method === "getPlaylists") {
    return subsonicOk(res, {
      playlists: {
        playlist: [...subsonicState.playlists.values()].map((pl) => ({
          id: pl.id,
          name: pl.name,
          songCount: pl.songIds.length,
        })),
      },
    });
  }
  if (method === "getPlaylist") {
    const pl = subsonicState.playlists.get(id);
    if (!pl) return json(res, 404, {});
    const entry = pl.songIds
      .map((songId) => ALL_DEMO_SONGS.find((s) => s.id === songId))
      .filter(Boolean);
    return subsonicOk(res, { playlist: { id: pl.id, name: pl.name, songCount: entry.length, entry } });
  }
  if (method === "createPlaylist") {
    const playlistId = url.searchParams.get("playlistId");
    const name = url.searchParams.get("name") ?? "Playlist";
    const songIds = url.searchParams.getAll("songId");
    const resolvedId = playlistId || `pl-${String(subsonicState.playlists.size + 1)}`;
    const existing = subsonicState.playlists.get(resolvedId);
    const pl = { id: resolvedId, name: existing?.name ?? name, songIds };
    subsonicState.playlists.set(resolvedId, pl);
    return subsonicOk(res, { playlist: { id: pl.id, name: pl.name, songCount: pl.songIds.length } });
  }
  if (method === "getLyricsBySongId") {
    const lines = DEMO_LYRICS[id];
    if (!lines) return subsonicOk(res, { lyricsList: {} });
    return subsonicOk(res, {
      lyricsList: {
        structuredLyrics: [
          {
            synced: true,
            line: lines.map((l) => ({ start: Math.round(l.start * 1000), value: l.value })),
          },
        ],
      },
    });
  }
  if (method === "star") {
    if (id) subsonicState.starred.add(id);
    return subsonicOk(res, {});
  }
  if (method === "unstar") {
    if (id) subsonicState.starred.delete(id);
    return subsonicOk(res, {});
  }
  return subsonicOk(res, {});
}

// ---------------------------------------------------------------------------
// Built-in In-Memory LRC Service (used when LRC_SERVICE_URL is unset)
// ---------------------------------------------------------------------------
const lrcState = {
  lines: new Map(),
  stems: new Set(),
  published: [],
  streams: new Set(),
  jobs: [
    {
      id: "al-1-s1",
      slug: "Morning Song",
      kind: "word sync",
      state: "done",
      started: Math.floor(Date.now() / 1000) - 120,
      ended: Math.floor(Date.now() / 1000) - 105,
      log: ["aligned 4 lines"],
    },
  ],
  playhead: null,
};

function analysisForSong(id) {
  const presets = [
    { zone: "Mids", camelot: "8B", key: "C major", bpm: 118, brightness: "Balanced", texture: "Harmonic" },
    { zone: "Bass", camelot: "5A", key: "C minor", bpm: 96, brightness: "Warm", texture: "Percussive" },
    { zone: "Treble", camelot: "10B", key: "D major", bpm: 128, brightness: "Bright", texture: "Airy" },
  ];
  const idx = id.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % presets.length;
  const p = presets[idx];
  return {
    version: 1,
    zone: p.zone,
    zoneShare: 0.42,
    energies: [0.25, 0.55, 0.95, 0.65, 0.35],
    key: p.key,
    camelot: p.camelot,
    keyConfidence: 0.78,
    bpm: p.bpm,
    bpmConfidence: 0.64,
    centroid: 1550,
    rolloff: 4800,
    flatness: 0.12,
    texture: p.texture,
    brightness: p.brightness,
    dynamics: 11,
    duration: 14,
  };
}

function raagForSong() {
  return {
    tonic: "D",
    tonicConfidence: 0.84,
    tonicSource: "auto",
    classification: "raag",
    reason: "scale and phrases of Yaman",
    name: "Yaman",
    confidence: 0.91,
    swaras: ["S", "R", "G", "M", "P", "D", "N"],
    candidates: [{ name: "Yaman", confidence: 0.91 }],
  };
}

function buildPeaks(rate = 100, seconds = 14) {
  const count = rate * seconds;
  const peaks = new Array(count);
  for (let i = 0; i < count; i++) {
    const t = i / rate;
    const wave = Math.abs(Math.sin(t * 2.4)) * 0.65 + Math.abs(Math.sin(t * 9.1)) * 0.35;
    peaks[i] = Math.min(255, Math.max(12, Math.round(wave * 220)));
  }
  return { rate, peaks };
}

function broadcastSse(eventName, payload, excludeDevice = "") {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const stream of lrcState.streams) {
    if (excludeDevice && stream.device === excludeDevice) continue;
    try {
      stream.write(frame);
    } catch {
      lrcState.streams.delete(stream);
    }
  }
}

async function handleDemoLrcService(req, url, res) {
  if (url.pathname.startsWith("/lrc-stems/")) {
    const match = /^\/lrc-stems\/([^/]+)\/(vocals|no_vocals)\.mp3$/.exec(url.pathname);
    if (!match) return json(res, 404, { error: "stem not found" });
    const buf = match[2] === "vocals" ? DEMO_VOCALS_WAV : DEMO_MUSIC_WAV;
    return sendRangeAudio(req, res, buf, "audio/wav");
  }

  if (url.pathname === "/lrc-api/jobs") {
    return json(res, 200, lrcState.jobs);
  }

  if (url.pathname === "/lrc-api/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 1000\n\n");
    res.write(`event: clock\ndata: ${JSON.stringify({ serverAt: Date.now() })}\n\n`);
    if (lrcState.playhead) {
      res.write(`event: playhead\ndata: ${JSON.stringify(lrcState.playhead)}\n\n`);
    }
    res.device = url.searchParams.get("device") ?? "";
    lrcState.streams.add(res);
    const presence = () => {
      const devices = [...lrcState.streams].map((stream) => stream.device);
      broadcastSse("presence", { devices });
    };
    presence();
    req.on("close", () => {
      lrcState.streams.delete(res);
      presence();
    });
    return;
  }

  if (url.pathname === "/lrc-api/playhead" && req.method === "GET") {
    return json(res, 200, { playhead: lrcState.playhead, serverAt: Date.now() });
  }

  if (
    (url.pathname === "/lrc-api/playhead" ||
      url.pathname === "/lrc-api/playhead/seek" ||
      url.pathname === "/lrc-api/motion") &&
    req.method === "POST"
  ) {
    const raw = await readBody(req);
    try {
      const parsed = JSON.parse(raw);
      if (url.pathname === "/lrc-api/playhead") {
        lrcState.playhead = { ...parsed, serverAt: Date.now() };
        broadcastSse("playhead", lrcState.playhead);
        return json(res, 200, lrcState.playhead);
      }
      if (url.pathname === "/lrc-api/motion") {
        let listeners = 0;
        for (const stream of lrcState.streams) {
          if (stream.device && stream.device === parsed.d) continue;
          listeners += 1;
        }
        broadcastSse("motion", parsed, parsed.d || "");
        return json(res, 200, { listeners });
      }
      broadcastSse("seek", parsed);
      return json(res, 200, { ok: true });
    } catch {
      return json(res, 400, { error: "invalid json" });
    }
  }

  const song = /^\/lrc-api\/songs\/([^/]+)\/(\w+)$/.exec(url.pathname);
  if (!song) return json(res, 404, { error: "not found" });

  const [, rawId, what] = song;
  const id = decodeURIComponent(rawId);
  const title = url.searchParams.get("title") ?? id;
  const body = req.method === "POST" || req.method === "PUT" ? await readBody(req) : "";

  if (what === "analysis") return json(res, 200, analysisForSong(id));
  if (what === "raag") {
    return json(res, 200, { state: "done", log: [], raag: raagForSong() });
  }
  if (what === "stems") {
    if (req.method === "POST") {
      lrcState.stems.add(id);
      const now = Math.floor(Date.now() / 1000);
      lrcState.jobs.unshift({ id, slug: title, kind: "stems", state: "done", started: now, ended: now, log: ["separated stems"] });
      broadcastSse("job", { kind: "stems", id, title, state: "done", log: ["separated stems"] });
    }
    const ready = lrcState.stems.has(id);
    return json(res, 200, {
      state: ready ? "done" : "none",
      log: ready ? ["separated stems"] : [],
      files: ready ? ["vocals.mp3", "no_vocals.mp3"] : [],
    });
  }
  if (what === "peaks") {
    return json(res, 200, buildPeaks(100, 14));
  }
  if (what === "align") {
    lrcState.lines.set(id, body);
    const now = Math.floor(Date.now() / 1000);
    lrcState.jobs.unshift({ id, slug: title, kind: "word sync", state: "done", started: now, ended: now, log: ["aligned"] });
    setTimeout(() => {
      broadcastSse("job", { kind: "align", id, title, state: "done", log: ["aligned"] });
    }, 250);
    return json(res, 202, { state: "running", log: [] });
  }
  if (what === "job") {
    return json(res, 200, {
      state: lrcState.lines.has(id) ? "done" : "none",
      log: lrcState.lines.has(id) ? ["aligned"] : [],
    });
  }
  if (what === "words") {
    const lines = (lrcState.lines.get(id) ?? "").split("\n").filter((line) => line.trim());
    return json(res, 200, {
      lines: lines.map((line, index) => {
        const text = line.replace(/^\[[^\]]*\]/, "").trim();
        const start = 1 + index * 2.5;
        return {
          start,
          text,
          words: text
            .split(/\s+/)
            .filter(Boolean)
            .map((word, at) => ({
              text: word,
              start: start + at * 0.4,
              end: start + at * 0.4 + 0.3,
              score: at === 0 && index === 0 ? 0.35 : 0.92,
              voice: 0.9,
            })),
        };
      }),
    });
  }
  if (what === "publish") {
    lrcState.published.push({ id, lrc: body });
    return json(res, 200, { ok: true, path: `/music/${id}.lrc` });
  }
  if (what === "files") {
    const hasAlign = lrcState.lines.has(id);
    const hasStems = lrcState.stems.has(id);
    return json(res, 200, {
      workspace: null,
      wordSync: {
        folder: `/store/align/${id}`,
        align: { path: `/store/align/${id}/align.json`, missing: !hasAlign, size: hasAlign ? 1024 : 0 },
        vocals: { path: `/store/align/${id}/vocals.wav`, missing: !hasAlign, size: hasAlign ? 448044 : 0 },
      },
      stems: {
        vocals: { path: `/store/stems/${id}/vocals.mp3`, missing: !hasStems, size: hasStems ? 448044 : 0 },
        music: { path: `/store/stems/${id}/no_vocals.mp3`, missing: !hasStems, size: hasStems ? 448044 : 0 },
      },
      audio: { path: `/music/${id}.wav`, missing: false, size: DEMO_WAV.length },
      published: { path: `/music/${id}.lrc`, missing: !lrcState.published.some((p) => p.id === id) },
    });
  }
  return json(res, 404, { error: "not found" });
}

function serveProdStatic(url, res) {
  let reqPath = "/";
  try {
    reqPath = decodeURIComponent(url.pathname);
  } catch {
    reqPath = url.pathname;
  }
  const rel = normalize(reqPath.replace(/^\/+/, "")).replace(/^(\.\.[/\\])+/, "");
  const candidate = rel ? join(DIST_DIR, rel) : join(DIST_DIR, "index.html");
  const file =
    existsSync(candidate) && statSync(candidate).isFile() ? candidate : join(DIST_DIR, "index.html");
  if (!existsSync(file)) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    return res.end("app/dist is missing; run npm run build");
  }
  const type = MIME_TYPES[extname(file)] ?? "application/octet-stream";
  res.writeHead(200, { "Content-Type": type });
  createReadStream(file).pipe(res);
}

// ---------------------------------------------------------------------------
// Server Bootstrap (Single Process on Port 3000)
// ---------------------------------------------------------------------------
const backend = BACKEND_URL ? null : createLrcBackend({ store: STORE_DIR });

let vite = null;
if (!IS_PROD) {
  const requireFromApp = createRequire(join(APP_DIR, "package.json"));
  const viteEntry = requireFromApp.resolve("vite");
  const { createServer: createViteServer } = await import(pathToFileURL(viteEntry).href);
  vite = await createViteServer({
    root: APP_DIR,
    base: "/",
    configFile: join(APP_DIR, "vite.config.ts"),
    appType: "spa",
    server: {
      middlewareMode: true,
      hmr: false,
      allowedHosts: true,
    },
  });
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (url.pathname === "/lrc-api/chlorofil" || url.pathname.startsWith("/lrc-api/chlorofil/")) {
      const stripped = url.pathname.replace(/^\/lrc-api\/chlorofil/, "") || "/";
      if (BACKEND_URL) {
        return proxyRequest(req, res, BACKEND_URL, (u) => u.replace(/^\/lrc-api\/chlorofil/, "") || "/");
      }
      return await backend.handleRequest(req, res, stripped);
    }

    if (url.pathname.startsWith("/lrc-api/") || url.pathname.startsWith("/lrc-stems/")) {
      if (SERVICE_URL) {
        return proxyRequest(req, res, SERVICE_URL, (u) => u.replace(/^\/lrc-api/, "/api"));
      }
      return await handleDemoLrcService(req, url, res);
    }

    if (url.pathname.startsWith("/rest/")) {
      if (NAVIDROME_URL) {
        return proxyRequest(req, res, NAVIDROME_URL);
      }
      return handleDemoSubsonic(req, url, res);
    }

    if (url.pathname === "/lrc" || url.pathname === "/lrc/") {
      res.writeHead(302, { Location: "/" });
      return res.end();
    }

    if (vite) {
      return vite.middlewares(req, res);
    }
    return serveProdStatic(url, res);
  } catch (err) {
    console.error("server error:", err);
    if (!res.headersSent) json(res, 500, { error: "Internal server error" });
  }
});

server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!(req.url ?? "").startsWith("/lrc-api/motion/ws") || typeof key !== "string") {
    socket.destroy();
    return;
  }
  const accept = createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  let held = Buffer.alloc(0);
  socket.on("error", () => undefined);
  socket.on("data", (chunk) => {
    held = Buffer.concat([held, chunk]);
    for (;;) {
      if (held.length < 2) return;
      let size = held[1] & 0x7f;
      let at = 2;
      if (size === 126) {
        if (held.length < 4) return;
        size = held.readUInt16BE(2);
        at = 4;
      } else if (size === 127) {
        socket.destroy();
        return;
      }
      if (held.length < at + 4 + size) return;
      const mask = held.subarray(at, at + 4);
      const data = Buffer.from(held.subarray(at + 4, at + 4 + size));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      const opcode = held[0] & 0x0f;
      held = held.subarray(at + 4 + size);
      if (opcode === 8) {
        socket.end(Buffer.from([0x88, 0x00]));
        return;
      }
      if (opcode !== 1) continue;
      try {
        const parsed = JSON.parse(data.toString("utf8"));
        broadcastSse("motion", parsed, parsed.d || "");
      } catch {
        /* ignore malformed frame */
      }
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`LRC Cards listening on http://${HOST}:${String(PORT)} (${IS_PROD ? "production" : "dev"})`);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    backend?.close();
    vite?.close().catch(() => undefined);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
