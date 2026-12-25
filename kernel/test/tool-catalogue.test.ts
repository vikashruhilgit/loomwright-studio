// The kernel's tool catalogue (phase 8 item 16, subtask 1): every kernel tool
// a crew session can be granted, with one job and one purpose line, generated
// from the registered tools (`kernel/src/features/catalogue.ts`), and published
// in the drafting tools' descriptions (`kernelToolDefinitions`,
// `kernel/src/tools/server.ts`). AC1, AC2, AC6 and AC9 (the descriptions half);
// the charter display's job grouping (AC3, kernel half) is pinned beside the
// display's other pins in `agents-charter-tools.test.ts`.
//
// The catalogue text format the drafting descriptions carry (after a blank
// line): five plain sentences, then per job `Job <id> "<label>":` and per tool
// `- <name>: <purpose>` (plus ` [needs the <kind> connector grant]` or
// ` [needs the <kind> connector's write grant]`).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CATALOGUE_UNAVAILABLE_TEXT,
  DISPLAY_ADDED,
  DISPLAY_GAINS_TOOLS,
  DISPLAY_CATALOGUE_UNAVAILABLE,
  DISPLAY_NOT_IN_CATALOGUE,
  GENERAL_JOB,
  JOB_GROUP_OTHER_LABEL,
  KERNEL_LAUNCH_REACH,
  TOOL_JOBS,
  TOOL_JOB_IDS,
  ToolCatalogueError,
  WRIGHT_ONLY_TOOLS,
  allowedToolsForJobs,
  buildToolCatalogue,
  catalogueText,
  isToolJob,
  jobDisplayLines,
  jobGroups,
  purposeOf,
} from "../src/features/catalogue.js";
import type { ToolCatalogue } from "../src/features/catalogue.js";
import { LOOMWRIGHT_COMMAND_NEEDS, commandNeedsTable, resolveJobNeeds } from "../src/features/job-needs.js";
import { InvalidContributionError, PHASE1_RESERVED, PHASE1_TOOL_NAMES, SHIPPED_CONTRIBUTIONS, defineTool, mergeContributions } from "../src/features/index.js";
import type { ContributedTool } from "../src/features/index.js";
import { toolsForConnectors } from "../src/integrations/tool-filter.js";
import { PHASE1_DESCRIPTIONS } from "../src/tools/phase1-descriptions.js";
import { DRAFTING_TOOL_NAMES, LISTING_CTX, assertKernelToolsList, kernelToolCatalogue, kernelToolDefinitions } from "../src/tools/server.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

/** The registered tools: the phase 1 six's names, then every shipped contributed tool (merged as the daemon merges them). */
const SHIPPED_TOOLS: readonly ContributedTool[] = mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).tools;
const REGISTERED = [...PHASE1_TOOL_NAMES, ...SHIPPED_TOOLS.map((t) => t.name)];
const CATALOGUE: ToolCatalogue = buildToolCatalogue(SHIPPED_TOOLS, LOOMWRIGHT_COMMAND_NEEDS);

/** The four jobs of the phase 8 walk, with the approved mockup's labels (`docs/design/mockups/chat-threads.html`, `const JOBS`). */
const WALK_JOBS = {
  automate_tickets: ["Hand tickets to /automate", ["kernel_automate_prepare", "kernel_automate_state", "kernel_run_defer"]],
  triage_pr_comments: ["Triage PR comments", ["kernel_github_pr_reply", "kernel_github_pr_comment", "kernel_github_pr_request_reviewers", "kernel_pr_route"]],
  ask_for_merge: ["Ask for a merge", ["kernel_automate_merge_check", "kernel_merge_approval_request"]],
  read_pr: ["Read a PR", ["kernel_github_pr_get", "kernel_github_pr_diff", "kernel_github_pr_files", "kernel_github_pr_comments"]],
} as const;

const published = (defs: readonly { name: string; description: string }[], name: string): string => {
  const d = defs.find((x) => x.name === name);
  if (d === undefined) throw new Error(`no tool ${name}`);
  return d.description;
};

/** A tool with a job outside the vocabulary, built past `mergeContributions` (which refuses it), so the catalogue build throws. */
const BAD_JOB_TOOL = defineTool({ name: "kernel_bad_job", job: "not_a_job" as never, description: "A tool with a bad job.", shape: {}, handler: () => ({}) });

