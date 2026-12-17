/**
 * The browser suites' fixture server: the built app under `/lrc/`, a small Navidrome (`/rest`: two
 * albums, five songs, a generated tone as every stream, any user signs in), the lrc-sync service
 * (`/lrc-api`: analysis, word sync that finishes at once, publish, jobs) and, behind
 * `/lrc-api/chlorofil/`, the real workspace backend (`backend/lrc-backend.mjs`) on a temporary
 * store. Node built-ins only. `startServer()` resolves to `{ url, close, published }`.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const DIST = join(HERE, "..", "dist");
const BACKEND = join(HERE, "..", "..", "backend", "lrc-backend.mjs");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
};

const ALBUMS = [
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
const SONGS = {
  "al-1": ["Morning Song", "Noon Song", "Evening Song"],
  "al-2": ["Wind Up", "Wind Down"],
};

const songsOf = (album) =>
  SONGS[album.id].map((title, index) => ({
    id: `${album.id}-s${String(index + 1)}`,
    title,
    album: album.name,
    albumId: album.id,
    artist: album.artist,
    track: index + 1,
    year: album.year,
    duration: 8,
    coverArt: album.coverArt,
    path: `${album.artist}/${album.name}/0${String(index + 1)} - ${title}.m4a`,
  }));

/** Eight seconds of a quiet 220 Hz tone as a WAV file. */
function tone() {
  const rate = 8000;
  const samples = rate * 8;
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
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / rate) * 4000), 44 + i * 2);
  }
  return data;
}
const TONE = tone();
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const RAAG = {
  tonic: "D",
  tonicConfidence: 0.8,
  tonicSource: "auto",
  classification: "raag",
  reason: "scale and phrases of Yaman",
  name: "Yaman",
  confidence: 0.9,
  swaras: ["S", "R", "G", "M", "P", "D", "N"],
  candidates: [{ name: "Yaman", confidence: 0.9 }],
};

const ANALYSIS = {
  version: 1,
  zone: "Mids",
  zoneShare: 0.4,
  energies: [0.2, 0.5, 1, 0.6, 0.3],
  key: "C major",
  camelot: "8B",
  keyConfidence: 0.7,
  bpm: 120,
  bpmConfidence: 0.5,
  centroid: 1500,
  rolloff: 5000,
  flatness: 0.1,
  texture: "Harmonic",
  brightness: "Balanced",
  dynamics: 12,
  duration: 8,
};

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

const subsonic = (res, body) =>
  json(res, 200, {
    "subsonic-response": {
      status: "ok",
      version: "1.16.1",
      type: "navidrome",
      serverVersion: "0.63.2 (fixture)",
      openSubsonic: true,
      ...body,
    },
  });

function rest(url, res) {
  const method = url.pathname.replace(/^\/rest\//, "").replace(/\.view$/, "");
  const id = url.searchParams.get("id") ?? "";
  if (method === "stream") {
    res.writeHead(200, {
      "Content-Type": "audio/wav",
      "Content-Length": TONE.length,
      "Accept-Ranges": "none",
    });
    return res.end(TONE);
  }
  if (method === "getCoverArt") {
    res.writeHead(200, { "Content-Type": "image/png", "Content-Length": PIXEL.length });
    return res.end(PIXEL);
  }
  if (method === "getAlbumList2") {
    return subsonic(res, {
      albumList2: { album: Number(url.searchParams.get("offset") ?? 0) === 0 ? ALBUMS : [] },
    });
  }
  if (method === "getAlbum") {
    const album = ALBUMS.find((item) => item.id === id);
    return album
      ? subsonic(res, { album: { ...album, song: songsOf(album) } })
      : json(res, 404, {});
  }
  if (method === "getPlaylists") return subsonic(res, { playlists: { playlist: [] } });
  if (method === "getLyricsBySongId") return subsonic(res, { lyricsList: {} });
  return subsonic(res, {});
}

/** The lrc-sync service's song routes; `published` collects what Publish wrote. */
function service(req, url, res, state) {
  const song = /^\/lrc-api\/songs\/([^/]+)\/(\w+)$/.exec(url.pathname);
  if (url.pathname === "/lrc-api/jobs") {
    return json(
      res,
      200,
      state.jobs.length > 0
        ? state.jobs
        : [
            {
              slug: "Morning Song",
              kind: "word sync",
              state: "done",
              started: 1700000000,
              ended: 1700000015,
            },
          ],
    );
  }
  if (url.pathname === "/lrc-api/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    res.write("retry: 1000\n\n");
    res.write(`event: clock\ndata: ${JSON.stringify({ serverAt: Date.now() })}\n\n`);
    if (state.playhead) {
      res.write(`event: playhead\ndata: ${JSON.stringify(state.playhead)}\n\n`);
    }
    res.device = url.searchParams.get("device") ?? "";
    state.streams.add(res);
    const presence = () => {
      const devices = [...state.streams].map((stream) => stream.device);
      for (const stream of state.streams) {
        stream.write(`event: presence\ndata: ${JSON.stringify({ devices })}\n\n`);
      }
    };
    presence();
    req.on("close", () => {
      state.streams.delete(res);
      presence();
    });
    return;
  }
  if (url.pathname === "/lrc-api/playhead" && req.method === "GET") {
    return json(res, 200, { playhead: state.playhead, serverAt: Date.now() });
  }
  if (
    (url.pathname === "/lrc-api/playhead" ||
      url.pathname === "/lrc-api/playhead/seek" ||
      url.pathname === "/lrc-api/motion") &&
    req.method === "POST"
  ) {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body);
        if (url.pathname === "/lrc-api/playhead") {
          state.playhead = { ...parsed, serverAt: Date.now() };
          for (const stream of state.streams) {
            stream.write(`event: playhead\ndata: ${JSON.stringify(state.playhead)}\n\n`);
          }
          return json(res, 200, state.playhead);
        }
        if (url.pathname === "/lrc-api/motion") {
          let listeners = 0;
          for (const stream of state.streams) {
            if (stream.device && stream.device === parsed.d) continue;
            listeners += 1;
            stream.write(`event: motion\ndata: ${JSON.stringify(parsed)}\n\n`);
          }
          return json(res, 200, { listeners });
        }
        for (const stream of state.streams) {
          stream.write(`event: seek\ndata: ${JSON.stringify(parsed)}\n\n`);
        }
        return json(res, 200, { ok: true });
      } catch {
        return json(res, 400, { error: "invalid json" });
      }
    });
    return;
  }
  if (!song) return json(res, 404, { error: "not found" });
  const [, id, what] = song;
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (what === "analysis") return json(res, 200, ANALYSIS);
    if (what === "raag") return json(res, 200, { state: "done", log: [], raag: RAAG });
    if (what === "stems") return json(res, 200, { state: "none", log: [], files: [] });
    if (what === "peaks") return json(res, 404, { error: "no vocal stem" });
    if (what === "align") {
      state.lines.set(id, body);
      // The job ends a moment later, told over the event stream as the service does.
      setTimeout(() => {
        const event = { kind: "align", id, title: "", state: "done", log: ["aligned"] };
        for (const stream of state.streams) {
          stream.write(`event: job\ndata: ${JSON.stringify(event)}\n\n`);
        }
      }, 300);
      return json(res, 202, { state: "running", log: [] });
    }
    if (what === "job")
      return json(res, 200, { state: state.lines.has(id) ? "done" : "none", log: ["aligned"] });
    if (what === "words") {
      const lines = (state.lines.get(id) ?? "").split("\n").filter((line) => line.trim());
      return json(res, 200, {
        lines: lines.map((line, index) => {
          const text = line.replace(/^\[[^\]]*\]/, "");
          const start = 1 + index * 2;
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
                score: at === 0 && index === 0 ? 0.05 : 0.9,
                voice: 0.9,
              })),
          };
        }),
      });
    }
    if (what === "publish") {
      state.published.push({ id, lrc: body });
      return json(res, 200, { ok: true, path: `/music/fixture/${id}.lrc` });
    }
    return json(res, 404, { error: "not found" });
  });
}

