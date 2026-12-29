// The charter display's details blocks and plain words (phase 8 item 18d):
// every line after the plain block lands in exactly one block, in the kernel's
// order; the never list, limits, other tools and Bash prefixes in words; what
// changed between two versions; and the repo names a workspace lookup tries.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { McpCapability } from "../../api/contract";
import { NEVER_CATEGORIES } from "../team/model";
import { BLOCK_TITLES, KERNEL_TOOL_PREFIX, NEVER_WORDS, TRACKER_ACCESS_FLAG, TRACKER_NOT_CONNECTED_FLAG, WORKSPACE_FLAG, charterBlocks, limitsWords, neverWords, nextOwnerGrant, repoCandidates, trackerLine, whatChanged } from "./charterBlocks";
import { CHARTER_CATALOGUE_UNAVAILABLE, charterDisplayParts } from "./subject";

const K = KERNEL_TOOL_PREFIX;

const CREATE = [
  'Create crew member mason ("Mason", crab crew-teal), proposed by Wright',
  "readiness: checked by the kernel before you see it",
  "  covered: duty 1 by Hand tickets to /automate: Turn acme/widgets tickets into PRs",
  "  flagged: the code jobs: it has no copy of a repo to work in (no workspace is listed)",
  "job: Hand tickets to /automate",
  "  - Hand tickets to Loomwright's /automate.",
  "job: Read a PR",
  "  - Read one pull request.",
  `enforced: never: git_push, gh_pr_create; tools: Read, Bash, ${K}kernel_automate_prepare, ${K}kernel_github_pr_get; bash prefixes: "gh pr", "git status"; connectors: github`,
  "limits: tokens_per_day 200000 (proposed); sessions_at_once 2 (proposed); delegation_depth not set (no limit)",
  "workspaces: none",
  "config/agents/mason.json:",
  "{",
  '  "workspaces": []',
  "}",
  "memory/mason/role.md:",
  "# Mason",
  "",
  "Works on example/other and acme/widgets; see docs/a/b for notes.",
].join("\n");