describe("the catalogue covers every registered tool (AC1, AC6)", () => {
  it("AC1: every registered tool (the phase 1 six and every shipped contributed tool) appears exactly once, in registration order", () => {
    expect(CATALOGUE.tools.map((t) => t.name)).toEqual(REGISTERED);
    expect(new Set(CATALOGUE.tools.map((t) => t.name)).size).toBe(REGISTERED.length);
    // The jobs partition the tools: each tool is under exactly one job, and the jobs keep TOOL_JOBS order.
    expect(CATALOGUE.jobs.flatMap((j) => j.tools.map((t) => t.name)).sort()).toEqual([...REGISTERED].sort());
    expect(CATALOGUE.jobs.map((j) => j.id)).toEqual(TOOL_JOB_IDS.filter((id) => CATALOGUE.tools.some((t) => t.job === id)));
    for (const j of CATALOGUE.jobs) expect(j.label).toBe(TOOL_JOBS[j.id]);
  });

  it("AC1: every shipped contributed tool declares its job beside its name, from TOOL_JOBS (none relies on the general default)", () => {
    const undeclared = SHIPPED_TOOLS.filter((t) => t.job === undefined).map((t) => t.name);
    expect(undeclared, "tools with no job").toEqual([]);
    for (const t of SHIPPED_TOOLS) expect(isToolJob(t.job), t.name).toBe(true);
    for (const t of CATALOGUE.tools.slice(PHASE1_TOOL_NAMES.length)) {
      expect(t.job, t.name).toBe(SHIPPED_TOOLS.find((s) => s.name === t.name)?.job);
    }
  });

  it("AC1: every tool has a non-empty purpose that is never just Read-only. (a Read-only. tool uses its next sentence, marked read only)", () => {
    for (const t of CATALOGUE.tools) {
      expect(t.purpose.trim(), t.name).not.toBe("");
      expect(t.purpose, t.name).not.toMatch(/^Read-only\./);
      expect(t.purpose, t.name).not.toMatch(/\n/);
    }
    const purpose = (name: string) => CATALOGUE.tools.find((t) => t.name === name)?.purpose;
    expect(purpose("kernel_automate_merge_check")).toBe("Whether Loomwright may merge one parked pull request now.");
    expect(purpose("kernel_pr_route")).toBe(
      "Where a comment on a pull request may be acted on, read fresh on every call (run state and the pull request's author, never a stored copy).",
    );
    expect(purpose("kernel_automate_state")).toMatch(/^Loomwright's \/automate state for your workspace that is a clone of the repo: .* \(read only\)\.$/);
    // Every purpose is its own tool's description's first sentence (or, after Read-only., the next): one source, never rewritten.
    for (const t of SHIPPED_TOOLS) {
      const p = purpose(t.name) as string;
      const head = p.endsWith(" (read only).") ? `${p.slice(0, -" (read only).".length)}.` : p;
      expect(t.description.replace(/\s+/g, " "), t.name).toContain(head);
    }
  });

  it("the four walk jobs carry the mockup's labels and exactly the walk's tools", () => {
    for (const [id, [label, tools]] of Object.entries(WALK_JOBS)) {
      const job = CATALOGUE.jobs.find((j) => j.id === id);
      expect(job?.label, id).toBe(label);
      expect(job?.tools.map((t) => t.name).sort(), id).toEqual([...tools].sort());
    }
    // Reading the comments is Read a PR's, as in the mockup; triage needs it too (the catalogue text says so).
    expect(CATALOGUE.tools.find((t) => t.name === "kernel_github_pr_comments")?.job).toBe("read_pr");
  });

  it("wa-e AC8: the six Studio lookups are under look_up_studio (\"Look up Studio details\"), each with its own purpose line naming what it reads, and a duty naming the job grants exactly them", () => {
    expect(TOOL_JOBS.look_up_studio).toBe("Look up Studio details");
    expect(TOOL_JOB_IDS.slice(-2)).toEqual(["look_up_studio", "general"]);
    const job = CATALOGUE.jobs.find((j) => j.id === "look_up_studio");
    expect(job?.label).toBe("Look up Studio details");
    expect(job?.tools.map((t) => [t.name, t.purpose])).toEqual([
      ["kernel_session_list", "List sessions newest first, each with its agent, status, model, start, end, tokens, cost, title (read only)."],
      [
        "kernel_session_get",
        "Read one session: how it ended (its status, end time, its last SDK result and the kernel's last status change with any error text) and its most recent output rows (read only).",
      ],
      ["kernel_event_list", "List events from Studio's event log newest first, filtered by kind, agent and time (read only)."],
      [
        "kernel_approval_list",
        "List the approvals waiting for the owner and the recently decided ones, each with its requesting agent, action, status, times and payload; it cannot decide one (read only).",
      ],
      ["kernel_budget_usage", "Read each agent's token and session use today against its limits, and the account's cap windows (read only)."],
      [
        "kernel_settings_get",
        "Read Studio's current settings: each agent's model and tool policy, the workspaces, the connectors that are on and the auth provider chosen, never a credential (read only).",
      ],
    ]);
    expect(new Set(job?.tools.map((t) => t.purpose)).size).toBe(6);
    expect(allowedToolsForJobs(CATALOGUE, ["look_up_studio"])).toEqual(job?.tools.map((t) => `mcp__kernel__${t.name}`));
    const lines = catalogueText(CATALOGUE).split("\n");
    const at = lines.indexOf('Job look_up_studio "Look up Studio details":');
    expect(at).toBeGreaterThan(4);
    expect(lines.slice(at + 1, at + 7).map((l) => l.split(":")[0])).toEqual(job?.tools.map((t) => `- ${t.name}`));
  });

  it("AC6: a tool with no feature job (the phase 1 six, a contributed tool without one) is under general, never dropped", () => {
    const phase1Only = buildToolCatalogue([]);
    expect(phase1Only.tools.map((t) => [t.name, t.job])).toEqual(PHASE1_TOOL_NAMES.map((n) => [n, GENERAL_JOB]));
    expect(phase1Only.jobs.map((j) => j.id)).toEqual([GENERAL_JOB]);
    expect(CATALOGUE.tools.find((t) => t.name === "kernel_task_list")).toEqual({
      name: "kernel_task_list",
      job: "general",
      purpose: "List tasks in id order, filtered by state, assignee_agent or parent_task_id (limit 1-200, default 50).",
    });
    const jobless = defineTool({ name: "kernel_jobless", description: "Do a thing. Then more.", shape: {}, handler: () => ({}) });
    expect(buildToolCatalogue([jobless]).tools.at(-1)).toEqual({ name: "kernel_jobless", job: "general", purpose: "Do a thing." });
  });

  it("a connector tool keeps its connector need; the catalogue and its lists are frozen", () => {
    expect(CATALOGUE.tools.find((t) => t.name === "kernel_github_pr_get")).toMatchObject({ requiresConnector: "github" });
    expect(CATALOGUE.tools.find((t) => t.name === "kernel_github_pr_reply")).toMatchObject({ requiresConnector: "github", requiresConnectorLevel: "write" });
    expect(CATALOGUE.tools.find((t) => t.name === "kernel_task_get")).not.toHaveProperty("requiresConnector");
    expect(Object.isFrozen(CATALOGUE)).toBe(true);
    expect(Object.isFrozen(CATALOGUE.tools)).toBe(true);
    expect(Object.isFrozen(CATALOGUE.jobs[0])).toBe(true);
    expect(Object.isFrozen(TOOL_JOBS)).toBe(true);
  });
});

describe("allowedToolsForJobs: the one deterministic form of the drafting instruction (phase 8 item 20b, AC5, AC6)", () => {
  const K = "mcp__kernel__";
  const full = (names: readonly string[]): string[] => names.map((n) => `${K}${n}`);

  it("AC6: a named job lists every one of its tools as mcp__kernel__<tool>, in catalogue order, and nothing else", () => {
    expect(allowedToolsForJobs(CATALOGUE, ["automate_tickets"])).toEqual(full(WALK_JOBS.automate_tickets[1]));
    expect(allowedToolsForJobs(CATALOGUE, ["ask_for_merge"])).toEqual(full(WALK_JOBS.ask_for_merge[1]));
    // The order is the catalogue's, whatever order the jobs are named in; a repeated job adds nothing twice.
    expect(allowedToolsForJobs(CATALOGUE, ["ask_for_merge", "automate_tickets", "ask_for_merge"])).toEqual(
      CATALOGUE.tools.filter((t) => t.job === "automate_tickets" || t.job === "ask_for_merge").map((t) => `${K}${t.name}`),
    );
    expect(allowedToolsForJobs(CATALOGUE, [])).toEqual([]);
  });

  it("AC6: naming 'Triage PR comments' adds the tools of 'Read a PR' (the rule catalogueText states), and naming 'Read a PR' alone does not add triage", () => {
    expect(catalogueText(CATALOGUE)).toContain("also needs Read a PR");
    expect(allowedToolsForJobs(CATALOGUE, ["triage_pr_comments"])).toEqual(
      CATALOGUE.tools.filter((t) => t.job === "triage_pr_comments" || t.job === "read_pr").map((t) => `${K}${t.name}`),
    );
    expect(allowedToolsForJobs(CATALOGUE, ["triage_pr_comments"])).toEqual(expect.arrayContaining(full(WALK_JOBS.read_pr[1])));
    expect(allowedToolsForJobs(CATALOGUE, ["read_pr"])).toEqual(full(WALK_JOBS.read_pr[1]));
  });

  it("AC6: it reads the catalogue it is given: a job whose grant was removed, or that the catalogue lacks, lists nothing for it", () => {
    const without = buildToolCatalogue(SHIPPED_TOOLS.filter((t) => t.name !== "kernel_automate_prepare"));
    expect(allowedToolsForJobs(without, ["automate_tickets"])).toEqual(full(["kernel_automate_state", "kernel_run_defer"]));
    const noMerge = buildToolCatalogue(SHIPPED_TOOLS.filter((t) => t.job !== "ask_for_merge"));
    expect(allowedToolsForJobs(noMerge, ["ask_for_merge"])).toEqual([]);
  });

  it("AC5: 'Hand tickets to /automate' and 'Triage PR comments' are drafted to mcp__kernel__ tools only: no Skill, no Read, no Bash, no shell prefix", () => {
    for (const job of ["automate_tickets", "triage_pr_comments"] as const) {
      const drafted = allowedToolsForJobs(CATALOGUE, [job]);
      expect(drafted.length, job).toBeGreaterThan(0);
      for (const tool of drafted) expect(tool.startsWith(K), tool).toBe(true);
      expect(drafted).not.toEqual(expect.arrayContaining(["Skill"]));
    }
  });

  it("the drafted list is a fresh array each call (a caller cannot change the catalogue through it)", () => {
    const a = allowedToolsForJobs(CATALOGUE, ["automate_tickets"]);
    a.push("Skill");
    expect(allowedToolsForJobs(CATALOGUE, ["automate_tickets"])).toEqual(full(WALK_JOBS.automate_tickets[1]));
  });
});

describe("purposeOf and the build's refusals", () => {
  it("the first sentence; brackets and backticks never end one; a leading Read-only. takes the next sentence with (read only)", () => {
    expect(purposeOf("Get one task by id.")).toBe("Get one task by id.");
    expect(purposeOf("Ask for a charter: {id, persona. duties}. Then more.")).toBe("Ask for a charter: {id, persona. duties}.");
    expect(purposeOf("Read it (cut at 256 KiB. or less) now. More.")).toBe("Read it (cut at 256 KiB. or less) now.");
    expect(purposeOf("Run `a. b` here. More.")).toBe("Run `a. b` here.");
    expect(purposeOf("Read-only. Whether it may merge now. It never merges.")).toBe("Whether it may merge now (read only).");
    expect(purposeOf("Read-only.\n  Where it\n goes?  More.")).toBe("Where it goes (read only)?");
    expect(purposeOf("No stop at the end")).toBe("No stop at the end");
    expect(purposeOf("Read-only.")).toBe("");
    expect(purposeOf("   ")).toBe("");
  });

  it("refuses a name listed twice, a job outside TOOL_JOBS and a tool with no purpose (ToolCatalogueError); mergeContributions refuses the bad job first", () => {
    const tool = (name: string, description: string, job?: string) => defineTool({ name, ...(job === undefined ? {} : { job: job as never }), description, shape: {}, handler: () => ({}) });
    expect(() => buildToolCatalogue([tool("kernel_task_get", "Twice.")])).toThrow(ToolCatalogueError);
    expect(() => buildToolCatalogue([tool("kernel_a", "A.", "read_pr"), tool("kernel_a", "A.", "read_pr")])).toThrow(/kernel_a is listed twice/);
    expect(() => buildToolCatalogue([BAD_JOB_TOOL])).toThrow(/kernel_bad_job's job "not_a_job" is not one of automate_tickets, /);
    expect(() => buildToolCatalogue([tool("kernel_ro", "Read-only.", "read_pr")])).toThrow(/kernel_ro has no purpose line/);
    let err: unknown;
    try {
      mergeContributions([{ name: "probe", tools: [BAD_JOB_TOOL] }]);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(InvalidContributionError);
    expect((err as Error).message).toBe(`contribution probe: invalid tool: kernel_bad_job's job "not_a_job" is not one of ${TOOL_JOB_IDS.join(", ")}`);
    expect(mergeContributions([{ name: "probe", tools: [tool("kernel_ok", "Fine.", "read_pr")] }]).tools.map((t) => t.job)).toEqual(["read_pr"]);
  });
});

describe("the catalogue in Wright's drafting context (AC2, AC9)", () => {
  it("AC2: kernelToolDefinitions publishes the catalogue text after the descriptions of kernel_agent_create, kernel_agent_update, kernel_playbook_create and kernel_playbook_update, and nowhere else", () => {
    const defs = kernelToolDefinitions(LISTING_CTX, SHIPPED_TOOLS);
    const text = catalogueText(CATALOGUE);
    expect(DRAFTING_TOOL_NAMES).toEqual(["kernel_agent_create", "kernel_agent_update", "kernel_playbook_create", "kernel_playbook_update"]);
    for (const name of DRAFTING_TOOL_NAMES) {
      const own = SHIPPED_TOOLS.find((t) => t.name === name)?.description as string;
      expect(published(defs, name), name).toBe(`${own}\n\n${text}`);
    }
    for (const t of SHIPPED_TOOLS.filter((x) => !DRAFTING_TOOL_NAMES.includes(x.name))) expect(published(defs, t.name), t.name).toBe(t.description);
    for (const name of PHASE1_TOOL_NAMES) expect(published(defs, name), name).toBe(PHASE1_DESCRIPTIONS[name]);
  });

  it("AC2: the text names every job (id and label) and every tool with its purpose and connector need, how to grant a job, and that triage also needs Read a PR", () => {
    const text = catalogueText(CATALOGUE);
    const lines = text.split("\n");
    expect(lines.slice(0, 5)).toEqual([
      "The kernel's tool catalogue: every kernel tool a crew member can be granted, by job.",
      "To give a crew member a job, list every tool of that job in its tool_policy.allowedTools as mcp__kernel__<tool>; draft the list from the jobs the owner's words need.",
      "Tell the owner the jobs in plain words, never the tool names.",
      "A tool marked [needs the … grant] is offered only to a member holding that connector grant. The grant is the owner's: a create may propose it in connectors, the owner sets the write level in Team, and kernel_agent_update never changes it.",
      "Triage PR comments also needs Read a PR, to read the comments.",
    ]);
    const job = (id: string) => lines.indexOf(`Job ${id} "${TOOL_JOBS[id as keyof typeof TOOL_JOBS]}":`);
    expect(lines.slice(job("ask_for_merge"), job("ask_for_merge") + 3)).toEqual([
      'Job ask_for_merge "Ask for a merge":',
      "- kernel_automate_merge_check: Whether Loomwright may merge one parked pull request now. [needs the github connector's write grant]",
      "- kernel_merge_approval_request: Ask the owner to approve merging one pull request at one head SHA, for a repository set to Approve in Studio. [needs the github connector's write grant]",
    ]);
    expect(lines).toContain("- kernel_github_pr_get: Read one pull request's metadata and description from GitHub (read-only). [needs the github connector grant]");
    expect(lines).toContain("- kernel_task_get: Get one task by id.");
    for (const j of CATALOGUE.jobs) expect(job(j.id), j.id).toBeGreaterThan(4);
    // Every crew-grantable tool; never a Wright-only one (lc-4, AC4: pinned below).
    for (const t of CATALOGUE.tools) expect(lines.some((l) => l.startsWith(`- ${t.name}: ${t.purpose}`)), t.name).toBe(!WRIGHT_ONLY_TOOLS.has(t.name));
  });

  it("lc-4 AC4: the two Wright-only cockpit tools (and D217's request and live-work read, and D219's open-screen) are catalogued (job general) but never crew-grantable: in neither catalogueText nor allowedToolsForJobs", () => {
    const names = ["kernel_loomwright_state", "kernel_loomwright_action", "kernel_live_work", "kernel_access_request", "kernel_open_screen"];
    expect([...WRIGHT_ONLY_TOOLS]).toEqual(names);
    expect(Object.isFrozen(WRIGHT_ONLY_TOOLS)).toBe(true);
    for (const name of names) {
      // The catalogue describes every registered tool exactly once, these included.
      expect(CATALOGUE.tools.filter((t) => t.name === name).map((t) => t.job), name).toEqual(["general"]);
      expect(catalogueText(CATALOGUE), name).not.toContain(name);
      for (const job of TOOL_JOB_IDS) expect(allowedToolsForJobs(CATALOGUE, [job]), `${name} ${job}`).not.toContain(`mcp__kernel__${name}`);
    }
    expect(allowedToolsForJobs(CATALOGUE, ["general"])).toContain("mcp__kernel__kernel_loomwright_capabilities");
    expect(allowedToolsForJobs(CATALOGUE, [...TOOL_JOB_IDS]).filter((t) => names.some((n) => t.endsWith(n)))).toEqual([]);
  });

  it("the composition's unfiltered catalogue reaches a session whose own grants narrow its tools: Wright with no GitHub grant still sees the walk jobs", () => {
    const narrowed = toolsForConnectors(SHIPPED_TOOLS, []);
    expect(narrowed.some((t) => t.name === "kernel_github_pr_get")).toBe(false);
    const defs = kernelToolDefinitions(LISTING_CTX, narrowed, kernelToolCatalogue(SHIPPED_TOOLS));
    expect(published(defs, "kernel_agent_create")).toContain('Job read_pr "Read a PR":\n- kernel_github_pr_get: ');
    expect(published(defs, "kernel_agent_create")).toContain('Job automate_tickets "Hand tickets to /automate":');
    // Without the composition's catalogue, the default is the given list's own (here narrowed): what startKernel must not rely on.
    expect(published(kernelToolDefinitions(LISTING_CTX, narrowed), "kernel_agent_create")).not.toContain("kernel_github_pr_get");
  });

  it("AC9: a catalogue build that fails makes the drafting descriptions say it is unavailable and tell Wright to say it can't see the kernel's tools and draft no tool list", () => {
    const broken = [...SHIPPED_TOOLS, BAD_JOB_TOOL];
    expect(kernelToolCatalogue(broken)).toBeNull();
    const defs = kernelToolDefinitions(LISTING_CTX, broken);
    expect(CATALOGUE_UNAVAILABLE_TEXT).toContain("catalogue is unavailable");
    expect(CATALOGUE_UNAVAILABLE_TEXT).toContain("can't see the kernel's tools");
    expect(CATALOGUE_UNAVAILABLE_TEXT).toContain("draft no tool list");
    for (const name of DRAFTING_TOOL_NAMES) {
      const own = SHIPPED_TOOLS.find((t) => t.name === name)?.description as string;
      expect(published(defs, name), name).toBe(`${own}\n\n${CATALOGUE_UNAVAILABLE_TEXT}`);
      expect(published(defs, name), name).not.toContain("Job ");
    }
  });

  it("the longer descriptions still list through the Agent SDK: every tool, the catalogue included", async () => {
    await expect(assertKernelToolsList(SHIPPED_TOOLS)).resolves.toBeUndefined();
  });
});

describe("the job-grouped display lines (AC3's grouping, AC9's fallback)", () => {
  const K = "mcp__kernel__";

  it("none when no kernel tool is granted; one plain note when the catalogue is unavailable; never a guessed grouping", () => {
    expect(jobDisplayLines(["Read", "Bash", "mcp__other__x", K], CATALOGUE)).toEqual([]);
    expect(jobDisplayLines(["Read"], undefined)).toEqual([]);
    expect(jobDisplayLines(["Read", `${K}kernel_github_pr_get`], undefined)).toEqual([DISPLAY_CATALOGUE_UNAVAILABLE]);
  });

  it("groups the granted kernel tools by job in TOOL_JOBS order, each tool's purpose in catalogue order; a kernel tool the catalogue lacks is listed by name under its own heading", () => {
    const granted = ["Read", `${K}kernel_task_list`, `${K}kernel_github_pr_comments`, `${K}kernel_automate_merge_check`, `${K}kernel_github_pr_get`, `${K}kernel_mcp_jira_x`, `${K}kernel_github_pr_get`];
    expect(jobDisplayLines(granted, CATALOGUE)).toEqual([
      "job: Ask for a merge",
      "  - Whether Loomwright may merge one parked pull request now.",
      "job: Read a PR",
      "  - Read one pull request's metadata and description from GitHub (read-only).",
      "  - Read the comments on one pull request from GitHub (read-only): the conversation's comments, then the review comments on files.",
      "job: General",
      "  - List tasks in id order, filtered by state, assignee_agent or parent_task_id (limit 1-200, default 50).",
      `job: ${DISPLAY_NOT_IN_CATALOGUE}`,
      "  - kernel_mcp_jira_x",
    ]);
  });

  it("an update's held list marks what it adds: a job it held no tool of, and (with purposes) a new tool under a kept job; a job whose held tool is swapped for another is kept; a create (no held list) marks nothing", () => {
    const held = [`${K}kernel_github_pr_get`, `${K}kernel_task_list`, `${K}kernel_mcp_old`];
    // Read a PR gains a tool, General swaps kernel_task_list for kernel_task_get (still kept), Ask for a merge is new, the unknown heading gains a name.
    const next = ["Read", `${K}kernel_github_pr_get`, `${K}kernel_github_pr_comments`, `${K}kernel_automate_merge_check`, `${K}kernel_task_get`, `${K}kernel_mcp_old`, `${K}kernel_mcp_new`];
    const lines = jobDisplayLines(next, CATALOGUE, true, held);
    expect(lines.filter((l) => l.startsWith("job: "))).toEqual(["job: Ask for a merge (added)", "job: Read a PR", "job: General", `job: ${DISPLAY_NOT_IN_CATALOGUE}`]);
    expect(lines).toContain("  - Read one pull request's metadata and description from GitHub (read-only).");
    expect(lines).toContain(`  - Read the comments on one pull request from GitHub (read-only): the conversation's comments, then the review comments on files.${DISPLAY_ADDED}`);
    // Under an added job only the job line is marked.
    expect(lines[1]).toBe("  - Whether Loomwright may merge one parked pull request now.");
    expect(lines.slice(-2)).toEqual(["  - kernel_mcp_old", `  - kernel_mcp_new${DISPLAY_ADDED}`]);
    // The compact form: one mark per job, an added job's or (no purpose line to mark) a kept job's that gains a tool (General's swap gains kernel_task_get).
    expect(jobDisplayLines(next, CATALOGUE, false, held)).toEqual([
      "job: Ask for a merge (added)",
      `job: Read a PR${DISPLAY_GAINS_TOOLS}`,
      `job: General${DISPLAY_GAINS_TOOLS}`,
      `job: ${DISPLAY_NOT_IN_CATALOGUE}${DISPLAY_GAINS_TOOLS}`,
    ]);
    expect(jobDisplayLines([`${K}kernel_mcp_new`], CATALOGUE, false, [])).toEqual([`job: ${DISPLAY_NOT_IN_CATALOGUE}${DISPLAY_ADDED}`]);
    // Nothing added (the held list is the result), or a create: no mark at all.
    expect(jobDisplayLines(next, CATALOGUE, true, next).join("\n")).not.toContain(DISPLAY_ADDED);
    expect(jobDisplayLines(next, CATALOGUE).join("\n")).not.toContain(DISPLAY_ADDED);
    // The mark cannot be confused with the vocabulary: no job label carries it.
    for (const label of Object.values(TOOL_JOBS)) expect(label.endsWith(DISPLAY_ADDED) || label.endsWith(DISPLAY_GAINS_TOOLS)).toBe(false);
  });
});

describe("the member's granted kernel tools grouped by job (item 21b: `jobGroups`, the Team inspector's PERMISSIONS)", () => {
  const K = "mcp__kernel__";

  it("groups the granted kernel tools exactly as the held card does: the same jobs in the same order, each job's tools in catalogue order, the tools the catalogue lacks last", () => {
    const granted = ["Read", `${K}kernel_task_list`, `${K}kernel_github_pr_comments`, `${K}kernel_automate_merge_check`, `${K}kernel_github_pr_get`, `${K}kernel_mcp_jira_x`, `${K}kernel_github_pr_get`, "Bash(git diff:*)"];
    expect(jobGroups(granted, CATALOGUE)).toEqual([
      { job: "ask_for_merge", label: "Ask for a merge", tools: ["kernel_automate_merge_check"] },
      { job: "read_pr", label: "Read a PR", tools: ["kernel_github_pr_get", "kernel_github_pr_comments"] },
      { job: "general", label: "General", tools: ["kernel_task_list"] },
      { job: null, label: JOB_GROUP_OTHER_LABEL, tools: ["kernel_mcp_jira_x"] },
    ]);
    // One group per `job:` line the card shows, in the same order (the grouping has one authority).
    const cardJobs = jobDisplayLines(granted, CATALOGUE, false).map((line) => line.slice("job: ".length));
    expect(jobGroups(granted, CATALOGUE).map((g) => (g.job === null ? DISPLAY_NOT_IN_CATALOGUE : g.label))).toEqual(cardJobs);
  });

  it("a granted tool that belongs to no catalogue job is named under Other tools, never hidden, and a bare prefix names no tool", () => {
    expect(jobGroups([`${K}kernel_not_in_the_catalogue`, K], CATALOGUE)).toEqual([{ job: null, label: "Other tools", tools: ["kernel_not_in_the_catalogue"] }]);
  });

  it("no group when no kernel tool is granted (a Claude tool and a Bash prefix are left to the enforced list)", () => {
    expect(jobGroups([], CATALOGUE)).toEqual([]);
    expect(jobGroups(["Read", "Bash(git diff:*)", "mcp__other__x", K], CATALOGUE)).toEqual([]);
  });

  it("grants nothing: a job whose tools are all granted still lists only what was granted, and ungranted jobs are absent", () => {
    const walk = WALK_JOBS.automate_tickets[1].map((n) => `${K}${n}`);
    const groups = jobGroups(walk, CATALOGUE);
    expect(groups).toEqual([{ job: "automate_tickets", label: "Hand tickets to /automate", tools: [...WALK_JOBS.automate_tickets[1]] }]);
  });
});

describe("the catalogue text lists each job's declared needs (item 20c, AC5)", () => {
  const lines = catalogueText(CATALOGUE).split("\n");
  const after = (id: string): string[] => {
    const at = lines.indexOf(`Job ${id} "${TOOL_JOBS[id as keyof typeof TOOL_JOBS]}":`);
    const rest = lines.slice(at + 1);
    const end = rest.findIndex((l) => l.startsWith("Job "));
    return end < 0 ? rest : rest.slice(0, end);
  };

  it("every job's tool lines come first, then its `needs:` line, then any `reaches` lines", () => {
    for (const j of CATALOGUE.jobs) {
      const block = after(j.id);
      const kinds = block.map((l) => (l.startsWith("- ") ? "tool" : l.startsWith("  needs: ") ? "needs" : l.startsWith("  reaches ") ? "reaches" : "other"));
      expect(kinds.filter((k) => k === "other"), j.id).toEqual([]);
      expect(kinds.filter((k) => k === "needs"), j.id).toHaveLength(1);
      expect(kinds.indexOf("needs"), j.id).toBe(j.tools.filter((t) => !WRIGHT_ONLY_TOOLS.has(t.name)).length);
    }
  });

  it("the ticket job names GitHub write and a workspace as the owner's and the kernel-started /automate with no Skill; the triage and merge routes read the same way (D45, AC5)", () => {
    const tickets = after("automate_tickets").join("\n");
    expect(tickets).toContain("GitHub write access (only the owner can grant it)");
    expect(tickets).toContain("a copy of a repo to work in (only the owner can grant it)");
    expect(tickets).toContain(`reaches /loomwright:automate: ${KERNEL_LAUNCH_REACH}`);
    expect(KERNEL_LAUNCH_REACH).toBe("the kernel starts it under its own fixed policy (D44), so it adds no Claude tool or shell command to a charter; never draft one for it");
    expect(tickets).not.toContain("run skills");
    for (const [id, command] of [["triage_pr_comments", "/loomwright:review-pr"], ["ask_for_merge", "/loomwright:automate --merge-parked"]] as const) {
      const block = after(id).join("\n");
      expect(block, id).toContain(`reaches ${command}: ${KERNEL_LAUNCH_REACH}`);
      expect(block, id).not.toMatch(/run skills|no charter should hold|crew session runs it/);
    }
    // The header tells Wright to draft, and copy, no Loomwright grant.
    expect(lines.join("\n")).not.toContain("a route the crew session runs itself");
    expect(lines.join("\n")).toContain("never draft a Skill, Agent, Bash or shell grant for it, and never copy one from another member's charter");
  });

  it("AC5: a charter drafted from the four walk jobs holds no Skill, Agent, Bash or shell prefix", () => {
    const walk = Object.keys(WALK_JOBS) as (keyof typeof WALK_JOBS)[];
    const tools = allowedToolsForJobs(CATALOGUE, walk);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((t) => t.startsWith("mcp__kernel__")), tools.join(", ")).toBe(true);
    for (const raw of ["Skill", "Agent", "Bash"]) expect(tools, raw).not.toContain(raw);
    // The drafting text the tools publish asks for none of them for any job: every `reaches` line is the kernel's.
    const reaches = lines.filter((l) => l.startsWith("  reaches "));
    expect(reaches.length).toBeGreaterThanOrEqual(3);
    for (const l of reaches) expect(l.endsWith(`: ${KERNEL_LAUNCH_REACH}`), l).toBe(true);
    for (const id of walk) expect(resolveJobNeeds(id, CATALOGUE).bashPrefixes, id).toEqual([]);
  });

  it("the composition's catalogue carries the command needs it was built with: the pinned table by default, the active install's where the contract declares them", () => {
    expect(kernelToolCatalogue(SHIPPED_TOOLS)?.commandNeeds).toBe(LOOMWRIGHT_COMMAND_NEEDS);
    const table = commandNeedsTable([{ name: "review-pr", description: null, needs: { claude_tools: ["Read"], bash_prefixes: [], connectors: [], workspace: true } }]);
    const built = kernelToolCatalogue(SHIPPED_TOOLS, table) as ToolCatalogue;
    expect(built.commandNeeds).toBe(table);
    const text = catalogueText(built);
    // The command is the kernel's to start whatever the contract declares it needs.
    expect(text).toContain(`reaches /loomwright:review-pr: ${KERNEL_LAUNCH_REACH}`);
    expect(text).not.toMatch(/reaches \/loomwright:review-pr[^\n]*(run skills|read files)/);
    // The drafting tools publish the same text.
    expect(published(kernelToolDefinitions(LISTING_CTX, SHIPPED_TOOLS, built), "kernel_agent_update")).toContain(text);
    // A crew-launched row (none ships, D45) still names its needs, as a grant no charter should hold.
    const row = LOOMWRIGHT_COMMAND_NEEDS["/loomwright:review-pr"];
    if (row === undefined) throw new Error("no review-pr row");
    const crewText = catalogueText({ ...CATALOGUE, commandNeeds: { ...LOOMWRIGHT_COMMAND_NEEDS, "/loomwright:review-pr": { ...row, launch: "crew" } } });
    expect(crewText).toContain("reaches /loomwright:review-pr: the crew session runs it itself and it needs run skills, run shell commands, start helper agents, see changes with git, commit with git, push with git and work with pull requests on GitHub, which no charter should hold; propose no grant for it");
  });

  it("the header says which needs only the owner can grant, and a job with no extra need says so", () => {
    expect(lines.slice(5, 6)[0]).toMatch(/Only the owner can grant GitHub write, a connector, live mode and a workspace/);
    expect(after("manage_crew").filter((l) => l.startsWith("  needs: "))).toEqual(["  needs: its kernel tools above"]);
  });

  it("no needs line names a raw Claude tool or a tool prefix (plain words only)", () => {
    for (const l of lines.filter((x) => x.startsWith("  needs: ") || x.startsWith("  reaches "))) expect(l).not.toMatch(/\bSkill\b|mcp__kernel__|\bBash\b/);
  });
});

describe("the catalogue's modules are CLI-safe leaves", () => {
  it("catalogue.ts and phase1-descriptions.ts never import the tool server, kernel.ts, the session manager or the Agent SDK; contribution.ts imports catalogue.ts, which imports it back only as types", () => {
    const importsOf = (file: string) => [...readFileSync(join(SRC, file), "utf8").matchAll(/^import (type )?.* from "([^"]+)";$/gm)].map((m) => ({ type: m[1] !== undefined, from: m[2] as string }));
    for (const file of ["features/catalogue.ts", "tools/phase1-descriptions.ts"]) {
      for (const i of importsOf(file)) expect(i.from, `${file} imports ${i.from}`).not.toMatch(/claude-agent-sdk|tools\/server|server\.js$|sessions\/manager|(^|\/)kernel\.js$|features\/index/);
    }
    expect(importsOf("features/catalogue.ts").filter((i) => i.from === "./contribution.js").every((i) => i.type)).toBe(true);
    // job-needs.ts imports catalogue.ts at run time, so the catalogue imports it back only as a type (no load cycle).
    expect(importsOf("features/catalogue.ts").filter((i) => i.from === "./job-needs.js").every((i) => i.type)).toBe(true);
    for (const i of importsOf("features/job-needs.ts")) expect(i.from, `job-needs.ts imports ${i.from}`).not.toMatch(/claude-agent-sdk|tools\/server|sessions\/manager|(^|\/)kernel\.js$|features\/index/);
    expect(importsOf("tools/phase1-descriptions.ts").filter((i) => i.from === "../features/contribution.js").every((i) => i.type)).toBe(true);
  });

  it("the phase 1 descriptions are the server's (one record, every phase 1 tool, frozen)", () => {
    expect(Object.keys(PHASE1_DESCRIPTIONS)).toEqual([...PHASE1_TOOL_NAMES]);
    expect(Object.isFrozen(PHASE1_DESCRIPTIONS)).toBe(true);
  });
});
