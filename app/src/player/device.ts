/**
 * This page's identity as a place music can sound. The workspace, and so the player card, is
 * shared by every open page (other tabs, the phone); only the page named in the card's `device`
 * plays, and the others show what is playing there. Per tab: kept in `sessionStorage`, so a reload
 * keeps it and a second tab gets its own. The id is random bytes, not `crypto.randomUUID`: the app
 * is served over plain HTTP on the LAN, where that function does not exist. Imports nothing.
 */
const KEY = "lrc-cards:device";

function read(): string {
  const held = sessionStorage.getItem(KEY);
  if (held) return held;
  const made = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  sessionStorage.setItem(KEY, made);
  return made;
}

export const DEVICE = read();
