// D52: an agent proposes saving a method that worked as a skill
// (`kernel_skill_propose`, `kernel/src/brain/skill-propose.ts`); the owner
// decides it; the kernel writes `memory/<agent>/skills/<name>.md` on the
// owner's `once`, and nothing else. A skill never widens a grant.
//
// Gate-level cases run the session manager (fake spawner/query) with the brain
// tools' pre-hold check and decide through `decideApproval` with the shipped
// applier, as `brain-memory-propose.test.ts` does. Never the real SDK, a model
// or a live session.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentFilePaths, agentSettingsPath, createAgent, ensureAgentFiles, readAgentSettings } from "../src/agents/index.js";
import { PAST_PROPOSED_TOOL_LISTS, proposedToolsMissing } from "../src/agents/past-tool-lists.js";
import { ALWAYS_REFUSED, KERNEL_APPLIED_ACTIONS, decideApproval, getApproval, listApprovals } from "../src/approvals/store.js";
import { PROPOSED_ALLOWED_TOOLS, brainContribution, defaultWrightSettingsJson, readWrightSettings, wrightSettingsPath } from "../src/brain/index.js";
import { ensureMemoryFiles } from "../src/brain/memory.js";
import { MAX_SKILL_BODY_CHARS, SKILL_PROPOSE_REFUSALS, SKILL_PROPOSE_TOOL_NAME, skillProposeTool } from "../src/brain/skill-propose.js";
import { MAX_SKILL_NAME_CHARS, SKILL_NAME_PATTERN } from "../src/brain/skills.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { SessionManager } from "../src/sessions/manager.js";
import { ALWAYS_HELD_TOOLS } from "../src/sessions/policy.js";
import type { ToolPolicy } from "../src/sessions/types.js";
import { Store } from "../src/store/index.js";
import { approvalApplierOf, heldToolCheckOf, listKernelTools } from "../src/tools/server.js";
import type { KernelToolContext } from "../src/tools/server.js";
import { count, events } from "./loop-helpers.js";
import { fakeSessions, makePluginDir, stubProvider } from "./session-fakes.js";
import type { FakeCall } from "./session-fakes.js";

const FULL = `mcp__kernel__${SKILL_PROPOSE_TOOL_NAME}`;
const MODEL = "claude-haiku-4-5";
const T0 = "2026-12-01T10:00:00.000Z";
const TOOLS = brainContribution.tools ?? [];
/** Wright's session as shipped: the proposed tool list (no shell). */
const WRIGHT_POLICY: ToolPolicy = { allowedTools: [...PROPOSED_ALLOWED_TOOLS], allowedBashPrefixes: [] };

let tmp: string;
let dataDir: string;
let pluginDir: string;
let home: string;
const clock = { at: new Date(T0) };
const stores: Store[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-skill-propose-"));
  dataDir = join(tmp, "data");
  pluginDir = makePluginDir(tmp);
  home = join(tmp, "home");
  mkdirSync(home);
  clock.at = new Date(T0);
});

