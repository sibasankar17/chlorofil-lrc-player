/**
 * The queue card's views. Full: one row per queued song (cover, title, artist, length), the entry
 * playback is at marked; a row plays its entry, its × removes it, Clear empties the queue. The
 * rows read the linked songs from the workspace, as the engine does, whenever the card's children
 * change. Tile: how many songs wait and how long they run.
 */
import { useMemo } from "react";
import type { FullContext, ThumbnailContext } from "@chlorofil-os/core";
import { Trash2, X } from "lucide-react";
import { formatLength } from "../music/data";
import { playerCommands } from "../player/engine";
import { coverUrl } from "../subsonic/api";
import { linkedSongs, useCursor, useTree } from "../workspace";
import { Cover, rowsThatFit, TileRow } from "./ui";

/** Tile: the summary's line, then the songs up next after the playing one, as many as fit. */
export function QueueThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const { id, children } = ctx;
  const cursor = useCursor();
  // null until the app holds the workspace: a tile can render before that, and must read again after
  const bound = useTree(() => "bound");
  const rows = useMemo(() => linkedSongs(id), [id, children, bound]); // eslint-disable-line react-hooks/exhaustive-deps -- the children are the queue
  const at = rows.findIndex((row) => row.entry === cursor);
  const next = rows.slice(at + 1, at + 1 + rowsThatFit(ctx.tile, 20, 52));
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-sm text-muted-foreground">{ctx.summary.text}</p>
      {next.length > 0 && (
        <>
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Up next</p>
          <ol className="flex flex-col gap-0.5" aria-label="Up next">
            {next.map((row) => (
              <TileRow key={row.entry} label={row.title} end={formatLength(row.duration)} />
            ))}
          </ol>
        </>
      )}
      {next.length === 0 && at >= 0 && (
        <p className="text-xs text-muted-foreground">Last song in the queue</p>
      )}
    </div>
  );
}

export function QueueFull({ ctx }: { ctx: FullContext }) {
  const { id, children } = ctx;
  const cursor = useCursor();
  const rows = useMemo(() => linkedSongs(id), [id, children]); // eslint-disable-line react-hooks/exhaustive-deps -- the children are the queue
  const total = rows.reduce((sum, row) => sum + row.duration, 0);
  return (
    <section className="flex w-full flex-col gap-2" aria-label="Queue">
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">
          {rows.length === 0
            ? "empty"
            : `${String(rows.length)} song${rows.length === 1 ? "" : "s"} · ${formatLength(total)}`}
        </span>
        {rows.length > 0 && (
          <button
            type="button"
            onClick={playerCommands.clear}
            className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden /> Clear
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
          Play an album, a playlist or a song to fill the queue.
        </p>
      ) : (
        <ol className="flex flex-col overflow-hidden rounded-lg border border-border bg-card">
          {rows.map((row, index) => {
            const current = row.entry === cursor;
            return (
              <li
                key={row.entry}
                aria-current={current ? "true" : undefined}
                className={`group flex items-center gap-3 border-t border-border px-2 py-1.5 first:border-t-0 hover:bg-muted/60 ${current ? "bg-primary/10" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => {
                    playerCommands.playEntry(row.entry, row.song);
                  }}
                  aria-label={`Play ${row.title}`}
                  title={`Play ${row.title}`}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <span className="w-5 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {index + 1}
                  </span>
                  <Cover src={coverUrl(row.cover ?? undefined, 128)} size="h-9 w-9" alt="" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span
                      className={`truncate text-sm font-medium ${current ? "text-primary" : ""}`}
                    >
                      {row.title}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">{row.artist}</span>
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {formatLength(row.duration)}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${row.title} from the queue`}
                  title="Remove from the queue"
                  onClick={() => {
                    playerCommands.remove(row.entry);
                  }}
                  className="shrink-0 rounded-full p-1.5 text-muted-foreground opacity-60 hover:bg-muted hover:text-foreground focus-visible:opacity-100 sm:p-1 sm:opacity-0 sm:group-hover:opacity-100"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
