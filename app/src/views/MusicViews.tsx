/**
 * The views of `library` and `album`, and the `song` tile. Tiles show only the card's summary (cover from its
 * facts, status, metrics, progress). The library is a short header over the shell's grid of album
 * cards; the album lists its songs itself, from their summaries, so each row can carry its own
 * Play button (a song's card menu is on its own card and its tile). Navidrome is read here, in view code, and becomes cards through
 * `ctx.addChild` and the types' actions.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type ChildSummary,
  type FullContext,
  isRefusal,
  type LayoutSpec,
  type SortKey,
  type ThumbnailContext,
} from "@chlorofil-os/core";
import {
  AudioWaveform,
  FolderOpen,
  ListPlus,
  Music2,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { watchJobs } from "../lyrics/events";
import { fetchAnalysis, fetchRaag, raagResult, startRaag } from "../lyrics/service";
import {
  type AlbumData,
  type AlbumGroupData,
  asJson,
  isAlbumData,
  isAnalysis,
  isRaag,
  FACT,
  type LibraryData,
  type LibraryGroup,
  type LibrarySort,
  numberFact,
  type SongData,
  textFact,
} from "../music/data";
import { playerCommands, songCommands } from "../player/engine";
import {
  clearLocalAudio,
  formatBytes,
  getLocalStorageStats,
  isLocalSongId,
  LOCAL_ALBUM_ID,
  type LocalStorageStats,
  subscribeLocalAudio,
} from "../player/localAudio";
import { clearLocalStems } from "../player/localDsp";
import { addLocalFilesToWorkspace, removeLocalSongFromWorkspace } from "../player/localImport";
import { album as fetchAlbum, albumList, coverUrl } from "../subsonic/api";
import { ALBUM, ALBUM_GROUP, REGROUP_TOOL, SONG } from "../types/names";
import { userCall } from "../workspace";
import { useAudio, useSession } from "./hooks";
import { Row, Section, Select, Toggle } from "./controls";
import { Layout } from "./parts";
import { Badge, Button, Cover, IconButton, Notice, ProgressBar } from "./ui";

const ALBUMS_PAGE = 500;

/** What a tile shows of a card with lyric coverage: the line, the progress bar and its numbers. */
function Coverage({ ctx }: { ctx: ThumbnailContext }) {
  const { summary } = ctx;
  const synced = numberFact(summary.facts, FACT.synced);
  const total = numberFact(summary.facts, FACT.total);
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      {summary.text && <span className="truncate text-muted-foreground">{summary.text}</span>}
      {summary.progress !== undefined && (
        <>
          <ProgressBar value={summary.progress} label="Songs with lyrics" />
          <span className="text-xs text-muted-foreground">
            {synced} of {total} songs with lyrics
          </span>
        </>
      )}
    </div>
  );
}

/** The library's albums: its own children, and those of each of its group cards. */
function libraryAlbums(
  ctx: FullContext<LibraryData>,
): readonly Pick<ChildSummary, "meta" | "summary">[] {
  return ctx.children.flatMap((child): readonly Pick<ChildSummary, "meta" | "summary">[] => {
    if (child.meta.type === ALBUM) return [child];
    if (child.meta.type !== ALBUM_GROUP) return [];
    const found = ctx.query({ under: child.meta.id, types: [ALBUM], limit: 500 });
    return isRefusal(found) ? [] : found.items;
  });
}

/**
 * Reads the album list from Navidrome and adds a card for each album the library does not hold
 * yet (`ctx.addChild`, a parent's own right; the library view then moves it into its group), then
 * stamps the sync time. Returns what to tell the
 * user.
 */
async function syncLibrary(ctx: FullContext<LibraryData>): Promise<string> {
  const albums = libraryAlbums(ctx);
  const held = new Set(albums.map((album) => textFact(album.summary.facts, FACT.albumId)));
  let added = 0;
  for (let offset = 0; ; offset += ALBUMS_PAGE) {
    const page = await albumList("alphabeticalByName", ALBUMS_PAGE, offset);
    for (const item of page) {
      if (held.has(item.id)) {
        const existing = albums.find((c) => textFact(c.summary.facts, FACT.albumId) === item.id);
        if (existing) {
          const cardRead = ctx.read(existing.meta.id);
          if ("data" in cardRead && isAlbumData(cardRead.data) && !cardRead.data.title) {
            void ctx.call("workspace.card.update", {
              id: existing.meta.id,
              data: { ...cardRead.data, title: item.name },
            });
          }
        }
        continue;
      }
      held.add(item.id);
      const data: AlbumData = {
        albumId: item.id,
        artist: item.artist ?? "",
        title: item.name,
        year: item.year ?? null,
        cover: item.coverArt ?? null,
        songCount: item.songCount ?? 0,
      };
      const made = ctx.addChild(ALBUM, data, { title: item.name, rename: false });
      if (isRefusal(made)) throw new Error(made.reason);
      added += 1;
    }
    if (page.length < ALBUMS_PAGE) break;
  }
  ctx.callAction("markSynced", { at: new Date().toISOString() });
  return added > 0 ? `${String(added)} albums added` : "The library is up to date";
}