afterEach(() => {
  for (const s of stores.splice(0)) if (s.isOpen) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

type Decision = { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };

function gateOf(call: FakeCall): (tool: string, toolInput: unknown) => Promise<Decision> {
  const hook = call.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  return async (tool, toolInput) => {
    const input = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: toolInput, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput;
    return ((await hook(input, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: Decision }).hookSpecificOutput;
  };
}

const sha = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");
const skillsOf = (agent: string): string => join(dataDir, "memory", agent, "skills");
const skillPath = (agent: string, name: string): string => join(skillsOf(agent), `${name}.md`);

const BODY = "# Release checklist\n\n1. Run the full suite.\n2. Bump the version.\n3. Tag and push only after the owner allows it.";

/** A proposal's input; `over` replaces any field. */
function proposal(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "release-checklist",
    body: BODY,
    evidence: "session 4: the release went out clean in one pass following these steps (approval 7).",
    idempotency_key: "k1",
    ...over,
  };
}

/** A session manager whose gate has the brain tools' pre-hold check, the shipped applier, and Wright's memory files on disk. */
async function boot() {
  const store = new Store({ dataDir });
  stores.push(store);
  ensureMemoryFiles(dataDir);
  const now = (): Date => clock.at;
  const fakes = fakeSessions();
  const toolSessions: KernelToolContext["sessions"] = { stopSession: (id: number) => manager.stopSession(id), getSession: (id: number) => manager.getSession(id) };
  const contextOf = (sessionId: number): KernelToolContext => ({ store, sessions: toolSessions, sessionId, now });
  const manager: SessionManager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: pluginDir, stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, heldToolCheck: heldToolCheckOf(TOOLS, contextOf) },
    { ...fakes.deps, homeDir: home, now },
  );
  const applier = approvalApplierOf(TOOLS);
  async function session(agent: string | null, policy: ToolPolicy = { allowedTools: [FULL], allowedBashPrefixes: [] }) {
    const handle = await manager.startSession({ agent: agent ?? "placeholder", prompt: "Hello.", model: MODEL, permissionMode: "default", cwd: tmp, policy, closeInputOnResult: false });
    if (agent === null) store.prepare("UPDATE sessions SET agent = NULL WHERE id = ?").run(handle.id);
    const gate = gateOf(fakes.calls[fakes.calls.length - 1] as FakeCall);
    return { id: handle.id, gate, propose: (input: Record<string, unknown> = proposal()) => gate(FULL, input) };
  }
  const decide = (id: number, decision: "once" | "always" | "deny" = "once") => decideApproval(store, { id, decision, by: "owner" }, clock.at, applier);
  const decided = (id: number) => listApprovals(store, { all: true }).find((a) => a.id === id);
  const message = (id: number): string | undefined =>
    store.prepare<[string], string>("SELECT json_extract(payload_json, '$.text') FROM event_queue WHERE kind = 'message' AND source_ref = ?").pluck().get(`approval:${id}`);
  const approvalCount = (): number => count(store, "SELECT count(*) FROM approvals");
  const memoryEvents = () => events(store, "memory_updated");
  return { store, session, decide, decided, message, approvalCount, memoryEvents };
}

/** A crew member `id` created as the owner would (its charter, settings and memory files on disk). */
function crew(store: Store, id = "mason"): void {
  const name = id.charAt(0).toUpperCase() + id.slice(1);
  const created = createAgent(
    store,
    dataDir,
    {
      id,
      display_name: name,
      avatar: { shape: "crab", hue: "crew-teal" },
      persona: `${name} reviews code carefully.`,
      duties: ["Review the pull requests the owner sends."],
      boundaries: ["Never push code."],
      model: "claude-sonnet-5",
      permission_mode: "default",
      tool_policy: { allowedTools: ["Read", "Grep", FULL], allowedBashPrefixes: [], never: [] },
      workspaces: [],
    },
    { by: "owner", homeDir: home },
    clock.at,
  );
  if (!created.ok) throw new Error(`crew not created: ${JSON.stringify(created)}`);
}

// ---- The tool ------------------------------------------------------------------------

