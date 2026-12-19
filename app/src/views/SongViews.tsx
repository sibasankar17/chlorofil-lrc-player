/**
 * The song card's views. Full: what the song is (cover, artist, key, tempo, zone, raag), Play and queue,
 * its lyrics on the lyric stage, and the way to its lyrics card, where they are edited. The song's
 * sound is read from the service once and kept on the card; its melody (raag) when asked. Settings:
 * the zone it is filed under, its Sa,
 * whether its word timing is reviewed, its hot cues. Tile: cover, artist, lyric status.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type FullContext, isRefusal, type JsonValue } from "@chlorofil-os/core";
import { ListPlus, MicVocal, Music2, Pause, Play } from "lucide-react";
import { watchJobs } from "../lyrics/events";
import {
  fetchAnalysis,
  fetchRaag,
  type Job,
  raagResult,
  type RaagState,
  startRaag,
} from "../lyrics/service";
import {
  FACT,
  formatLength,
  isAnalysis,
  isRaag,
  numberFact,
  raagLane,
  type SongData,
  textFact,
  ZONES,
} from "../music/data";
import { playerCommands } from "../player/engine";
import { isLocalSongId } from "../player/localAudio";
import { stageOf } from "../player/sound";
import { coverUrl, type Song } from "../subsonic/api";
import { LYRICS } from "../types/names";
import { useTree } from "../workspace";
import { Row, Section, Select, Toggle } from "./controls";
import { useAudio } from "./hooks";
import { LyricStage } from "./LyricStage";
import { useSongLyrics } from "./parts";
import { Badge, Button, Cover } from "./ui";

type SongContext = FullContext<SongData>;

/** The song as the lrc-sync service names it (Navidrome's own fields). */
export function subsonicSong(title: string, data: SongData): Song {
  return {
    id: data.songId,
    title,
    album: data.album,
    artist: data.artist,
    path: data.path,
    ...(data.year === null ? {} : { year: data.year }),
    ...(data.track === null ? {} : { track: data.track }),
  };
}

/**
 * The song's sound, read from the service once and kept on the card (`setAnalysis`), so the
 * sorter and every table can use it as facts.
 */
function useAnalysis(ctx: SongContext, song: Song): void {
  const asked = useRef(false);
  const missing = !ctx.data.analysis && !ctx.readOnly && !isLocalSongId(song.id);
  const { callAction } = ctx;
  useEffect(() => {
    if (!missing || asked.current) return;
    asked.current = true;
    fetchAnalysis(song)
      .then((analysis) => {
        if (isAnalysis(analysis)) {
          callAction("setAnalysis", { analysis: analysis as unknown as JsonValue });
        }
      })
      .catch(() => undefined);
  }, [missing]); // eslint-disable-line react-hooks/exhaustive-deps -- once per mount of an unanalysed song
}