describe("charterBlocks", () => {
  it("splits everything after the head and the readiness block into the four blocks, in order, losing no line", () => {
    const read = charterBlocks(CREATE);
    expect(read.total).toBe(CREATE.length);
    expect(read.blocks.map((b) => [b.kind, b.title, b.path])).toEqual([
      ["jobs", BLOCK_TITLES.jobs, undefined],
      ["enforced", BLOCK_TITLES.enforced, undefined],
      ["settings", BLOCK_TITLES.settings, "config/agents/mason.json"],
      ["role", BLOCK_TITLES.role, "memory/mason/role.md"],
    ]);
    const rebuilt = read.blocks.map((b) => (b.path === undefined ? b.text : `${b.path}:\n${b.text}`)).join("\n");
    expect(rebuilt).toBe(CREATE.split("\n").slice(4).join("\n"));
    expect(read.blocks[3]?.text.endsWith("see docs/a/b for notes.")).toBe(true);
  });

  it("reads the never list, limits, other tools and Bash prefixes in words; a kernel tool name never reaches the plain words", () => {
    const read = charterBlocks(CREATE);
    expect(read.never).toEqual(["Push to a git remote", "Open pull requests"]);
    expect(read.limits).toBe("200,000 tokens a day · 2 sessions at once · at most 20 requests in a row between agents (Studio's stop)");
    // CREATE is a card from before D273. A newer one says the number, and that number is shown, not the app's copy of it.
    expect(charterBlocks(CREATE.replace("delegation_depth not set (no limit)", "delegation_depth not set (Studio stops at 25)")).limits).toContain("at most 25 requests in a row between agents (Studio's stop)");
    expect(read.otherTools).toEqual(["Read", "Bash"]);
    expect(read.bashPrefixes).toEqual(["gh pr", "git status"]);
    expect(JSON.stringify([read.never, read.limits, read.otherTools])).not.toContain(K);
  });

  it("an unknown never category or limit part is shown as its own text, never dropped", () => {
    expect(neverWords("brand_new_category")).toBe("brand_new_category");
    expect(limitsWords("tokens_per_day 1 (proposed); widgets 3 (proposed)")).toBe("1 token a day · widgets 3 (proposed)");
    const none = charterBlocks(CREATE.replace("never: git_push, gh_pr_create", "never: none"));
    expect(none.never).toEqual([]);
  });

  it("names every kernel never category in words (mirrors NEVER_CATEGORIES)", () => {
    for (const category of NEVER_CATEGORIES) expect(Object.hasOwn(NEVER_WORDS, category), category).toBe(true);
    expect(Object.keys(NEVER_WORDS).sort()).toEqual([...NEVER_CATEGORIES].sort());
  });

  it("an update's display has the jobs and enforced blocks only (its field lines in the enforced block), and no limits line", () => {
    const update = ['Update crew member mason ("Mason"), settings sha256 3f9a1c07b2e4, proposed by Wright', "job: Read a PR (added)", "  - Read one pull request.", 'workspaces: [] → ["/w"]', `enforced: never: none; tools: ${K}kernel_github_pr_get; bash prefixes: none`].join("\n");
    const read = charterBlocks(update);
    expect(read.blocks.map((b) => b.kind)).toEqual(["jobs", "enforced"]);
    expect(read.blocks[1]?.text).toBe(update.split("\n").slice(3).join("\n"));
    expect(read.limits).toBeUndefined();
  });

  it("the catalogue-unavailable note is the jobs block; a display not in the kernel's format keeps every line after the head in one block", () => {
    const unavailable = ['Create crew member mason ("Mason", crab crew-teal), proposed by Wright', CHARTER_CATALOGUE_UNAVAILABLE, "enforced: never: none; tools: Read; bash prefixes: none"].join("\n");
    expect(charterBlocks(unavailable).blocks.map((b) => [b.kind, b.text])).toEqual([
      ["jobs", CHARTER_CATALOGUE_UNAVAILABLE],
      ["enforced", "enforced: never: none; tools: Read; bash prefixes: none"],
    ]);
    const odd = "Post a comment\nline two\nline three";
    expect(charterBlocks(odd).blocks.map((b) => b.text)).toEqual(["line two\nline three"]);
  });
});

describe("whatChanged", () => {
  it("names the jobs added or removed, a workspace set and limits changed", () => {
    const v2 = CREATE.replace("job: Read a PR\n  - Read one pull request.", "job: Triage PR comments\n  - Reply to comments.")
      .replace("workspaces: none", "workspaces: /Users/me/code/widgets")
      .replace("sessions_at_once 2 (proposed)", "sessions_at_once 1 (proposed)");
    expect(whatChanged(CREATE, v2)).toBe("adds Triage PR comments; removes Read a PR; workspace set; limits changed");
    expect(whatChanged(CREATE, CREATE)).toBe("no change to its jobs, workspace or limits");
  });
});

describe("repoCandidates", () => {
  it("finds the owner/repo names in the duty lines and role.md, each once, never a longer path", () => {
    expect(repoCandidates(CREATE)).toEqual(["acme/widgets", "example/other"]);
    expect(repoCandidates("Create crew member x (\"x\", crab crew-teal), proposed by Wright\nreadiness: checked by the kernel before you see it\n  covered: duty 1: watch https://github.com/a/b and src/a/b.ts\njob: X\n  - y\nenforced: x")).toEqual([]);
  });
});

// ---- Phase 8 item 19a: a duty line quotes a word-bounded excerpt of the duty -----------------

