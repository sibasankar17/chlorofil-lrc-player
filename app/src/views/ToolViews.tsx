/**
 * The views of the saved-view and tool cards: `review`, `sorter`, `sync-jobs`, `playlist`. Review
 * and the sorter are shell layouts over a query (a list of flagged lines, a board of songs whose
 * lanes are a fact); the playlist is the shell's list of its link children.
 */
import { useEffect, useMemo, useReducer, useState } from "react";
import type {
  CardQuery,
  CardQueryResult,
  CardRead,
  FullContext,
  LayoutSpec,
  ThumbnailContext,
} from "@chlorofil-os/core";
import { ChevronRight, ExternalLink, ListPlus, Play, Upload } from "lucide-react";
import { watchJobs } from "../lyrics/events";
import { slugOf } from "../lyrics/lrc";
import { fetchJobs } from "../lyrics/service";
import { playerCommands } from "../player/engine";
import { FLAGGED_LINES, GROUPINGS, SORTER_BY } from "../music/queries";
import { savePlaylist, search } from "../subsonic/api";
import type { PlaylistData, SorterData } from "../types/views";
import { createPlaylist, findAlbumInTree, findSongInTree, linkedSongIds } from "../workspace";
import { ALBUM, SONG } from "../types/names";
import { FACT, textFact, ZONES } from "../music/data";
import { Layout } from "./parts";
import { Badge, Button, rowsThatFit, TileRow } from "./ui";

const REVIEW_LIST: LayoutSpec = { source: FLAGGED_LINES, layout: "list" };

const PLAYLIST_LIST: LayoutSpec = { source: "children", layout: "list" };

/** Tile: the summary's line. */
export function TextThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  return <p className="text-sm text-muted-foreground">{ctx.summary.text}</p>;
}

/**
 * `query`'s result in a thumbnail, kept live: the read is the shell's (the same object while
 * nothing changed); the watch only re-renders when it changes.
 */
function useLiveQuery(ctx: ThumbnailContext, query: CardQuery): CardQueryResult | null {
  const [, bump] = useReducer((tick: number) => tick + 1, 0);
  useEffect(() => ctx.watch(query, bump), [ctx, query]);
  const result = ctx.query(query);
  return "items" in result ? result : null;
}

/** The song a lyric line sits under, from its location ("… › Album › Song › Lyrics"). */
function songOfLocation(location: string): string {
  const parts = location.split(" › ").filter((part) => part !== "Lyrics");
  return parts[parts.length - 1] ?? "";
}