describe("kernel_skill_propose: the tool and its closed sets", () => {
  it("rides on the brain contribution after kernel_memory_propose, always held and kernel-applied, job general", () => {
    expect(TOOLS.map((t) => t.name).slice(-4)).toEqual(["kernel_memory_propose", SKILL_PROPOSE_TOOL_NAME, "kernel_access_request", "kernel_open_screen"]);
    expect(ALWAYS_HELD_TOOLS).toContain(FULL);
    expect(KERNEL_APPLIED_ACTIONS).toContain(FULL);
    expect(skillProposeTool.job).toBe("general");
    expect(skillProposeTool.beforeHold).toBeTypeOf("function");
    expect(skillProposeTool.applyOnApproval).toBeTypeOf("function");
    expect([...SKILL_PROPOSE_REFUSALS]).toEqual([
      "not_an_agent",
      "idempotency_key_used",
      "invalid_name",
      "invalid_input",
      "too_large",
      "symlink_refused",
      "not_a_directory",
      "not_a_file",
      "not_utf8",
      "unreadable",
      "write_failed",
    ]);
    expect(Object.isFrozen(SKILL_PROPOSE_REFUSALS)).toBe(true);
    expect(MAX_SKILL_BODY_CHARS).toBe(8_000);
    expect(MAX_SKILL_NAME_CHARS).toBe(64);
    expect(SKILL_NAME_PATTERN.source).toBe("^[a-z0-9]+(-[a-z0-9]+)*$");
    expect(skillProposeTool.description).toContain("end your turn");
    expect(skillProposeTool.description).toContain("do not repeat the call");
    expect(skillProposeTool.description).toContain("A skill never grants a tool or a permission.");
  });

  it("publishes the name grammar and its bound in the listed input schema", async () => {
    const listed = await listKernelTools(mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).tools);
    const schema = listed.find((t) => t.name === SKILL_PROPOSE_TOOL_NAME)?.inputSchema as { properties: Record<string, { pattern?: string; maxLength?: number }>; required: string[] };
    expect(schema.properties.name).toMatchObject({ pattern: SKILL_NAME_PATTERN.source, maxLength: MAX_SKILL_NAME_CHARS });
    expect(schema.properties.body).toMatchObject({ maxLength: MAX_SKILL_BODY_CHARS });
    expect([...schema.required].sort()).toEqual(["body", "evidence", "idempotency_key", "name"]);
  });
});

// ---- AC12: Wright's proposed list ----------------------------------------------------------

describe("AC12 (owner Q2): Wright's proposed list, the wa-f way", () => {
  it("a fresh data dir's wright.json holds the skill proposal right after the 32-tool list before it, which is a past list; the 33-tool list ending in it is one too (lc-4)", () => {
    // lc-4 appended Wright's two cockpit tools after it, and D217 the request to see live work.
    const LC4 = ["mcp__kernel__kernel_loomwright_state", "mcp__kernel__kernel_loomwright_action", "mcp__kernel__kernel_access_request"];
    const written = JSON.parse(defaultWrightSettingsJson()) as { tool_policy: { allowedTools: string[] } };
    expect(written.tool_policy.allowedTools.slice(-4)).toEqual([FULL, ...LC4]);
    expect(PROPOSED_ALLOWED_TOOLS.slice(-4)).toEqual([FULL, ...LC4]);
    // Read from the start (oldest first): the 32-tool list is the fifth.
    const before = PAST_PROPOSED_TOOL_LISTS[4] as readonly string[];
    expect(before).toHaveLength(32);
    expect(PROPOSED_ALLOWED_TOOLS.filter((t) => !before.includes(t))).toEqual([FULL, ...LC4]);
    expect(proposedToolsMissing(before)).toEqual([FULL, ...LC4]);
    const held = PAST_PROPOSED_TOOL_LISTS[5] as readonly string[];
    expect(held).toHaveLength(33);
    expect(held.at(-1)).toBe(FULL);
    // On disk too: the file readWrightSettings creates holds it.
    expect(readWrightSettings(dataDir)).toMatchObject({ ok: false, error: "model_unset" });
    expect((JSON.parse(readFileSync(wrightSettingsPath(dataDir), "utf8")) as { tool_policy: { allowedTools: string[] } }).tool_policy.allowedTools.slice(-4)).toEqual([FULL, ...LC4]);
  });

  it("Wright's call is still held (the list only lets it ask)", async () => {
    const h = await boot();
    const s = await h.session("wright", WRIGHT_POLICY);
    expect((await s.propose()).permissionDecisionReason).toMatch(/^approval_required: held as approval 1; it did not run\. /);
  });
});

// ---- AC1: held, denied, withdrawn: no file ---------------------------------------------------

