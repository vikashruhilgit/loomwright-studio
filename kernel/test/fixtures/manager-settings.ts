// A crew member's own settings file (`config/agents/<id>.json`) for a project Manager in a test, so its sessions'
// permission check and the kernel's grant check read the same `allowedTools` a real charter writes.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { agentSettingsPath } from "../../src/agents/settings.js";
import { MANAGER_ANSWER_TOOLS } from "../../src/automate/question-routing.js";

/** Write `id`'s settings, granting `allowedTools` (by default Read and the three answer tools, as Wright's offer drafts). */
export function writeManagerSettings(dataDir: string, id: string, allowedTools: readonly string[] = ["Read", ...MANAGER_ANSWER_TOOLS]): string {
  const file = agentSettingsPath(dataDir, id);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools, allowedBashPrefixes: [] } }, null, 2)}\n`);
  return file;
}
