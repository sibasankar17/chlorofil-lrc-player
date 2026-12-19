/**
 * The page's audio: one `<audio>` element, one `AudioContext` and its analyser, for every card. It
 * sounds only while the player card names this page as its `device` (the card is shared by every
 * open page; without that, each of them would play). It holds no decisions of its own: `connectPlayer` makes it follow the player card (which song is
 * loaded, play or pause, volume) and report back only through registry tools (a song ended, the
 * system's media keys, a blocked autoplay). Views read the playhead straight from `audio` in
 * animation frames; seeking is the one thing they do to it directly, as it is not state.
 */
import {
  type CardNode,
  type CommandRegistry,
  type JsonObject,
  type JsonValue,
  selectNode,
  type WorkspaceState,
  type WorkspaceStore,
} from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { isSongData, type SongData, type WordTiming } from "../music/data";
import { coverUrl, scrobble, streamUrl, subscribeSession } from "../subsonic/api";
import { soundsOn, type PlayerData } from "../types/player";
import { bindWorkspace, createCard, userCall, userCallSync } from "../workspace";
import {
  connectedDevices,
  fetchPlayhead,
  motionWanted,
  postMotion,
  postPlayhead,
  postRemoteSeek,
  watchPlayhead,
} from "../lyrics/events";
import { stemUrl } from "../lyrics/service";
import { DEVICE } from "./device";
import {
  clearRemoteMotion,
  features,
  getLastHitMs,
  levels,
  readAudio,
  setRemoteMotion,
  stereoInfo,
} from "./features";
import { INSTRUMENTS, instruments } from "./instruments";
import {
  isLocalSongId,
  peekLocalAudioUrl,
  resolveLocalAudioUrl,
  subscribeLocalAudio,
} from "./localAudio";
import {
  peekLocalStemUrl,
  resolveLocalStemUrl,
  subscribeLocalStems,
} from "./localDsp";
import {
  getRemotePlayhead,
  interpolatedPlayhead,
  setRemotePlayhead,
  updateClockOffset,
} from "./playhead";
import { EQ_BANDS, eqOf, filterOf, type FilterState } from "./sound";
import { LINE, PLAY_TOOL, SONG } from "../types/names";
import {
  CLEAR_TOOL,
  ENQUEUE_TOOL,
  findPlayer,
  findQueue,
  PLAY_LINKS_TOOL,
  queueOf,
  registerPlayerCommands,
  registerPlayerTools,
  REMOVE_TOOL,
  STEP_TOOL,
  TOGGLE_TOOL,
} from "./tools";

export const audio = new Audio();
audio.preload = "metadata";

let context: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let analyserL: AnalyserNode | null = null;
let analyserR: AnalyserNode | null = null;
let analyserFine: AnalyserNode | null = null;
let splitter: ChannelSplitterNode | null = null;
let replayGainNode: GainNode | null = null;
let currentReplayGain = 1;
let bands: BiquadFilterNode[] = [];
let filter: BiquadFilterNode | null = null;
let filterState: FilterState = { kind: "off", cutoff: 1000 };
let gains: readonly number[] = EQ_BANDS.map(() => 0);

const preloader = new Audio();
preloader.preload = "auto";

/** The pending "seek back to where we were" after a mix/stem switch; dropped when the source changes again. */
let restoreSeek: (() => void) | null = null;
const seekListeners = new Set<(seconds: number) => void>();

/** Subscribes to player-level seeks so open waveform views can follow the seek location. */
export function subscribeSeek(listener: (seconds: number) => void): () => void {
  seekListeners.add(listener);
  return () => {
    seekListeners.delete(listener);
  };
}

function notifySeek(seconds: number): void {
  for (const listener of seekListeners) listener(seconds);
}

/** Applies `target` to `<audio>` now (or once metadata is ready) and runs `onDone`. */
function applyLocalSeek(target: number, onDone: () => void): void {
  if (restoreSeek) audio.removeEventListener("loadedmetadata", restoreSeek);
  restoreSeek = null;
  if (audio.readyState >= 1 || !audio.getAttribute("src")) {
    audio.currentTime = target;
    onDone();
    return;
  }
  const onMeta = () => {
    if (restoreSeek === onMeta) restoreSeek = null;
    audio.currentTime = target;
    onDone();
  };
  restoreSeek = onMeta;
  audio.addEventListener("loadedmetadata", onMeta, { once: true });
}