/** The kernel's 19a shape: the duty line quotes the excerpt (no repo in it); role.md has the full duty, which names the repo. */
const SHORTENED = [
  'Create crew member mason ("Mason", crab crew-teal), proposed by Wright',
  "readiness: checked by the kernel before you see it",
  "  covered: duty 1 by Hand tickets to /automate: Pick up each ticket the owner assigns, read its description and…",
  "  flagged: copy of a repo for Hand tickets to /automate: it has no copy of a repo to work in (no workspace is listed)",
  "job: Hand tickets to /automate",
  "  - Hand tickets to Loomwright's /automate.",
  `enforced: never: git_push; tools: Read, ${K}kernel_automate_prepare; bash prefixes: none; connectors: github`,
  "limits: tokens_per_day 200000 (proposed); sessions_at_once 1 (proposed); delegation_depth not set (no limit)",
  "workspaces: none",
  "config/agents/mason.json:",
  "{}",
  "memory/mason/role.md:",
  "# Mason",
  "",
  "- Pick up each ticket the owner assigns, read its description and comments, and hand it to /automate for acme/widgets with a short summary of what done looks like.",
].join("\n");

describe("a shortened readiness block (19a)", () => {
  it("keeps every line in its block and the workspace flag the card offers Choose workspace on", () => {
    const parts = charterDisplayParts(SHORTENED);
    expect(parts?.readiness).toEqual([
      { status: "covered", text: "duty 1 by Hand tickets to /automate: Pick up each ticket the owner assigns, read its description and…" },
      { status: "flagged", text: "copy of a repo for Hand tickets to /automate: it has no copy of a repo to work in (no workspace is listed)" },
    ]);
    expect(parts?.readiness?.filter((l) => l.status === "flagged" && l.text.includes(WORKSPACE_FLAG)).map((l) => l.text)).toEqual([
      "copy of a repo for Hand tickets to /automate: it has no copy of a repo to work in (no workspace is listed)",
    ]);
    const read = charterBlocks(SHORTENED);
    expect(read.blocks.map((b) => b.kind)).toEqual(["jobs", "enforced", "settings", "role"]);
    expect(read.blocks.map((b) => (b.path === undefined ? b.text : `${b.path}:\n${b.text}`)).join("\n")).toBe(SHORTENED.split("\n").slice(4).join("\n"));
  });

  it("repoCandidates: an excerpt that drops the owner/repo token still finds the repo in role.md, never a partial name", () => {
    expect(SHORTENED.split("\n")[2]).not.toMatch(/acme/);
    expect(repoCandidates(SHORTENED)).toEqual(["acme/widgets"]);
  });
});

