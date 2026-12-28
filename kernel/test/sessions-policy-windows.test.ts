// The safety gate and Windows' names (D238). Two promises:
//
// 1. What only Windows writes (PowerShell, `gh.exe`, `C:\…`, `/mnt/c`) is refused or held, never let through unread.
// 2. The gate only gets stricter. `fixtures/gate-answers.json.gz` holds each distinct call the kernel's own tests made to
//    the gate on 2026-12-28 at commit 192c06b7, before it knew these names, with the answer it gave then (3,994 of the
//    90,474 calls: the rest differ only in the policy, and were replayed once with the same result; 6 over 9 KB are left
//    out). Temporary folders and names are replaced. No answer may turn looser. One that turns stricter on purpose is
//    listed in `STRICTER_SINCE`, so a reviewer sees it.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { AVATAR_HUES, AVATAR_SHAPES } from "../src/agents/types.js";
import { validateCharter } from "../src/agents/charter-files.js";
import { decideToolUse } from "../src/sessions/index.js";
import { githubCliDecision } from "../src/sessions/draft-mode.js";
import { classifyToolCall, neverCategoriesAdmitted } from "../src/sessions/policy.js";
import type { RailContext, ToolCallClass } from "../src/sessions/policy.js";
import { readScopeVerdict } from "../src/sessions/read-scope.js";
import type { ToolPolicy } from "../src/sessions/index.js";
import { programName, unreadableFolder } from "../src/sessions/windows-names.js";

const ctx: RailContext = { dataDir: "/home/sam/.studio", homeDir: "/home/sam", cwd: "/home/sam/code/app" };
const TOOLS = ["Read", "Write", "Edit", "NotebookEdit", "Glob", "Grep", "PowerShell", "Monitor"];

/** What a session with `prefix` allowed gets for `command`: the policy's refusal, else the rail's class. */
function run(command: string, prefix = command.split(" ")[0] as string, more: Partial<ToolPolicy> = {}): string {
  const d = decideToolUse({ allowedTools: TOOLS, allowedBashPrefixes: [prefix], ...more }, "Bash", { command });
  return d.decision === "deny" ? `deny ${d.reason}` : show(classifyToolCall("Bash", { command }, ctx));
}
const file = (tool: string, input: Record<string, unknown>): string => show(classifyToolCall(tool, input, ctx));
const show = (c: ToolCallClass): string => (c.kind === "deny" ? `deny ${c.reason}` : c.kind === "outward" ? `hold ${c.action}` : "runs");

describe("a program is read by its name, however Windows spells it", () => {
  it.each([
    ["gh", "gh"], ["/usr/bin/gh", "gh"], ["GH.EXE", "gh"], ["C:\\tools\\gh.cmd", "gh"], ["C:gh.exe", "gh"], ["gh.exe.", "gh"], ["git.bat", "git"],
    ["studio.ps1", "studio"], ["script.sh", "script.sh"], ["node", "node"], [".exe", ".exe"],
  ])("%s is %s", (word, name) => expect(programName(word)).toBe(name));

  it.each([
    ["gh.exe pr merge 1", "deny merge_blocked"],
    ["GH.CMD pr merge 1", "deny merge_blocked"],
    ["/mnt/tools/gh.exe pr merge 1", "deny merge_blocked"],
    ["gh.exe pr create --fill", "hold gh pr create"],
    ["gh.exe pr list", "runs"],
    ["git.exe push origin main", "hold git push"],
    ["git.exe status", "runs"],
    ["studio.exe approve 1 once", "deny approval_decision_blocked"],
    ["studio.cmd away off", "deny away_setting_blocked"],
    ["studio.exe resume", "deny pause_release_blocked"],
    ["studio.exe memory", "deny memory_delete_blocked"],
  ])("%s: %s", (command, answer) => expect(run(command)).toBe(answer));

  it("counts as gh for a member who uses GitHub through the kernel, and for the never list", () => {
    const policy: ToolPolicy = { allowedTools: [], allowedBashPrefixes: ["gh.exe pr"], connectors: ["github"] };
    expect(githubCliDecision(policy, "Bash", { command: "gh.exe pr list" })).toEqual({ kind: "deny" });
    expect(neverCategoriesAdmitted(policy)).toEqual(neverCategoriesAdmitted({ allowedTools: [], allowedBashPrefixes: ["gh pr"] }));
  });
});