/** Seeds the local `<audio>` position from another device without publishing back. */
function seedLocalPosition(seconds: number): void {
  const target = Math.max(0, seconds);
  applyLocalSeek(target, () => notifySeek(target));
}

/** The analyser on the audio graph; `null` until the first play (browsers need a user gesture). */
export const getAnalyser = (): AnalyserNode | null => analyser;

/**
 * A slow analyser with fine frequency steps (8192 points, about 5 Hz), for telling instruments
 * apart by their harmonics (`./instruments`); `null` until the first play.
 */
export const getFineAnalyser = (): AnalyserNode | null => analyserFine;

/** Separate Left and Right stereo channel analysers; `null` until the first play. */
export const getStereoAnalysers = (): { left: AnalyserNode; right: AnalyserNode } | null => {
  if (!analyserL || !analyserR) return null;
  return { left: analyserL, right: analyserR };
};

/** The page's one `AudioContext`, for cards that add their own nodes; `null` until the first play. */
export const getAudioContext = (): AudioContext | null => context;

function ensureGraph(): void {
  if (analyser) return;
  const created = new AudioContext();
  const source = created.createMediaElementSource(audio);
  replayGainNode = created.createGain();
  replayGainNode.gain.value = currentReplayGain;
  analyser = created.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.8;

  analyserL = created.createAnalyser();
  analyserL.fftSize = 2048;
  analyserL.smoothingTimeConstant = 0.8;

  analyserR = created.createAnalyser();
  analyserR.fftSize = 2048;
  analyserR.smoothingTimeConstant = 0.8;

  analyserFine = created.createAnalyser();
  analyserFine.fftSize = 8192;
  analyserFine.smoothingTimeConstant = 0.5;

  splitter = created.createChannelSplitter(2);

  bands = EQ_BANDS.map((frequency, band) => {
    const filter = created.createBiquadFilter();
    filter.type = "peaking";
    filter.frequency.value = frequency;
    filter.Q.value = 1.4;
    filter.gain.value = gains[band] ?? 0;
    return filter;
  });
  let tail: AudioNode = source;
  tail.connect(replayGainNode);
  tail = replayGainNode;
  for (const filter of bands) {
    tail.connect(filter);
    tail = filter;
  }
  filter = created.createBiquadFilter();
  tail.connect(filter);
  filter.connect(analyser);
  filter.connect(analyserFine);

  filter.connect(splitter);
  splitter.connect(analyserL, 0);
  splitter.connect(analyserR, 1);

  analyser.connect(created.destination);
  setFilter(filterState);
  audio.addEventListener("play", () => void created.resume());
  context = created;
}

/** Sets ReplayGain linear volume; when disabled or without dynamics, gain is 1. */
function setReplayGain(enabled: boolean, dynamics?: number): void {
  if (!enabled || typeof dynamics !== "number" || !Number.isFinite(dynamics) || dynamics <= 0) {
    currentReplayGain = 1;
  } else {
    // 14 dB dynamic range baseline. Compress/attenuate loud tracks, boost dynamic ones.
    const deltaDb = Math.max(-6, Math.min(6, (dynamics - 14) * 0.8));
    currentReplayGain = Math.pow(10, deltaDb / 20);
  }
  if (replayGainNode && context) {
    replayGainNode.gain.setTargetAtTime(currentReplayGain, context.currentTime, 0.05);
  }
}

let loadedSongId: string | null = null;
let activeDevice: string | null = null;
let activeSpeed = 1;
let activeSongDuration = 0;
let onLocalSeek: (() => void) | null = null;

/** The Navidrome id of the song the element has loaded; null when none. */
export const getLoadedSongId = (): string | null => loadedSongId;

let syncHolds = 0;
let onSyncRelease: (() => void) | null = null;
/** Whether a view holds the playhead sync off (the word review is open). */
const syncHeld = (): boolean => syncHolds > 0;

/**
 * Takes the playhead sync between devices off while held (the word review): this page reads and
 * seeks its own `<audio>`, publishes no playhead, ignores seeks from other devices and is not
 * steered to a together-mode leader, so word-level seeks and replays stay exact. Returns the
 * release; the last release publishes this page's playhead once, so the others catch up.
 */
export function holdPlayheadSync(): () => void {
  const remoteAt = syncHolds === 0 && isRemoteDevice() ? interpolatedPlayhead(loadedSongId) : null;
  syncHolds += 1;
  if (remoteAt !== null && remoteAt > 0) seedLocalPosition(remoteAt);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    syncHolds -= 1;
    if (syncHolds === 0) onSyncRelease?.();
  };
}

