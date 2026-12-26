import { defineConfig } from "vitest/config";
import { selfStop } from "../scripts/vitest-self-stop/plugin.mts";
export default defineConfig({ plugins: [selfStop()], test: { setupFiles: ["./test/setup-no-real-notifier.ts", "./test/setup-git-no-background-maintenance.ts", "./test/setup-no-leaked-children.ts"] } });