function proxy(req, res, port, path) {
  const upstream = httpRequest(
    { host: "127.0.0.1", port, path, method: req.method, headers: req.headers },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on("error", () => json(res, 502, { error: "backend unreachable" }));
  req.pipe(upstream);
}

function statics(url, res) {
  const rel = normalize(url.pathname.replace(/^\/lrc\/?/, "")).replace(/^(\.\.[/\\])+/, "");
  const file = join(
    DIST,
    rel && existsSync(join(DIST, rel)) && statSync(join(DIST, rel)).isFile() ? rel : "index.html",
  );
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
}

/**
 * This machine's first non-loopback IPv4 address. The suite opens the app there, not on
 * `127.0.0.1`: the app is served over plain HTTP on the LAN, which is not a secure context, and a
 * loopback address is one, so browser APIs missing on the LAN would pass unnoticed.
 */
function lanAddress() {
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === "IPv4" && !item.internal) return item.address;
    }
  }
  return "127.0.0.1";
}

export async function startServer() {
  if (!existsSync(join(DIST, "index.html")))
    throw new Error("app/dist is missing: run `npm run build` first");
  const store = mkdtempSync(join(tmpdir(), "lrc-e2e-"));
  const backendPort = 4900 + Math.floor(Math.random() * 90);
  const backend = spawn(
    process.execPath,
    [BACKEND, "--store", store, "--port", String(backendPort)],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise((resolve, reject) => {
    backend.stdout.on("data", (chunk) => {
      if (String(chunk).includes("listening")) resolve();
    });
    backend.on("exit", () => reject(new Error("the workspace backend did not start")));
  });
  const state = { lines: new Map(), published: [], streams: new Set(), jobs: [], playhead: null };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture");
    if (url.pathname.startsWith("/lrc-api/chlorofil/")) {
      return proxy(req, res, backendPort, (req.url ?? "").replace("/lrc-api/chlorofil", ""));
    }
    if (url.pathname.startsWith("/lrc-api/")) return service(req, url, res, state);
    if (url.pathname.startsWith("/rest/")) return rest(url, res);
    if (url.pathname === "/") {
      res.writeHead(302, { Location: "/lrc/" });
      return res.end();
    }
    return statics(url, res);
  });
  // The motion socket (`/lrc-api/motion/ws`): each masked, unfragmented text message is a frame
  // for the other devices' streams, as the service does it.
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
        let parsed;
        try {
          parsed = JSON.parse(data.toString("utf8"));
        } catch {
          continue;
        }
        for (const stream of state.streams) {
          if (stream.device && stream.device === parsed.d) continue;
          stream.write(`event: motion\ndata: ${JSON.stringify(parsed)}\n\n`);
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "0.0.0.0", resolve));
  const { port } = server.address();
  return {
    url: `http://${lanAddress()}:${String(port)}/lrc/`,
    published: state.published,
    close: () => {
      server.close();
      backend.kill();
      rmSync(store, { recursive: true, force: true });
    },
  };
}