/** Whether playback is currently owned by a different tab/device (never while the sync is held). */
const isRemoteDevice = (): boolean =>
  !syncHeld() && activeDevice !== null && activeDevice !== DEVICE;

/** Current playback position in seconds: local `<audio>` when playing here, or remote clock interpolation. */
export function getPlayheadTime(): number {
  if (!isRemoteDevice()) return audio.currentTime;
  return interpolatedPlayhead(loadedSongId);
}

/** Current playback rate: local `<audio>` when playing here, or the player's synced speed. */
export function getPlaybackRate(): number {
  if (!isRemoteDevice()) return audio.playbackRate || 1;
  return getRemotePlayhead()?.speed ?? activeSpeed;
}

/** Current song duration in seconds, falling back to the remote anchor or song metadata. */
export function getTrackDuration(): number {
  if (audio.duration && Number.isFinite(audio.duration)) return audio.duration;
  const remote = getRemotePlayhead();
  if (remote?.songId === loadedSongId && remote.duration > 0) return remote.duration;
  return activeSongDuration;
}

/** Sets the equaliser's gains (dB per band); kept for the graph when it is not built yet. */
function setEq(next: readonly number[]): void {
  gains = next;
  bands.forEach((filter, band) => {
    filter.gain.value = next[band] ?? 0;
  });
}

/** Sets the output filter; `off` lets everything through. Kept for the graph when it is not built yet. */
function setFilter(next: FilterState): void {
  filterState = next;
  if (!filter) return;
  filter.type = next.kind === "off" ? "allpass" : next.kind;
  filter.frequency.value = next.cutoff;
  filter.Q.value = 0.9;
}

export function seek(seconds: number, follow = true): void {
  if (!Number.isFinite(seconds)) return;
  const target = Math.max(0, seconds);
  if (isRemoteDevice() && activeDevice) {
    void postRemoteSeek({
      targetDevice: activeDevice,
      songId: loadedSongId,
      position: target,
    });
    return;
  }
  applyLocalSeek(target, () => {
    onLocalSeek?.();
    if (follow) notifySeek(target);
  });
}

/** The player card's data and the song it has loaded, from a workspace state. */
function loadedOf(state: WorkspaceState): {
  data: PlayerData;
  song: CardNode | undefined;
  songData: SongData | undefined;
} | null {
  const player = findPlayer(state.tree);
  if (!player) return null;
  const data = player.data as PlayerData;
  const song = data.now ? selectNode(state.tree, data.now.ref) : undefined;
  return { data, song, songData: song && isSongData(song.data) ? song.data : undefined };
}

function setMediaSession(title: string, song: SongData): void {
  if (!("mediaSession" in navigator)) return;
  const cover = coverUrl(song.cover ?? undefined, 512);
  navigator.mediaSession.metadata = new MediaMetadata({
    title,
    artist: song.artist,
    album: song.album,
    artwork: cover ? [{ src: cover, sizes: "512x512" }] : [],
  });
}

