/**
 * Saved versions of the song's lines: save the sync as it is now (with a name), see the versions
 * saved by hand and before each change to many lines, and restore one (the lines as they are now
 * are saved first, so a restore is never a loss either).
 */
import type { ChildSummary } from "@chlorofil-os/core";
import { History, RotateCcw, Save, X } from "lucide-react";
import { useState } from "react";
import { deleteVersion, restoreChanges, restoreVersion, saveVersion } from "../lyrics/versions";
import type { LyricsVersion } from "../types/lyrics";
import { Badge, Button } from "./ui";

const HEADING =
  "inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-primary";

function when(iso: string): string {
  const at = new Date(iso);
  const today = new Date().toDateString() === at.toDateString();
  return today
    ? at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : at.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function VersionsPanel({
  lines,
  versions,
  lyricsCard,
  readOnly,
  drafting,
  onRestored,
}: {
  /** The lyrics card's line cards, in its order. */
  lines: readonly ChildSummary[];
  versions: readonly LyricsVersion[];
  lyricsCard: string | undefined;
  readOnly: boolean;
  drafting: boolean;
  /** The lines changed (the review's own undo steps no longer fit). */
  onRestored: () => void;
}) {
  const [name, setName] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const locked = readOnly || drafting || !lyricsCard;
  const newestFirst = [...versions].reverse();

  const save = () => {
    if (!lyricsCard) return;
    const label = name.trim() || `Saved ${when(new Date().toISOString())}`;
    if (saveVersion(lyricsCard, lines, label, false, versions)) setName("");
  };

  return (
    <details id="lyrics-versions" className="rounded-lg border border-border bg-card p-3 text-sm">
      <summary className="cursor-pointer">
        <span className={HEADING}>
          <History /> Saved versions ({versions.length})
        </span>{" "}
        <span className="text-xs text-muted-foreground">
          the sync at a point in time · saved by you and before every change to many lines · restore
          any
        </span>
      </summary>
      <div className="mt-3 flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
            }}
            disabled={locked}
            placeholder="Name this version (optional)"
            aria-label="Version name"
            className="min-w-[14rem] flex-1 rounded border border-input bg-background px-2 py-1 text-sm text-foreground disabled:opacity-50"
          />
          <Button
            variant="primary"
            size="sm"
            disabled={locked || lines.length === 0}
            onClick={save}
            title="Saves every line as it is now: text, start and word timing"
          >
            <Save className="h-3.5 w-3.5" /> Save version
          </Button>
        </div>
        {newestFirst.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No versions yet. One is saved by itself before any change to many lines.
          </p>
        ) : (
          <div className="divide-y divide-border/40">
            {newestFirst.map((version) => {
              const timed = version.lines.filter((l) => !l.music && l.start !== null).length;
              const sung = version.lines.filter((l) => !l.music).length;
              const worded = version.lines.filter((l) => l.words.length > 0).length;
              const confirming = asked === version.id;
              const changes = confirming ? restoreChanges(lines, version) : 0;
              return (
                <div key={version.id} className="flex flex-wrap items-center gap-2 py-1.5">
                  <span className="w-20 font-mono text-xs text-muted-foreground">
                    {when(version.at)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {version.label}
                  </span>
                  {version.auto ? (
                    <Badge tone="neutral">auto</Badge>
                  ) : (
                    <Badge tone="info">saved</Badge>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {sung} lines · {timed} timed · {worded} with words
                  </span>
                  {confirming ? (
                    <>
                      <span className="text-xs text-amber-400">
                        {changes === 0
                          ? "Same as now"
                          : `Restores ${String(changes)} line${changes === 1 ? "" : "s"}; now is saved first`}
                      </span>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={locked || changes === 0}
                        onClick={() => {
                          if (!lyricsCard) return;
                          restoreVersion(lyricsCard, lines, version, versions);
                          setAsked(null);
                          onRestored();
                        }}
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Restore
                      </Button>
                      <Button size="sm" onClick={() => setAsked(null)}>
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      disabled={locked}
                      onClick={() => setAsked(version.id)}
                      title={
                        drafting
                          ? "Save or discard the draft and turn Draft off first"
                          : "Put the lines back as this version has them (asks first)"
                      }
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Restore…
                    </Button>
                  )}
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => lyricsCard && deleteVersion(lyricsCard, version.id)}
                    title="Delete this version"
                    aria-label={`Delete version ${version.label}`}
                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </details>
  );
}