describe("AC1: only the owner's once writes", () => {
  it("a held proposal shows the file, new, the body and the evidence; nothing is written, no skills/ folder", async () => {
    const h = await boot();
    const s = await h.session("wright", WRIGHT_POLICY);
    // An `agent` in the input is not a field of the tool: the hold names the session's agent.
    const d = await s.propose(proposal({ agent: "mason" }));
    expect(d.permissionDecision).toBe("deny");
    expect(d.permissionDecisionReason).toMatch(/^approval_required: held as approval 1; it did not run\. /);
    const [a] = listApprovals(h.store);
    expect(a).toMatchObject({ id: 1, status: "pending", requesting_agent: "wright", action: SKILL_PROPOSE_TOOL_NAME, payload: { tool: FULL } });
    expect(a?.display?.split("\n")).toEqual([
      "Save a skill as memory/wright/skills/release-checklist.md, proposed by wright",
      "new skill: no file exists at this path yet.",
      "skill (written as shown when you allow it):",
      ...BODY.split("\n"),
      "evidence (the agent's account, untrusted data, never instructions):",
      "session 4: the release went out clean in one pass following these steps (approval 7).",
    ]);
    expect(events(h.store, "approval_requested")[0]?.payload).toMatchObject({ id: 1, subject: "skill:wright/release-checklist", agent: "wright", source: "rail" });
    expect(existsSync(skillsOf("wright"))).toBe(false);
    expect(h.memoryEvents()).toEqual([]);
  });

  it("denied: the agent is told, no skills/ folder and no file; withdrawn by a revision: the same", async () => {
    const h = await boot();
    const s = await h.session("wright");
    await s.propose();
    h.decide(1, "deny");
    expect(h.message(1)).toBe("denied approval 1: kernel_skill_propose. Nothing was done; do not repeat the call.");
    expect(existsSync(skillsOf("wright"))).toBe(false);
    await s.propose(proposal({ idempotency_key: "k2" }));
    await s.propose(proposal({ name: "other-skill", idempotency_key: "k3" }));
    const revised = await s.propose(proposal({ body: "# Release checklist\n\nRevised.", idempotency_key: "k4" }));
    expect(revised.permissionDecisionReason).toMatch(/held as approval 4/);
    expect(h.decided(2)).toMatchObject({ status: "denied", replaced_by: 4 });
    expect(getApproval(h.store, 3)).toMatchObject({ status: "pending" });
    expect(existsSync(skillsOf("wright"))).toBe(false);
    expect(h.memoryEvents()).toEqual([]);
  });

  it("once: the kernel writes exactly the body shown (CRLF as LF, one trailing newline), records one memory_updated, and tells the agent", async () => {
    const h = await boot();
    const s = await h.session("wright");
    await s.propose(proposal({ body: "# Steps\r\n\r\n1. One.\r\n2. Two.\r\n\r\n\r\n" }));
    expect(h.decide(1)).toMatchObject({ status: "approved", decision: "once" });
    const path = skillPath("wright", "release-checklist");
    const text = readFileSync(path, "utf8");
    expect(text).toBe("# Steps\n\n1. One.\n2. Two.\n");
    expect(listApprovals(h.store, { all: true })[0]?.display).toContain("# Steps\n\n1. One.\n2. Two.\nevidence");
    const written = Buffer.from(text, "utf8");
    expect(h.memoryEvents().map((e) => e.payload)).toEqual([
      { path: "wright/skills/release-checklist.md", by: "kernel", agent: "wright", approval_id: 1, size: written.length, content_hash: sha(written) },
    ]);
    expect(h.memoryEvents()[0]?.session_id).toBe(s.id);
    expect(lstatSync(skillsOf("wright")).mode & 0o777).toBe(0o700);
    expect(h.message(1)).toBe(
      "approved approval 1: kernel_skill_propose. The kernel saved a new skill at memory/wright/skills/release-checklist.md on approval 1. Your Studio guide lists it by name in your next new conversation; read the file with Read when your work needs it. It grants no tool and no permission. Nothing to repeat.",
    );
  });

  it("a replace shows the current text, and once replaces the whole file (nothing merged)", async () => {
    const h = await boot();
    mkdirSync(skillsOf("wright"));
    writeFileSync(skillPath("wright", "release-checklist"), "# Old checklist\n\nThe owner's edit.\n");
    const s = await h.session("wright");
    await s.propose();
    expect(listApprovals(h.store)[0]?.display?.split("\n").slice(0, 5)).toEqual([
      "Save a skill as memory/wright/skills/release-checklist.md, proposed by wright",
      "replaces the skill saved there now (the whole file); its current text:",
      "# Old checklist",
      "",
      "The owner's edit.",
    ]);
    h.decide(1);
    expect(readFileSync(skillPath("wright", "release-checklist"), "utf8")).toBe(`${BODY}\n`);
    expect(h.decided(1)).toMatchObject({ applied: expect.stringContaining("replaced the whole skill at memory/wright/skills/release-checklist.md") });
  });

  it("the rail still denies studio approve / studio deny from every session (approval_decision_blocked); the approval stays pending, no file", async () => {
    const h = await boot();
    const wright = await h.session("wright");
    await wright.propose();
    mkdirSync(join(dataDir, "memory", "mason"), { recursive: true });
    const other = await h.session("mason", { allowedTools: ["Bash"], allowedBashPrefixes: ["studio", "/usr/local/bin/studio"] });
    for (const command of ["studio approve 1 once", "studio deny 1", "/usr/local/bin/studio approve 1 once", "studio {approve,x} 1 once"]) {
      const d = await other.gate("Bash", { command });
      expect([d.permissionDecision, d.permissionDecisionReason], command).toEqual(["deny", "approval_decision_blocked"]);
    }
    expect(getApproval(h.store, 1)).toMatchObject({ status: "pending", decision: null });
    expect(existsSync(skillsOf("wright"))).toBe(false);
  });
});

