/**
 * `server`: the Navidrome connection card, one per workspace. Its data is empty: the session lives
 * in this browser only (a salted token, never the password), and everything shown is live.
 */
import type { CardTypeDef } from "@chlorofil-os/core";
import { fromReact } from "@chlorofil-os/react";
import { ServerFull, ServerThumbnail } from "../views/ServerViews";

export type ServerData = Readonly<Record<string, never>>;

import { SERVER } from "./names";

export const serverType: CardTypeDef<ServerData> = {
  type: SERVER,
  label: "Navidrome",
  icon: { name: "server" },
  defaultData: () => ({}),
  isValid: (data): data is ServerData =>
    typeof data === "object" && data !== null && !Array.isArray(data),
  acceptsChildren: false,
  singleton: true,
  controls: { share: "never", copy: "never" },
  display: { number: false, recommendedActions: false },
  tileSpan: { cols: 1, rows: 1 },
  suggestTitle: () => "Navidrome",
  summarize: () => ({ text: "Sign-in and server" }),
  describe: () => "The Navidrome server: sign-in and its version",
  views: { thumbnail: fromReact(ServerThumbnail), full: fromReact(ServerFull) },
};