describe("PowerShell and every other Windows shell are refused, whatever a charter allows", () => {
  it.each(["PowerShell", "powershell", "pwsh"])("the tool %s", (tool) => {
    expect(decideToolUse({ allowedTools: [tool], allowedBashPrefixes: [] }, tool, { command: "ls" })).toEqual({ decision: "deny", reason: "windows_shell_blocked" });
  });

  it.each([
    "cmd.exe /c dir", "cmd /c dir", "powershell -Command ls", "PowerShell.exe ls", "pwsh -c ls", "wsl ls", "wsl.exe -e ls", "start x", "wscript a.js", "cscript a.js", "mshta x", "rundll32 x",
    "/mnt/c/Windows/System32/cmd.exe /c dir", "bash.exe -c ls",
    "env powershell ls", "env A=1 cmd /c dir", "timeout 5 powershell.exe ls", "nohup pwsh ls", "xargs -n 1 powershell", "bash -c 'cd x && powershell ls'", "find . -exec powershell.exe {} +",
  ])("%s", (command) => {
    expect(run(command)).toBe("deny windows_shell_blocked");
    const watch = decideToolUse({ allowedTools: TOOLS, allowedBashPrefixes: [command.split(" ")[0] as string] }, "Monitor", { command });
    expect(watch).toEqual({ decision: "deny", reason: "windows_shell_blocked" });
  });

  it.each(["npm start", "npm run start", "env PORT=1 npm start", "env -i npm start", "grep -rn powershell docs", "xargs grep powershell", "echo cmd.exe", "command -v node", "wt list", "bash scripts/start.sh", "bash scripts/run.sh -c powershell", "git commit -m 'drop powershell'"])(
    "%s still runs",
    (command) => expect(run(command)).toBe("runs"),
  );
});