/** Settings (the shell's Settings dialog): how the library's albums are sorted and grouped. */
export function LibrarySettings({ ctx }: { ctx: FullContext<LibraryData> }) {
  return (
    <Section title="Albums view">
      <Row label="Sort albums by" hint="Order of albums in the library grid">
        <Select
          value={ctx.data.sort ?? "title-asc"}
          options={["title-asc", "title-desc", "year-desc", "year-asc", "artist-asc"] as const}
          names={{
            "title-asc": "Alphabetical (A → Z)",
            "title-desc": "Alphabetical (Z → A)",
            "year-desc": "Year (newest first)",
            "year-asc": "Year (oldest first)",
            "artist-asc": "Artist (A → Z)",
          }}
          disabled={ctx.readOnly}
          onPick={(value) => ctx.callAction("setSort", { value })}
        />
      </Row>
      <Row label="Group albums by" hint="Group albums by year, alphabetically, or by artist">
        <Select
          value={ctx.data.group ?? "none"}
          options={["none", "year", "alpha", "artist"] as const}
          names={{
            none: "No grouping",
            year: "Year",
            alpha: "Alphabetical (A–Z)",
            artist: "Artist",
          }}
          disabled={ctx.readOnly}
          onPick={(value) => ctx.callAction("setGroup", { value })}
        />
      </Row>
    </Section>
  );
}

