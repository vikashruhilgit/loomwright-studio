// D143: the fixed list of what the kernel looks for on this Mac. Mechanism only (invariant 1): finding something turns
// nothing on, and the owner picks from what is listed. Every name here is a constant: no owner text, file or tool output
// ever reaches the shell script `machine.ts` builds from it.
//
// `kind` says what Studio can do with a found AI tool, as checked on 2026-12-18 (docs/evidence/integrations-providers-plan-2026-12-18.md §2):
//   - `anthropic`: runs Studio's sessions (the Agent SDK drives Claude only);
//   - `routed`: Loomwright can route its review and edit steps to it (its `provider-<name>.sh` table), never a Studio session;
//   - `listed`: detected and listed only (Ollama: no Loomwright provider file).
// `login` names the CLI's own read-only login check, read by exit code or one JSON field, never printed or kept:
//   - `claude-auth-status`: `claude auth status`, JSON `loggedIn`;
//   - `gh-auth-status`: `gh auth status`, exit 0 = logged in (its output is never read);
//   - `null`: no check in this reading. Grok's and Cursor's sign-ins are asked for apart, on request (`sign-ins.ts`, D201).

export type DetectKind = "anthropic" | "routed" | "listed" | "tool";
export type LoginCheck = "claude-auth-status" | "gh-auth-status";

export interface DetectCli {
  /** Stable id, also the binary's name. Matches `SHELL_SAFE_CLI_ID`, enforced at module load (`assertShellSafe`). */
  readonly id: string;
  /** The words the app shows. */
  readonly name: string;
  readonly kind: DetectKind;
  /** The arguments that print the version on the first line. */
  readonly versionArgs: readonly string[];
  readonly login: LoginCheck | null;
}

const CLIS: readonly DetectCli[] = [
  { id: "claude", name: "Claude", kind: "anthropic", versionArgs: ["--version"], login: "claude-auth-status" },
  { id: "grok", name: "Grok", kind: "routed", versionArgs: ["--version"], login: null },
  { id: "codex", name: "Codex", kind: "routed", versionArgs: ["--version"], login: null },
  { id: "gemini", name: "Gemini", kind: "routed", versionArgs: ["--version"], login: null },
  { id: "cursor-agent", name: "Cursor agent", kind: "routed", versionArgs: ["--version"], login: null },
  { id: "copilot", name: "Copilot", kind: "routed", versionArgs: ["--version"], login: null },
  { id: "ollama", name: "Ollama", kind: "listed", versionArgs: ["--version"], login: null },
  { id: "gh", name: "GitHub CLI", kind: "tool", versionArgs: ["--version"], login: "gh-auth-status" },
  { id: "docker", name: "Docker", kind: "tool", versionArgs: ["--version"], login: null },
  { id: "aws", name: "AWS CLI", kind: "tool", versionArgs: ["--version"], login: null },
  { id: "gcloud", name: "Google Cloud CLI", kind: "tool", versionArgs: ["--version"], login: null },
  { id: "az", name: "Azure CLI", kind: "tool", versionArgs: ["--version"], login: null },
  { id: "git", name: "Git", kind: "tool", versionArgs: ["--version"], login: null },
  { id: "node", name: "Node.js", kind: "tool", versionArgs: ["--version"], login: null },
];

export const DETECT_CLIS: readonly DetectCli[] = Object.freeze(CLIS.map((c) => Object.freeze({ ...c, versionArgs: Object.freeze([...c.versionArgs]) })));

/**
 * Environment variable NAMES whose presence the probe reports, read in the owner's login shell. Only "set or not" ever
 * leaves the shell: the probe sends each value to /dev/null (`printenv NAME >/dev/null`).
 */
export const DETECT_ENV_NAMES: readonly string[] = Object.freeze([
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "AWS_PROFILE",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "XAI_API_KEY",
  "CURSOR_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
]);

/** The one shape a name may have to be written into the probe script unquoted: a single word, no shell syntax. */
export const SHELL_SAFE_CLI_ID = /^[a-z][a-z0-9-]*$/;
export const SHELL_SAFE_ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

/**
 * `machine.ts` writes every CLI id and env name into a shell script unquoted, so the rule above is enforced here, at
 * module load, not only stated: an entry with a space, `;`, `$()` or a backtick throws before any probe can run, and
 * the kernel's own tests (which load this module) fail on it.
 */
export function assertShellSafe(ids: readonly string[], envNames: readonly string[]): void {
  for (const id of ids) if (!SHELL_SAFE_CLI_ID.test(id)) throw new Error(`detect catalog: CLI id ${JSON.stringify(id)} is not one shell-safe word (${SHELL_SAFE_CLI_ID})`);
  for (const name of envNames) if (!SHELL_SAFE_ENV_NAME.test(name)) throw new Error(`detect catalog: env name ${JSON.stringify(name)} is not one shell-safe word (${SHELL_SAFE_ENV_NAME})`);
}
assertShellSafe(
  DETECT_CLIS.map((c) => c.id),
  DETECT_ENV_NAMES,
);

/** Credential files whose existence (never content) the probe reports, relative to the home folder. */
export const DETECT_FILES: readonly { readonly id: string; readonly name: string; readonly path: string }[] = Object.freeze([
  { id: "aws-config", name: "AWS config", path: ".aws/config" },
  { id: "gcloud-adc", name: "Google Cloud application default credentials", path: ".config/gcloud/application_default_credentials.json" },
].map((f) => Object.freeze(f)));

/**
 * MCP client configs whose server NAMES (never their commands, URLs or env) are listed, relative to the home folder.
 * `macOnly`: on Windows the kernel can't see that app's files, so it is left out rather than read as missing.
 */
export const DETECT_MCP_SOURCES: readonly { readonly id: string; readonly name: string; readonly path: string; readonly projects: boolean; readonly macOnly?: boolean }[] = Object.freeze([
  { id: "claude-cli", name: "Claude command line", path: ".claude.json", projects: true },
  { id: "claude-desktop", name: "Claude desktop", path: "Library/Application Support/Claude/claude_desktop_config.json", projects: false, macOnly: true },
  { id: "cursor", name: "Cursor", path: ".cursor/mcp.json", projects: false },
  { id: "gemini", name: "Gemini CLI", path: ".gemini/settings.json", projects: false },
].map((s) => Object.freeze(s)));

/** Desktop apps whose presence hints a connector may be wanted. Looked for on the Mac only: the kernel can't see Windows' apps. */
export const DETECT_APPS: readonly { readonly id: string; readonly name: string }[] = Object.freeze(
  ["Linear", "Notion", "Slack", "Docker", "Ollama", "LM Studio", "Cursor", "ChatGPT", "Claude"].map((name) =>
    Object.freeze({ id: name.toLowerCase().replace(/\s+/g, "-"), name }),
  ),
);
