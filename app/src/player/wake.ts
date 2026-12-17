/**
 * The screen wake lock: keeps a phone's screen on while the stage is watched. Browsers drop the
 * lock whenever the page is hidden, so it is asked for again on coming back. Where the API is
 * missing (older Safari, plain HTTP) nothing happens.
 */
import { useEffect } from "react";

/** Holds the screen on while `active` and the page is visible. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    // typed as always there, but older browsers and insecure pages lack it
    if (!active || !("wakeLock" in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    let live = true;
    const acquire = () => {
      if (document.visibilityState !== "visible" || (sentinel && !sentinel.released)) return;
      navigator.wakeLock
        .request("screen")
        .then((held) => {
          if (live) sentinel = held;
          else void held.release();
        })
        .catch(() => undefined); // refused: low battery, not allowed
    };
    acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", acquire);
      if (sentinel && !sentinel.released) void sentinel.release();
    };
  }, [active]);
}