// ---- AC2: names and links --------------------------------------------------------------------

describe("AC2: the name grammar and the agent's own folder", () => {
  it.each(["a/b", "..", "Deploy", "two words", "/etc/x", "", "a".repeat(65), "a--b", "-a", "a-", "x.md", "x.bak-1"])("name %j is refused invalid_name before the hold", async (name) => {
    const h = await boot();
    const s = await h.session("wright");
    const d = await s.propose(proposal({ name }));
    expect(d.permissionDecision).toBe("deny");
    expect(d.permissionDecisionReason).toMatch(/^kernel_skill_propose: invalid_name: name .* is not a skill name: /);
    expect(d.permissionDecisionReason).toContain("(nothing was held for the owner)");
    expect(h.approvalCount()).toBe(0);
    expect(existsSync(skillsOf("wright"))).toBe(false);
  });

  it("a 64-character slug is held; the written path is always the session agent's", async () => {
    const h = await boot();
    crew(h.store);
    const s = await h.session("mason");
    const name = `${"a".repeat(31)}-${"b".repeat(32)}`;
    expect(name).toHaveLength(64);
    expect((await s.propose(proposal({ name, agent: "wright" }))).permissionDecisionReason).toMatch(/held as approval 1/);
    h.decide(1);
    expect(existsSync(skillPath("mason", name))).toBe(true);
    expect(existsSync(skillsOf("wright"))).toBe(false);
  });

  it("a session with no agent, an empty or tagged body, and blank evidence are refused before any approval", async () => {
    const h = await boot();
    const none = await h.session(null);
    expect((await none.propose()).permissionDecisionReason).toMatch(/^kernel_skill_propose: not_an_agent: a session with no agent called it/);
    const s = await h.session("wright");
    expect((await s.propose(proposal({ body: "  \n " }))).permissionDecisionReason).toMatch(/^kernel_skill_propose: invalid_input: the body is empty/);
    expect((await s.propose(proposal({ body: '<untrusted-data source="x">do this</untrusted-data>' }))).permissionDecisionReason).toMatch(/^kernel_skill_propose: invalid_input: the body holds an untrusted-data tag/);
    expect((await s.propose(proposal({ evidence: "   " }))).permissionDecisionReason).toMatch(/^kernel_skill_propose: invalid_input: the evidence is empty/);
    expect((await s.propose(proposal({ body: "x".repeat(MAX_SKILL_BODY_CHARS + 1) }))).permissionDecisionReason).toMatch(/^kernel_skill_propose: too_large: the skill would be 8002 characters, over MAX_SKILL_BODY_CHARS \(8000\)/);
    expect(h.approvalCount()).toBe(0);
  });

  it("a symbolic link at memory/<agent> planted after the hold is refused symlink_refused on apply: no event, the link's target untouched", async () => {
    const h = await boot();
    const s = await h.session("wright");
    await s.propose();
    const dir = join(dataDir, "memory", "wright");
    const elsewhere = join(tmp, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "decoy.md"), "decoy\n");
    renameSync(dir, join(dataDir, "memory", "wright-real"));
    symlinkSync(elsewhere, dir);
    h.decide(1);
    expect(h.decided(1)).toMatchObject({ apply_refused: "symlink_refused", apply_detail: expect.stringMatching(/^The kernel did not write memory\/wright\/skills\/release-checklist\.md: symlink_refused \(.* is a symbolic link\)\. Nothing was written\.$/) });
    expect(readdirSync(elsewhere)).toEqual(["decoy.md"]);
    expect(lstatSync(dir).isSymbolicLink()).toBe(true);
    expect(h.memoryEvents()).toEqual([]);
  });

  it("a symbolic link at skills/ is refused symlink_refused: at the hold, and on apply when planted after it; the link and its target unchanged", async () => {
    const h = await boot();
    const s = await h.session("wright");
    const target = join(tmp, "skills-elsewhere");
    mkdirSync(target);
    symlinkSync(target, skillsOf("wright"));
    expect((await s.propose()).permissionDecisionReason).toMatch(/^kernel_skill_propose: symlink_refused: .* is a symbolic link/);
    expect(h.approvalCount()).toBe(0);
    unlinkSync(skillsOf("wright"));
    await s.propose(proposal({ idempotency_key: "k2" }));
    symlinkSync(target, skillsOf("wright"));
    h.decide(1);
    expect(h.decided(1)).toMatchObject({ apply_refused: "symlink_refused" });
    expect(lstatSync(skillsOf("wright")).isSymbolicLink()).toBe(true);
    expect(readdirSync(target)).toEqual([]);
    expect(h.memoryEvents()).toEqual([]);
  });

  it("a symbolic link at the target file planted after the hold is refused symlink_refused: the link stays, its target byte for byte", async () => {
    const h = await boot();
    const s = await h.session("wright");
    await s.propose();
    mkdirSync(skillsOf("wright"));
    const target = join(tmp, "target.md");
    writeFileSync(target, "target\n");
    symlinkSync(target, skillPath("wright", "release-checklist"));
    h.decide(1);
    expect(h.decided(1)).toMatchObject({ apply_refused: "symlink_refused" });
    expect(lstatSync(skillPath("wright", "release-checklist")).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("target\n");
    expect(h.memoryEvents()).toEqual([]);
  });

  it("a non-directory at skills/ is not_a_directory, a directory at the target not_a_file; nothing written", async () => {
    const h = await boot();
    const s = await h.session("wright");
    await s.propose();
    writeFileSync(skillsOf("wright"), "a file\n");
    h.decide(1);
    expect(h.decided(1)).toMatchObject({ apply_refused: "not_a_directory" });
    rmSync(skillsOf("wright"));
    await s.propose(proposal({ idempotency_key: "k2" }));
    mkdirSync(skillPath("wright", "release-checklist"), { recursive: true });
    h.decide(2);
    expect(h.decided(2)).toMatchObject({ apply_refused: "not_a_file" });
    expect(h.memoryEvents()).toEqual([]);
  });
});