describe("a path only Windows writes is refused, or read as the file it names there", () => {
  it.each([
    ["C:\\code\\app\\a.ts", "deny windows_path_blocked"],
    ["C:/code/app/a.ts", "deny windows_path_blocked"],
    ["//?/C:/code/a.ts", "deny windows_path_blocked"],
    [".git\\hooks\\pre-commit", "deny windows_path_blocked"],
    ["src\\a.ts", "deny windows_path_blocked"],
    ["/mnt/c/code/a.ts", "deny windows_path_blocked"],
    ["/mnt/D", "deny windows_path_blocked"],
    ["../../../../mnt/c/a.ts", "deny windows_path_blocked"],
    [".git./hooks/pre-commit", "hold Write a hooks file"],
    ["GIT~1/hooks/pre-commit", "hold Write a hooks file"],
    ["/home/sam/.studio/studio.db::$DATA", "deny protected_kernel_path"],
    ["/home/sam/.studio./config/x.json", "deny protected_kernel_path"],
    ["src/a.ts", "runs"],
    ["/mnt/cdrom/a.ts", "runs"],
    ["tests/mnt/c/a.ts", "runs"],
    ["notes/10:30.md", "runs"],
    ["a.ts~1", "runs"],
  ])("Write %s: %s", (path, answer) => expect(file("Write", { file_path: path, content: "" })).toBe(answer));

  it("holds the call as it was made", () => {
    const input = { file_path: "GIT~1/hooks/pre-commit", content: "x" };
    expect(classifyToolCall("Write", input, ctx)).toMatchObject({ kind: "outward", payload: { tool: "Write", input } });
  });

  it.each([
    ["Read", { file_path: "/mnt/c/a.txt" }],
    ["Glob", { pattern: "/mnt/c/**" }],
    ["Grep", { pattern: "x", path: "/mnt/c" }],
    ["NotebookEdit", { notebook_path: "D:\\a.ipynb" }],
  ])("%s %j is refused", (tool, input) => expect(file(tool, input)).toBe("deny windows_path_blocked"));

  it.each([
    ["cat /mnt/c/a.txt", "deny windows_path_blocked"],
    ["cat /m?t/c/a.txt", "deny windows_path_blocked"],
    ["cat 'C:\\a.txt'", "deny windows_path_blocked"],
    ["cat --file=C:/a.txt", "deny windows_path_blocked"],
    ["cat ../../../../mnt/c/a.txt", "deny windows_path_blocked"],
    ["cat x | grep y /mnt/c/a.txt", "deny bash_shell_metacharacter"],
    ["cp x '.git\\hooks\\pre-commit'", "hold Bash naming a hooks file"],
    ["cp x '.claude\\settings.json'", "hold Bash naming a settings*.json file"],
    ["cat /mnt/data/a.txt", "runs"],
    ["cat tests/mnt/c/a.txt", "runs"],
    ["ls /mnt", "runs"],
    ["grep '\\d+\\.\\d+' a.txt", "runs"],
    ["sed 's:/a:/b:' a.txt", "runs"],
    ["cat Application\\ Support/a.txt", "runs"],
    ["echo 'the drive is /mnt/c there'", "runs"],
  ])("%s: %s", (command, answer) => expect(run(command)).toBe(answer));

  it("a session already on a Windows drive runs nothing there", () => {
    expect(show(classifyToolCall("Bash", { command: "ls" }, { ...ctx, cwd: "/mnt/c/code" }))).toBe("deny windows_path_blocked");
  });

  it("a run session's own checks can't be passed with a Windows spelling", () => {
    const policy: ToolPolicy = { allowedTools: TOOLS, allowedBashPrefixes: ["git.exe", "git status"], loomwrightScripts: ["automate-next-step.sh"], declaredChecks: [["rm.exe", "-rf", "x"]] };
    for (const command of ["git.exe status", "rm.exe -rf x"]) expect(decideToolUse(policy, "Bash", { command })).toEqual({ decision: "deny", reason: "checkout_confinement" });
    expect(decideToolUse(policy, "Bash", { command: "git status" }).decision).toBe("allow");
    expect(decideToolUse(policy, "Write", { file_path: ".git./config" })).toEqual({ decision: "deny", reason: "checkout_confinement" });
    expect(decideToolUse(policy, "Write", { file_path: ".supervisor\\automate\\r.md" })).toEqual({ decision: "deny", reason: "loomwright_run_state" });
  });
});

describe("a Manager reads only its own projects", () => {
  const scope = { roots: ["/srv/app", "/mnt/c/app"], repos: [] };
  it.each([
    ["Glob", { pattern: "..\\**" }], ["Glob", { pattern: "a\\..\\..\\*" }], ["Glob", { pattern: "../**" }],
    ["Read", { file_path: "C:\\a.txt" }], ["Read", { file_path: "src\\a.txt" }], ["Read", { file_path: "/mnt/c/app/a.txt" }], ["Grep", { pattern: "x", path: "/mnt/c/app" }],
  ])("%s %j is refused", (tool, input) => expect(readScopeVerdict(scope, tool, input, "/srv/app").ok).toBe(false));
  it.each([["Glob", { pattern: "src/**/*.ts" }], ["Glob", { pattern: "a..b/*" }], ["Read", { file_path: "/srv/app/a.txt" }]])("%s %j is read", (tool, input) =>
    expect(readScopeVerdict(scope, tool, input, "/srv/app").ok).toBe(true),
  );
});