/** Follows the player card of `store` with the audio element; every report is a call on `tools`. */
function follow(store: WorkspaceStore, tools: CommandRegistry): void {
  let loaded: string | null = null;
  let scrobbled = false;
  const call = (tool: string, args: Record<string, string | number>) =>
    void tools.callTool(tool, args, "ui");
  const act = (name: "pause" | "resume") => {
    const player = findPlayer(store.getState().tree);
    if (!player) return;
    call(`card.player.${name}`, {
      cardId: player.id,
      ...(name === "resume" ? { device: DEVICE } : {}),
    });
  };
  /** Whether this page is the one the player card plays on. */
  const mine = () => loadedOf(store.getState())?.data.device === DEVICE;
  /** Whether this page plays along with another page's lead (together mode). */
  const follows = () => {
    const data = loadedOf(store.getState())?.data;
    return data !== undefined && data.device !== DEVICE && soundsOn(data, DEVICE);
  };
  const callPlayer = (name: "leave" | "lead") => {
    const player = findPlayer(store.getState().tree);
    if (player) call(`card.player.${name}`, { cardId: player.id, device: DEVICE });
  };
  /**
   * Where this device was in its song when the page last told the service (a reload): the first
   * load of that song starts there instead of at 0. Null once used or when there is none.
   */
  let resume: { songId: string; position: number } | null = null;
  let lastPublishedKey = "";
  let lastPublishedAt = 0;

  const publishPlayhead = (force = false) => {
    if (syncHeld()) return;
    const now = loadedOf(store.getState());
    if (now?.data.device !== DEVICE) return;
    const songId = now.songData?.songId ?? null;
    const playing = now.data.playing && !audio.paused;
    const speed = now.data.speed ?? 1;
    const duration = Number.isFinite(audio.duration)
      ? audio.duration
      : (now.songData?.duration ?? 0);
    const position = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const key = `${songId ?? ""}|${playing ? "1" : "0"}|${String(speed)}`;
    const elapsed = Date.now() - lastPublishedAt;
    if (!force && key === lastPublishedKey && (!playing || elapsed < 5000)) return;
    lastPublishedKey = key;
    lastPublishedAt = Date.now();
    void postPlayhead({
      device: DEVICE,
      songId,
      position,
      playing,
      speed,
      duration,
    }).then((result) => {
      if (result) updateClockOffset(result.event.serverAt, result.rttMs);
    });
  };
  onLocalSeek = () => {
    publishPlayhead(true);
  };
  onSyncRelease = () => {
    publishPlayhead(true);
  };

  const apply = () => {
    const now = loadedOf(store.getState());
    if (!now) return;
    const { data, song, songData } = now;
    activeDevice = data.device ?? null;
    activeSpeed = data.speed ?? 1;
    activeSongDuration = songData?.duration ?? 0;
    audio.volume = data.volume;
    audio.preservesPitch = true;
    const speed = data.speed ?? 1;
    if (audio.playbackRate !== speed) audio.playbackRate = speed;
    setEq(eqOf(data));
    setFilter(filterOf(data));
    setReplayGain(data.replayGain === true, songData?.analysis?.dynamics);
    const songId = songData?.songId ?? null;
    if (data.device === DEVICE && data.gapless !== false && songId !== null && data.playing) {
      const queueCard = findQueue(store.getState().tree);
      const queue = queueCard ? queueOf(queueCard) : [];
      const at = queue.findIndex((item) => item.entry === data.cursor);
      // Past the end the queue only wraps with repeat "all"; otherwise there is nothing to fetch.
      const nextItem =
        at >= 0 && at + 1 < queue.length
          ? queue[at + 1]
          : data.repeat === "all"
            ? queue[0]
            : undefined;
      if (nextItem) {
        const nextNode = selectNode(store.getState().tree, nextItem.song);
        const nextSongId = nextNode && isSongData(nextNode.data) ? nextNode.data.songId : null;
        if (nextSongId && nextSongId !== songId) {
          if (isLocalSongId(nextSongId)) {
            const cachedNext = peekLocalAudioUrl(nextSongId);
            if (cachedNext && preloader.src !== cachedNext) {
              preloader.src = cachedNext;
            } else if (!cachedNext) {
              void resolveLocalAudioUrl(nextSongId);
            }
          } else {
            const nextUrl = streamUrl(nextSongId);
            if (preloader.src !== nextUrl) {
              preloader.src = nextUrl;
            }
          }
        }
      }
    }
    const source = songData?.stems === true ? (data.source ?? "mix") : "mix";
    const wanted = songId === null ? null : `${songId}\n${source}`;
    if (wanted !== loaded) {
      const sameSong = songId !== null && songId === loadedSongId;
      const isLocal = songId !== null && isLocalSongId(songId);
      const isStem = source === "music" || source === "vocals";
      const localUrl =
        songId !== null && isLocal
          ? isStem
            ? peekLocalStemUrl(songId, source)
            : peekLocalAudioUrl(songId)
          : null;
      const resolvingLocal = songId !== null && isLocal && localUrl === null;
      const position =
        sameSong && !resolvingLocal
          ? audio.currentTime
          : resume?.songId === songId
            ? resume.position
            : 0;
      if (!resolvingLocal) resume = null;
      loaded = wanted;
      loadedSongId = songId;
      if (!sameSong) scrobbled = false;
      let src = "";
      if (songId !== null) {
        if (isLocal) {
          if (localUrl) {
            src = localUrl;
          } else if (isStem) {
            void resolveLocalStemUrl(songId, source).then((resolved) => {
              if (loaded !== wanted) return;
              if (resolved) {
                loaded = null;
                apply();
              } else {
                // Fallback to mix if separated stem is missing from browser storage
                void resolveLocalAudioUrl(songId).then((mixUrl) => {
                  if (loaded !== wanted || !mixUrl) return;
                  audio.src = mixUrl;
                  if (position > 0) {
                    const seekFn = () => {
                      if (restoreSeek === seekFn) restoreSeek = null;
                      audio.currentTime = position;
                    };
                    restoreSeek = seekFn;
                    audio.addEventListener("loadedmetadata", seekFn, { once: true });
                  }
                });
              }
            });
          } else {
            void resolveLocalAudioUrl(songId).then((resolved) => {
              if (loaded !== wanted) return;
              if (resolved) {
                loaded = null;
                apply();
              } else if (mine() && loadedOf(store.getState())?.data.playing) {
                act("pause");
              }
            });
          }
        } else {
          src =
            source === "mix"
              ? streamUrl(songId)
              : stemUrl(songId, source === "music" ? "no_vocals" : "vocals");
        }
      }
      // A seek queued for an earlier source must not land on this one (stem switch, then Next).
      if (restoreSeek) audio.removeEventListener("loadedmetadata", restoreSeek);
      restoreSeek = null;
      if (src) audio.src = src;
      else audio.removeAttribute("src");
      if (position > 0 && src) {
        const seek = () => {
          if (restoreSeek === seek) restoreSeek = null;
          audio.currentTime = position;
        };
        restoreSeek = seek;
        audio.addEventListener("loadedmetadata", seek, { once: true });
      }
      audio.playbackRate = speed;
      if (song && songData) setMediaSession(song.title, songData);
    }
    if (!loaded || !audio.getAttribute("src")) {
      publishPlayhead(false);
      return;
    }
    const sounding = data.playing && soundsOn(data, DEVICE);
    if (sounding && audio.paused) {
      ensureGraph();
      audio.play().catch(() => {
        if (!audio.paused) return;
        if (mine()) act("pause");
        else if (follows()) callPlayer("leave");
      });
    } else if (!sounding && !audio.paused) audio.pause();
    publishPlayhead(false);
  };

  audio.addEventListener("ended", () => {
    const currentData = loadedOf(store.getState())?.data;
    if (currentData?.sleepUntil === "track") {
      const player = findPlayer(store.getState().tree);
      if (player) {
        call("card.player.setSleepTimer", { cardId: player.id, mode: "off" });
        call("card.player.pause", { cardId: player.id });
      }
      return;
    }
    // The lyrics editor is open (it holds the sync): stay on this song, paused at its end.
    if (syncHeld()) {
      if (mine()) act("pause");
      return;
    }
    if (follows()) return;
    if (currentData?.repeat === "one") {
      seek(0);
      void audio.play();
    } else if (mine()) call(STEP_TOOL, { by: 1, device: DEVICE });
  });
  audio.addEventListener("pause", () => {
    if (!audio.ended && mine() && loadedOf(store.getState())?.data.playing) act("pause");
    if (mine()) publishPlayhead(true);
  });
  audio.addEventListener("play", () => {
    if (loadedOf(store.getState())?.data.playing === false) act("resume");
    if (mine()) publishPlayhead(true);
  });
  audio.addEventListener("playing", () => {
    if (mine()) publishPlayhead(true);
  });
  audio.addEventListener("seeked", () => {
    if (mine()) publishPlayhead(true);
  });
  audio.addEventListener("loadedmetadata", () => {
    if (mine()) publishPlayhead(true);
  });
  audio.addEventListener("ratechange", () => {
    if (mine()) publishPlayhead(true);
  });
  audio.addEventListener("timeupdate", () => {
    const currentData = loadedOf(store.getState())?.data;
    const loop = currentData?.loop;
    if (
      loop?.active &&
      typeof loop.a === "number" &&
      typeof loop.b === "number" &&
      loop.b > loop.a
    ) {
      if (audio.currentTime >= loop.b || audio.currentTime < loop.a - 0.5) {
        seek(loop.a);
      }
    }
    if (scrobbled || !loaded || !audio.duration || !loadedSongId || isLocalSongId(loadedSongId)) {
      return;
    }
    if (audio.currentTime > Math.min(240, audio.duration / 2)) {
      scrobbled = true;
      void scrobble(loadedSongId, true).catch(() => undefined);
    }
  });
  // Playing along (together mode): once a second this page steers its audio to the leader's
  // playhead: a seek when it is far off, a slightly faster or slower rate when it is near. A
  // leader whose page is gone for a few seconds is replaced by this page.
  let leaderGone = 0;
  setInterval(() => {
    const now = loadedOf(store.getState());
    if (!now || !follows() || syncHeld()) {
      leaderGone = 0;
      return;
    }
    const present = connectedDevices();
    leaderGone = present !== null && !present.includes(now.data.device ?? "") ? leaderGone + 1 : 0;
    if (leaderGone >= 4) {
      leaderGone = 0;
      callPlayer("lead");
      return;
    }
    const anchor = getRemotePlayhead();
    if (!now.data.playing || !anchor?.playing || anchor.songId !== loadedSongId) return;
    if (audio.readyState < 1) return;
    if (audio.paused && !audio.ended) void audio.play().catch(() => undefined);
    const speed = now.data.speed ?? 1;
    const off = interpolatedPlayhead(loadedSongId) - audio.currentTime;
    if (Math.abs(off) > 0.35) {
      audio.currentTime = Math.max(0, audio.currentTime + off);
      audio.playbackRate = speed;
    } else audio.playbackRate = Math.abs(off) > 0.04 ? speed * (off > 0 ? 1.04 : 0.96) : speed;
  }, 1000);
  let lastSentHitMs = 0;
  setInterval(() => {
    const currentData = loadedOf(store.getState())?.data;
    if (mine() && currentData?.playing && !audio.paused) publishPlayhead(false);
    if (!currentData?.playing || typeof currentData.sleepUntil !== "number") return;
    const diff = currentData.sleepUntil - Date.now();
    if (diff <= 0) {
      const player = findPlayer(store.getState().tree);
      if (player) {
        call("card.player.setSleepTimer", { cardId: player.id, mode: "off" });
        call("card.player.pause", { cardId: player.id });
      }
      audio.volume = currentData.volume;
    } else if (diff <= 10000 && diff > 0) {
      audio.volume = currentData.volume * (diff / 10000);
    }
  }, 1000);
  setInterval(() => {
    if (!mine() || audio.paused || !getAnalyser() || !motionWanted()) return;
    const ms = performance.now();
    readAudio(ms);
    const spec = levels(16, ms / 1000).v;
    const inst = instruments(ms / 1000);
    const stereo = stereoInfo();
    const hitMs = getLastHitMs();
    const hit = hitMs > lastSentHitMs;
    if (hit) lastSentHitMs = hitMs;
    const q = (value: number) => Math.round(value * 100) / 100;
    postMotion({
      d: DEVICE,
      b: q(features.bass),
      m: q(features.mid),
      h: q(features.high),
      p: q(features.beat),
      k: hit,
      t: q(features.tone),
      ...(stereo.isStereo ? { w: q(stereo.width), a: q(stereo.pan) } : {}),
      v: Array.from(spec, (val) => Math.round(val * 100)),
      i: Array.from(inst.level, (val) => Math.round(val * 100)),
      o: Array.from(inst.onset),
      ib: inst.best ? INSTRUMENTS.indexOf(inst.best) : -1,
    });
  }, 55);
  if ("mediaSession" in navigator) {
    navigator.mediaSession.setActionHandler("play", () => {
      act("resume");
    });
    navigator.mediaSession.setActionHandler("pause", () => {
      act("pause");
    });
    navigator.mediaSession.setActionHandler("nexttrack", () => {
      call(STEP_TOOL, { by: 1, device: DEVICE });
    });
    navigator.mediaSession.setActionHandler("previoustrack", () => {
      call(STEP_TOOL, { by: -1, device: DEVICE });
    });
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (details.seekTime !== undefined) seek(details.seekTime);
    });
  }
  watchPlayhead({
    onClock: ({ serverAt }) => {
      updateClockOffset(serverAt);
    },
    onPlayhead: (event) => {
      if (event.device !== DEVICE) {
        setRemotePlayhead(event);
        if (!event.playing) clearRemoteMotion();
      }
    },
    onMotion: (event) => {
      if (event.d !== DEVICE) setRemoteMotion(event);
    },
    onSeek: (event) => {
      if (
        !syncHeld() &&
        event.targetDevice === DEVICE &&
        mine() &&
        (!event.songId || event.songId === loadedSongId)
      ) {
        audio.currentTime = Math.max(0, event.position);
        publishPlayhead(true);
      }
    },
  });
  window.addEventListener("pagehide", () => {
    publishPlayhead(true);
  });
  // The first load waits for the service's playhead (2 s at most): it holds this device's last
  // position, and a load before it would start the song at 0 and publish that over it.
  const start = () => {
    store.subscribe(apply);
    subscribeSession(() => {
      loaded = null;
      apply();
    });
    subscribeLocalAudio((changedSongId) => {
      if (changedSongId === null || changedSongId === loadedSongId) {
        loaded = null;
        apply();
      }
    });
    subscribeLocalStems((changedSongId) => {
      if (changedSongId === null || changedSongId === loadedSongId) {
        loaded = null;
        apply();
      }
    });
    // Global keyboard playback shortcuts (safely ignored inside text inputs / editable fields).
    let unmutedVolume = 1;
    window.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const now = loadedOf(store.getState());
      const player = findPlayer(store.getState().tree);
      if (!now || !player) return;

      if (event.code === "Space" && !syncHeld()) {
        if (target?.tagName === "BUTTON" || target?.tagName === "A") return;
        event.preventDefault();
        act(now.data.playing ? "pause" : "resume");
      } else if (event.key === "m" || event.key === "M") {
        event.preventDefault();
        const cur = now.data.volume;
        if (cur > 0.001) {
          unmutedVolume = cur;
          void tools.callTool("card.player.setVolume", { cardId: player.id, value: 0 }, "ui");
        } else {
          void tools.callTool(
            "card.player.setVolume",
            { cardId: player.id, value: unmutedVolume > 0.05 ? unmutedVolume : 0.8 },
            "ui",
          );
        }
      } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !syncHeld()) {
        const delta = (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 15 : 5);
        event.preventDefault();
        const dur = getTrackDuration();
        const next = Math.max(0, dur > 0 ? Math.min(dur, getPlayheadTime() + delta) : getPlayheadTime() + delta);
        seek(next);
      } else if (event.key === "[" || event.key === "]") {
        event.preventDefault();
        const curSpeed = now.data.speed ?? 1;
        const step = event.key === "]" ? 0.05 : -0.05;
        const nextSpeed = Math.round(Math.max(0.5, Math.min(2, curSpeed + step)) * 100) / 100;
        void tools.callTool("card.player.setSpeed", { cardId: player.id, value: nextSpeed }, "ui");
      }
    });
    apply();
  };
  void Promise.race([
    fetchPlayhead(),
    new Promise<null>((resolve) => {
      setTimeout(() => {
        resolve(null);
      }, 2000);
    }),
  ])
    .then((result) => {
      if (!result) return;
      updateClockOffset(result.serverAt, result.rttMs);
      const held = result.playhead;
      if (!held) return;
      if (held.device !== DEVICE) setRemotePlayhead(held);
      else if (held.songId !== null && held.position > 0 && held.position < held.duration - 1)
        resume = { songId: held.songId, position: held.position };
    })
    .catch(() => undefined)
    .finally(start);
}