describe("item 21b: the tracker lines the card keys its fix on", () => {
  const KERNEL = readFileSync(new URL("../../../../kernel/src/agents/charter-readiness.ts", import.meta.url), "utf8");

  it("TRACKER_ACCESS_FLAG and TRACKER_NOT_CONNECTED_FLAG equal the kernel's text, byte for byte", () => {
    expect(KERNEL).toContain(`export const TRACKER_ACCESS_FLAG = ${JSON.stringify(TRACKER_ACCESS_FLAG)};`);
    expect(KERNEL).toContain(`export const TRACKER_NOT_CONNECTED_FLAG = ${JSON.stringify(TRACKER_NOT_CONNECTED_FLAG)};`);
    expect(TRACKER_ACCESS_FLAG).toBe("tickets yet: it has ");
  });

  it("the rest of what trackerLine matches is the kernel's own text (the sentence tails and the no-access forms)", () => {
    for (const fragment of ["(only you can grant it)", "(connect it there first; only you can grant access)", ", so ${name} can't read its tickets yet", "can't read ${label} tickets yet: it has ${part ? `only part of the ${label} access to read them` : `no ${label} access`}"]) {
      expect(KERNEL).toContain(fragment);
    }
  });

  it("reads which MCP tracker a flagged line is about, from the kernel's sentences", () => {
    expect(trackerLine("duty 1: Mason can't read ClickUp tickets yet: it has no ClickUp access (only you can grant it)")).toEqual({ kind: "clickup", state: "no_access" });
    expect(trackerLine("duty 2: Mason can't read Jira tickets yet: it has only part of the Jira access to read them (only you can grant it)")).toEqual({ kind: "jira", state: "no_access" });
    expect(trackerLine("duty 1: ClickUp isn't connected on Integrations, so Mason can't read its tickets yet (connect it there first; only you can grant access)")).toEqual({ kind: "clickup", state: "not_connected" });
    expect(trackerLine("duty 3: Jira isn't connected on Integrations, so Mason can't read its tickets yet (connect it there first; only you can grant access)")).toEqual({ kind: "jira", state: "not_connected" });
  });

  it("answers nothing for GitHub Issues, a duty with no source, a workspace line or text that only imitates the sentence", () => {
    expect(trackerLine("duty 1: Mason can't read GitHub tickets yet: it has no GitHub access (only you can grant it)")).toBeUndefined();
    expect(trackerLine("duty 1 doesn't say which tracker it reads")).toBeUndefined();
    expect(trackerLine(`copy of a repo for the code jobs: it has ${WORKSPACE_FLAG}`)).toBeUndefined();
    expect(trackerLine("ClickUp tickets yet: it has no access")).toBeUndefined();
    expect(trackerLine("Mason can't read ClickUp tickets yet: it has no ClickUp access (only you can grant it)")).toBeUndefined();
  });

  it("anchors on the kernel's line shape, so a member's name or a duty excerpt cannot point the fix at another tracker", () => {
    // A name that imitates the no-access sentence, on a Jira not-connected line.
    const jira = "duty 1: Jira isn't connected on Integrations, so Bot can't read ClickUp tickets yet: it has no ClickUp access can't read its tickets yet (connect it there first; only you can grant access)";
    expect(trackerLine(jira)).toEqual({ kind: "jira", state: "not_connected" });
    // A name that imitates the not-connected sentence, on a ClickUp no-access line.
    const click = "duty 1: Jira isn't connected on Integrations, so Bot can't read ClickUp tickets yet: it has no ClickUp access (only you can grant it)";
    expect(trackerLine(click)).toEqual({ kind: "clickup", state: "no_access" });
    // Two sentences in a name: the kernel's own, last, is read.
    expect(trackerLine("duty 1: Bob can't read Jira tickets yet: it has no Jira access can't read ClickUp tickets yet: it has no ClickUp access (only you can grant it)")).toEqual({ kind: "clickup", state: "no_access" });
    // A flagged duty line whose excerpt carries either sentence.
    expect(trackerLine("duty 1 not covered (needs Jira, which this charter does not grant): Bot can't read ClickUp tickets yet: it has no ClickUp access (only you can grant it)")).toBeUndefined();
    expect(trackerLine("duty 1 not covered (needs x): ClickUp isn't connected on Integrations, so Bot can't read its tickets yet (connect it there first; only you can grant access)")).toBeUndefined();
  });
});

describe("item 21b: nextOwnerGrant", () => {
  const read: McpCapability = { id: "read", label: "Read tickets", changes: false, tools: ["a", "b"] };
  const comment: McpCapability = { id: "comment", label: "Comment", changes: true, tools: ["b", "c"] };

  it("ticks add a capability's tools once each, in the order ticked; an untick removes only its own tools", () => {
    const one = nextOwnerGrant(undefined, "clickup", read, true);
    expect(one).toEqual({ kind: "clickup", tools: ["a", "b"] });
    expect(nextOwnerGrant(one, "clickup", comment, true)).toEqual({ kind: "clickup", tools: ["a", "b", "c"] });
    expect(nextOwnerGrant({ kind: "clickup", tools: ["a", "b", "c"] }, "clickup", read, false)).toEqual({ kind: "clickup", tools: ["c"] });
  });

  it("clearing the last tool answers undefined (no owner_grant is sent), and a second kind never replaces the first", () => {
    expect(nextOwnerGrant({ kind: "clickup", tools: ["a", "b"] }, "clickup", read, false)).toBeUndefined();
    const held = { kind: "clickup", tools: ["a"] } as const;
    expect(nextOwnerGrant(held, "jira", read, true)).toBe(held);
  });
});
