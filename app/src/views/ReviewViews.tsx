/**
 * `song-review`: the Review card of earlier versions. Its review moved into the song's Lyrics card,
 * so the full view opens that; the tile still shows the summary.
 */
import { useEffect, useMemo } from "react";
import type { FullContext, ThumbnailContext } from "@chlorofil-os/core";
import { Badge, Notice } from "./ui";
import { createCard, songAbove, useTree } from "../workspace";
import { LYRICS } from "../types/names";

/** Tile: how many words need review or if all are accepted. */
export function SongReviewThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const { summary } = ctx;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="truncate font-medium">{summary.text}</span>
      {summary.badge && (
        <div className="flex items-center gap-1.5">
          <Badge tone={summary.badge.tone === "warning" ? "warning" : "neutral"}>
            {summary.badge.value} flagged
          </Badge>
        </div>
      )}
    </div>
  );
}

/**
 * Full view: the review now lives in the song's Lyrics card (one page for text, vocals, line and
 * word timing, corrections and publish), so this card opens that one, making it if needed.
 */
export function SongReviewFull({ ctx }: { ctx: FullContext }) {
  const { id } = ctx;
  // Read again once the workspace tree has loaded (a direct link renders before it).
  const songId = useTree(() => songAbove(id)?.id ?? null);
  const above = useMemo(() => (songId === null ? null : songAbove(id)), [id, songId]);
  const songCardId = above?.id;
  useEffect(() => {
    if (!songCardId) return;
    const res = ctx.query({ types: [LYRICS], under: songCardId, limit: 1 });
    const lyrics =
      ("items" in res ? res.items[0]?.meta.id : undefined) ??
      (ctx.readOnly
        ? undefined
        : (createCard({ parentId: songCardId, type: LYRICS, title: "Lyrics" }) ?? undefined));
    if (lyrics) ctx.navigate(lyrics);
  }, [ctx, songCardId]);
  if (!above) return <Notice tone="warning">This review card is not under a song.</Notice>;
  return <p className="text-sm text-muted-foreground">Opening the song&apos;s Lyrics page…</p>;
}
