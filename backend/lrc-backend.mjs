#!/usr/bin/env node
/**
 * lrc-backend — self-contained ChloroFilOS workspace backend (levels L0–L3, export/import)
 * with atomic JSON persistence per workspace.
 *
 * Usage:
 *   node lrc-backend.mjs --store <dir> [--port 4011] [--host 127.0.0.1] [--adopt <file.json>=<uuid>]
 *
 * `--adopt` imports a saved `{ tree, ui? }` document into `<uuid>` on startup when that workspace
 * has no file in `--store` yet.
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CARD_ID_RE =
  /^(root|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const ORDER_KEY_RE = /^[0-9A-Za-z]*[1-9A-Za-z]$/;
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024;
const MAX_CARD_DATA_BYTES = 16 * 1024 * 1024;
const MAX_PUSH_MUTATIONS = 500;
const MAX_PULL_LIMIT = 1000;
const MAX_LOG_EVENTS = 50_000;
const SAVE_DEBOUNCE_MS = 150;
const HEARTBEAT_MS = 20_000;

const CAPABILITIES = {
  levels: ["L0", "L1", "L2", "L3"],
  features: {
    schemasWrite: false,
    export: true,
    import: true,
    importAsync: false,
    streamTicket: false,
    assistant: false,
  },
  auth: [{ type: "none" }],
  conflictPolicy: "client",
  limits: {
    maxDocumentBytes: MAX_DOCUMENT_BYTES,
    maxCardDataBytes: MAX_CARD_DATA_BYTES,
    maxPushMutations: MAX_PUSH_MUTATIONS,
    maxPullLimit: MAX_PULL_LIMIT,
    maxDepth: 64,
    tombstoneRetentionSeconds: 2_592_000,
    mutationIdRetentionSeconds: 604_800,
    streamMaxSeconds: 300,
    pollMinSeconds: 5,
  },
  server: { name: "lrc-backend" },
};

/** Encodes a non-negative integer into a valid ASCII-sortable ChloroFilOS orderKey. */
function makeOrderKey(index) {
  let n = index;
  let out = "";
  for (let i = 0; i < 4; i++) {
    out = DIGITS[n % 62] + out;
    n = Math.floor(n / 62);
  }
  return out + "1";
}