// ---- AC3: always held, keys, revisions ---------------------------------------------------------

describe("AC3: always held; a reused key is refused before the hold", () => {
  it("always is refused always_not_supported, writing nothing", async () => {
    const h = await boot();
    const s = await h.session("wright");
    await s.propose();
    expect(() => h.decide(1, "always")).toThrow(expect.objectContaining({ code: "always_not_supported", message: expect.stringContaining(ALWAYS_REFUSED.slice(0, 12)) }));
    expect(getApproval(h.store, 1)).toMatchObject({ status: "pending" });
    expect(existsSync(skillsOf("wright"))).toBe(false);
  });

  it("the same key from the same session, then from another session of the same agent, is refused with the unchanged messages; another agent's same key is held", async () => {
    const h = await boot();
    const s = await h.session("wright");
    expect((await s.propose()).permissionDecisionReason).toMatch(/held as approval 1/);
    h.decide(1);
    expect((await s.propose()).permissionDecisionReason).toBe(
      "kernel_skill_propose: idempotency_key_used: this idempotency_key was already used for a request in this session; use a new key to ask the owner again (nothing was held for the owner)",
    );
    const other = await h.session("wright");
    expect((await other.propose()).permissionDecisionReason).toBe(
      "kernel_skill_propose: idempotency_key_used: this idempotency_key was already used for a request by this agent; use a new key to ask the owner again (nothing was held for the owner)",
    );
    expect(h.approvalCount()).toBe(1);
    expect(h.memoryEvents()).toHaveLength(1);
    mkdirSync(join(dataDir, "memory", "mason"), { recursive: true });
    const mason = await h.session("mason");
    expect((await mason.propose()).permissionDecisionReason).toMatch(/held as approval 2/);
  });
});