/** Tile: album and song counts with the lyric coverage; the summary's figures when there is room. */
export function LibraryThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const metrics = ctx.summary.metrics ?? [];
  const roomy = (ctx.tile?.height ?? 0) >= 150;
  return (
    <div className="flex flex-col gap-3">
      <Coverage ctx={ctx} />
      {roomy && metrics.length > 0 && (
        <dl className="grid grid-cols-3 gap-2">
          {metrics.map((metric) => (
            <div key={metric.label} className="rounded-md border border-border px-2.5 py-1.5">
              <dt className="truncate text-[11px] text-muted-foreground">{metric.label}</dt>
              <dd className="text-base font-semibold tabular-nums">
                {typeof metric.value === "number" ? metric.value.toLocaleString() : metric.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

const LOCAL_AUDIO_ACCEPT =
  "audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.webm,.mp4,.lrc,.txt";

type LibraryFilter = "all" | "local" | "with-lyrics" | "needs-lyrics";

/** Full view: local audio import, search/filters, sync from Navidrome, and the albums grid. */
export function LibraryFull({ ctx }: { ctx: FullContext<LibraryData> }) {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [storageStats, setStorageStats] = useState<LocalStorageStats>({ count: 0, bytes: 0 });
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      void getLocalStorageStats().then((stats) => {
        if (active) setStorageStats(stats);
      });
    };
    refresh();
    const unsub = subscribeLocalAudio(() => refresh());
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const sync = () => {
    setBusy(true);
    syncLibrary(ctx)
      .then((text) => ctx.notify({ level: "success", text }))
      .catch((cause: unknown) => {
        ctx.reportError(cause);
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const importLocal = (files: FileList | readonly File[]) => {
    if (files.length === 0 || ctx.readOnly) return;
    setImporting(true);
    void addLocalFilesToWorkspace(files, { play: true })
      .then((result) => {
        if (result.queued === 0) {
          ctx.notify({ level: "warning", text: "No supported audio files found" });
          return;
        }
        const lyricsNote =
          result.lyricsLoaded > 0
            ? ` (${String(result.lyricsLoaded)} lyric file${result.lyricsLoaded === 1 ? "" : "s"} attached)`
            : "";
        ctx.notify({
          level: "success",
          text: `Playing ${String(result.queued)} local file${result.queued === 1 ? "" : "s"}${lyricsNote}`,
        });
      })
      .catch((cause: unknown) => {
        ctx.reportError(cause);
      })
      .finally(() => {
        setImporting(false);
      });
  };

  const sort = ctx.data.sort ?? "title-asc";
  const group = ctx.data.group ?? "none";
  const allAlbums = useMemo(() => libraryAlbums(ctx), [ctx]);
  const albumCount = ctx.children.length;

  // the albums follow the grouping into their group cards, here and after a sync adds some
  const readOnly = ctx.readOnly;
  useEffect(() => {
    if (!readOnly) userCall(REGROUP_TOOL, {});
  }, [readOnly, group, albumCount]);

  const filtering = search.trim() !== "" || filter !== "all";
  const filteredAlbums = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allAlbums
      .filter((item) => {
        const facts = item.summary.facts;
        const albumId = textFact(facts, FACT.albumId);
        const synced = numberFact(facts, FACT.synced);
        const total = numberFact(facts, FACT.total);
        if (filter === "local" && albumId !== LOCAL_ALBUM_ID) return false;
        if (filter === "with-lyrics" && synced <= 0) return false;
        if (filter === "needs-lyrics" && (total === 0 || synced >= total)) return false;
        if (!q) return true;
        const artist = textFact(facts, FACT.artist).toLowerCase();
        const year = textFact(facts, FACT.year).toLowerCase();
        return (
          item.meta.title.toLowerCase().includes(q) || artist.includes(q) || year.includes(q)
        );
      })
      .sort((a, b) => {
        const yearA = numberFact(a.summary.facts, FACT.year) || 0;
        const yearB = numberFact(b.summary.facts, FACT.year) || 0;
        const artistA = textFact(a.summary.facts, FACT.artist);
        const artistB = textFact(b.summary.facts, FACT.artist);
        switch (sort) {
          case "title-desc":
            return b.meta.title.localeCompare(a.meta.title);
          case "year-desc":
            return yearB - yearA || a.meta.title.localeCompare(b.meta.title);
          case "year-asc":
            return yearA - yearB || a.meta.title.localeCompare(b.meta.title);
          case "artist-asc":
            return artistA.localeCompare(artistB) || a.meta.title.localeCompare(b.meta.title);
          case "title-asc":
          default:
            return a.meta.title.localeCompare(b.meta.title);
        }
      });
  }, [allAlbums, filter, search, sort]);

  const spec = useMemo<LayoutSpec>(() => {
    const groupSort: SortKey[] =
      group === "year"
        ? [{ fact: FACT.year, dir: sort === "year-asc" ? "asc" : "desc" }]
        : [{ meta: "title", dir: "asc" }];
    return {
      source: "children",
      layout: "grid",
      options: { sort: group === "none" ? albumSort(sort) : groupSort },
    };
  }, [sort, group]);

  const filterOptions: readonly { id: LibraryFilter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "local", label: "Local" },
    { id: "with-lyrics", label: "With lyrics" },
    { id: "needs-lyrics", label: "Needs lyrics" },
  ];

  return (
    <div
      className={`flex flex-col gap-4 rounded-lg transition-colors ${
        dragging ? "bg-primary/5 ring-2 ring-primary/60" : ""
      }`}
      onDragOver={(e) => {
        if (ctx.readOnly) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        setDragging(false);
        if (ctx.readOnly) return;
        if (e.dataTransfer.files.length > 0) {
          e.preventDefault();
          importLocal(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={LOCAL_AUDIO_ACCEPT}
        aria-label="Add local audio files"
        className="hidden"
        onChange={(e) => {
          const input = e.currentTarget;
          if (input.files && input.files.length > 0) importLocal(input.files);
          input.value = "";
        }}
      />

      {/* Primary actions + status summary (progressive reveal on mobile) */}
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <Button
          variant={!session ? "primary" : "secondary"}
          disabled={importing || ctx.readOnly}
          title="Pick or drop local audio files (and optional matching .lrc files) to play without Navidrome"
          onClick={() => {
            fileInputRef.current?.click();
          }}
        >
          <FolderOpen className="h-4 w-4" />
          {importing ? "Adding files…" : "Play local files"}
        </Button>
        <div className="hidden sm:inline-flex">
          <Button
            variant={session ? "primary" : "secondary"}
            disabled={!session || busy || ctx.readOnly}
            onClick={sync}
          >
            <RefreshCw className="h-4 w-4" /> {busy ? "Syncing…" : "Sync from Navidrome"}
          </Button>
        </div>
        {allAlbums.length > 0 && (
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-label={filtersOpen ? "Hide search and filters" : "Show search and filters"}
            onClick={() => setFiltersOpen((open) => !open)}
            className={`ml-auto inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors sm:hidden ${
              filtersOpen || filtering || sort !== "title-asc" || group !== "none"
                ? "border-primary/60 bg-primary/10 text-primary"
                : "border-border bg-secondary text-secondary-foreground hover:bg-secondary/80"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
            <span>Filter</span>
          </button>
        )}
        <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">
          {[
            allAlbums.length > 0 ? `${String(allAlbums.length)} album${allAlbums.length === 1 ? "" : "s"}` : null,
            storageStats.count > 0
              ? `Browser cache: ${String(storageStats.count)} file${storageStats.count === 1 ? "" : "s"} (${formatBytes(storageStats.bytes)})`
              : null,
            session && ctx.data.syncedAt
              ? `Synced ${new Date(ctx.data.syncedAt).toLocaleDateString()}`
              : null,
          ]
            .filter(Boolean)
            .join(" · ") || "Drop audio & .lrc files here, or sign in to Navidrome"}
        </span>
      </div>

      {/* Search, filter tabs, sort and group bar (collapsible on mobile) */}
      {allAlbums.length > 0 && (
        <div
          className={`${
            filtersOpen ? "flex" : "hidden sm:flex"
          } flex-wrap items-center gap-2.5 border-b border-border pb-3 sm:gap-3`}
        >
          <div className="relative flex w-full min-w-0 items-center sm:w-auto sm:min-w-[190px] sm:max-w-xs sm:flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground"
              aria-hidden
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter albums, artists, year…"
              aria-label="Search library"
              className="w-full rounded-md border border-input bg-background py-1.5 pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch("")}
                className="absolute right-2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div
            className="inline-flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto"
            role="tablist"
            aria-label="Filter albums"
          >
            {filterOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={filter === opt.id}
                onClick={() => setFilter(opt.id)}
                className={`shrink-0 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs transition-colors ${
                  filter === opt.id
                    ? "border-primary/60 bg-primary/15 font-medium text-primary"
                    : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto sm:gap-2.5">
            <label className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground sm:flex-none">
              <span className="shrink-0">Sort</span>
              <select
                value={sort}
                disabled={ctx.readOnly}
                aria-label="Sort albums"
                onChange={(e) => ctx.callAction("setSort", { value: e.target.value as LibrarySort })}
                className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground sm:flex-none"
              >
                <option value="title-asc">Title (A → Z)</option>
                <option value="title-desc">Title (Z → A)</option>
                <option value="year-desc">Year (newest)</option>
                <option value="year-asc">Year (oldest)</option>
                <option value="artist-asc">Artist (A → Z)</option>
              </select>
            </label>
            <label className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground sm:flex-none">
              <span className="shrink-0">Group</span>
              <select
                value={group}
                disabled={ctx.readOnly}
                aria-label="Group albums"
                onChange={(e) =>
                  ctx.callAction("setGroup", { value: e.target.value as LibraryGroup })
                }
                className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground sm:flex-none"
              >
                <option value="none">None</option>
                <option value="year">By Year</option>
                <option value="alpha">A–Z</option>
                <option value="artist">Artist</option>
              </select>
            </label>
          </div>
          <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2 sm:hidden">
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {[
                `${String(allAlbums.length)} album${allAlbums.length === 1 ? "" : "s"}`,
                storageStats.count > 0
                  ? `${String(storageStats.count)} cached (${formatBytes(storageStats.bytes)})`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <Button
              size="sm"
              variant={session ? "primary" : "secondary"}
              disabled={!session || busy || ctx.readOnly}
              onClick={sync}
            >
              <RefreshCw className="h-3.5 w-3.5" /> {busy ? "Syncing…" : "Sync"}
            </Button>
          </div>
        </div>
      )}

      {/* Empty state with clear drag-and-drop CTA */}
      {allAlbums.length === 0 ? (
        <div
          className="flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-card/40 p-8 text-center"
        >
          <Music2 className="h-9 w-9 text-muted-foreground/40" aria-hidden />
          <div className="flex flex-col gap-1">
            <p className="text-sm font-semibold text-foreground">Your library is empty</p>
            <p className="max-w-sm text-xs text-muted-foreground">
              Drag and drop audio files (MP3, WAV, FLAC, M4A, OGG) and optional matching .lrc lyric files here to store and play them offline in your browser.
            </p>
          </div>
          <Button
            variant="primary"
            disabled={importing || ctx.readOnly}
            onClick={() => fileInputRef.current?.click()}
          >
            <FolderOpen className="h-4 w-4" />
            Choose audio files
          </Button>
        </div>
      ) : filtering ? (
        filteredAlbums.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
            <p>No albums match your current filter.</p>
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setFilter("all");
              }}
              className="text-xs font-medium text-primary hover:underline"
            >
              Reset filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filteredAlbums.map((item) => {
              const facts = item.summary.facts;
              const cover = coverUrl(textFact(facts, FACT.cover) || undefined, 256);
              const synced = numberFact(facts, FACT.synced);
              const total = numberFact(facts, FACT.total);
              const artist = textFact(facts, FACT.artist);
              const year = textFact(facts, FACT.year);
              return (
                <button
                  key={item.meta.id}
                  type="button"
                  onClick={() => ctx.navigate(item.meta.id)}
                  className="flex items-center gap-3 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:bg-muted/50"
                >
                  <Cover src={cover} size="h-14 w-14 shrink-0" alt="" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-foreground">{item.meta.title}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[artist, year].filter(Boolean).join(" · ")}
                    </p>
                    {total > 0 && (
                      <p className="mt-1 text-[11px] tabular-nums text-muted-foreground">
                        {synced} of {total} songs with lyrics
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )
      ) : (
        <Layout ctx={ctx} spec={spec} />
      )}
    </div>
  );
}

/** The album grid's order for the library's sort setting. */
function albumSort(sort: LibrarySort): SortKey[] {
  switch (sort) {
    case "title-desc":
      return [{ meta: "title", dir: "desc" }];
    case "year-desc":
    case "year-asc":
      return [
        { fact: FACT.year, dir: sort === "year-asc" ? "asc" : "desc" },
        { meta: "title", dir: "asc" },
      ];
    case "artist-asc":
      return [
        { fact: FACT.artist, dir: "asc" },
        { meta: "title", dir: "asc" },
      ];
    case "title-asc":
    default:
      return [{ meta: "title", dir: "asc" }];
  }
}

/** Tile of a year, initial or artist: its album count and the lyric coverage of their songs. */
export function AlbumGroupThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  return <Coverage ctx={ctx} />;
}

/** Full view of a group: its albums as the shell's grid, newest first for an artist. */
export function AlbumGroupFull({ ctx }: { ctx: FullContext<AlbumGroupData> }) {
  const byArtist = ctx.data.key === "artist";
  const spec = useMemo<LayoutSpec>(
    () => ({
      source: "children",
      layout: "grid",
      options: { sort: albumSort(byArtist ? "year-desc" : "title-asc") },
    }),
    [byArtist],
  );
  return <Layout ctx={ctx} spec={spec} />;
}

/** Tile: cover, artist and year, lyric coverage, and track list ordered by the album's card view settings. */
export function AlbumThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const cover = coverUrl(textFact(ctx.summary.facts, FACT.cover) || undefined, 300);
  const cardRead = ctx.read(ctx.id);
  const order =
    ("data" in cardRead && isAlbumData(cardRead.data) ? cardRead.data.order : null) ?? "track";
  const songs = useMemo(() => {
    if (order === "title") {
      return [...ctx.children].sort((a, b) => a.meta.title.localeCompare(b.meta.title));
    }
    return [...ctx.children].sort((a, b) => {
      const trackA = numberFact(a.summary.facts, FACT.track) || 0;
      const trackB = numberFact(b.summary.facts, FACT.track) || 0;
      return trackA - trackB;
    });
  }, [ctx.children, order]);

  const audioState = useAudio();
  const loadedSongId = audioState.songId;

  return (
    <div className="flex h-full flex-col gap-2 p-1">
      <div className="flex items-center gap-3">
        <Cover src={cover} size="h-16 w-16 shrink-0" alt="" />
        <div className="min-w-0 flex-1">
          <Coverage ctx={ctx} />
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {textFact(ctx.summary.facts, FACT.artist)}
            {textFact(ctx.summary.facts, FACT.year)
              ? ` · ${textFact(ctx.summary.facts, FACT.year)}`
              : ""}
          </p>
        </div>
      </div>

      {songs.length > 0 && (
        <div className="min-h-0 max-h-full overflow-y-auto rounded-md border border-border/60 bg-muted/20">
          <ul className="divide-y divide-border/40 text-xs">
            {songs.map((song, index) => {
              const facts = song.summary.facts;
              const songId = textFact(facts, FACT.songId);
              const isCurrent = loadedSongId !== null && loadedSongId === songId;
              const trackNum = numberFact(facts, FACT.track);
              const durationText = textFact(facts, FACT.length);
              const lyricsLabel = textFact(facts, FACT.lyricsLabel);

              return (
                <li
                  key={song.meta.id}
                  className={`flex items-center gap-2 px-2 py-1 transition-colors hover:bg-muted/50 ${
                    isCurrent ? "bg-primary/10 font-medium text-primary" : ""
                  }`}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      playerCommands.enqueue(
                        songs.map((s) => s.meta.id),
                        true,
                        index,
                      );
                    }}
                    title={`Play ${song.meta.title}`}
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    <Play className="h-3 w-3" />
                  </button>
                  <span className="w-4 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
                    {order === "track" ? (trackNum ? String(trackNum) : "—") : String(index + 1)}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      ctx.navigate(song.meta.id);
                    }}
                    title="Open song"
                    className="min-w-0 flex-1 truncate text-left hover:underline"
                  >
                    {song.meta.title}
                  </button>
                  {lyricsLabel && (
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {lyricsLabel}
                    </span>
                  )}
                  {durationText && (
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                      {durationText}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Adds a card for each of the album's songs from Navidrome when the card holds none yet. */
function useAlbumSongs(ctx: FullContext<AlbumData>): string | null {
  const session = useSession();
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(false);
  const empty = ctx.children.length === 0;
  const { albumId } = ctx.data;
  const { addChild, readOnly } = ctx;
  useEffect(() => {
    if (!session || !empty || !albumId || albumId === LOCAL_ALBUM_ID || asked.current || readOnly) {
      return;
    }
    asked.current = true;
    fetchAlbum(albumId)
      .then((found) => {
        for (const song of found.song ?? []) {
          const data: SongData = {
            songId: song.id,
            albumId,
            album: found.name,
            artist: song.artist ?? "",
            path: song.path ?? "",
            track: song.track ?? null,
            year: song.year ?? null,
            duration: song.duration ?? 0,
            cover: song.coverArt ?? null,
            reviewed: false,
          };
          const made = addChild(SONG, data, { title: song.title, rename: false });
          if (isRefusal(made)) {
            setError(made.reason);
            return;
          }
        }
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "The songs could not be loaded");
      });
  }, [session, empty, albumId, addChild, readOnly]);
  return error;
}

/** Song cards with each song as the service takes it (its Navidrome id and what helps find its file). */
function serviceSongs(cards: readonly ChildSummary[], albumTitle: string) {
  return cards.map((child) => ({
    card: child.meta.id,
    song: {
      id: textFact(child.summary.facts, FACT.songId),
      title: child.meta.title,
      album: albumTitle,
      path: textFact(child.summary.facts, FACT.path),
      ...(numberFact(child.summary.facts, FACT.track)
        ? { track: numberFact(child.summary.facts, FACT.track) }
        : {}),
      ...(numberFact(child.summary.facts, FACT.year)
        ? { year: numberFact(child.summary.facts, FACT.year) }
        : {}),
    },
  }));
}

/**
 * Reads the melody (Sa, swaras, the closest raag) of the album's songs that have none yet, one
 * after another on the service (minutes each without a vocal stem), and records each result on
 * its song card; `left` counts down while it runs. Leaving the album stops the asking, not the
 * song the service is on: its result is taken when its card is next opened.
 */
function useAlbumRaag(ctx: FullContext<AlbumData>, albumTitle: string) {
  const [left, setLeft] = useState(0);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const pending = ctx.children.filter(
    (child) =>
      !textFact(child.summary.facts, FACT.raag) &&
      !isLocalSongId(textFact(child.summary.facts, FACT.songId)),
  );
  // A raag job that ends while the album is open (started here earlier, or from a song's card) is recorded too.
  const waiting = useRef<readonly ChildSummary[]>(pending);
  waiting.current = pending;
  useEffect(
    () =>
      watchJobs((event) => {
        if (event.kind !== "raag" || event.state !== "done") return;
        const [item] = serviceSongs(
          waiting.current.filter(
            (child) => textFact(child.summary.facts, FACT.songId) === event.id,
          ),
          albumTitle,
        );
        if (!item) return;
        fetchRaag(item.song)
          .then((found) => {
            if (isRaag(found.raag)) songCommands.setRaag(item.card, asJson(found.raag));
          })
          .catch(() => undefined);
      }),
    [albumTitle],
  );
  const run = () => {
    const todo = serviceSongs(pending, albumTitle);
    setLeft(todo.length);
    void (async () => {
      for (const item of todo) {
        if (!mounted.current) return;
        try {
          const raag = await raagResult(item.song, await startRaag(item.song));
          if (isRaag(raag)) songCommands.setRaag(item.card, asJson(raag));
          else
            ctx.notify({
              level: "warning",
              text: `The raag of ${item.song.title} could not be read`,
            });
        } catch {
          ctx.notify({
            level: "warning",
            text: `The raag of ${item.song.title} could not be read`,
          });
        }
        setLeft((count) => count - 1);
      }
    })();
  };
  return { left, pending: pending.length, run };
}

/**
 * Analyses the album's songs that have no zone yet, one after another on the service, and records
 * each result on its song card; `left` counts down while it runs.
 */
function useAlbumAnalysis(ctx: FullContext<AlbumData>, albumTitle: string) {
  const [left, setLeft] = useState(0);
  const pending = ctx.children.filter(
    (child) =>
      !textFact(child.summary.facts, FACT.zone) &&
      !isLocalSongId(textFact(child.summary.facts, FACT.songId)),
  );
  const run = () => {
    const todo = serviceSongs(pending, albumTitle);
    setLeft(todo.length);
    void (async () => {
      for (const item of todo) {
        try {
          const analysis = await fetchAnalysis(item.song);
          if (isAnalysis(analysis)) songCommands.setAnalysis(item.card, asJson(analysis));
        } catch {
          ctx.notify({ level: "warning", text: `${item.song.title} could not be analysed` });
        }
        setLeft((count) => count - 1);
      }
    })();
  };
  return { left, pending: pending.length, run };
}

/** The album's song cards in its order: as Navidrome lists them (by track), or by title. */
function orderedSongs(ctx: FullContext<AlbumData>): readonly ChildSummary[] {
  if (ctx.data.order !== "title") return ctx.children;
  return [...ctx.children].sort((a, b) => a.meta.title.localeCompare(b.meta.title));
}

/** Settings (the shell's Settings dialog): the album's track order and whether it analyses itself. */
export function AlbumSettings({ ctx }: { ctx: FullContext<AlbumData> }) {
  return (
    <Section title="This album">
      <Row label="Track order" hint="Of the track list and of Play album">
        <Select
          value={ctx.data.order ?? "track"}
          options={["track", "title"] as const}
          names={{ track: "Track number", title: "Title" }}
          disabled={ctx.readOnly}
          onPick={(value) => ctx.callAction("setOrder", { value })}
        />
      </Row>
      <Row
        label="Analyse songs when opened"
        hint="Key, tempo and zone of every song, for the Sorter, without pressing Analyse songs"
      >
        <Toggle
          on={ctx.data.autoAnalyse === true}
          disabled={ctx.readOnly}
          onChange={(on) => ctx.callAction("setAutoAnalyse", { on })}
        />
      </Row>
    </Section>
  );
}

/**
 * The album's track list: one row per song card, from the cards' summaries. Play makes the album
 * the queue and starts that song, the title opens its card; the song that is loaded in the player is marked.
 */
function TrackList({ ctx, isLocalAlbum }: { ctx: FullContext<AlbumData>; isLocalAlbum: boolean }) {
  const loaded = useAudio().songId;
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const rows = orderedSongs(ctx);
  const songs = rows.map((child) => child.meta.id);
  const head = "px-2 py-2 text-left text-xs font-medium text-muted-foreground sm:px-3";
  const cell = "px-2 py-2 text-sm sm:px-3";
  return (
    // in a narrow pane the table scrolls sideways by itself, not the card
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0 overflow-hidden rounded-lg border border-border bg-card">
        <thead>
          <tr>
            <th scope="col" className={`${head} w-9 sm:w-10`}>
              <span className="sr-only">Play</span>
            </th>
            <th scope="col" className={`${head} hidden w-10 text-right sm:table-cell`}>
              #
            </th>
            <th scope="col" className={head}>
              Title
            </th>
            <th scope="col" className={`${head} hidden md:table-cell`}>
              Artist
            </th>
            <th scope="col" className={`${head} text-right`}>
              Length
            </th>
            <th scope="col" className={`${head} hidden sm:table-cell`}>
              Lyrics
            </th>
            <th scope="col" className={`${head} hidden lg:table-cell`}>
              Key
            </th>
            <th scope="col" className={`${head} hidden text-right lg:table-cell`}>
              BPM
            </th>
            <th scope="col" className={`${head} hidden lg:table-cell`}>
              Raag
            </th>
            <th scope="col" className={`${head} hidden lg:table-cell`}>
              Sa
            </th>
            {isLocalAlbum && !ctx.readOnly && (
              <th scope="col" className={`${head} w-12 text-right sm:w-20`}>
                <span className="sr-only">Remove</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((song, index) => {
            const facts = song.summary.facts;
            const songId = textFact(facts, FACT.songId);
            const current = loaded !== null && loaded === songId;
            const confirming = confirmRemove === song.meta.id;
            return (
              <tr
                key={song.meta.id}
                aria-current={current ? "true" : undefined}
                className={`border-t border-border hover:bg-muted/60 ${current ? "bg-primary/10" : ""}`}
              >
                <td className="py-1 pl-1.5 sm:pl-2">
                  <IconButton
                    label={`Play ${song.meta.title}`}
                    onClick={() => {
                      playerCommands.enqueue(songs, true, index);
                    }}
                  >
                    <Play className="h-4 w-4" />
                  </IconButton>
                </td>
                <td className={`${cell} hidden text-right tabular-nums text-muted-foreground sm:table-cell`}>
                  {numberFact(facts, FACT.track) || ""}
                </td>
                <td className={cell}>
                  <button
                    type="button"
                    onClick={() => ctx.navigate(song.meta.id)}
                    className={`text-left font-medium hover:underline ${current ? "text-primary" : ""}`}
                  >
                    {song.meta.title}
                  </button>
                </td>
                <td
                  className={`${cell} hidden max-w-md truncate text-muted-foreground md:table-cell`}
                >
                  {textFact(facts, FACT.artist)}
                </td>
                <td className={`${cell} text-right tabular-nums text-muted-foreground`}>
                  {textFact(facts, FACT.length)}
                </td>
                <td className={`${cell} hidden text-muted-foreground sm:table-cell`}>
                  {textFact(facts, FACT.lyricsLabel)}
                </td>
                <td className={`${cell} hidden text-muted-foreground lg:table-cell`}>
                  {textFact(facts, FACT.camelot)}
                </td>
                <td
                  className={`${cell} hidden text-right tabular-nums text-muted-foreground lg:table-cell`}
                >
                  {numberFact(facts, FACT.bpm) || ""}
                </td>
                <td
                  className={`${cell} hidden max-w-48 truncate text-muted-foreground lg:table-cell`}
                >
                  {textFact(facts, FACT.raag)}
                </td>
                <td className={`${cell} hidden text-muted-foreground lg:table-cell`}>
                  {textFact(facts, FACT.sa)}
                </td>
                {isLocalAlbum && !ctx.readOnly && (
                  <td className="px-2 py-1 text-right">
                    {confirming ? (
                      <span className="inline-flex items-center gap-1 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmRemove(null);
                            void removeLocalSongFromWorkspace(song.meta.id, songId).then(() => {
                              ctx.notify({ level: "info", text: `Removed ${song.meta.title}` });
                            });
                          }}
                          className="rounded bg-destructive px-1.5 py-0.5 font-medium text-destructive-foreground"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRemove(null)}
                          className="rounded border border-border px-1 py-0.5 text-muted-foreground hover:text-foreground"
                        >
                          No
                        </button>
                      </span>
                    ) : (
                      <IconButton
                        label={`Remove ${song.meta.title}`}
                        onClick={() => setConfirmRemove(song.meta.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </IconButton>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Full view: cover and facts, play / queue the album, then its track list. */
export function AlbumFull({ ctx }: { ctx: FullContext<AlbumData> }) {
  const error = useAlbumSongs(ctx);
  const analysis = useAlbumAnalysis(ctx, ctx.meta.title);
  const raag = useAlbumRaag(ctx, ctx.meta.title);
  const isLocalAlbum = ctx.data.albumId === LOCAL_ALBUM_ID;
  const [adding, setAdding] = useState(false);
  const [storageStats, setStorageStats] = useState<LocalStorageStats>({ count: 0, bytes: 0 });
  const localInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!isLocalAlbum) return;
    let active = true;
    const refresh = () => {
      void getLocalStorageStats().then((stats) => {
        if (active) setStorageStats(stats);
      });
    };
    refresh();
    const unsub = subscribeLocalAudio(() => refresh());
    return () => {
      active = false;
      unsub();
    };
  }, [isLocalAlbum]);
  const songs = useMemo(
    () => orderedSongs(ctx).map((child) => child.meta.id),
    [ctx.children, ctx.data.order], // eslint-disable-line react-hooks/exhaustive-deps -- what the order reads
  );
  const { pending, left, run } = analysis;
  const auto = ctx.data.autoAnalyse === true && !ctx.readOnly;
  const started = useRef(false);
  useEffect(() => {
    if (!auto || started.current || pending === 0 || left > 0) return;
    started.current = true;
    run();
  }, [auto, pending, left, run]);
  const queue = (play: boolean) => {
    playerCommands.enqueue(songs, play);
  };
  const addLocal = (files: FileList | readonly File[]) => {
    if (files.length === 0 || ctx.readOnly) return;
    setAdding(true);
    void addLocalFilesToWorkspace(files, { play: true })
      .then((result) => {
        if (result.queued > 0) {
          ctx.notify({
            level: "success",
            text: `Playing ${String(result.queued)} local file${result.queued === 1 ? "" : "s"}`,
          });
        } else {
          ctx.notify({ level: "warning", text: "No supported audio files found" });
        }
      })
      .catch((cause: unknown) => {
        ctx.reportError(cause);
      })
      .finally(() => {
        setAdding(false);
      });
  };
  const { artist, year, cover } = ctx.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:gap-4">
        <div className="flex items-center gap-3 sm:block">
          <Cover src={coverUrl(cover ?? undefined, 300)} size="h-20 w-20 sm:h-32 sm:w-32" alt="" />
          <p className="min-w-0 flex-1 text-xs text-muted-foreground sm:hidden">
            {[
              artist,
              year,
              ctx.summary.metrics?.[0] &&
                `${String(ctx.summary.metrics[0].value)} song${Number(ctx.summary.metrics[0].value) === 1 ? "" : "s"}`,
              isLocalAlbum
                ? storageStats.count > 0
                  ? `Browser storage: ${String(storageStats.count)} file${storageStats.count === 1 ? "" : "s"} (${formatBytes(storageStats.bytes)})`
                  : "No audio cached in this browser yet"
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <p className="hidden text-sm text-muted-foreground sm:block">
            {[
              artist,
              year,
              ctx.summary.metrics?.[0] &&
                `${String(ctx.summary.metrics[0].value)} song${Number(ctx.summary.metrics[0].value) === 1 ? "" : "s"}`,
              isLocalAlbum
                ? storageStats.count > 0
                  ? `Browser storage: ${String(storageStats.count)} file${storageStats.count === 1 ? "" : "s"} (${formatBytes(storageStats.bytes)})`
                  : "No audio cached in this browser yet"
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={songs.length === 0} onClick={() => queue(true)}>
              <Play className="h-4 w-4" /> Play album
            </Button>
            <Button disabled={songs.length === 0} onClick={() => queue(false)}>
              <ListPlus className="h-4 w-4" /> Add to queue
            </Button>
            {isLocalAlbum && (
              <>
                <input
                  ref={localInputRef}
                  type="file"
                  multiple
                  accept={LOCAL_AUDIO_ACCEPT}
                  aria-label="Add local audio files"
                  className="hidden"
                  onChange={(e) => {
                    const input = e.currentTarget;
                    if (input.files && input.files.length > 0) addLocal(input.files);
                    input.value = "";
                  }}
                />
                <Button
                  disabled={adding || ctx.readOnly}
                  onClick={() => {
                    localInputRef.current?.click();
                  }}
                >
                  <FolderOpen className="h-4 w-4" />
                  {adding ? "Adding…" : "Add local files"}
                </Button>
                {storageStats.count > 0 && (
                  <Button
                    disabled={ctx.readOnly}
                    title="Clears uploaded audio files stored in this browser's IndexedDB storage"
                    onClick={() => {
                      void Promise.all([clearLocalAudio(), clearLocalStems()]).then(() => {
                        ctx.notify({ level: "info", text: "Cleared browser audio & stem storage" });
                      });
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                    Clear browser storage
                  </Button>
                )}
              </>
            )}
            {(analysis.pending > 0 || analysis.left > 0) && (
              <Button
                disabled={analysis.left > 0 || ctx.readOnly}
                title="Key, tempo and zone of each song, for the Sorter"
                onClick={analysis.run}
              >
                <AudioWaveform className="h-4 w-4" />{" "}
                {analysis.left > 0 ? `Analysing… ${String(analysis.left)} left` : "Analyse songs"}
              </Button>
            )}
            {(raag.pending > 0 || raag.left > 0) && (
              <Button
                disabled={raag.left > 0 || ctx.readOnly}
                title="Sa, swaras and the closest raag of each song, for the Sorter (minutes per song without a vocal stem)"
                onClick={raag.run}
              >
                <Music2 className="h-4 w-4" />{" "}
                {raag.left > 0 ? `Raag… ${String(raag.left)} left` : "Analyse raag"}
              </Button>
            )}
          </div>
        </div>
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
      <TrackList ctx={ctx} isLocalAlbum={isLocalAlbum} />
    </div>
  );
}

/** Tile: cover, artist, lyric status and length, all from the summary. */
export function SongThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const { summary } = ctx;
  const cover = coverUrl(textFact(summary.facts, FACT.cover) || undefined, 128);
  return (
    <div className="flex items-center gap-3">
      <Cover src={cover} size="h-12 w-12" alt="" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-sm text-muted-foreground">{summary.text}</span>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {summary.status && (
            <Badge tone={summary.status.tone === "neutral" ? "neutral" : "info"}>
              {summary.status.label}
            </Badge>
          )}
          <span className="tabular-nums">{textFact(summary.facts, FACT.length)}</span>
        </div>
      </div>
    </div>
  );
}
