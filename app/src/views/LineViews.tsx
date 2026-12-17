/**
 * The views of a `lyric-line` leaf card: a row (its time and text, from the summary) wherever a
 * layout lists it, and a full view the shell shows in the line's settings and history.
 */
import type { FullContext, ThumbnailContext } from "@chlorofil-os/core";
import { FACT, formatStamp, type LineData, textFact } from "../music/data";

/** Row: the stamp, then the text; a music stretch as a note. */
export function LineThumbnail({ ctx }: { ctx: ThumbnailContext }) {
  const { facts } = ctx.summary;
  return (
    <div className="flex items-baseline gap-3 text-sm">
      <span className="w-20 shrink-0 font-mono text-xs tabular-nums text-primary">
        {textFact(facts, FACT.stamp) || "--:--.--"}
      </span>
      <span className="min-w-0 truncate">{textFact(facts, FACT.text)}</span>
    </div>
  );
}

/** Full view: the line, and each word with its start. */
export function LineFull({ ctx }: { ctx: FullContext<LineData> }) {
  const { start, text, music, words } = ctx.data;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-base font-medium">{music ? "♪ music" : text}</p>
      <p className="text-muted-foreground">
        {start === null ? "Not timed yet" : `Starts at ${formatStamp(start)}`}
      </p>
      {words.length > 0 && (
        <ol className="flex flex-wrap gap-1.5">
          {words.map((word, index) => (
            <li key={index} className="rounded-md bg-muted px-2 py-1">
              {word.text}{" "}
              <span className="font-mono text-xs text-muted-foreground">
                {formatStamp(word.start)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
