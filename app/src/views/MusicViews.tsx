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
import { AudioWaveform, ListPlus, Music2, Play, RefreshCw } from "lucide-react";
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

/** Full view: sync from Navidrome, then the albums as the shell's grid with sorting and grouping. */
export function LibraryFull({ ctx }: { ctx: FullContext<LibraryData> }) {
  const session = useSession();
  const [busy, setBusy] = useState(false);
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

  const sort = ctx.data.sort ?? "title-asc";
  const group = ctx.data.group ?? "none";
  const albums = ctx.children.length;

  // the albums follow the grouping into their group cards, here and after a sync adds some
  const readOnly = ctx.readOnly;
  useEffect(() => {
    if (!readOnly) userCall(REGROUP_TOOL, {});
  }, [readOnly, group, albums]);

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

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={!session || busy || ctx.readOnly} onClick={sync}>
          <RefreshCw className="h-4 w-4" /> {busy ? "Syncing…" : "Sync from Navidrome"}
        </Button>
        <span className="text-sm text-muted-foreground">
          {session
            ? ctx.data.syncedAt
              ? `Last synced ${new Date(ctx.data.syncedAt).toLocaleString()}`
              : "Not synced yet"
            : "Sign in on the Navidrome card first"}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>Sort:</span>
            <select
              value={sort}
              disabled={ctx.readOnly}
              aria-label="Sort albums"
              onChange={(e) => ctx.callAction("setSort", { value: e.target.value as LibrarySort })}
              className="rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground"
            >
              <option value="title-asc">Title (A → Z)</option>
              <option value="title-desc">Title (Z → A)</option>
              <option value="year-desc">Year (newest)</option>
              <option value="year-asc">Year (oldest)</option>
              <option value="artist-asc">Artist (A → Z)</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>Group:</span>
            <select
              value={group}
              disabled={ctx.readOnly}
              aria-label="Group albums"
              onChange={(e) =>
                ctx.callAction("setGroup", { value: e.target.value as LibraryGroup })
              }
              className="rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground"
            >
              <option value="none">None</option>
              <option value="year">By Year</option>
              <option value="alpha">Alphabetical (A–Z)</option>
              <option value="artist">By Artist</option>
            </select>
          </label>
        </div>
      </div>
      <Layout ctx={ctx} spec={spec} />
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
        <div className="flex-1 overflow-y-auto rounded-md border border-border/60 bg-muted/20">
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
    if (!session || !empty || !albumId || asked.current || readOnly) return;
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
  const pending = ctx.children.filter((child) => !textFact(child.summary.facts, FACT.raag));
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
  const pending = ctx.children.filter((child) => !textFact(child.summary.facts, FACT.zone));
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
function TrackList({ ctx }: { ctx: FullContext<AlbumData> }) {
  const loaded = useAudio().songId;
  const rows = orderedSongs(ctx);
  const songs = rows.map((child) => child.meta.id);
  const head = "px-3 py-2 text-left text-xs font-medium text-muted-foreground";
  const cell = "px-3 py-2 text-sm";
  return (
    // in a narrow pane the table scrolls sideways by itself, not the card
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0 overflow-hidden rounded-lg border border-border bg-card">
        <thead>
          <tr>
            <th scope="col" className={`${head} w-10`}>
              <span className="sr-only">Play</span>
            </th>
            <th scope="col" className={`${head} w-10 text-right`}>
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
          </tr>
        </thead>
        <tbody>
          {rows.map((song, index) => {
            const facts = song.summary.facts;
            const current = loaded !== null && loaded === textFact(facts, FACT.songId);
            return (
              <tr
                key={song.meta.id}
                aria-current={current ? "true" : undefined}
                className={`border-t border-border hover:bg-muted/60 ${current ? "bg-primary/10" : ""}`}
              >
                <td className="py-1 pl-2">
                  <IconButton
                    label={`Play ${song.meta.title}`}
                    onClick={() => {
                      playerCommands.enqueue(songs, true, index);
                    }}
                  >
                    <Play className="h-4 w-4" />
                  </IconButton>
                </td>
                <td className={`${cell} text-right tabular-nums text-muted-foreground`}>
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
  const { artist, year, cover } = ctx.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-4">
        <Cover src={coverUrl(cover ?? undefined, 300)} size="h-32 w-32" alt="" />
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            {[
              artist,
              year,
              ctx.summary.metrics?.[0] && `${String(ctx.summary.metrics[0].value)} songs`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <div className="flex gap-2">
            <Button variant="primary" disabled={songs.length === 0} onClick={() => queue(true)}>
              <Play className="h-4 w-4" /> Play album
            </Button>
            <Button disabled={songs.length === 0} onClick={() => queue(false)}>
              <ListPlus className="h-4 w-4" /> Add to queue
            </Button>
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
      <TrackList ctx={ctx} />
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