const command = userCall;

let followed: WorkspaceStore | null = null;

/** The id of the player card of the workspace the engine follows; null before the mount booted. */
function boundPlayer(): string | null {
  return (followed && findPlayer(followed.getState().tree)?.id) ?? null;
}

/**
 * The player commands a view's own buttons run. A view's `ctx.call` reaches only the shell's
 * provision tools (ChloroFilOS spec 03-views §1.4), so the buttons act as the user through the
 * mount's registry, exactly as the card menu, the palette and the media keys do.
 */
export const playerCommands = {
  play: (song: string, mode: "now" | "next" | "last" = "now") => {
    command(PLAY_TOOL, { song, mode, device: DEVICE });
  },
  /** With `play`, `songs` replace the queue and the one at `start` plays; else they are added. */
  enqueue: (songs: string[], play: boolean, start = 0) => {
    command(ENQUEUE_TOOL, { songs, play, start, device: DEVICE });
  },
  playEntry: (entry: string, song: string) => {
    const player = boundPlayer();
    if (player) command("card.player.playEntry", { cardId: player, entry, song, device: DEVICE });
  },
  remove: (entry: string) => {
    command(REMOVE_TOOL, { entry });
  },
  clear: () => {
    command(CLEAR_TOOL, {});
  },
  step: (by: 1 | -1) => {
    command(STEP_TOOL, { by, device: DEVICE });
  },
  toggle: (on: boolean) => {
    command(TOGGLE_TOOL, { on, device: DEVICE });
  },
  playLinks: (card: string) => {
    command(PLAY_LINKS_TOOL, { card, device: DEVICE });
  },
  /** One action of the player card, from another card's view (the stage and sound cards). */
  act: (name: string, args: JsonObject = {}) => {
    const player = boundPlayer();
    if (player) command(`card.player.${name}`, { cardId: player, ...args });
  },
};

