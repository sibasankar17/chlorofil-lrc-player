/** React bindings of the page-level stores: the session, the audio element and its playhead. */
import { useEffect, useState, useSyncExternalStore } from "react";
import { audio, getLoadedSongId, getPlayheadTime, getTrackDuration } from "../player/engine";
import { subscribeRemotePlayhead } from "../player/playhead";
import { getSession, subscribeSession } from "../subsonic/api";

export const useSession = () => useSyncExternalStore(subscribeSession, getSession);

const AUDIO_EVENTS = ["play", "pause", "loadstart", "emptied", "durationchange", "ended"] as const;

function subscribeAudio(listener: () => void): () => void {
  for (const name of AUDIO_EVENTS) audio.addEventListener(name, listener);
  const offRemote = subscribeRemotePlayhead(listener);
  return () => {
    for (const name of AUDIO_EVENTS) audio.removeEventListener(name, listener);
    offRemote();
  };
}

/** The Navidrome id of the song the audio element has loaded, and whether it is sounding. */
export function useAudio(): { songId: string | null; playing: boolean; duration: number } {
  const key = useSyncExternalStore(subscribeAudio, () =>
    [getLoadedSongId() ?? "", audio.paused ? "0" : "1", getTrackDuration()].join("\n"),
  );
  const [songId = "", playing, duration] = key.split("\n");
  return { songId: songId || null, playing: playing === "1", duration: Number(duration) };
}

/**
 * `pick(playheadTime)` re-evaluated every animation frame (local `<audio>` when playing here, or
 * interpolated remote time when following another device); the component re-renders only when the
 * picked value changes, not on every frame.
 */
export function usePlayhead<T>(pick: (time: number) => T): T {
  const [value, setValue] = useState(() => pick(getPlayheadTime()));
  useEffect(() => {
    let frame = requestAnimationFrame(function tick() {
      setValue((previous) => {
        const next = pick(getPlayheadTime());
        return Object.is(previous, next) ? previous : next;
      });
      frame = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [pick]);
  return value;
}
