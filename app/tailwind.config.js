import { join } from "node:path";
import chlorofilPreset, { chlorofilContent } from "@chlorofil-os/react/tailwind-preset";

/**
 * The `chlorofil` preset from `@chlorofil-os/react` holds everything themable (tokens, font
 * stack); this config adds the app's files and the package's (`chlorofilContent`), whose classes
 * the shell uses.
 *
 * @type {import('tailwindcss').Config}
 */
export default {
  presets: [chlorofilPreset],
  content: [
    join(import.meta.dirname, "index.html"),
    join(import.meta.dirname, "src/**/*.{ts,tsx}"),
    ...chlorofilContent,
  ],
  theme: {
    extend: {
      /*
       * Lyrics come in Latin, Devanagari and Odia script: after the preset's stack, the fonts that
       * carry those scripts on Android and Linux (Noto) and on Windows (Nirmala UI).
       */
      fontFamily: {
        sans: [
          ...chlorofilPreset.theme.extend.fontFamily.sans,
          "Noto Sans Devanagari",
          "Noto Sans Oriya",
          "Nirmala UI",
        ],
      },
    },
  },
};