/**
 * What the song's view does to its lyric lines as the user: a parent's `ctx` cannot run a child's
 * actions (ChloroFilOS spec 04-facts-query §1.2), so these are the same registry calls the table's
 * cells and the bulk bar make.
 */
export const lineCommands = {
  stamp: (line: string, at: number) => {
    command(`card.${LINE}.stamp`, { cardId: line, at });
  },
  setWords: (lines: string[], words: JsonValue[]) => {
    command(`card.${LINE}.setWords`, { cardIds: lines, words });
  },
  nudgeWord: (line: string, index: number, by: number) => {
    command(`card.${LINE}.nudgeWord`, { cardId: line, index, by });
  },
  setWordStart: (line: string, index: number, at: number) => {
    command(`card.${LINE}.setWordStart`, { cardId: line, index, at });
  },
  nudgeWordEnd: (line: string, index: number, by: number) => {
    command(`card.${LINE}.nudgeWordEnd`, { cardId: line, index, by });
  },
  /** A line's start (when not null), text (when not empty) and all its words in one step. */
  setTiming: (
    line: string,
    timing: { start: number | null; text: string; words: readonly WordTiming[] },
  ) => {
    command(`card.${LINE}.setTiming`, {
      cardId: line,
      ...(timing.start !== null ? { start: timing.start } : {}),
      ...(timing.text !== "" ? { text: timing.text } : {}),
      words: timing.words as unknown as JsonValue[],
    });
  },
  /** A music stretch (♪) starting at `start`, at `index` among the lyrics card's lines. */
  addMusicLine: (lyrics: string, start: number, index: number): string | null =>
    createCard({
      parentId: lyrics,
      type: LINE,
      data: { start: Math.round(start * 100) / 100, text: "", music: true, words: [] },
      index,
      title: "Line",
    }),
  acceptWord: (line: string, index: number) => {
    command(`card.${LINE}.acceptWord`, { cardId: line, index });
  },
  accept: (line: string) => {
    command(`card.${LINE}.accept`, { cardId: line });
  },
  /**
   * Takes a line out: into the trash when the workspace has one (the framework deletes for good
   * only from a bin), else deleted (undo brings it back). Whether it went.
   */
  delete: (line: string): boolean =>
    userCallSync("workspace.card.trash", { cardId: line }) !== null ||
    userCallSync("workspace.card.delete", { cardId: line }) !== null,
  /** Moves one line, and its words, by seconds. */
  shift: (line: string, by: number) => {
    command(`card.${LINE}.shift`, { cardIds: [line], by });
  },
  /** Removes a line's time. */
  clear: (line: string) => {
    command(`card.${LINE}.setStart`, { cardId: line, value: "" });
  },
  setText: (line: string, value: string) => {
    command(`card.${LINE}.setText`, { cardId: line, value });
  },
};