/** Tile: how many lines are flagged, then the first of them with their songs, as many as fit. */
export function ReviewThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const result = useLiveQuery(ctx, FLAGGED_LINES);
  const shown = result?.items.slice(0, rowsThatFit(ctx.tile, 20)) ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-sm text-muted-foreground">{ctx.summary.text}</p>
      {shown.length > 0 && (
        <ul className="flex flex-col gap-0.5" aria-label="Flagged lines">
          {shown.map((line) => (
            <TileRow
              key={line.meta.id}
              label={line.meta.title}
              end={<span className="max-w-[8rem] truncate">{songOfLocation(line.location)}</span>}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** A lane's name: the fact's value, "None" for songs without it. */
const laneName = (value: unknown): string =>
  typeof value === "number"
    ? String(value)
    : typeof value === "string" && value !== ""
      ? value
      : "None";

/** Tile: the board in miniature — the biggest lanes of the current grouping, as bars. */
export function SorterThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const by = textFact(ctx.summary.facts, SORTER_BY);
  const grouping = GROUPINGS.find((item) => item.id === by) ?? GROUPINGS[0];
  const query = useMemo<CardQuery>(
    () => ({
      types: [SONG],
      where: [{ fact: grouping.id === "raag" ? FACT.raag : FACT.zone, op: "exists" }],
      group: { fact: grouping.fact },
      limit: 500,
    }),
    [grouping],
  );
  const result = useLiveQuery(ctx, query);
  const lanes = [...(result?.groups ?? [])]
    .map((group) => ({ name: laneName(group.value), count: group.items.length }))
    .sort((a, b) => b.count - a.count);
  const most = lanes[0]?.count ?? 1;
  const shown = lanes.slice(0, rowsThatFit(ctx.tile, 20));
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-sm text-muted-foreground">{ctx.summary.text}</p>
      {shown.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label={`Lanes by ${grouping.label}`}>
          {shown.map((lane) => (
            <li key={lane.name} className="flex items-center gap-2 text-xs">
              <span className="w-28 shrink-0 truncate">{lane.name}</span>
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full rounded-full bg-primary/70"
                  style={{ width: `${String(Math.round((lane.count / most) * 100))}%` }}
                />
              </span>
              <span className="w-8 shrink-0 text-right tabular-nums text-muted-foreground">
                {lane.count}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Full view: every flagged line; opening one goes to its song, where the review tools are. */
export function ReviewFull({ ctx }: { ctx: FullContext }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Lines whose word timing the aligner was unsure about. Open one to go to its song, then use
        Review words there.
      </p>
      <Layout ctx={ctx} spec={REVIEW_LIST} />
    </div>
  );
}

/**
 * Full view: the grouping picker, then the board. By zone, dragging a song to another lane files
 * it there (`card.song.setZone`); the other groupings are read-only lanes.
 */
export function SorterFull({ ctx }: { ctx: FullContext<SorterData> }) {
  const grouping = GROUPINGS.find((item) => item.id === ctx.data.by) ?? GROUPINGS[0];
  // by raag: the songs whose melody was analysed; any other grouping: the songs whose sound was
  const held = grouping.id === "raag" ? FACT.raag : FACT.zone;
  const spec: LayoutSpec = {
    source: { types: [SONG], where: [{ fact: held, op: "exists" }], limit: 500 },
    layout: "board",
    options: {
      by: { fact: grouping.fact },
      ...(grouping.id === "zone" ? { dropAction: "setZone", lanes: [...ZONES] } : {}),
    },
  };
  return (
    <div className="flex flex-col gap-3">
      <div
        className="flex flex-wrap items-center gap-1.5"
        role="tablist"
        aria-label="Group songs by"
      >
        {GROUPINGS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={item.id === grouping.id}
            disabled={ctx.readOnly}
            onClick={() => ctx.callAction("setGroup", { by: item.id })}
            className={`rounded-full px-3 py-1 text-sm ${
              item.id === grouping.id
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {grouping.id === "raag"
          ? "A song's melody is analysed by Analyse raag on its card or on an album (minutes per song); a raag's own lane takes its phrases, not only its scale. Sa can be corrected in the song's settings."
          : "Songs are analysed the first time their card is opened, or by Analyse songs on an album; only analysed songs are on the board (up to 500)."}
      </p>
      <LanePlaylist ctx={ctx} fact={grouping.fact} held={held} label={grouping.label} />
      <Layout ctx={ctx} spec={spec} />
    </div>
  );
}

/**
 * Makes a playlist card from one lane of the board: the songs whose `fact` has the chosen value,
 * in the board's order.
 */
function LanePlaylist({
  ctx,
  fact,
  held,
  label,
}: {
  ctx: FullContext<SorterData>;
  fact: string;
  /** The fact a song must have to be on the board. */
  held: string;
  label: string;
}) {
  const [value, setValue] = useState("");
  const found = ctx.query({
    types: [SONG],
    where: [{ fact: held, op: "exists" }],
    limit: 500,
  });
  const songs = "items" in found ? found.items : [];
  const lane = (facts: Readonly<Record<string, unknown>> | undefined): string => {
    const held = facts?.[fact];
    return typeof held === "string" || typeof held === "number" ? String(held) : "";
  };
  const values = [...new Set(songs.map((song) => lane(song.summary.facts)))].filter(Boolean).sort();
  const chosen = values.includes(value) ? value : (values[0] ?? "");
  const make = () => {
    const ids = songs
      .filter((song) => lane(song.summary.facts) === chosen)
      .map((song) => song.meta.id);
    const made = createPlaylist(`${label}: ${chosen}`, ids);
    ctx.notify(
      made
        ? {
            level: "success",
            text: `Playlist "${label}: ${chosen}" made with ${String(ids.length)} songs`,
          }
        : { level: "warning", text: "The playlist could not be made" },
    );
  };
  if (values.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label className="flex items-center gap-2">
        <span className="text-muted-foreground">Playlist from</span>
        <select
          value={chosen}
          onChange={(event) => {
            setValue(event.target.value);
          }}
          className="rounded-md border border-input bg-background px-2 py-1 text-sm"
        >
          {values.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </label>
      <Button disabled={ctx.readOnly} onClick={make}>
        <ListPlus className="h-4 w-4" /> Make playlist
      </Button>
    </div>
  );
}

type JobRow = Awaited<ReturnType<typeof fetchJobs>>[number];

const isActive = (job: JobRow): boolean => job.state === "running" || job.state === "queued";

/**
 * The service's jobs: read once, then again whenever its event stream reports a job changing
 * state; while one is queued or running, also every 2 s, so its output (log) shows as it comes.
 */
function useJobs(): JobRow[] | null {
  const [jobs, setJobs] = useState<JobRow[] | null>(null);
  const active = jobs?.some(isActive) ?? false;
  useEffect(() => {
    let live = true;
    let state = "";
    const read = () => {
      fetchJobs()
        .then((found) => {
          if (live) setJobs(found);
        })
        .catch(() => undefined);
    };
    read();
    const off = watchJobs((event) => {
      const next = `${event.kind}\n${event.id}\n${event.state}`;
      if (next === state) return;
      state = next;
      read();
    });
    const timer = active ? setInterval(read, 2000) : undefined;
    return () => {
      live = false;
      off();
      if (timer !== undefined) clearInterval(timer);
    };
  }, [active]);
  return jobs;
}

/** How long a job ran (or runs so far): "1 m 05 s", "42 s". */
function jobTime(job: JobRow, now: number): string | null {
  if (job.started === undefined) return null;
  const seconds = Math.max(0, Math.round((job.ended ?? now / 1000) - job.started));
  const m = Math.floor(seconds / 60);
  return m > 0
    ? `${String(m)} m ${String(seconds % 60).padStart(2, "0")} s`
    : `${String(seconds)} s`;
}

/** A job's output: the service's last lines of it, newest at the bottom. */
function JobLog({ job }: { job: JobRow }) {
  const log = job.log ?? [];
  if (log.length === 0) {
    return (
      <p className="text-xs italic text-muted-foreground">
        {isActive(job) ? "No output yet…" : "No output kept for this job."}
      </p>
    );
  }
  return (
    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
      {log.join("\n")}
    </pre>
  );
}

const JOB_TONE = {
  none: "neutral",
  queued: "info",
  running: "info",
  done: "success",
  failed: "danger",
} as const;

/** Tile: how many jobs run, then the latest jobs with their state, as many as fit. */
export function JobsThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const jobs = useJobs();
  const running =
    jobs?.filter((job) => job.state === "running" || job.state === "queued").length ?? 0;
  const latest = [...(jobs ?? [])]
    .sort((a, b) => (b.started ?? 0) - (a.started ?? 0))
    .slice(0, rowsThatFit(ctx.tile, 22));
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-sm text-muted-foreground">
        {jobs === null
          ? "Asking the service…"
          : running > 0
            ? `${String(running)} running`
            : "Idle"}
      </p>
      {latest.length > 0 && (
        <ul className="flex flex-col gap-0.5" aria-label="Latest jobs">
          {latest.map((job) => (
            <TileRow
              key={`${job.kind ?? "align"}\n${job.slug}\n${String(job.started ?? 0)}`}
              label={
                <>
                  {job.slug}
                  {job.kind && <span className="text-muted-foreground"> · {job.kind}</span>}
                </>
              }
              end={<Badge tone={JOB_TONE[job.state]}>{job.state}</Badge>}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function findSongForJob(slug: string, songs: readonly CardRead[]): CardRead | undefined {
  const normSlug = slug.trim().toLowerCase();
  const slugified = slugOf(slug);

  // 1. Direct title match (case-insensitive)
  let match = songs.find((s) => s.meta.title.trim().toLowerCase() === normSlug);
  if (match) return match;

  // 2. Slugified title match
  match = songs.find((s) => slugOf(s.meta.title) === slugified);
  if (match) return match;

  // 3. Path-based match if available in facts
  match = songs.find((s) => {
    const path = textFact(s.summary.facts, FACT.path);
    if (!path) return false;
    const file = path
      .split("/")
      .pop()
      ?.replace(/\.[^.]+$/, "")
      .replace(/^(\d+\s*[-.]\s*)+/, "");
    return file ? slugOf(file) === slugified || file.toLowerCase() === normSlug : false;
  });
  return match;
}

function useWorkspaceSongs(ctx: FullContext): {
  songs: readonly CardRead[];
  albums: readonly CardRead[];
} {
  const [data, setData] = useState(() => {
    const s = ctx.query({ types: [SONG], limit: 1000 });
    const a = ctx.query({ types: [ALBUM], limit: 500 });
    return {
      songs: "items" in s ? s.items : [],
      albums: "items" in a ? a.items : [],
    };
  });

  useEffect(() => {
    const songQuery: CardQuery = { types: [SONG], limit: 1000 };
    const albumQuery: CardQuery = { types: [ALBUM], limit: 500 };
    const refresh = () => {
      const s = ctx.query(songQuery);
      const a = ctx.query(albumQuery);
      setData({
        songs: "items" in s ? s.items : [],
        albums: "items" in a ? a.items : [],
      });
    };
    const off1 = ctx.watch(songQuery, refresh);
    const off2 = ctx.watch(albumQuery, refresh);
    return () => {
      off1();
      off2();
    };
  }, [ctx]);

  return data;
}

/** Full view: the jobs of the service's current run, newest first. */
export function JobsFull({ ctx }: { ctx: FullContext }) {
  const jobs = useJobs();
  const { songs, albums } = useWorkspaceSongs(ctx);

  if (jobs === null) return <p className="text-sm text-muted-foreground">Asking the service…</p>;
  if (jobs.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No job has run since the service started. Word sync starts on a song's lyrics card; Separate
        vocals and Analyse raag on the song's card.
      </p>
    );
  }

  const activeJob =
    jobs.find((job) => job.state === "running" || job.state === "queued") ?? jobs[0];
  const treeSong = activeJob ? findSongInTree(activeJob.slug) : null;
  const activeSong = treeSong
    ? {
        title: treeSong.title,
        artist: treeSong.data.artist,
        album: treeSong.data.album,
      }
    : activeJob
      ? (() => {
          const m = findSongForJob(activeJob.slug, songs);
          return m
            ? {
                title: m.meta.title,
                artist: textFact(m.summary.facts, FACT.artist),
                album: textFact(m.summary.facts, FACT.album),
              }
            : undefined;
        })()
      : undefined;

  const handleOpen = async (slug: string) => {
    const treeMatch = findSongInTree(slug);
    if (treeMatch) {
      ctx.navigate(treeMatch.id);
      return;
    }
    const match = findSongForJob(slug, songs);
    if (match) {
      ctx.navigate(match.meta.id);
      return;
    }
    try {
      const res = await search(slug);
      const firstSong = res.songs[0];
      if (firstSong) {
        const treeAlbum = findAlbumInTree(firstSong.album ?? "", firstSong.albumId);
        if (treeAlbum) {
          ctx.navigate(treeAlbum.id);
          ctx.notify({
            level: "info",
            text: `Opened album "${treeAlbum.title}" for song "${slug}"`,
          });
          return;
        }
        const albumCard = albums.find(
          (a) =>
            textFact(a.summary.facts, FACT.albumId) === firstSong.albumId ||
            a.meta.title.trim().toLowerCase() === (firstSong.album ?? "").trim().toLowerCase(),
        );
        if (albumCard) {
          ctx.navigate(albumCard.meta.id);
          ctx.notify({
            level: "info",
            text: `Opened album "${albumCard.meta.title}" for song "${slug}"`,
          });
          return;
        }
      }
    } catch {
      // ignore
    }
    ctx.notify({
      level: "warning",
      text: `Song card for "${slug}" was not found. Open its album in the Library to load it.`,
    });
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Current / Active Sync Job Card */}
      {activeJob && (
        <div className="rounded-lg border border-border bg-card p-4 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Current job
              </span>
              <Badge tone={JOB_TONE[activeJob.state]}>
                {activeJob.state === "running" ? (
                  <span className="flex items-center gap-1.5">
                    <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-current" />
                    running
                  </span>
                ) : (
                  activeJob.state
                )}
              </Badge>
              {activeJob.kind && (
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  {activeJob.kind}
                </span>
              )}
            </div>
            {activeJob.started !== undefined && (
              <span className="text-xs text-muted-foreground">
                Started {new Date(activeJob.started * 1000).toLocaleTimeString()}
                {" · "}
                {isActive(activeJob) ? "running for " : "took "}
                {jobTime(activeJob, Date.now())}
              </span>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-3">
            <div className="min-w-0 flex-1">
              <h4 className="truncate text-base font-semibold">{activeJob.slug}</h4>
              {activeSong && (
                <p className="truncate text-xs text-muted-foreground">
                  {[activeSong.artist, activeSong.album].filter(Boolean).join(" · ")}
                </p>
              )}
            </div>

            <Button
              variant="primary"
              onClick={() => {
                void handleOpen(activeJob.slug);
              }}
            >
              <ExternalLink className="h-4 w-4" /> Open song card
            </Button>
          </div>
          <div className="mt-3 border-t border-border/50 pt-3">
            <h5 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Output
            </h5>
            <JobLog job={activeJob} />
          </div>
        </div>
      )}

      {/* Sync Jobs History List */}
      <div>
        <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          All jobs ({jobs.length})
        </h4>
        <ul className="flex flex-col divide-y divide-border/40 rounded-md border border-border bg-card text-sm">
          {jobs.map((job, idx) => {
            const treeMatch = findSongInTree(job.slug);
            const readMatch = treeMatch ? undefined : findSongForJob(job.slug, songs);
            const artist = treeMatch
              ? treeMatch.data.artist
              : readMatch
                ? textFact(readMatch.summary.facts, FACT.artist)
                : undefined;
            return (
              <li key={`${job.kind ?? ""}:${job.id ?? job.slug}:${String(idx)}`}>
                <details open={job.state === "failed"} className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2.5 transition-colors hover:bg-muted/50">
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                    <Badge tone={JOB_TONE[job.state]}>{job.state}</Badge>
                    {job.kind && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                        {job.kind}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{job.slug}</span>
                      {artist && (
                        <span className="block truncate text-xs text-muted-foreground">
                          {artist}
                        </span>
                      )}
                    </div>
                    {job.started !== undefined && (
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {new Date(job.started * 1000).toLocaleTimeString()} ·{" "}
                        {jobTime(job, Date.now())}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        // a button in the summary: open the song, do not fold the row
                        e.preventDefault();
                        void handleOpen(job.slug);
                      }}
                      className="flex items-center gap-1 rounded px-2 py-1 text-xs text-primary hover:bg-primary/10"
                      title={`Open song card for ${job.slug}`}
                    >
                      <span>Song</span>
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  </summary>
                  <div className="flex flex-col gap-2 px-3 pb-3 pl-9 text-xs text-muted-foreground">
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      {job.started !== undefined && (
                        <span>Started {new Date(job.started * 1000).toLocaleString()}</span>
                      )}
                      {job.ended !== undefined && (
                        <span>Ended {new Date(job.ended * 1000).toLocaleTimeString()}</span>
                      )}
                      {job.id && <span className="font-mono">id {job.id}</span>}
                    </div>
                    <JobLog job={job} />
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

/**
 * Full view: play the playlist, save it to Navidrome (create it there, or replace the songs of the
 * one it mirrors), then its songs (link cards) as the shell's list.
 */
export function PlaylistFull({ ctx }: { ctx: FullContext<PlaylistData> }) {
  const [busy, setBusy] = useState(false);
  const save = () => {
    setBusy(true);
    const songs = linkedSongIds(ctx.id);
    savePlaylist(ctx.meta.title, songs, ctx.data.navidromeId ?? undefined)
      .then((id) => {
        if (id && id !== ctx.data.navidromeId) ctx.callAction("setNavidromeId", { id });
        ctx.notify({ level: "success", text: `${String(songs.length)} songs saved to Navidrome` });
      })
      .catch((cause: unknown) => {
        ctx.notify({
          level: "warning",
          text: cause instanceof Error ? cause.message : "The playlist could not be saved",
        });
      })
      .finally(() => {
        setBusy(false);
      });
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          disabled={ctx.children.length === 0}
          onClick={() => {
            playerCommands.playLinks(ctx.id);
          }}
        >
          <Play className="h-4 w-4" /> Play
        </Button>
        <Button disabled={busy || ctx.children.length === 0 || ctx.readOnly} onClick={save}>
          <Upload className="h-4 w-4" />{" "}
          {busy ? "Saving…" : ctx.data.navidromeId ? "Update in Navidrome" : "Save to Navidrome"}
        </Button>
        <span className="text-sm text-muted-foreground">
          Add songs with the card's Add button → Link to existing card.
        </span>
      </div>
      <Layout ctx={ctx} spec={PLAYLIST_LIST} />
    </div>
  );
}