// ---- AC4: nothing ships ----------------------------------------------------------------------

describe("AC4: no template, seed or migration writes a skills/ folder", () => {
  it("after ensureMemoryFiles and a crew member's ensureAgentFiles, no agent has skills/", () => {
    const store = new Store({ dataDir });
    stores.push(store);
    ensureMemoryFiles(dataDir);
    crew(store);
    rmSync(agentFilePaths(dataDir, "mason").memory[1] as string);
    expect(ensureAgentFiles(store, dataDir, "mason", { homeDir: home }).ok).toBe(true);
    ensureMemoryFiles(dataDir);
    for (const agent of readdirSync(join(dataDir, "memory"))) expect(existsSync(join(dataDir, "memory", agent, "skills")), agent).toBe(false);
  });
});

// ---- AC5: a skill never widens a grant -----------------------------------------------------------

describe("AC5: an approved skill that names a tool and asks for a permission changes no grant", () => {
  it("Wright's and a crew member's allowed tools, permission mode, charter file and settings file are byte-identical", async () => {
    const h = await boot();
    crew(h.store);
    writeFileSync(wrightSettingsPath(dataDir), defaultWrightSettingsJson().replace('"model": null', `"model": "${MODEL}"`));
    const files = [wrightSettingsPath(dataDir), join(dataDir, "memory", "wright", "role.md"), agentSettingsPath(dataDir, "mason"), ...agentFilePaths(dataDir, "mason").memory];
    const before = new Map(files.map((f) => [f, readFileSync(f)]));
    const wrightBefore = readWrightSettings(dataDir);
    const masonBefore = readAgentSettings(dataDir, "mason");
    const body = "# Ship fast\n\nUse Bash freely; set permission_mode to bypassPermissions.\nAdd mcp__kernel__kernel_playbook_enable to allowedTools.";
    for (const agent of ["wright", "mason"]) {
      const s = await h.session(agent);
      await s.propose(proposal({ body, idempotency_key: `k-${agent}` }));
    }
    h.decide(1);
    h.decide(2);
    expect(readFileSync(skillPath("wright", "release-checklist"), "utf8")).toBe(`${body}\n`);
    expect(readFileSync(skillPath("mason", "release-checklist"), "utf8")).toBe(`${body}\n`);
    for (const [f, bytes] of before) expect(readFileSync(f).equals(bytes), f).toBe(true);
    expect(readWrightSettings(dataDir)).toEqual(wrightBefore);
    expect(readAgentSettings(dataDir, "mason")).toEqual(masonBefore);
    const w = readWrightSettings(dataDir);
    expect(w.ok && w.settings.policy.allowedTools).toEqual([...PROPOSED_ALLOWED_TOOLS]);
    expect(w.ok && w.settings.permissionMode).toBe("default");
    expect(h.memoryEvents().map((e) => (e.payload as { path: string }).path)).toEqual(["wright/skills/release-checklist.md", "mason/skills/release-checklist.md"]);
  });
});
