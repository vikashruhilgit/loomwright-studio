// The renderer's build (`vite build` -> dist/). The main process and the
// preload are built separately by scripts/build-electron.mjs.
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { selfStop } from "../scripts/vitest-self-stop/plugin.mts";

export default defineConfig({
  // Relative asset paths: the packaged app loads dist/index.html from disk.
  base: "./",
  // `selfStop` acts in vitest only: a stuck or abandoned test run ends itself.
  plugins: [react(), selfStop()],
  build: { outDir: "dist", emptyOutDir: true },
});
