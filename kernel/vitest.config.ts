import { defineConfig } from "vitest/config";
export default defineConfig({ test: { setupFiles: ["./test/setup-no-real-notifier.ts", "./test/setup-git-no-background-maintenance.ts", "./test/setup-no-leaked-children.ts"] } });
