/**
 * The Navidrome card's views: sign-in, who is signed in and the server's version. The password is
 * turned into a Subsonic token in this browser and then forgotten.
 */
import { useEffect, useState } from "react";
import type { FullContext } from "@chlorofil-os/core";
import { ping, playlist, playlists, type ServerInfo, signIn, signOut } from "../subsonic/api";
import { createPlaylist, playlistCardsByNavidromeId, songCardsById } from "../workspace";
import { useSession } from "./hooks";
import { Badge, Button, Notice } from "./ui";

/** The server's answer to `ping` while signed in; `null` before it arrives or when it fails. */
function useServerInfo(): ServerInfo | null {
  const session = useSession();
  const [info, setInfo] = useState<ServerInfo | null>(null);
  useEffect(() => {
    let live = true;
    setInfo(null);
    if (session) {
      ping()
        .then((answer) => live && setInfo(answer))
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [session]);
  return info;
}

/** Tile: signed in or not, and as whom. */
export function ServerThumbnail() {
  const session = useSession();
  const info = useServerInfo();
  if (!session) return <Badge tone="warning">Sign in to play</Badge>;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-sm">
      <Badge tone="success">{info?.serverVersion?.split(" ")[0] ?? "Navidrome"}</Badge>
      <span className="truncate">{session.user}</span>
    </div>
  );
}

function SignInForm() {
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = "rounded-md border border-input bg-background px-3 py-1.5 text-sm";
  return (
    <form
      className="flex max-w-sm flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        signIn(user.trim(), password)
          .catch((cause: unknown) =>
            setError(cause instanceof Error ? cause.message : "Sign-in failed"),
          )
          .finally(() => setBusy(false));
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        Navidrome user
        <input
          value={user}
          autoComplete="username"
          onChange={(event) => setUser(event.target.value)}
          className={field}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Password
        <input
          type="password"
          value={password}
          autoComplete="current-password"
          onChange={(event) => setPassword(event.target.value)}
          className={field}
        />
      </label>
      {error && <Notice tone="danger">{error}</Notice>}
      <button
        type="submit"
        disabled={busy || !user.trim() || !password}
        className="self-start rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
      >
        {busy ? "Signing in…" : "Sign in"}
      </button>
      <p className="text-xs text-muted-foreground">
        Your password stays in this page: only a salted token made from it is kept, in this browser.
      </p>
    </form>
  );
}

/**
 * Makes a playlist card for every Navidrome playlist that has none yet, with a link to each of its
 * songs that is a card (songs of albums not opened yet have no card and are left out). Returns
 * what to tell the user.
 */
async function importPlaylists(): Promise<string> {
  const held = playlistCardsByNavidromeId();
  const cards = songCardsById();
  let made = 0;
  let skipped = 0;
  for (const item of await playlists()) {
    if (held.has(item.id)) continue;
    const entries = (await playlist(item.id)).entry ?? [];
    const songs = entries.flatMap((entry) => {
      const card = cards.get(entry.id);
      if (card === undefined) skipped += 1;
      return card === undefined ? [] : [card];
    });
    if (createPlaylist(item.name, songs, item.id)) made += 1;
  }
  if (made === 0) return "No new playlists in Navidrome";
  const left =
    skipped > 0
      ? `; ${String(skipped)} songs have no card yet (open their albums, then import again)`
      : "";
  return `${String(made)} playlists imported${left}`;
}

/** Full view: the sign-in form, or the session and the server. */
export function ServerFull({ ctx }: { ctx: FullContext }) {
  const session = useSession();
  const [importing, setImporting] = useState(false);
  const info = useServerInfo();
  if (!session) return <SignInForm />;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="success">Signed in</Badge>
        <span className="font-medium">{session.user}</span>
      </div>
      <p className="text-muted-foreground">
        {info
          ? `Navidrome ${info.serverVersion ?? ""} · Subsonic API ${info.version}`
          : "Checking the server…"}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={importing}
          onClick={() => {
            setImporting(true);
            importPlaylists()
              .then((text) => ctx.notify({ level: "success", text }))
              .catch((cause: unknown) => {
                ctx.reportError(cause);
              })
              .finally(() => {
                setImporting(false);
              });
          }}
        >
          {importing ? "Importing…" : "Import playlists from Navidrome"}
        </Button>
        <Button onClick={signOut}>Sign out</Button>
      </div>
    </div>
  );
}
