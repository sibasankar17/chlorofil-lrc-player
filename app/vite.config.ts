import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Upstream targets proxied in development so the app reaches Navidrome (`/rest`), the audio
 * service (`/lrc-api`, `/lrc-stems`), and the workspace backend (`/lrc-api/chlorofil`)
 * same-origin, matching production reverse-proxy routing.
 */
const NAVIDROME_URL = process.env["NAVIDROME_URL"] ?? "http://127.0.0.1:4533";
const SERVICE_URL = process.env["LRC_SERVICE_URL"] ?? "http://127.0.0.1:8765";
const BACKEND_URL = process.env["LRC_BACKEND_URL"] ?? "http://127.0.0.1:4011";

/**
 * lucide-react's per-icon dynamic imports (the React shell's icon loader), served as they are in
 * dev: pre-bundling them makes some 1,500 chunks on every cold dev-server start.
 */
const ICON_IMPORTS = "lucide-react/dynamicIconImports";

const BASE = process.env["LRC_BASE"] ?? "/lrc/";
const HMR_CLIENT_PORT = Number(process.env["LRC_HMR_CLIENT_PORT"] ?? "") || undefined;
const BEHIND_PROXY = process.env["LRC_BEHIND_PROXY"] === "1";

export default defineConfig({
  plugins: [react()],
  base: BASE,
  build: { target: "es2022", chunkSizeWarningLimit: 1000 },
  optimizeDeps: { exclude: [ICON_IMPORTS] },
  server: {
    host: process.env["LRC_DEV_HOST"] ?? "127.0.0.1",
    port: Number(process.env["LRC_DEV_PORT"] ?? "") || 9100,
    ...(HMR_CLIENT_PORT !== undefined ? { hmr: { clientPort: HMR_CLIENT_PORT } } : {}),
    ...(BEHIND_PROXY ? { allowedHosts: true as const } : {}),
    proxy: {
      "/rest": { target: NAVIDROME_URL, changeOrigin: true },
      "/lrc-api/chlorofil": {
        target: BACKEND_URL,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/lrc-api\/chlorofil/, ""),
      },
      "/lrc-api": {
        target: SERVICE_URL,
        changeOrigin: true,
        ws: true,
        rewrite: (path) => path.replace(/^\/lrc-api/, "/api"),
      },
      "/lrc-stems": { target: SERVICE_URL, changeOrigin: true },
    },
  },
});