/** What an album's view does to its songs as the user: record a song's analysis on its card. */
export const songCommands = {
  setAnalysis: (song: string, analysis: JsonValue) => {
    command(`card.${SONG}.setAnalysis`, { cardId: song, analysis });
  },
  setCue: (song: string, slot: number, at: number) => {
    command(`card.${SONG}.setCue`, { cardId: song, slot, at });
  },
  setRaag: (song: string, raag: JsonValue) => {
    command(`card.${SONG}.setRaag`, { cardId: song, raag });
  },
};

/**
 * Starts the engine on a mounted workspace: registers the player tools and follows the player
 * card, as soon as the mount has booted. A reload never resumes by itself: the stored state may
 * say "playing", but the browser refuses to play without a gesture, and the engine then pauses
 * the card.
 */
export function connectPlayer(
  mount: ChlorofilMount,
  onReady?: (store: WorkspaceStore, commands: CommandRegistry) => void,
): void {
  const wait = setInterval(() => {
    const { store, commands } = mount;
    if (!store || !commands) return;
    clearInterval(wait);
    bindWorkspace(store, commands);
    registerPlayerTools(commands);
    registerPlayerCommands(DEVICE);
    followed = store;
    follow(store, commands);
    onReady?.(store, commands);
  }, 50);
}
