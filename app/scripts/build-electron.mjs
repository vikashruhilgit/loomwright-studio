#!/usr/bin/env node
// Builds the Electron main process and the preloads (dist-electron/main.cjs,
// preload.cjs, find-preload.cjs and floating-preload.cjs) with Vite's SSR build. All are CommonJS: a
// sandboxed preload cannot be an ES module. `electron` and Node's built-ins
// stay external; `ws` (a runtime dependency) is loaded from node_modules.
// Everything else goes in, because the packaged app has no copy of it beside it.
// If anything is left out all the same, the build fails: that app wouldn't start.
import { fileURLToPath } from "node:url";
import { build } from "vite";

const OUTSIDE = ["electron", "ws", /^node:/];
const root = fileURLToPath(new URL("..", import.meta.url));

for (const [index, entry] of ["main", "preload", "find-preload", "floating-preload"].entries()) {
  const { output } = await build({
    configFile: false,
    root,
    logLevel: "warn",
    ssr: { noExternal: true },
    build: {
      outDir: "dist-electron",
      emptyOutDir: index === 0,
      target: "node22",
      minify: false,
      sourcemap: false,
      ssr: `electron/${entry}.ts`,
      rollupOptions: {
        external: OUTSIDE,
        output: { format: "cjs", entryFileNames: `${entry}.cjs` },
      },
    },
  });
  const own = new Set(output.map(({ fileName }) => fileName));
  const missing = output.flatMap((file) => (file.type === "chunk" ? [...file.imports, ...file.dynamicImports] : [])).filter((name) => !own.has(name) && !OUTSIDE.some((known) => (typeof known === "string" ? known === name : known.test(name))));
  if (missing.length > 0) throw new Error(`${entry}.cjs would look for ${missing.join(", ")}, which the packaged app doesn't have`);
}