/** Key, tempo, zone and character of the song, from its facts, and its raag and Sa once analysed. */
function TrackFacts({ ctx }: { ctx: SongContext }) {
  const facts = ctx.summary.facts;
  const bpm = numberFact(facts, FACT.bpm);
  const raag = ctx.data.raag;
  const items = [
    ["Key", [textFact(facts, FACT.key), textFact(facts, FACT.camelot)].filter(Boolean).join(" · ")],
    ["Tempo", bpm ? `${String(bpm)} BPM` : ""],
    ["Zone", textFact(facts, FACT.zone)],
    ["Texture", textFact(facts, FACT.texture)],
    ["Tone", textFact(facts, FACT.brightness)],
    ["Raag", raag ? `${raagLane(raag)}${raag.name ? ` · ${raag.confidence.toFixed(2)}` : ""}` : ""],
    ["Sa", raag?.tonic ?? ""],
  ].filter(([, value]) => value);
  if (items.length === 0) return null;
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="flex gap-1.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The song's melody (Sa, swaras, the closest reference raag) from the service's raag analysis,
 * kept on the card (`setRaag`): read once when the card has none, started by the button (minutes
 * for a song without a vocal stem), and taken when the service's event stream says it is done.
 */
function useRaag(ctx: SongContext, song: Song) {
  const [state, setState] = useState<Job["state"]>("none");
  const has = Boolean(ctx.data.raag);
  const { callAction, readOnly } = ctx;
  const take = useCallback(
    (found: RaagState) => {
      setState(found.state);
      if (found.state === "done" && isRaag(found.raag)) {
        callAction("setRaag", { raag: found.raag as unknown as JsonValue });
      }
    },
    [callAction],
  );
  const read = useCallback(() => {
    fetchRaag(song)
      .then(take)
      .catch(() => undefined);
  }, [song, take]);
  const local = isLocalSongId(song.id);
  useEffect(() => {
    if (local) return;
    if (!has && !readOnly) read();
    return watchJobs((event) => {
      if (event.kind !== "raag" || event.id !== song.id) return;
      setState(event.state);
      if (event.state === "done") read();
    });
  }, [has, readOnly, song.id, local]); // eslint-disable-line react-hooks/exhaustive-deps -- asked once per song, then on its job's end
  const start = () => {
    startRaag(song)
      .then(take)
      .catch((cause: unknown) => {
        ctx.notify({
          level: "warning",
          text: cause instanceof Error ? cause.message : "The raag analysis could not start",
        });
      });
  };
  return {
    has,
    running: state === "queued" || state === "running",
    failed: state === "failed",
    start,
  };
}

const SA_NOTES = ["auto", "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;

/** The player card's stage options, read from the workspace: a song shows its lyrics as the player does. */
function usePlayerStage() {
  const key = useTree((tree) => {
    const player = tree.children.find((child) => child.type === "player");
    return player ? JSON.stringify(stageOf(player.data as Record<string, unknown>)) : null;
  });
  return useMemo(() => stageOf(key ? (JSON.parse(key) as Record<string, unknown>) : {}), [key]);
}

const isNote = (value: string): value is (typeof SA_NOTES)[number] =>
  (SA_NOTES as readonly string[]).includes(value);

/** Settings (the shell's Settings dialog): how the song is filed, and what was set on it. */
export function SongSettings({ ctx }: { ctx: SongContext }) {
  const { data, readOnly } = ctx;
  const analysed = data.analysis?.zone ?? "";
  const raag = data.raag;
  const cues = (data.cues ?? []).filter((cue) => cue !== null).length;
  return (
    <Section title="This song">
      <Row
        label="Zone"
        hint={`Where the Sorter files it${analysed ? `; analysed as ${analysed}` : ""}`}
      >
        <Select
          value={data.zone ?? ""}
          options={["", ...ZONES]}
          names={{ "": analysed ? `Analysed (${analysed})` : "Analysed" }}
          disabled={readOnly}
          onPick={(value) => ctx.callAction("setZone", { value })}
        />
      </Row>
      {raag && (
        <Row
          label="Sa (tonic)"
          hint={`The note the raag analysis reads the melody from; ${raag.tonicSource === "manual" ? "set by hand" : `detected ${raag.tonic || "none"}, confidence ${raag.tonicConfidence.toFixed(2)}`}. Changing it analyses the song again`}
        >
          <Select
            value={raag.tonicSource === "manual" && isNote(raag.tonic) ? raag.tonic : "auto"}
            options={SA_NOTES}
            disabled={readOnly}
            onPick={(value) => {
              const song = subsonicSong(ctx.meta.title, data);
              startRaag(song, value)
                .then((started) => raagResult(song, started))
                .then((found) => {
                  if (isRaag(found))
                    ctx.callAction("setRaag", { raag: found as unknown as JsonValue });
                  else ctx.notify({ level: "warning", text: "The raag analysis failed" });
                })
                .catch((cause: unknown) => {
                  ctx.notify({
                    level: "warning",
                    text:
                      cause instanceof Error ? cause.message : "The raag analysis could not start",
                  });
                });
            }}
          />
        </Row>
      )}
      <Row label="Word timing reviewed" hint="Marks the song Reviewed in tables and on the board">
        <Toggle
          on={data.reviewed}
          disabled={readOnly}
          onChange={(on) => ctx.callAction("markReviewed", { on })}
        />
      </Row>
      <Row label="Hot cues" hint={`${String(cues)} of 3 set, on the player`}>
        <Button
          disabled={readOnly || cues === 0}
          onClick={() => {
            for (const slot of [0, 1, 2]) ctx.callAction("setCue", { slot, at: -1 });
          }}
        >
          Clear cues
        </Button>
      </Row>
      <Row label="Published" hint="When the lines were last written beside the file as .lrc">
        <span className="text-sm text-muted-foreground">
          {data.publishedAt ? new Date(data.publishedAt).toLocaleString() : "Not yet"}
        </span>
      </Row>
    </Section>
  );
}

/** Full view: header, the lyric stage, the way to the lyrics card. */
export function SongFull({ ctx }: { ctx: SongContext }) {
  const { data, id, children } = ctx;
  const title = ctx.meta.title;
  const song = useMemo(() => subsonicSong(title, data), [title, data]);
  const lyrics = useSongLyrics(ctx, id);
  const stage = usePlayerStage();
  const audioState = useAudio();
  const live = audioState.songId === data.songId;
  const stemsReady = data.stems === true;
  const raag = useRaag(ctx, song);
  useAnalysis(ctx, song);
  const lyricsCard = children.find((child) => child.meta.type === LYRICS);
  const { addChild, readOnly } = ctx;
  const lyricsCardId = lyricsCard?.meta.id;
  const flaggedWords = numberFact(ctx.summary.facts, FACT.flagged);
  const stamped = numberFact(ctx.summary.facts, FACT.stamped);
  const total = numberFact(ctx.summary.facts, FACT.lines);
  const toggle = () => {
    if (live) playerCommands.toggle(!audioState.playing);
    else playerCommands.play(id);
  };
  return (
    <div className="flex w-full flex-col gap-4 sm:gap-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
        <div className="flex items-center gap-3 sm:gap-4">
          <Cover src={coverUrl(data.cover ?? undefined, 300)} size="h-20 w-20 sm:h-28 sm:w-28" alt="" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:hidden">
            <p className="truncate text-xs text-muted-foreground">
              {[data.artist, data.album, data.year, formatLength(data.duration)]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {ctx.summary.status && (
                <Badge tone={ctx.summary.status.tone === "neutral" ? "neutral" : "info"}>
                  {ctx.summary.status.label}
                </Badge>
              )}
              {total > 0 && (
                <Badge tone="neutral">
                  {stamped} / {total} lines timed
                </Badge>
              )}
              {flaggedWords > 0 && <Badge tone="warning">{flaggedWords} words to review</Badge>}
              {data.publishedAt && <Badge tone="success">Published</Badge>}
              {stemsReady && <Badge tone="info">Karaoke ready</Badge>}
            </div>
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="hidden truncate text-sm text-muted-foreground sm:block">
            {[data.artist, data.album, data.year, formatLength(data.duration)]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <div className="hidden flex-wrap items-center gap-1.5 sm:flex">
            {ctx.summary.status && (
              <Badge tone={ctx.summary.status.tone === "neutral" ? "neutral" : "info"}>
                {ctx.summary.status.label}
              </Badge>
            )}
            {total > 0 && (
              <Badge tone="neutral">
                {stamped} / {total} lines timed
              </Badge>
            )}
            {flaggedWords > 0 && <Badge tone="warning">{flaggedWords} words to review</Badge>}
            {data.publishedAt && <Badge tone="success">Published</Badge>}
            {stemsReady && <Badge tone="info">Karaoke ready</Badge>}
          </div>
          <TrackFacts ctx={ctx} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={toggle}>
              {live && audioState.playing ? (
                <Pause className="h-4 w-4" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              {live && audioState.playing ? "Pause" : "Play"}
            </Button>
            <Button
              onClick={() => {
                playerCommands.play(id, "last");
              }}
            >
              <ListPlus className="h-4 w-4" /> Add to queue
            </Button>
            <Button
              variant={total > 0 ? "secondary" : "primary"}
              onClick={() => {
                if (lyricsCardId !== undefined) {
                  ctx.navigate(lyricsCardId);
                } else if (!readOnly) {
                  const result = addChild(LYRICS, {}, { title: "Lyrics", rename: false });
                  if (isRefusal(result)) ctx.notify({ level: "warning", text: result.reason });
                  else if (typeof result === "string") ctx.navigate(result);
                }
              }}
              title="The song's lyrics in one place: text, vocals, line and word timing, corrections, publish"
            >
              <MicVocal className="h-4 w-4" /> Lyrics
            </Button>
            {!raag.has && !isLocalSongId(data.songId) && (
              <Button
                disabled={raag.running || ctx.readOnly}
                title="Reads the melody on the service: Sa, swaras and the closest raag, for the Sorter (minutes for a song without a vocal stem)"
                onClick={raag.start}
              >
                <Music2 className="h-4 w-4" />{" "}
                {raag.running
                  ? "Analysing raag…"
                  : raag.failed
                    ? "Analyse raag (retry)"
                    : "Analyse raag"}
              </Button>
            )}
          </div>
        </div>
      </div>
      <LyricStage
        lines={lyrics.lines}
        live={live}
        look={{
          transition: lyrics.transition || stage.transition,
          lines: stage.lyricStyle,
          font: stage.font,
          align: stage.align,
          scale: stage.scale,
          upper: stage.upper,
          stamps: stage.stamps,
          palette: stage.palette,
          offset: lyrics.offset,
        }}
        className={live && stage.lyricStyle !== "sheet" ? "h-56" : "h-[52vh]"}
        empty={
          <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
            No lyrics yet. Lyrics opens this song's lyrics page: it looks for them, takes pasted
            text, and has the waveforms even before there are lines.
          </p>
        }
      />
    </div>
  );
}