function nowIso() {
  return new Date().toISOString();
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareCards(a, b) {
  if (a.orderKey !== b.orderKey) return a.orderKey < b.orderKey ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function createWorkspaceState(id) {
  const createdAt = nowIso();
  return {
    id,
    revSeq: 0,
    docRev: "r0",
    seq: 0,
    minSeq: 0,
    createdAt,
    updatedAt: createdAt,
    ui: {},
    cards: new Map(),
    cardSeq: new Map(),
    log: [],
    mutations: new Map(),
    subscribers: new Set(),
  };
}

export function createLrcBackend({ store: STORE, adopt: ADOPT = "" }) {
  mkdirSync(STORE, { recursive: true });
  const workspaces = new Map();
  const pendingSaves = new Map();

  function nextRev(ws) {
    ws.revSeq += 1;
    return `r${String(ws.revSeq)}`;
  }

  function nextCheckpoint(ws) {
    ws.seq += 1;
    return `c${String(ws.seq)}`;
  }

  function parseTreeIntoCards(ws, tree, now) {
    if (!isPlainObject(tree) || tree.id !== "root") {
      return { problem: "urn:chlorofil:problem:validation-failed", status: 400, title: "Root card must have id 'root'" };
    }
    const seen = new Set();
    const nextCards = new Map();

    const walk = (node, parentId, orderKey) => {
      if (!isPlainObject(node)) {
        return { problem: "urn:chlorofil:problem:validation-failed", status: 400, title: "Card node must be an object" };
      }
      const { id, type, title } = node;
      if (typeof id !== "string" || !CARD_ID_RE.test(id)) {
        return { problem: "urn:chlorofil:problem:validation-failed", status: 400, title: `Invalid card id: ${String(id)}` };
      }
      if (seen.has(id)) {
        return { problem: "urn:chlorofil:problem:id-conflict", status: 409, title: `Duplicate card id: ${id}` };
      }
      seen.add(id);
      if (typeof type !== "string" || !type || typeof title !== "string") {
        return { problem: "urn:chlorofil:problem:validation-failed", status: 400, title: `Card ${id} requires type and title` };
      }
      const children = Array.isArray(node.children) ? node.children : [];
      const record = {
        id,
        parentId,
        orderKey,
        type,
        title: title.slice(0, 200),
        autoTitle: typeof node.autoTitle === "boolean" ? node.autoTitle : false,
        data: "data" in node ? node.data : {},
        capabilities: isPlainObject(node.capabilities) ? node.capabilities : {},
        ...(isPlainObject(node.tile) ? { tile: node.tile } : {}),
        ...(isPlainObject(node.binned) ? { binned: node.binned } : {}),
        createdAt: typeof node.createdAt === "string" ? node.createdAt : now,
        ...(typeof node.createdBy === "string" ? { createdBy: node.createdBy } : {}),
        updatedAt: typeof node.updatedAt === "string" ? node.updatedAt : now,
        ...(typeof node.updatedBy === "string" ? { updatedBy: node.updatedBy } : {}),
        rev: nextRev(ws),
      };
      nextCards.set(id, record);
      for (let i = 0; i < children.length; i++) {
        const err = walk(children[i], id, makeOrderKey(i));
        if (err) return err;
      }
      return null;
    };

    const err = walk(tree, null, "1");
    if (err) return err;
    return { cards: nextCards };
  }

  function replaceWorkspaceFromTree(ws, tree, ui, reason) {
    const now = nowIso();
    const parsed = parseTreeIntoCards(ws, tree, now);
    if (parsed.problem) return parsed;

    const tombstones = [];
    for (const [id, prev] of ws.cards) {
      if (!prev.deleted && !parsed.cards.has(id)) {
        tombstones.push({ id, deleted: true, rev: nextRev(ws), updatedAt: now });
      }
    }
    ws.cards = parsed.cards;
    for (const tomb of tombstones) ws.cards.set(tomb.id, tomb);
    if (isPlainObject(ui)) ws.ui = ui;

    // Assign monotonically increasing cardSeqs so initial paginated pulls work cleanly.
    ws.cardSeq.clear();
    for (const record of ws.cards.values()) {
      ws.seq += 1;
      ws.cardSeq.set(record.id, ws.seq);
    }
    ws.log = [];
    ws.minSeq = ws.seq;
    ws.mutations.clear();
    ws.docRev = nextRev(ws);
    ws.updatedAt = now;

    if (reason && ws.subscribers.size > 0) {
      const checkpoint = nextCheckpoint(ws);
      const event = {
        specversion: "1.0",
        id: checkpoint,
        source: `/workspaces/${ws.id}`,
        type: "workspace.reset",
        time: now,
        datacontenttype: "application/json",
        data: { reason, rev: ws.docRev },
      };
      const frame = `id: ${checkpoint}\nevent: workspace.reset\ndata: ${JSON.stringify(event)}\n\n`;
      for (const res of ws.subscribers) {
        try {
          res.write(frame);
        } catch {
          ws.subscribers.delete(res);
        }
      }
    }
    return { rev: ws.docRev };
  }

  function recordEvent(ws, type, record, subject = record?.id) {
    const checkpoint = nextCheckpoint(ws);
    if (record) ws.cardSeq.set(record.id, ws.seq);
    const event = {
      specversion: "1.0",
      id: checkpoint,
      source: `/workspaces/${ws.id}`,
      type,
      ...(subject ? { subject } : {}),
      time: nowIso(),
      datacontenttype: "application/json",
      data: record,
    };
    ws.log.push({ seq: ws.seq, checkpoint, type, event });
    if (ws.log.length > MAX_LOG_EVENTS) {
      const drop = ws.log.length - MAX_LOG_EVENTS;
      ws.log.splice(0, drop);
      ws.minSeq = ws.log[0].seq - 1;
    }
    const frame = `id: ${checkpoint}\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of ws.subscribers) {
      try {
        res.write(frame);
      } catch {
        ws.subscribers.delete(res);
      }
    }
    return checkpoint;
  }

  function checkpointSeq(checkpoint) {
    if (typeof checkpoint !== "string" || !/^c\d+$/.test(checkpoint)) return null;
    return Number(checkpoint.slice(1));
  }

  function buildTreeFromCards(ws) {
    const byParent = new Map();
    for (const record of ws.cards.values()) {
      if (record.deleted) continue;
      const key = record.parentId ?? "";
      let list = byParent.get(key);
      if (!list) {
        list = [];
        byParent.set(key, list);
      }
      list.push(record);
    }
    for (const list of byParent.values()) list.sort(compareCards);

    const root = ws.cards.get("root");
    if (!root || root.deleted) return null;

    const nodeOf = (record) => ({
      id: record.id,
      title: record.title,
      autoTitle: record.autoTitle,
      type: record.type,
      data: record.data,
      capabilities: record.capabilities,
      ...(record.tile ? { tile: record.tile } : {}),
      ...(record.binned ? { binned: record.binned } : {}),
      createdAt: record.createdAt,
      ...(record.createdBy ? { createdBy: record.createdBy } : {}),
      updatedAt: record.updatedAt,
      ...(record.updatedBy ? { updatedBy: record.updatedBy } : {}),
      children: (byParent.get(record.id) ?? []).map(nodeOf),
    });
    return nodeOf(root);
  }

  function buildDocument(ws) {
    const tree = buildTreeFromCards(ws);
    return tree ? { tree, ui: ws.ui ?? {} } : null;
  }

  function workspaceFile(id) {
    return join(STORE, `${id}.json`);
  }

function saveWorkspaceNow(id) {
  const timer = pendingSaves.get(id);
  if (timer) {
    clearTimeout(timer);
    pendingSaves.delete(id);
  }
  const ws = workspaces.get(id);
  if (!ws) return;
  const doc = buildDocument(ws);
  if (!doc) return;
  const file = workspaceFile(id);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc));
  renameSync(tmp, file);
}

function scheduleSave(id) {
  if (pendingSaves.has(id)) return;
  const timer = setTimeout(() => {
    pendingSaves.delete(id);
    try {
      saveWorkspaceNow(id);
    } catch (error) {
      console.error(`failed to persist workspace ${id}:`, error);
    }
  }, SAVE_DEBOUNCE_MS);
  pendingSaves.set(id, timer);
}

function flushAllSaves() {
  for (const id of [...pendingSaves.keys()]) {
    try {
      saveWorkspaceNow(id);
    } catch (error) {
      console.error(`failed to flush workspace ${id}:`, error);
    }
  }
}


function loadSavedWorkspace(id, filePath) {
  const raw = JSON.parse(readFileSync(filePath, "utf8"));
  if (!isPlainObject(raw) || !isPlainObject(raw.tree)) {
    throw new Error(`${filePath}: expected a { tree, ui? } workspace document`);
  }
  const ws = createWorkspaceState(id);
  const res = replaceWorkspaceFromTree(ws, raw.tree, isPlainObject(raw.ui) ? raw.ui : {}, null);
  if (res.problem) throw new Error(`${filePath}: ${res.title}`);
  workspaces.set(id, ws);
  return ws;
}

for (const name of readdirSync(STORE)) {
  if (!name.endsWith(".json")) continue;
  const id = name.slice(0, -5);
  if (!UUID_RE.test(id)) continue;
  loadSavedWorkspace(id, join(STORE, name));
}

if (ADOPT) {
  const eq = ADOPT.indexOf("=");
  const adoptFile = eq > 0 ? ADOPT.slice(0, eq) : "";
  const adoptId = eq > 0 ? ADOPT.slice(eq + 1) : "";
  if (adoptFile && UUID_RE.test(adoptId) && !workspaces.has(adoptId) && existsSync(adoptFile)) {
    loadSavedWorkspace(adoptId, adoptFile);
    saveWorkspaceNow(adoptId);
    console.log(`adopted workspace ${adoptId} from ${adoptFile}`);
  }
}

function sendJson(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(text);
}

function sendProblem(res, status, type, title, extra = {}) {
  const text = JSON.stringify({ type, title, status, ...extra });
  res.writeHead(status, {
    "Content-Type": "application/problem+json",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  res.end(text);
}

function readBody(req, limitBytes = MAX_DOCUMENT_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject({ status: 413, type: "urn:chlorofil:problem:payload-too-large", title: "Payload too large" });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject({ status: 400, type: "urn:chlorofil:problem:validation-failed", title: "Invalid JSON body" });
      }
    });
    req.on("error", (err) => reject(err));
  });
}

function mergePatch(target, patch) {
  if (!isPlainObject(patch)) return patch;
  const out = isPlainObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

function stripEtag(header) {
  return typeof header === "string" ? header.trim() : "";
}

function isDescendant(ws, ancestorId, targetId) {
  let cur = ws.cards.get(targetId);
  const visited = new Set();
  while (cur && !cur.deleted && cur.parentId !== null) {
    if (cur.parentId === ancestorId) return true;
    if (visited.has(cur.id)) return false;
    visited.add(cur.id);
    cur = ws.cards.get(cur.parentId);
  }
  return false;
}

function collectDescendants(ws, rootId) {
  const byParent = new Map();
  for (const card of ws.cards.values()) {
    if (card.deleted || card.parentId === null) continue;
    let list = byParent.get(card.parentId);
    if (!list) {
      list = [];
      byParent.set(card.parentId, list);
    }
    list.push(card);
  }
  const result = [];
  const queue = [...(byParent.get(rootId) ?? [])];
  while (queue.length > 0) {
    const item = queue.shift();
    result.push(item);
    const children = byParent.get(item.id);
    if (children) queue.push(...children);
  }
  return result;
}

function applyCardMutation(ws, mutation) {
  const { mutationId, baseRev, record } = mutation;
  if (ws.mutations.has(mutationId)) return ws.mutations.get(mutationId);

  const finish = (outcome) => {
    ws.mutations.set(mutationId, outcome);
    return outcome;
  };

  if (!isPlainObject(record) || typeof record.id !== "string" || !CARD_ID_RE.test(record.id)) {
    return finish({
      kind: "rejected",
      item: {
        mutationId,
        problem: {
          type: "urn:chlorofil:problem:validation-failed",
          title: "Invalid card record",
          status: 400,
        },
      },
    });
  }

  const existing = ws.cards.get(record.id);
  const now = nowIso();

  if (record.deleted === true) {
    if (record.id === "root") {
      return finish({
        kind: "rejected",
        item: {
          mutationId,
          problem: { type: "urn:chlorofil:problem:root-immutable", title: "Root cannot be deleted", status: 409 },
        },
      });
    }
    if (!existing) {
      if (baseRev !== null) {
        return finish({ kind: "conflict", item: { mutationId, current: null } });
      }
      const rev = nextRev(ws);
      const tomb = { id: record.id, deleted: true, rev, updatedAt: now };
      ws.cards.set(record.id, tomb);
      ws.docRev = nextRev(ws);
      ws.updatedAt = now;
      recordEvent(ws, "card.deleted", tomb);
      return finish({ kind: "applied", item: { mutationId, id: record.id, rev, alsoDeleted: [] } });
    }
    if (existing.deleted) {
      if (baseRev !== null && baseRev !== existing.rev) {
        return finish({ kind: "conflict", item: { mutationId, current: existing } });
      }
      return finish({ kind: "applied", item: { mutationId, id: record.id, rev: existing.rev, alsoDeleted: [] } });
    }
    if (baseRev !== existing.rev) {
      return finish({ kind: "conflict", item: { mutationId, current: existing } });
    }
    const descendants = collectDescendants(ws, record.id);
    const rev = nextRev(ws);
    const tomb = { id: record.id, deleted: true, rev, updatedAt: now };
    ws.cards.set(record.id, tomb);
    recordEvent(ws, "card.deleted", tomb);
    const alsoDeleted = [];
    for (const child of descendants) {
      const childTomb = { id: child.id, deleted: true, rev: nextRev(ws), updatedAt: now };
      ws.cards.set(child.id, childTomb);
      recordEvent(ws, "card.deleted", childTomb);
      alsoDeleted.push(child.id);
    }
    ws.docRev = nextRev(ws);
    ws.updatedAt = now;
    return finish({ kind: "applied", item: { mutationId, id: record.id, rev, alsoDeleted } });
  }

  // Create / update / move
  if (
    (record.parentId !== null && typeof record.parentId !== "string") ||
    typeof record.orderKey !== "string" ||
    !ORDER_KEY_RE.test(record.orderKey) ||
    typeof record.type !== "string" ||
    !record.type ||
    typeof record.title !== "string" ||
    typeof record.autoTitle !== "boolean" ||
    !("data" in record)
  ) {
    return finish({
      kind: "rejected",
      item: {
        mutationId,
        problem: {
          type: "urn:chlorofil:problem:validation-failed",
          title: "Card record is missing required fields",
          status: 400,
        },
      },
    });
  }

  if (Buffer.byteLength(JSON.stringify(record.data)) > MAX_CARD_DATA_BYTES) {
    return finish({
      kind: "rejected",
      item: {
        mutationId,
        problem: {
          type: "urn:chlorofil:problem:payload-too-large",
          title: "Card data exceeds limit",
          status: 413,
          cardId: record.id,
        },
      },
    });
  }

  if (!existing) {
    if (baseRev !== null) {
      return finish({ kind: "conflict", item: { mutationId, current: null } });
    }
  } else if (existing.deleted || baseRev !== existing.rev) {
    return finish({ kind: "conflict", item: { mutationId, current: existing } });
  }

  if (record.id === "root") {
    if (record.parentId !== null) {
      return finish({
        kind: "rejected",
        item: {
          mutationId,
          problem: { type: "urn:chlorofil:problem:root-immutable", title: "Root cannot be moved", status: 409 },
        },
      });
    }
  } else {
    const parent = record.parentId ? ws.cards.get(record.parentId) : null;
    if (!parent || parent.deleted) {
      return finish({
        kind: "rejected",
        item: {
          mutationId,
          problem: { type: "urn:chlorofil:problem:parent-not-found", title: "Target parent not found", status: 409 },
        },
      });
    }
    if (record.parentId === record.id || isDescendant(ws, record.id, record.parentId)) {
      return finish({
        kind: "rejected",
        item: {
          mutationId,
          problem: { type: "urn:chlorofil:problem:move-cycle", title: "Move would create a cycle", status: 409 },
        },
      });
    }
  }

  const rev = nextRev(ws);
  const next = {
    id: record.id,
    parentId: record.parentId,
    orderKey: record.orderKey,
    type: record.type,
    title: record.title.slice(0, 200),
    autoTitle: record.autoTitle,
    data: record.data,
    capabilities: isPlainObject(record.capabilities) ? record.capabilities : {},
    ...(isPlainObject(record.tile) ? { tile: record.tile } : {}),
    ...(isPlainObject(record.binned) ? { binned: record.binned } : {}),
    rev,
    createdAt: existing && !existing.deleted ? existing.createdAt : now,
    updatedAt: now,
  };
  const moved =
    existing &&
    !existing.deleted &&
    (existing.parentId !== next.parentId || existing.orderKey !== next.orderKey);
  ws.cards.set(next.id, next);
  ws.docRev = nextRev(ws);
  ws.updatedAt = now;
  recordEvent(ws, moved ? "card.moved" : "card.upserted", next);
  return finish({ kind: "applied", item: { mutationId, id: next.id, rev } });
}

function liveRecordsOrdered(ws) {
  return [...ws.cards.values()]
    .filter((r) => !r.deleted)
    .sort((a, b) => (ws.cardSeq.get(a.id) ?? 0) - (ws.cardSeq.get(b.id) ?? 0));
}

function handleCapabilities(req, res) {
  if (req.method !== "GET") {
    return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
  }
  return sendJson(res, 200, CAPABILITIES);
}

async function handleWorkspacesRoot(req, res) {
  if (req.method === "GET") {
    const items = [...workspaces.values()].map((ws) => ({
      id: ws.id,
      title: ws.cards.get("root")?.title ?? "Workspace",
      rev: ws.docRev,
      createdAt: ws.createdAt,
      updatedAt: ws.updatedAt,
    }));
    return sendJson(res, 200, { items });
  }
  if (req.method === "POST") {
    const body = await readBody(req);
    if (!isPlainObject(body) || typeof body.id !== "string" || !UUID_RE.test(body.id) || typeof body.title !== "string") {
      return sendProblem(res, 400, "urn:chlorofil:problem:validation-failed", "id (UUID) and title are required");
    }
    const existing = workspaces.get(body.id);
    if (existing) {
      const root = existing.cards.get("root");
      if (root && root.title === body.title) {
        return sendJson(res, 200, {
          id: existing.id,
          title: root.title,
          rev: existing.docRev,
          createdAt: existing.createdAt,
          updatedAt: existing.updatedAt,
        });
      }
      return sendProblem(res, 409, "urn:chlorofil:problem:id-conflict", "Workspace already exists");
    }
    const ws = createWorkspaceState(body.id);
    const now = nowIso();
    replaceWorkspaceFromTree(
      ws,
      { id: "root", title: body.title.slice(0, 200), autoTitle: false, type: "container", data: {}, capabilities: {}, children: [] },
      {},
      null,
    );
    ws.createdAt = now;
    workspaces.set(ws.id, ws);
    scheduleSave(ws.id);
    return sendJson(
      res,
      201,
      { id: ws.id, title: body.title.slice(0, 200), rev: ws.docRev, createdAt: ws.createdAt, updatedAt: ws.updatedAt },
      { ETag: `"${ws.docRev}"`, Location: `/workspaces/${ws.id}` },
    );
  }
  return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
}

function handleWorkspaceItem(req, res, wsId) {
  const ws = workspaces.get(wsId);
  if (!ws) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");
  if (req.method === "GET") {
    return sendJson(
      res,
      200,
      {
        id: ws.id,
        title: ws.cards.get("root")?.title ?? "Workspace",
        rev: ws.docRev,
        createdAt: ws.createdAt,
        updatedAt: ws.updatedAt,
      },
      { ETag: `"${ws.docRev}"` },
    );
  }
  if (req.method === "DELETE") {
    const ifMatch = stripEtag(req.headers["if-match"]);
    if (ifMatch && ifMatch !== `"${ws.docRev}"`) {
      return sendProblem(res, 412, "urn:chlorofil:problem:precondition-failed", "Resource changed", {
        currentRev: ws.docRev,
      });
    }
    for (const sub of ws.subscribers) sub.end();
    const timer = pendingSaves.get(wsId);
    if (timer) {
      clearTimeout(timer);
      pendingSaves.delete(wsId);
    }
    workspaces.delete(wsId);
    try {
      unlinkSync(workspaceFile(wsId));
    } catch {
      /* not saved yet */
    }
    res.writeHead(204, { "Cache-Control": "no-store" });
    return res.end();
  }
  return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
}

async function handleDocument(req, res, wsId) {
  if (!UUID_RE.test(wsId)) {
    return sendProblem(res, 400, "urn:chlorofil:problem:validation-failed", "Invalid workspace id");
  }
  if (req.method === "GET") {
    const ws = workspaces.get(wsId);
    const doc = ws && buildDocument(ws);
    if (!doc) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");
    const etag = `"${ws.docRev}"`;
    if (stripEtag(req.headers["if-none-match"]) === etag) {
      res.writeHead(304, { ETag: etag, "Cache-Control": "no-store" });
      return res.end();
    }
    return sendJson(res, 200, doc, { ETag: etag });
  }
  if (req.method === "PUT") {
    const body = await readBody(req);
    if (!isPlainObject(body) || !isPlainObject(body.tree)) {
      return sendProblem(res, 400, "urn:chlorofil:problem:validation-failed", "Document requires a tree object");
    }
    const create = req.headers["if-none-match"] === "*";
    const ifMatch = stripEtag(req.headers["if-match"]);
    if (!create && !ifMatch) {
      return sendProblem(res, 428, "urn:chlorofil:problem:precondition-required", "If-Match required");
    }
    const existing = workspaces.get(wsId);
    if (create && existing) {
      return sendProblem(res, 412, "urn:chlorofil:problem:precondition-failed", "Workspace already exists", {
        currentRev: existing.docRev,
      });
    }
    if (!create && (!existing || ifMatch !== `"${existing.docRev}"`)) {
      return sendProblem(res, 412, "urn:chlorofil:problem:precondition-failed", "Resource changed", {
        currentRev: existing ? existing.docRev : null,
      });
    }
    const ws = existing ?? createWorkspaceState(wsId);
    const result = replaceWorkspaceFromTree(
      ws,
      body.tree,
      isPlainObject(body.ui) ? body.ui : ws.ui,
      create ? null : "document-replaced",
    );
    if (result.problem) {
      return sendProblem(res, result.status, result.problem, result.title);
    }
    workspaces.set(wsId, ws);
    scheduleSave(wsId);
    return sendJson(res, create ? 201 : 200, { rev: result.rev }, { ETag: `"${result.rev}"` });
  }
  return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
}

function handleExport(req, res, wsId) {
  if (req.method !== "GET") {
    return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
  }
  const ws = workspaces.get(wsId);
  const tree = ws && buildTreeFromCards(ws);
  if (!tree) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");
  const date = nowIso().slice(0, 10);
  return sendJson(
    res,
    200,
    { format: "chlorofil.workspace", exportedAt: nowIso(), tree },
    {
      ETag: `"${ws.docRev}"`,
      "Content-Disposition": `attachment; filename="chlorofil-workspace-${date}.json"`,
    },
  );
}

async function handleImport(req, res, wsId) {
  if (req.method !== "POST") {
    return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
  }
  const ws = workspaces.get(wsId);
  if (!ws) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");
  const ifMatch = stripEtag(req.headers["if-match"]);
  if (!ifMatch) {
    return sendProblem(res, 428, "urn:chlorofil:problem:precondition-required", "If-Match required");
  }
  if (ifMatch !== `"${ws.docRev}"`) {
    return sendProblem(res, 412, "urn:chlorofil:problem:precondition-failed", "Resource changed", {
      currentRev: ws.docRev,
    });
  }
  const body = await readBody(req);
  if (!isPlainObject(body) || body.format !== "chlorofil.workspace" || !isPlainObject(body.tree)) {
    return sendProblem(res, 400, "urn:chlorofil:problem:validation-failed", "Invalid export file");
  }
  const result = replaceWorkspaceFromTree(ws, body.tree, ws.ui, "import");
  if (result.problem) {
    return sendProblem(res, result.status, result.problem, result.title);
  }
  scheduleSave(wsId);
  return sendJson(res, 200, { rev: result.rev }, { ETag: `"${result.rev}"` });
}

function handleSchemas(req, res, wsId) {
  if (req.method !== "GET") {
    return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
  }
  const ws = workspaces.get(wsId);
  if (!ws) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");
  return sendJson(res, 200, { types: {} }, { ETag: `"${ws.docRev}"` });
}

async function handleCardsRoot(req, res, wsId) {
  if (req.method !== "POST") {
    return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
  }
  const ws = workspaces.get(wsId);
  if (!ws) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");
  const body = await readBody(req);
  if (!isPlainObject(body)) {
    return sendProblem(res, 400, "urn:chlorofil:problem:validation-failed", "Body must be an object");
  }
  const existing = ws.cards.get(body.id);
  if (existing && !existing.deleted) {
    const same =
      existing.parentId === body.parentId &&
      existing.orderKey === body.orderKey &&
      existing.type === body.type &&
      existing.title === body.title &&
      existing.autoTitle === body.autoTitle &&
      JSON.stringify(existing.data) === JSON.stringify(body.data);
    if (same) {
      return sendJson(res, 200, existing, { ETag: `"${existing.rev}"` });
    }
    return sendProblem(res, 409, "urn:chlorofil:problem:id-conflict", "Card already exists");
  }
  const outcome = applyCardMutation(ws, { mutationId: `http-create-${nowIso()}`, baseRev: null, record: body });
  if (outcome.kind === "rejected") {
    const p = outcome.item.problem;
    return sendProblem(res, p.status, p.type, p.title);
  }
  if (outcome.kind === "conflict") {
    return sendProblem(res, 409, "urn:chlorofil:problem:id-conflict", "Card conflict");
  }
  scheduleSave(wsId);
  const created = ws.cards.get(body.id);
  return sendJson(res, 201, created, {
    ETag: `"${created.rev}"`,
    Location: `/workspaces/${wsId}/cards/${created.id}`,
  });
}

async function handleCardItem(req, res, wsId, cardId, url) {
  const ws = workspaces.get(wsId);
  if (!ws) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");
  const card = ws.cards.get(cardId);
  if (req.method === "GET") {
    if (!card || card.deleted) {
      return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Card not found");
    }
    const depth = Math.min(64, Math.max(0, Number(url.searchParams.get("depth") ?? "1") || 1));
    const records = [card];
    let truncated = false;
    const byParent = new Map();
    for (const item of ws.cards.values()) {
      if (item.deleted || item.parentId === null) continue;
      let list = byParent.get(item.parentId);
      if (!list) {
        list = [];
        byParent.set(item.parentId, list);
      }
      list.push(item);
    }
    for (const list of byParent.values()) list.sort(compareCards);
    const walk = (id, level) => {
      for (const child of byParent.get(id) ?? []) {
        if (level > depth) {
          truncated = true;
          return;
        }
        records.push(child);
        walk(child.id, level + 1);
      }
    };
    walk(card.id, 1);
    return sendJson(res, 200, { records, truncated }, { ETag: `"${card.rev}"` });
  }
  if (req.method === "PATCH") {
    if (!card || card.deleted) {
      return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Card not found");
    }
    if ((req.headers["content-type"] ?? "").split(";")[0].trim() !== "application/merge-patch+json") {
      return sendProblem(res, 415, "urn:chlorofil:problem:unsupported-media-type", "Use application/merge-patch+json");
    }
    const ifMatch = stripEtag(req.headers["if-match"]);
    if (!ifMatch) {
      return sendProblem(res, 428, "urn:chlorofil:problem:precondition-required", "If-Match required");
    }
    if (ifMatch !== `"${card.rev}"`) {
      return sendProblem(res, 412, "urn:chlorofil:problem:precondition-failed", "Resource changed", {
        currentRev: card.rev,
      });
    }
    const patch = await readBody(req);
    if (!isPlainObject(patch)) {
      return sendProblem(res, 400, "urn:chlorofil:problem:validation-failed", "Patch must be an object");
    }
    if ("data" in patch && patch.data === null) {
      return sendProblem(res, 400, "urn:chlorofil:problem:validation-failed", "Card data cannot be null");
    }
    const nextRecord = {
      ...card,
      ...(typeof patch.title === "string" ? { title: patch.title } : {}),
      ...(typeof patch.autoTitle === "boolean" ? { autoTitle: patch.autoTitle } : {}),
      ...("data" in patch ? { data: mergePatch(card.data, patch.data) } : {}),
      ...(isPlainObject(patch.capabilities) ? { capabilities: patch.capabilities } : {}),
      ...(patch.tile === null ? { tile: undefined } : isPlainObject(patch.tile) ? { tile: patch.tile } : {}),
      ...(patch.binned === null ? { binned: undefined } : isPlainObject(patch.binned) ? { binned: patch.binned } : {}),
    };
    const outcome = applyCardMutation(ws, { mutationId: `http-patch-${nowIso()}`, baseRev: card.rev, record: nextRecord });
    if (outcome.kind === "rejected") {
      const p = outcome.item.problem;
      return sendProblem(res, p.status, p.type, p.title);
    }
    scheduleSave(wsId);
    const updated = ws.cards.get(cardId);
    return sendJson(res, 200, updated, { ETag: `"${updated.rev}"` });
  }
  if (req.method === "DELETE") {
    if (!card) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Card not found");
    if (card.deleted) {
      return sendJson(res, 200, { deleted: [], checkpoint: `c${String(ws.seq)}` });
    }
    const ifMatch = stripEtag(req.headers["if-match"]);
    if (!ifMatch) {
      return sendProblem(res, 428, "urn:chlorofil:problem:precondition-required", "If-Match required");
    }
    if (ifMatch !== `"${card.rev}"`) {
      return sendProblem(res, 412, "urn:chlorofil:problem:precondition-failed", "Resource changed", {
        currentRev: card.rev,
      });
    }
    const outcome = applyCardMutation(ws, {
      mutationId: `http-del-${nowIso()}`,
      baseRev: card.rev,
      record: { id: cardId, deleted: true },
    });
    if (outcome.kind === "rejected") {
      const p = outcome.item.problem;
      return sendProblem(res, p.status, p.type, p.title);
    }
    scheduleSave(wsId);
    return sendJson(res, 200, {
      deleted: [cardId, ...(outcome.item.alsoDeleted ?? [])],
      checkpoint: `c${String(ws.seq)}`,
    });
  }
  return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
}

async function handleCardMove(req, res, wsId, cardId) {
  if (req.method !== "POST") {
    return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
  }
  const ws = workspaces.get(wsId);
  if (!ws) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");
  const card = ws.cards.get(cardId);
  if (!card || card.deleted) {
    return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Card not found");
  }
  const ifMatch = stripEtag(req.headers["if-match"]);
  if (!ifMatch) {
    return sendProblem(res, 428, "urn:chlorofil:problem:precondition-required", "If-Match required");
  }
  if (ifMatch !== `"${card.rev}"`) {
    return sendProblem(res, 412, "urn:chlorofil:problem:precondition-failed", "Resource changed", {
      currentRev: card.rev,
    });
  }
  const body = await readBody(req);
  if (!isPlainObject(body) || typeof body.newParentId !== "string" || typeof body.orderKey !== "string") {
    return sendProblem(res, 400, "urn:chlorofil:problem:validation-failed", "newParentId and orderKey required");
  }
  const outcome = applyCardMutation(ws, {
    mutationId: `http-move-${nowIso()}`,
    baseRev: card.rev,
    record: { ...card, parentId: body.newParentId, orderKey: body.orderKey },
  });
  if (outcome.kind === "rejected") {
    const p = outcome.item.problem;
    return sendProblem(res, p.status, p.type, p.title);
  }
  scheduleSave(wsId);
  const moved = ws.cards.get(cardId);
  return sendJson(res, 200, moved, { ETag: `"${moved.rev}"` });
}

function handleSyncPull(req, res, wsId, url) {
  if (req.method !== "GET") {
    return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
  }
  const ws = workspaces.get(wsId);
  if (!ws) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");

  const limitParam = Number(url.searchParams.get("limit") ?? "200");
  const limit = Math.min(MAX_PULL_LIMIT, Math.max(1, Number.isFinite(limitParam) ? limitParam : 200));
  const rawCp = url.searchParams.get("checkpoint");

  if (!rawCp) {
    const live = liveRecordsOrdered(ws);
    const slice = live.slice(0, limit);
    const hasMore = slice.length < live.length;
    const checkpoint = hasMore
      ? `c${String(ws.cardSeq.get(slice[slice.length - 1].id) ?? ws.seq)}`
      : `c${String(ws.seq)}`;
    return sendJson(res, 200, { changes: slice, checkpoint, hasMore });
  }

  const cp = checkpointSeq(rawCp);
  if (cp === null || cp < 0 || cp > ws.seq) {
    return sendProblem(res, 410, "urn:chlorofil:problem:checkpoint-expired", "Checkpoint expired");
  }
  if (cp === ws.seq) {
    return sendJson(res, 200, { changes: [], checkpoint: rawCp, hasMore: false });
  }

  const changed = [...ws.cards.values()]
    .filter((record) => (ws.cardSeq.get(record.id) ?? 0) > cp)
    .sort((a, b) => (ws.cardSeq.get(a.id) ?? 0) - (ws.cardSeq.get(b.id) ?? 0));

  if (changed.length === 0 && cp < ws.minSeq) {
    return sendProblem(res, 410, "urn:chlorofil:problem:checkpoint-expired", "Checkpoint expired");
  }
  const slice = changed.slice(0, limit);
  const hasMore = slice.length < changed.length;
  const checkpoint = hasMore
    ? `c${String(ws.cardSeq.get(slice[slice.length - 1].id) ?? ws.seq)}`
    : `c${String(ws.seq)}`;
  return sendJson(res, 200, { changes: slice, checkpoint, hasMore });
}

async function handleSyncPush(req, res, wsId) {
  if (req.method !== "POST") {
    return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
  }
  const ws = workspaces.get(wsId);
  if (!ws) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");

  const body = await readBody(req);
  if (!isPlainObject(body) || !Array.isArray(body.mutations) || body.mutations.length === 0) {
    return sendProblem(res, 400, "urn:chlorofil:problem:validation-failed", "mutations array required");
  }
  if (body.mutations.length > MAX_PUSH_MUTATIONS) {
    return sendProblem(res, 413, "urn:chlorofil:problem:payload-too-large", "Too many mutations in batch");
  }

  const applied = [];
  const conflicts = [];
  const rejected = [];
  for (const mutation of body.mutations) {
    if (!isPlainObject(mutation) || typeof mutation.mutationId !== "string") {
      return sendProblem(res, 400, "urn:chlorofil:problem:validation-failed", "Invalid mutation entry");
    }
    const outcome = applyCardMutation(ws, mutation);
    if (outcome.kind === "applied") applied.push(outcome.item);
    else if (outcome.kind === "conflict") conflicts.push(outcome.item);
    else rejected.push(outcome.item);
  }
  if (applied.length > 0) scheduleSave(wsId);
  return sendJson(res, 200, { applied, conflicts, rejected });
}

function handleSyncStream(req, res, wsId, url) {
  if (req.method !== "GET") {
    return sendProblem(res, 405, "urn:chlorofil:problem:method-not-allowed", "Method not allowed");
  }
  const ws = workspaces.get(wsId);
  if (!ws) return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Workspace not found");

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 3000\n\n");

  const resume = req.headers["last-event-id"] ?? url.searchParams.get("lastEventId");
  if (typeof resume === "string" && resume.length > 0) {
    const cp = checkpointSeq(resume);
    if (cp === null || cp < ws.minSeq || cp > ws.seq) {
      const checkpoint = `c${String(ws.seq)}`;
      const event = {
        specversion: "1.0",
        id: checkpoint,
        source: `/workspaces/${ws.id}`,
        type: "workspace.reset",
        time: nowIso(),
        datacontenttype: "application/json",
        data: { reason: "retention", rev: ws.docRev },
      };
      res.write(`id: ${checkpoint}\nevent: workspace.reset\ndata: ${JSON.stringify(event)}\n\n`);
    } else {
      for (const entry of ws.log) {
        if (entry.seq > cp) {
          res.write(`id: ${entry.checkpoint}\nevent: ${entry.type}\ndata: ${JSON.stringify(entry.event)}\n\n`);
        }
      }
    }
  }

  ws.subscribers.add(res);
  const timer = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      clearInterval(timer);
      ws.subscribers.delete(res);
    }
  }, HEARTBEAT_MS);

  req.on("close", () => {
    clearInterval(timer);
    ws.subscribers.delete(res);
  });
}

  async function handleRequest(req, res, pathnameOverride) {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const rawPath = pathnameOverride ?? url.pathname;
      const path = rawPath.replace(/\/+$/, "") || "/";

      if (path === "/capabilities") return handleCapabilities(req, res);
      if (path === "/workspaces") return await handleWorkspacesRoot(req, res);

      const wsMatch = /^\/workspaces\/([^/]+)(?:\/(.*))?$/.exec(path);
      if (wsMatch) {
        const wsId = decodeURIComponent(wsMatch[1]);
        const rest = wsMatch[2] ?? "";
        if (rest === "") return handleWorkspaceItem(req, res, wsId);
        if (rest === "document") return await handleDocument(req, res, wsId);
        if (rest === "export") return handleExport(req, res, wsId);
        if (rest === "import") return await handleImport(req, res, wsId);
        if (rest === "schemas") return handleSchemas(req, res, wsId);
        if (rest === "cards") return await handleCardsRoot(req, res, wsId);
        if (rest === "sync/pull") return handleSyncPull(req, res, wsId, url);
        if (rest === "sync/push") return await handleSyncPush(req, res, wsId);
        if (rest === "sync/stream") return handleSyncStream(req, res, wsId, url);

        const moveMatch = /^cards\/([^/]+)\/move$/.exec(rest);
        if (moveMatch) return await handleCardMove(req, res, wsId, decodeURIComponent(moveMatch[1]));

        const cardMatch = /^cards\/([^/]+)$/.exec(rest);
        if (cardMatch) return await handleCardItem(req, res, wsId, decodeURIComponent(cardMatch[1]), url);
      }

      return sendProblem(res, 404, "urn:chlorofil:problem:not-found", "Not found");
    } catch (err) {
      if (err && typeof err.status === "number" && typeof err.type === "string") {
        return sendProblem(res, err.status, err.type, err.title ?? "Request failed");
      }
      console.error("lrc-backend error:", err);
      return sendProblem(res, 500, "urn:chlorofil:problem:server-error", "Internal server error");
    }
  }

  return {
    handleRequest,
    flushAllSaves,
    close() {
      flushAllSaves();
      for (const ws of workspaces.values()) {
        for (const sub of ws.subscribers) {
          try {
            sub.end();
          } catch {
            /* ignore */
          }
        }
        ws.subscribers.clear();
      }
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback;
  };

  const STORE = option("store");
  const HOST = option("host", "127.0.0.1");
  const PORT = Number(option("port", "4011"));
  const ADOPT = option("adopt", "");

  if (!STORE) {
    console.error(
      "usage: lrc-backend.mjs --store <dir> [--port 4011] [--host 127.0.0.1] [--adopt <file>=<uuid>]",
    );
    process.exit(2);
  }

  const backend = createLrcBackend({ store: STORE, adopt: ADOPT });
  const server = createServer((req, res) => backend.handleRequest(req, res));

  server.listen(PORT, HOST, () => {
    console.log(`listening http://${HOST}:${String(PORT)}`);
  });

  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      backend.close();
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 500).unref();
    });
  }
}