describe("a charter can't be saved with a Windows shell", () => {
  const charter = (allowedTools: string[], allowedBashPrefixes: string[]) => ({
    id: "mira", display_name: "Mira", avatar: { shape: AVATAR_SHAPES[0], hue: AVATAR_HUES[0] }, persona: "Reads.", duties: ["Read."], boundaries: [], model: "claude-haiku-4-5", permission_mode: "default",
    tool_policy: { allowedTools, allowedBashPrefixes, never: [] }, workspaces: [],
  });
  const save = (tools: string[], prefixes: string[], stored?: true) => validateCharter(charter(tools, prefixes), { dataDir: "/data", homeDir: "/home/sam", ...(stored === undefined ? {} : { stored }) });

  it("says why, in plain words", () => {
    expect(save(["Read"], ["git status", "npm start", "gh.exe"])).toMatchObject({ ok: true });
    expect(save(["Read", "PowerShell"], [])).toMatchObject({ ok: false, field: "tool_policy.allowedTools.1", message: expect.stringContaining("PowerShell is never a crew member's tool") });
    expect(save(["Read"], ["ls", "cmd.exe /c"])).toMatchObject({ ok: false, field: "tool_policy.allowedBashPrefixes.1", message: expect.stringContaining("starts a Windows shell") });
  });
  it("one saved before this rule still loads (its calls are refused)", () => expect(save(["PowerShell"], ["cmd"], true)).toMatchObject({ ok: true }));
});

describe("a session's folders are plain paths", () => {
  it.each(["C:\\code", "C:/code", "code", "/code\\app", "/mnt/c", "/mnt/c/code", "//mnt/./c/code"])("%s is refused", (folder) => expect(unreadableFolder(folder)).toBeTypeOf("string"));
  it.each(["/home/sam/code", "/Users/sam/My Code", "/mnt/cdrom", "/mnt"])("%s is fine", (folder) => expect(unreadableFolder(folder)).toBeUndefined());
});

describe("nothing the gate refused or held before is let through now", () => {
  /** Calls of the recorded set that are stricter on purpose since: `<tool> <input as JSON>`. */
  const STRICTER_SINCE: readonly string[] = [];
  interface Recorded {
    readonly policies: readonly ToolPolicy[];
    readonly contexts: readonly RailContext[];
    readonly decide: readonly (readonly [number, string, unknown, string])[];
    readonly classify: readonly (readonly [string, unknown, number, string])[];
  }
  const recorded = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/gate-answers.json.gz", import.meta.url))).toString("utf8")) as Recorded;
  const rank = (answer: string): number => (answer.startsWith("deny") ? 2 : answer.startsWith("outward") ? 1 : 0);

  it("answers every recorded call as before, or more strictly where listed", () => {
    const looser: string[] = [];
    const changed: string[] = [];
    const compare = (tool: string, input: unknown, before: string, now: string): void => {
      const call = `${tool} ${JSON.stringify(input)}`;
      if (rank(now) < rank(before)) looser.push(`${call}: ${before} -> ${now}`);
      else if (now !== before && !STRICTER_SINCE.includes(call)) changed.push(`${call}: ${before} -> ${now}`);
    };
    for (const [policy, tool, input, before] of recorded.decide) {
      const d = decideToolUse(recorded.policies[policy] as ToolPolicy, tool, input);
      compare(tool, input, before, `${d.decision} ${d.reason}`);
    }
    for (const [tool, input, context, before] of recorded.classify) {
      const c = classifyToolCall(tool, input, recorded.contexts[context] as RailContext);
      const now = c.kind === "ordinary" ? c.kind : c.kind === "deny" ? `deny ${c.reason}` : `outward ${JSON.stringify([c.action, c.alsoReads ?? [], c.unheld ?? null])}`;
      compare(tool, input, before, now);
    }
    expect(recorded.decide.length + recorded.classify.length).toBeGreaterThan(3900);
    expect(looser).toEqual([]);
    expect(changed).toEqual([]);
  });
});
