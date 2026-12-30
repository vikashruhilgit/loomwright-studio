// D135: the Requirements tab. The reads (`src/loomwright/requirements.ts`) run on a real git checkout with a real meta
// branch. The conversation (`src/loomwright/requirement-threads.ts`) and the routes (`src/console/requirements.ts`) run
// with fake session starts: no live session, no token spent.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { REQUIREMENTS_ROUTES, isRequirementWrite, requirementsPart } from "../src/console/requirements.js";
import { CONSOLE_PARTS } from "../src/console/index.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { cockpitActionsOf } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitTarget } from "../src/loomwright/actions.js";
import { cockpitStartPolicy } from "../src/loomwright/action-policy.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import type { ReportInstall } from "../src/loomwright/reports.js";
import { MAX_JOINS } from "../src/brain/join.js";
import { appendEvent } from "../src/loop/internal.js";
import { IS_THAT_ALL, JOINED_TURN_NOTE, SPOKEN_TURN_NOTE } from "../src/loomwright/requirement-talk.js";
import { turnActed } from "../src/sessions/turn-acted.js";
import {
  BRAINSTORM_FLAG,
  addToRequirementTurn,
  MAX_TURN_TEXT,
  STARTING_GRACE_MS,
  closeRequirementThread,
  drainRequirementRelays,
  drainWaitingRelays,
  CHOICES_NOTE,
  firstPrompt,
  publishHeld,
  relayRequirementDecision,
  listRequirementThreads,
  reopenRequirementThread,
  replyRequirementThread,
  requirementThreadView,
  startRequirementThread,
  threadTurns,
} from "../src/loomwright/requirement-threads.js";
import type { RequirementThreadDeps } from "../src/loomwright/requirement-threads.js";
import { blobIdOf, isRequirementPath, readRequirementFile, requirementsView, walkCheckoutRequirements } from "../src/loomwright/requirements.js";
import { matchLoomwrightScript } from "../src/sessions/loomwright-scripts.js";
import { classifyToolCall, decideToolUse } from "../src/sessions/policy.js";
import type { SessionRow, ToolPolicy } from "../src/sessions/types.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-18T10:00:00.000Z");
const META = "loomwright-meta";
const R = ".supervisor/requirements";

let tmp: string;
let store: Store;
let checkout: string;
let install: string;
const unregister: (() => void)[] = [];

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-C", cwd, ...args], { encoding: "utf8" });

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d135-"));
  checkout = join(tmp, "widgets");
  install = join(tmp, "loomwright");
  mkdirSync(join(install, "scripts"), { recursive: true });
  mkdirSync(checkout);
  git(checkout, "init", "-q", "-b", "main");
  writeFileSync(join(checkout, ".gitignore"), `.supervisor/\n# loomwright-meta-branch: ${META}\n`);
  git(checkout, "add", ".gitignore");
  git(checkout, "commit", "-q", "-m", "init");
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  for (const u of unregister.splice(0)) u();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** Commit `files` (repo path → text) as the meta branch's only tree, from a scratch clone so the checkout's own tree is untouched. */
function publishMeta(files: Record<string, string>): void {
  const scratch = join(tmp, `meta-${Math.random().toString(36).slice(2)}`);
  mkdirSync(scratch);
  git(scratch, "init", "-q", "-b", META);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(scratch, path, ".."), { recursive: true });
    writeFileSync(join(scratch, path), text);
  }
  git(scratch, "add", "-A", "-f");
  git(scratch, "commit", "-q", "-m", "meta");
  git(checkout, "fetch", "-q", scratch, `+refs/heads/${META}:refs/heads/${META}`);
}

/** Write `text` at `path` in the checkout's working tree. */
function writeLocal(path: string, text: string): void {
  mkdirSync(join(checkout, path, ".."), { recursive: true });
  writeFileSync(join(checkout, path), text);
}

function saveRow(path = checkout): number {
  const known = store.prepare<[string], number>("SELECT id FROM saved_workspaces WHERE path = ?").pluck().get(path);
  if (known !== undefined) return known;
  return store
    .prepare<[string, string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?) RETURNING id")
    .pluck()
    .get(path, "acme/widgets", T0.toISOString(), T0.toISOString()) as number;
}

/** A cached `/backlog` body for workspace `id`, as the report engine stores it. */
function board(id: number, items: readonly Record<string, unknown>[]): void {
  const rel = join("loomwright-reports", String(id), "backlog.json");
  mkdirSync(join(store.dataDir, "loomwright-reports", String(id)), { recursive: true });
  writeFileSync(join(store.dataDir, rel), JSON.stringify({ schema_version: 1, totals: {}, items }));
  store
    .prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, finished_at, status, reason, result_path) VALUES (?, 'backlog', 'contract', '18.28.0', ?, ?, 'ok', NULL, ?)")
    .run(id, T0.toISOString(), T0.toISOString(), rel);
}

describe("requirement paths and blob ids", () => {
  it("accepts only .md files under the requirement folder, with plain segments", () => {
    expect(isRequirementPath(`${R}/2026-12-18-x.md`)).toBe(true);
    expect(isRequirementPath(`${R}/proposed/p.md`)).toBe(true);
    expect(isRequirementPath(`${R}/../secret.md`)).toBe(false);
    expect(isRequirementPath(`${R}/x.txt`)).toBe(false);
    expect(isRequirementPath(".supervisor/automate/run.md")).toBe(false);
    expect(isRequirementPath(`${R}/a\nb.md`)).toBe(false);
    expect(isRequirementPath(`/etc/${R}/x.md`)).toBe(false);
  });

  it("computes the same blob id git does", () => {
    writeFileSync(join(tmp, "f.md"), "# Title\n\nbody ü\n");
    expect(blobIdOf(Buffer.from("# Title\n\nbody ü\n"))).toBe(git(tmp, "hash-object", join(tmp, "f.md")).trim());
  });
});

/** What the runs and the item's file say about a plan item (D186) when no run queued it and its file has no status line. */
const NO_FACTS = { run_check: null, run_checked_in: null, status: null, queued_in: null };

describe("requirementsView: what the tab lists", () => {
  it("lists the meta branch's items, plans and proposed, the checkout's drafts, and each item's board state", () => {
    const same = "# Same story\n\nAs a user…\n";
    publishMeta({
      [`${R}/2026-12-01-000000-same.md`]: same,
      [`${R}/2026-12-02-000000-edited.md`]: "# Edited\n\nold\n",
      [`${R}/_BACKLOG-2026-12-02-plan.md`]: `# The plan\n## Status: done (index document — nothing to implement)\n## Order (run top to bottom)\n- [x] ${R}/2026-12-01-000000-same.md\n- [ ] ${R}/2026-12-02-000000-edited.md\n`,
      [`${R}/proposed/idea.md`]: "# An idea\n",
    });
    writeLocal(`${R}/2026-12-01-000000-same.md`, same);
    writeLocal(`${R}/2026-12-02-000000-edited.md`, "# Edited\n\nnew\n");
    writeLocal(`${R}/2026-12-18-100000-fresh.md`, "# Fresh draft\n");
    writeLocal(`${R}/_BACKLOG-2026-12-18-draft-plan.md`, `# A draft plan\n## Order\n- [ ] ${R}/2026-12-18-100000-fresh.md\n`);
    writeLocal(`${R}/proposed/local-idea.md`, "# A local idea\n");
    const id = saveRow();
    board(id, [{ path: `${R}/2026-12-01-000000-same.md`, state: "in_flight", evidence: "lane L2", pr: 12, pr_state: "OPEN" }, { path: "../evil.md", state: "done" }]);
    const v = requirementsView(store, { id, path: checkout, repo: null });
    expect(v.meta).toMatchObject({ branch: META, error: null });
    expect(v.requirements.map((f) => [f.path, f.title, f.local])).toEqual([
      [`${R}/2026-12-01-000000-same.md`, "Same story", "same"],
      [`${R}/2026-12-02-000000-edited.md`, "Edited", "changed_here"],
    ]);
    expect(v.requirements[0]?.board).toEqual({ state: "in_flight", evidence: "lane L2", pr: 12, pr_state: "OPEN", candidates: [] });
    expect(v.requirements[1]?.board).toBeNull();
    expect(v.plans.map((f) => f.path)).toEqual([`${R}/_BACKLOG-2026-12-02-plan.md`]);
    // A plan doc carries its checklist items (read under any heading), so the tab counts it by its items' states.
    expect(v.plans[0]?.plan_items).toEqual([
      { path: `${R}/2026-12-01-000000-same.md`, checked: true, ...NO_FACTS },
      { path: `${R}/2026-12-02-000000-edited.md`, checked: false, ...NO_FACTS },
    ]);
    expect(v.requirements[0]?.plan_items).toBeUndefined();
    expect(v.proposed.map((f) => [f.path, f.place])).toEqual([
      [`${R}/proposed/idea.md`, "meta"],
      [`${R}/proposed/local-idea.md`, "checkout"],
    ]);
    expect(v.drafts.map((f) => [f.path, f.local, f.title])).toEqual([
      [`${R}/2026-12-02-000000-edited.md`, "changed_here", "Edited"],
      [`${R}/2026-12-18-100000-fresh.md`, "only_here", "Fresh draft"],
      [`${R}/_BACKLOG-2026-12-18-draft-plan.md`, "only_here", "A draft plan"],
    ]);
    // A plan doc not yet published is a draft, and it carries its items too, so its row counts them.
    expect(v.drafts.find((f) => f.path.endsWith("draft-plan.md"))?.plan_items).toEqual([{ path: `${R}/2026-12-18-100000-fresh.md`, checked: false, ...NO_FACTS }]);
    expect(v.drafts.find((f) => f.path.endsWith("fresh.md"))?.plan_items).toBeUndefined();
    expect(v.board_read).toBe(true);
  });

  it("outside branch mode, the checkout's own folder is the list and nothing is a draft", () => {
    writeFileSync(join(checkout, ".gitignore"), ".supervisor/\n");
    writeLocal(`${R}/a.md`, "# A\n");
    writeLocal(`${R}/_BACKLOG-x.md`, "# plan\n- [ ] a.md\n");
    const v = requirementsView(store, { id: saveRow(), path: checkout, repo: null });
    expect(v.meta).toBeNull();
    expect(v.requirements.map((f) => [f.path, f.place, f.local])).toEqual([[`${R}/a.md`, "checkout", null]]);
    expect(v.plans.map((f) => f.path)).toEqual([`${R}/_BACKLOG-x.md`]);
    expect(v.plans[0]?.plan_items).toEqual([{ path: `${R}/a.md`, checked: false, ...NO_FACTS }]);
    expect(v.drafts).toEqual([]);
  });

  it("a meta branch the checkout names but has no ref for reads as an error, with the checkout's files as drafts", () => {
    writeLocal(`${R}/a.md`, "# A\n");
    const v = requirementsView(store, { id: saveRow(), path: checkout, repo: null });
    expect(v.meta).toMatchObject({ branch: META, commit: null, error: "no_ref" });
    expect(v.drafts.map((f) => f.path)).toEqual([`${R}/a.md`]);
  });

  it("never follows a symlink: a linked file is skipped and a linked folder outside the checkout is refused", () => {
    writeFileSync(join(tmp, "outside.md"), "# secret\n");
    writeLocal(`${R}/real.md`, "# Real\n");
    symlinkSync(join(tmp, "outside.md"), join(checkout, R, "link.md"));
    const walk = walkCheckoutRequirements(checkout);
    expect(walk.ok && walk.files.map((f) => f.path)).toEqual([`${R}/real.md`]);
    rmSync(join(checkout, ".supervisor"), { recursive: true });
    mkdirSync(join(tmp, "elsewhere"));
    writeFileSync(join(tmp, "elsewhere", "x.md"), "# x\n");
    mkdirSync(join(checkout, ".supervisor"));
    symlinkSync(join(tmp, "elsewhere"), join(checkout, R));
    expect(walkCheckoutRequirements(checkout)).toEqual({ ok: false, reason: "folder_outside_checkout" });
  });
});

describe("readRequirementFile: the preview", () => {
  it("reads the meta branch's copy or the checkout's, and refuses a path outside the folder", () => {
    publishMeta({ [`${R}/a.md`]: "# On meta\n" });
    writeLocal(`${R}/a.md`, "# Here\n");
    const ws = { id: saveRow(), path: checkout };
    expect(readRequirementFile(store, ws, `${R}/a.md`, "meta")).toMatchObject({ ok: true, title: "On meta", text: "# On meta\n" });
    expect(readRequirementFile(store, ws, `${R}/a.md`, "checkout")).toMatchObject({ ok: true, title: "Here" });
    expect(readRequirementFile(store, ws, `${R}/none.md`, "meta")).toMatchObject({ ok: false, error: "not_found" });
    expect(readRequirementFile(store, ws, "README.md", "checkout")).toMatchObject({ ok: false, error: "invalid_path" });
  });
});

// ---- The conversation ---------------------------------------------------------------------------------------------

function contract(withPo = true): ResolvedCockpitContract {
  const names = Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).filter((n) => withPo || n !== "product-owner");
  return resolveCockpitContract({ plugin_version: "18.3.0", commands: names.map((name) => ({ name })) });
}

interface Env {
  deps: RequirementThreadDeps;
  fake: ReturnType<typeof fakeEventSessions>;
  fetched: number[];
  ws: number;
}

function env(over: Partial<CockpitActionDeps> = {}, c: ResolvedCockpitContract = contract()): Env {
  const fake = fakeEventSessions({ firstId: 300, result: "Here is the story. Shall I publish it?" });
  const ws = saveRow();
  const fetched: number[] = [];
  const actions: CockpitActionDeps = {
    store,
    now: () => T0,
    targetOf: (id) => (id === ws ? ({ workspace: { id: ws, path: checkout, repo: "acme/widgets" }, installPath: install, contract: c } satisfies CockpitTarget) : { error: "workspace_unknown", message: "no such saved workspace" }),
    sessions: fake.sessions,
    wrightSettings: () => ({ model: "claude-test-model", effort: "medium", permissionMode: "default" }),
    killSwitchEngaged: () => false,
    ...over,
  };
  return { deps: { actions, metaFetch: (id) => fetched.push(id) }, fake, fetched, ws };
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

describe("starting a conversation", () => {
  it("starts /product-owner as a cockpit start would: its declared policy, as wright, on Wright's model, the run provider, in the checkout", async () => {
    const { deps, fake, ws } = env();
    const started = await startRequirementThread(deps, { workspaceId: ws, text: 'Let staff "swap" shifts' });
    expect(started.ok).toBe(true);
    const params = fake.started[0]!;
    expect(params.prompt).toBe(`/loomwright:product-owner feature: "Let staff \\"swap\\" shifts" --brainstorm\n\n${CHOICES_NOTE}`);
    const decl = cockpitActionsOf(contract()).find((a) => a.name === "product-owner")!.declaration!;
    expect(params.policy).toEqual(publishHeld(cockpitStartPolicy(decl, [BRAINSTORM_FLAG]).policy));
    expect(params).toMatchObject({ agent: "wright", model: "claude-test-model", effort: "medium", permissionMode: "default", cwd: checkout, authUse: "run" });
    expect(params.claimHolder).toMatch(/^loomwright@/);
    expect(params.continueFrom).toBeUndefined();
    expect(params.policy.allowedTools).toContain("AskUserQuestion");
  });

  it("the owner's switch drops --brainstorm, and a Discuss names the file it refines", async () => {
    const { deps, fake, ws } = env();
    await startRequirementThread(deps, { workspaceId: ws, text: "smaller", brainstorm: false, refines: `${R}/a.md` });
    expect(fake.started[0]!.prompt).toBe(`/loomwright:product-owner feature: "Refine the existing requirement ${R}/a.md: smaller"\n\n${CHOICES_NOTE}`);
    expect(firstPrompt("x", true, null)).toBe('/loomwright:product-owner feature: "x" --brainstorm');
  });

  it("refuses before any row: bad words, a bad refine path, the kill switch, no product-owner, no Wright settings", async () => {
    const count = (): number => store.prepare<[], number>("SELECT count(*) FROM requirement_threads").pluck().get() as number;
    const a = env();
    expect(await startRequirementThread(a.deps, { workspaceId: a.ws, text: "  " })).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await startRequirementThread(a.deps, { workspaceId: a.ws, text: "x".repeat(MAX_TURN_TEXT + 1) })).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await startRequirementThread(a.deps, { workspaceId: a.ws, text: "x", refines: "../../etc/passwd" })).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await startRequirementThread(a.deps, { workspaceId: a.ws, text: "x", brainstorm: "yes" })).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await startRequirementThread(a.deps, { workspaceId: 999, text: "x" })).toMatchObject({ ok: false, error: "workspace_unknown" });
    expect(await startRequirementThread(env({ killSwitchEngaged: () => true }).deps, { workspaceId: a.ws, text: "x" })).toMatchObject({ ok: false, error: "kill_switch" });
    expect(await startRequirementThread(env({ runWaits: () => "Not now: maya." }).deps, { workspaceId: a.ws, text: "x" })).toMatchObject({ ok: false, error: "project_busy", message: "Not now: maya." });
    expect(await startRequirementThread(env({}, contract(false)).deps, { workspaceId: a.ws, text: "x" })).toMatchObject({ ok: false, error: "action_unknown" });
    expect(await startRequirementThread(env({ wrightSettings: () => undefined }).deps, { workspaceId: a.ws, text: "x" })).toMatchObject({ ok: false, error: "wright_settings_unreadable" });
    expect(count()).toBe(0);
    expect(a.fake.started).toHaveLength(0);
  });

  it("a start the session manager refuses closes the turn failed, naming the refusal", async () => {
    const { deps, fake, ws } = env();
    fake.sessions.startSession.mockRejectedValueOnce(Object.assign(new Error("over budget"), { code: "budget_exceeded" }));
    expect(await startRequirementThread(deps, { workspaceId: ws, text: "x" })).toMatchObject({ ok: false, error: "session_not_started", message: "budget_exceeded: over budget" });
    const [turn] = threadTurns(store, 1);
    expect(turn).toMatchObject({ status: "failed", outcome: "session_not_started: budget_exceeded: over budget", session_id: null });
  });
});

describe("a turn's end and the owner's reply", () => {
  it("records the product-owner's reply, fetches the meta mirror, and continues the same conversation on the reply", async () => {
    const { deps, fake, fetched, ws } = env();
    const started = await startRequirementThread(deps, { workspaceId: ws, text: "first" });
    if (!started.ok) throw new Error("not started");
    const thread = started.thread.id;
    expect(await replyRequirementThread(deps, { threadId: thread, text: "too soon" })).toMatchObject({ ok: false, error: "turn_running" });
    fake.end(300, "completed");
    await flush();
    await flush();
    expect(threadTurns(store, thread)[0]).toMatchObject({ status: "done", reply: "Here is the story. Shall I publish it?", session_id: 300 });
    expect(fetched).toEqual([ws]);
    const replied = await replyRequirementThread(deps, { threadId: thread, text: "Yes, publish it" });
    expect(replied.ok).toBe(true);
    expect(fake.started[1]).toMatchObject({ prompt: `Yes, publish it\n\n${CHOICES_NOTE}`, continueFrom: 300, agent: "wright", cwd: checkout });
    expect(fake.started[1]!.policy).toEqual(fake.started[0]!.policy);
    const list = listRequirementThreads(deps, ws);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: "first", turns: 2, last_turn: "running", session_ids: [300, 301] });
  });

  it("a stopped turn reads stopped, and the next reply still continues it", async () => {
    const { deps, fake, ws } = env();
    const started = await startRequirementThread(deps, { workspaceId: ws, text: "first" });
    if (!started.ok) throw new Error("not started");
    fake.end(300, "stopped");
    await flush();
    expect(threadTurns(store, started.thread.id)[0]).toMatchObject({ status: "stopped", reply: null });
    expect((await replyRequirementThread(deps, { threadId: started.thread.id, text: "go on" })).ok).toBe(true);
  });

  it("a last session the owner dismissed can't be continued, and a closed thread takes no reply", async () => {
    const { deps, fake, ws } = env();
    const started = await startRequirementThread(deps, { workspaceId: ws, text: "first" });
    if (!started.ok) throw new Error("not started");
    fake.end(300, "abandoned");
    await flush();
    expect(await replyRequirementThread(deps, { threadId: started.thread.id, text: "again" })).toMatchObject({ ok: false, error: "not_continuable" });
    expect(closeRequirementThread(deps, started.thread.id)).toMatchObject({ ok: true, thread: { status: "closed" } });
    expect(await replyRequirementThread(deps, { threadId: started.thread.id, text: "again" })).toMatchObject({ ok: false, error: "thread_closed" });
    expect(await replyRequirementThread(deps, { threadId: 999, text: "x" })).toMatchObject({ ok: false, error: "thread_unknown" });
  });

  it("a reopened thread goes on where it was, and reopening starts nothing", async () => {
    const { deps, fake, ws } = env();
    const started = await startRequirementThread(deps, { workspaceId: ws, text: "first" });
    if (!started.ok) throw new Error("not started");
    const id = started.thread.id;
    fake.end(300, "completed");
    await flush();
    closeRequirementThread(deps, id);
    expect(reopenRequirementThread(deps, id)).toMatchObject({ ok: true, thread: { status: "open" } });
    // Once more changes nothing.
    expect(reopenRequirementThread(deps, id)).toMatchObject({ ok: true, thread: { status: "open" } });
    expect(fake.started).toHaveLength(1);
    expect((await replyRequirementThread(deps, { threadId: id, text: "go on" })).ok).toBe(true);
    expect(fake.started[1]).toMatchObject({ continueFrom: 300 });
    expect(reopenRequirementThread(deps, 999)).toMatchObject({ ok: false, error: "thread_unknown" });
  });

  it("closing waits for the running turn", async () => {
    const { deps, ws } = env();
    const started = await startRequirementThread(deps, { workspaceId: ws, text: "first" });
    if (!started.ok) throw new Error("not started");
    expect(closeRequirementThread(deps, started.thread.id)).toMatchObject({ ok: false, error: "turn_running" });
  });

  it("a turn whose session ended while no process watched it reads lost (invariant 2: at most the step is lost)", () => {
    const { deps, fake, ws } = env();
    const now = T0.toISOString();
    const thread = Number(store.prepare("INSERT INTO requirement_threads (workspace_id, title, brainstorm, snapshot_json, status, created_at, updated_at) VALUES (?, 't', 1, '{}', 'open', ?, ?)").run(ws, now, now).lastInsertRowid);
    store.prepare("INSERT INTO requirement_turns (thread_id, text, session_id, status, started_at) VALUES (?, 'a', 900, 'running', ?)").run(thread, now);
    store.prepare("INSERT INTO requirement_turns (thread_id, text, session_id, status, started_at) VALUES (?, 'b', NULL, 'running', ?)").run(thread, new Date(T0.getTime() - STARTING_GRACE_MS - 1).toISOString());
    fake.rows.set(900, { id: 900, agent: "wright", status: "completed" } as unknown as SessionRow);
    listRequirementThreads(deps, ws);
    const turns = threadTurns(store, thread);
    expect(turns.map((t) => t.status)).toEqual(["lost", "lost"]);
    expect(turns[0]?.outcome).toContain("ended completed while Studio was not recording it");
  });
});

describe("a conversation's files", () => {
  it("lists the files created or changed since it started, each draft until the meta branch holds the same bytes", async () => {
    writeLocal(`${R}/old.md`, "# Old\n");
    writeLocal(`${R}/edit.md`, "# Edit v1\n");
    const { deps, ws } = env();
    const started = await startRequirementThread(deps, { workspaceId: ws, text: "x" });
    if (!started.ok) throw new Error("not started");
    writeLocal(`${R}/edit.md`, "# Edit v2\n");
    writeLocal(`${R}/2026-12-18-new.md`, "# New\n");
    let view = requirementThreadView(deps, started.thread.id, checkout)!;
    expect(view.files).toEqual([
      { path: `${R}/2026-12-18-new.md`, change: "created", published: false },
      { path: `${R}/edit.md`, change: "changed", published: false },
    ]);
    expect(view.live_session).toEqual({ id: 300, status: "running" });
    publishMeta({ [`${R}/2026-12-18-new.md`]: "# New\n" });
    view = requirementThreadView(deps, started.thread.id, checkout)!;
    expect(view.files.find((f) => f.path.endsWith("new.md"))?.published).toBe(true);
  });
});

// ---- The routes -----------------------------------------------------------------------------------------------------

function req(method: string, path: string, params: Record<string, string>, body?: unknown, query: Record<string, string> = {}, session = false): ContributedRouteRequest {
  return { store, now: () => T0, method, params, query, body, ...(session ? { caller: { client: "session" } } : { caller: { client: "app" } }) } as unknown as ContributedRouteRequest;
}

function handler(method: string, path: string): (r: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  const route = requirementsPart.routes.find((r) => r.method === method && r.path === path);
  if (route === undefined) throw new Error(`no route ${method} ${path}`);
  return async (r) => route.handler(r);
}

describe("said aloud in a talk (D281)", () => {
  /** A conversation whose first, typed turn was answered. `replace`: the session manager's own rule, on the gate's record. */
  async function talked(over: Partial<CockpitActionDeps> = {}) {
    const e = env(over);
    const started = await startRequirementThread(e.deps, { workspaceId: e.ws, text: "first" });
    if (!started.ok) throw new Error("not started");
    const end = async (id: number, status: "completed" | "stopped" = "completed"): Promise<void> => {
      e.fake.end(id, status);
      for (let i = 0; i < 4; i += 1) await flush();
    };
    await end(300);
    const thread = started.thread.id;
    let ended: () => void = () => undefined;
    const sessions = {
      getSession: e.fake.sessions.getSession,
      replaceSession: (id: number, onAccepted: () => void) => {
        if (e.fake.rows.get(id)?.status !== "running") return { ok: false as const, reason: "not_running" as const };
        if (turnActed(store, id)) return { ok: false as const, reason: "acted" as const };
        onAccepted();
        return { ok: true as const, ended: new Promise<"stopped">((done) => (ended = () => done("stopped"))) };
      },
    };
    const call = (id: number, tool: string, decision = "allow", reason = "tool_allowed"): void => {
      store.prepare("INSERT OR IGNORE INTO sessions (id, status, created_at, updated_at) VALUES (?, 'running', ?, ?)").run(id, T0.toISOString(), T0.toISOString());
      appendEvent(store, "tool_decision", { sessionId: id, taskId: null }, { tool, decision, reason }, T0.toISOString());
    };
    return {
      ...e, thread, end, call,
      say: (text: string) => replyRequirementThread(e.deps, { threadId: thread, text, spoken: true }),
      add: (text: string, turn = 2) => addToRequirementTurn(e.deps, sessions, { threadId: thread, turn, text }),
      /** The stopped session is gone, and its own end has been told as well. */
      gone: async (id: number) => (await end(id, "stopped"), ended(), await flush(), await flush()),
      turn: () => threadTurns(store, thread).at(-1),
    };
  }

  it("a spoken reply is told to collect with short answers, ask whether that is everything, and take no yes for a card", async () => {
    const t = await talked();
    expect((await t.say("Staff swap shifts")).ok).toBe(true);
    expect(t.fake.started[1]!.prompt).toBe(`${SPOKEN_TURN_NOTE}\n\nThe owner's message:\nStaff swap shifts`);
    expect(SPOKEN_TURN_NOTE).toContain(IS_THAT_ALL);
    // Aloud or typed, the session may do the same: every held step is still held.
    expect(t.fake.started[1]!.policy).toEqual(t.fake.started[0]!.policy);
    expect(t.turn()?.text).toBe("Staff swap shifts");
    await t.end(301);
    expect((await replyRequirementThread(t.deps, { threadId: t.thread, text: "typed" })).ok).toBe(true);
    expect(t.fake.started[2]!.prompt).toBe(`typed\n\n${CHOICES_NOTE}`);
    expect(await replyRequirementThread(t.deps, { threadId: t.thread, text: "x", spoken: "yes" })).toMatchObject({ ok: false, error: "invalid_input" });
  });

  it("added words: one message, one answer, in the same conversation; the stopped session's end touches nothing", async () => {
    const t = await talked();
    await t.say("Staff swap shifts");
    t.call(301, "Read");
    expect(t.add("on Fridays only")).toEqual({ ok: true, text: "Staff swap shifts\non Fridays only", restarts: 1 });
    expect(t.turn()).toMatchObject({ status: "running", session_id: null });
    // Nothing starts before the stopped one has ended, and a second reply waits as for any running turn.
    expect(t.fake.started).toHaveLength(2);
    expect(await t.say("x")).toMatchObject({ ok: false, error: "turn_running" });
    expect(t.add("too soon")).toMatchObject({ ok: false, error: "not_started" });
    await t.gone(301);
    expect(t.fake.started[2]).toMatchObject({ continueFrom: 301, prompt: `${SPOKEN_TURN_NOTE}\n\n${JOINED_TURN_NOTE}\n\nThe owner's message:\nStaff swap shifts\non Fridays only` });
    expect(t.turn()).toMatchObject({ status: "running", session_id: 302, reply: null });
    await t.end(302);
    expect(t.turn()).toMatchObject({ status: "done", text: "Staff swap shifts\non Fridays only" });
    expect(threadTurns(store, t.thread)).toHaveLength(2);
  });

  it("a session that hadn't begun leaves no conversation, so the one before it goes on", async () => {
    const t = await talked();
    await t.say("a");
    t.fake.rows.set(301, { ...t.fake.rows.get(301)!, status: "starting" });
    // The real manager stops a starting session as well; the stand-in only knows running ones.
    const sessions = { getSession: t.fake.sessions.getSession, replaceSession: (_: number, accepted: () => void) => (accepted(), { ok: true as const, ended: Promise.resolve("stopped" as const) }) };
    expect(addToRequirementTurn(t.deps, sessions, { threadId: t.thread, turn: 2, text: "b" })).toMatchObject({ ok: true });
    await flush();
    await flush();
    expect(t.fake.started[2]).toMatchObject({ continueFrom: 300 });
  });

  it.each([["Write", "allow", "tool_allowed"], ["Bash", "allow", "loomwright_script"], ["Task", "allow", "tool_allowed"], ["Bash", "deny", "approval_required"]])("a turn that did something (%s, %s %s) goes on, and the words are the next message", async (tool, decision, reason) => {
    const t = await talked();
    await t.say("That's all, write it");
    t.call(301, tool, decision, reason);
    expect(t.add("and Mondays")).toMatchObject({ ok: false, error: "acted" });
    expect(t.turn()).toMatchObject({ text: "That's all, write it", session_id: 301, status: "running" });
  });

  it("refuses a typed turn, an answered one, one of another conversation, too much, too often, and the kill switch before anything stops", async () => {
    let killed = false;
    const t = await talked({ killSwitchEngaged: () => killed });
    expect(t.add("x", 1)).toMatchObject({ ok: false, error: "not_joinable" });
    expect(t.add("x", 99)).toMatchObject({ ok: false, error: "invalid_input" });
    await t.say("a");
    expect(t.add("x".repeat(MAX_TURN_TEXT))).toMatchObject({ ok: false, error: "too_long" });
    killed = true;
    expect(t.add("x")).toMatchObject({ ok: false, error: "kill_switch" });
    expect(t.turn()).toMatchObject({ text: "a", session_id: 301 });
    killed = false;
    for (let n = 1; n <= MAX_JOINS; n += 1) {
      expect(t.add(`part ${n}`)).toMatchObject({ ok: true, restarts: n });
      await t.gone(300 + n);
    }
    expect(t.add("more")).toMatchObject({ ok: false, error: "limit" });
    await t.end(301 + MAX_JOINS);
    expect(t.add("late")).toMatchObject({ ok: false, error: "answered" });
  });
});

describe("the routes", () => {
  it("are the console's, and only the writes are refused to a session by the server", () => {
    expect(CONSOLE_PARTS).toContain(requirementsPart);
    expect(requirementsPart.routes.map((r) => `${r.method} ${r.path}`)).toEqual(REQUIREMENTS_ROUTES.map((r) => `${r.method} ${r.path}`));
    expect(isRequirementWrite("POST", "/loomwright/workspaces/3/requirements/threads")).toBe(true);
    expect(isRequirementWrite("POST", "/loomwright/requirement-threads/4/turns")).toBe(true);
    expect(isRequirementWrite("POST", "/loomwright/requirement-threads/4/close")).toBe(true);
    expect(isRequirementWrite("POST", "/loomwright/requirement-threads/4/reopen")).toBe(true);
    expect(isRequirementWrite("POST", "/loomwright/requirement-threads/4/add")).toBe(true);
    expect(isRequirementWrite("GET", "/loomwright/requirement-threads/4")).toBe(false);
    expect(isRequirementWrite("GET", "/loomwright/workspaces/3/requirements")).toBe(false);
  });

  it("answer 503 with no cockpit engine, and refuse a session's write before anything", async () => {
    expect((await handler("GET", "/loomwright/workspaces/:id/requirements")(req("GET", "", { id: "1" }))).status).toBe(503);
    const refused = await handler("POST", "/loomwright/workspaces/:id/requirements/threads")(req("POST", "", { id: "1" }, { text: "x" }, {}, true));
    expect(refused).toMatchObject({ status: 403, body: { error: "session_refused" } });
  });

  it("with the engine: start, read, reply and close a conversation, and preview a file", async () => {
    const fake = fakeEventSessions({ firstId: 700, result: "Drafted." });
    const ws = saveRow();
    const lwContract = { plugin_name: "loomwright", plugin_version: "18.3.0", contract_schema_version: 1, agents: [], commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).map((name) => ({ name })), skills: [], result_schemas: [], hooks: [] } as unknown as LoomwrightContract;
    unregister.push(
      registerLoomwrightCockpit(store, {
        now: () => T0,
        sessions: fake.sessions,
        wrightSettings: () => ({ model: "claude-test-model", effort: "medium", permissionMode: "default" }),
        baseEnv: {},
        homeDir: () => tmp,
        resolveInstall: (): ReportInstall => ({ installPath: install, contract: lwContract }),
        reportRunner: async () => "{}",
        setupRunner: async () => "",
        gh: async () => "{}",
        readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
        killSwitchEngaged: () => false,
        metaFetch: () => null,
      }),
    );
    writeLocal(`${R}/draft.md`, "# A draft\n");
    const list = await handler("GET", "/loomwright/workspaces/:id/requirements")(req("GET", "", { id: String(ws) }));
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ workspace_id: ws, drafts: [{ path: `${R}/draft.md` }], holding_runs: [], threads: [] });
    const file = await handler("GET", "/loomwright/workspaces/:id/requirements/file")(req("GET", "", { id: String(ws) }, undefined, { path: `${R}/draft.md`, place: "checkout" }));
    expect(file).toMatchObject({ status: 200, body: { title: "A draft", text: "# A draft\n" } });
    expect((await handler("GET", "/loomwright/workspaces/:id/requirements/file")(req("GET", "", { id: String(ws) }, undefined, { path: "x", place: "elsewhere" }))).status).toBe(400);
    const start = await handler("POST", "/loomwright/workspaces/:id/requirements/threads")(req("POST", "", { id: String(ws) }, { text: "A new idea", brainstorm: true }));
    expect(start.status).toBe(200);
    const threadId = (start.body as { thread: number }).thread;
    expect(fake.started[0]?.prompt).toBe(`/loomwright:product-owner feature: "A new idea" --brainstorm\n\n${CHOICES_NOTE}`);
    const view = await handler("GET", "/loomwright/requirement-threads/:id")(req("GET", "", { id: String(threadId) }));
    expect(view).toMatchObject({ status: 200, body: { thread: { id: threadId, workspace_id: ws, turns_list: [{ text: "A new idea", status: "running", session_id: 700 }] } } });
    expect((await handler("POST", "/loomwright/requirement-threads/:id/turns")(req("POST", "", { id: String(threadId) }, { text: "more" }))).status).toBe(409);
    fake.end(700, "completed");
    await flush();
    await flush();
    const reply = await handler("POST", "/loomwright/requirement-threads/:id/turns")(req("POST", "", { id: String(threadId) }, { text: "more" }));
    expect(reply.status).toBe(200);
    expect(fake.started[1]).toMatchObject({ prompt: `more\n\n${CHOICES_NOTE}`, continueFrom: 700 });
    fake.end(701, "completed");
    await flush();
    await flush();
    expect(await handler("POST", "/loomwright/requirement-threads/:id/close")(req("POST", "", { id: String(threadId) }))).toMatchObject({ status: 200, body: { status: "closed" } });
    const reopen = handler("POST", "/loomwright/requirement-threads/:id/reopen");
    expect(await reopen(req("POST", "", { id: String(threadId) }, undefined, {}, true))).toMatchObject({ status: 403, body: { error: "session_refused" } });
    expect((await handler("POST", "/loomwright/requirement-threads/:id/turns")(req("POST", "", { id: String(threadId) }, { text: "more" })))).toMatchObject({ status: 409, body: { error: "thread_closed" } });
    expect(await reopen(req("POST", "", { id: String(threadId) }))).toMatchObject({ status: 200, body: { status: "open" } });
    expect((await handler("GET", "/loomwright/requirement-threads/:id")(req("GET", "", { id: "9999" }))).status).toBe(404);
  });
});

// ---- The publish, held for the owner, and the owner's decisions ---------------------------------------------------

describe("the publish is one held step, never refused and never run unasked", () => {
  const SCRIPTS = "/opt/lw/scripts";
  const HELPERS = `${SCRIPTS}/automate-helpers.sh`;
  const base = (over: Partial<ToolPolicy> = {}): ToolPolicy => ({ allowedTools: ["Bash"], allowedBashPrefixes: [], loomwrightScripts: ["automate-helpers.sh"], ...over });

  it("publishHeld releases meta-publish and holds it: a hold that exempted it is tightened, a missing one added", () => {
    const exempt = publishHeld(base({ heldLoomwrightSteps: [{ script: "automate-helpers.sh", except: ["backlog", "meta-publish"], why: "declared" }] }));
    expect(exempt.heldLoomwrightSteps).toEqual([{ script: "automate-helpers.sh", except: ["backlog"], why: "declared" }]);
    expect(exempt.releasedLoomwrightSubcommands).toEqual([{ script: "automate-helpers.sh", subcommand: "meta-publish" }]);
    expect(publishHeld(base()).heldLoomwrightSteps).toEqual([{ script: "automate-helpers.sh", except: [], why: "publishes requirement files to the project's metadata branch" }]);
    // A policy that never admits the helper is left as it is.
    const none = base({ loomwrightScripts: [] });
    expect(publishHeld(none)).toBe(none);
  });

  it("the rail admits a released subcommand only at the first position, and no other refused one", () => {
    const released = [{ script: "automate-helpers.sh", subcommand: "meta-publish" }];
    const call = `bash ${HELPERS} meta-publish --paths-from /tmp/p.txt --root /repo`;
    expect(matchLoomwrightScript(call, [HELPERS])).toBeUndefined();
    expect(matchLoomwrightScript(call, [HELPERS], undefined, undefined, false, released)).toBe(HELPERS);
    for (const other of ["trail-pr", "closeout", "wave-build", "lane-launch", "meta-publish=x"]) {
      expect(matchLoomwrightScript(`bash ${HELPERS} ${other}`, [HELPERS], undefined, undefined, false, released), other).toBeUndefined();
    }
    // meta-sync.sh reads its refused words at any position: a release never reaches it.
    expect(matchLoomwrightScript(`bash ${SCRIPTS}/meta-sync.sh push`, [`${SCRIPTS}/meta-sync.sh`], undefined, undefined, false, [{ script: "meta-sync.sh", subcommand: "push" }])).toBeUndefined();
  });

  it("the gate lets the released call reach the rail, which holds it as a loomwright step", () => {
    const policy = { ...publishHeld(base({ heldLoomwrightSteps: [{ script: "automate-helpers.sh", except: ["backlog", "item-state"], why: "egress" }] })), admittedScriptPaths: [HELPERS] };
    const call = `bash ${HELPERS} meta-publish --paths-from /tmp/p.txt --root /repo`;
    expect(decideToolUse(policy, "Bash", { command: call })).toMatchObject({ decision: "allow" });
    expect(decideToolUse({ ...policy, releasedLoomwrightSubcommands: undefined }, "Bash", { command: call })).toMatchObject({ decision: "deny", reason: "bash_prefix_not_allowed" });
    const classed = classifyToolCall("Bash", { command: call }, { dataDir: join(tmp, "data"), homeDir: tmp, cwd: checkout, admittedScriptPaths: [HELPERS], heldLoomwrightSteps: policy.heldLoomwrightSteps });
    expect(classed).toMatchObject({ kind: "outward", action: "loomwright_step automate-helpers.sh meta-publish: egress" });
  });
});

describe("an owner decision on a conversation's card", () => {
  function approval(id: number, session: number, status: "approved" | "denied" | "pending", command = "bash /opt/lw/scripts/automate-helpers.sh meta-publish --paths-from /tmp/p.txt --root /repo"): void {
    store
      .prepare("INSERT INTO approvals (id, requesting_agent, requesting_session, action, payload_json, status, decision) VALUES (?, 'wright', ?, ?, ?, ?, ?)")
      .run(id, session, "loomwright_step automate-helpers.sh meta-publish: publishes", JSON.stringify({ tool: "Bash", input: { command } }), status, status === "approved" ? "once" : status === "denied" ? "deny" : null);
  }

  async function threadWithEndedTurn(): Promise<Env & { thread: number }> {
    const e = env();
    const started = await startRequirementThread(e.deps, { workspaceId: e.ws, text: "first" });
    if (!started.ok) throw new Error("not started");
    return { ...e, thread: started.thread.id };
  }

  it("is the conversation's: an approval becomes its next turn, which runs the approved command again under its own policy", async () => {
    const { deps, fake, thread } = await threadWithEndedTurn();
    store.pragma("foreign_keys = OFF");
    approval(71, 300, "approved");
    // The card was decided while the turn still ran: recorded, and told once the turn ends.
    expect(relayRequirementDecision(store, "approval:71", T0)).toBe(true);
    expect(fake.started).toHaveLength(1);
    fake.end(300, "completed");
    await flush();
    await flush();
    expect(fake.started).toHaveLength(2);
    expect(fake.started[1]).toMatchObject({ continueFrom: 300, agent: "wright" });
    expect(fake.started[1]!.prompt).toContain("The owner approved this held step in Studio: loomwright_step automate-helpers.sh meta-publish");
    expect(fake.started[1]!.prompt).toContain("bash /opt/lw/scripts/automate-helpers.sh meta-publish --paths-from /tmp/p.txt --root /repo");
    expect(fake.started[1]!.policy).toEqual(fake.started[0]!.policy);
    const turns = threadTurns(store, thread);
    expect(turns.map((t) => [t.status, t.text])).toEqual([
      ["done", "first"],
      ["running", "Approved in Studio: loomwright_step automate-helpers.sh meta-publish: publishes"],
    ]);
    // Recorded once: a redelivery relays nothing more.
    expect(relayRequirementDecision(store, "approval:71", T0)).toBe(true);
    await drainRequirementRelays(deps, thread);
    expect(fake.started).toHaveLength(2);
  });

  /** An approved step of a conversation whose session has ended, and a restart: the same data, nothing in memory. */
  async function approvedStep(refusal: Partial<CockpitActionDeps>) {
    const { deps, fake, thread } = await threadWithEndedTurn();
    fake.end(300, "completed");
    await flush();
    store.pragma("foreign_keys = OFF");
    approval(73, 300, "approved");
    relayRequirementDecision(store, "approval:73", T0);
    const depsNow = (over: Partial<CockpitActionDeps>) => ({ ...deps, actions: { ...deps.actions, store, runWaits: () => undefined, ...over } });
    await drainRequirementRelays(depsNow(refusal), thread);
    await drainWaitingRelays(depsNow(refusal));
    const { dataDir } = store;
    store.close();
    store = new Store({ dataDir });
    return { fake, depsNow };
  }

  it("an approved step that waits for its project starts by itself when that is free, also after a restart (D259)", async () => {
    const { fake, depsNow } = await approvedStep({ runWaits: () => "Not now." });
    await drainWaitingRelays(depsNow({ runWaits: () => "Not now." }));
    expect(fake.started).toHaveLength(1);
    await drainWaitingRelays(depsNow({}));
    expect(fake.started).toHaveLength(2);
    await drainWaitingRelays(depsNow({}));
    expect(fake.started).toHaveLength(2);
    expect(store.prepare("SELECT count(*) FROM events WHERE kind = 'requirement_relay_waits'").pluck().get()).toBe(1);
  });

  it("one that waited when the chat was closed goes with the owner's next message after a reopen, not by itself", async () => {
    const { fake, depsNow } = await approvedStep({ runWaits: () => "Not now." });
    const free = depsNow({});
    closeRequirementThread(free, 1);
    await drainWaitingRelays(free);
    expect(reopenRequirementThread(free, 1)).toMatchObject({ ok: true });
    await drainWaitingRelays(free);
    expect(fake.started).toHaveLength(1);
    expect((await replyRequirementThread(free, { threadId: 1, text: "Go on" })).ok).toBe(true);
    expect(fake.started[1]!.prompt).toContain("The owner approved this held step in Studio");
  });

  it("one that waits for another reason is left for the owner's next message, also after a restart and after a wait for the project", async () => {
    const { fake, depsNow } = await approvedStep({ killSwitchEngaged: () => true });
    await drainWaitingRelays(depsNow({}));
    expect(fake.started).toHaveLength(1);
    await drainRequirementRelays(depsNow({ runWaits: () => "Not now." }), 1);
    await drainWaitingRelays(depsNow({ killSwitchEngaged: () => true }));
    await drainWaitingRelays(depsNow({}));
    expect(fake.started).toHaveLength(1);
  });

  it("a denial starts nothing and is told in the owner's next message", async () => {
    const { deps, fake, thread } = await threadWithEndedTurn();
    fake.end(300, "completed");
    await flush();
    store.pragma("foreign_keys = OFF");
    approval(72, 300, "denied");
    expect(relayRequirementDecision(store, "approval:72", T0)).toBe(true);
    await flush();
    expect(fake.started).toHaveLength(1);
    expect((await replyRequirementThread(deps, { threadId: thread, text: "Keep it local for now" })).ok).toBe(true);
    expect(fake.started[1]!.prompt).toBe(`The owner declined this held step in Studio: loomwright_step automate-helpers.sh meta-publish: publishes. Don't run it; say what that leaves undone.\n\nThe owner's message:\nKeep it local for now\n\n${CHOICES_NOTE}`);
    expect(threadTurns(store, thread)[1]?.text).toBe("Keep it local for now");
  });

  it("after a restart, a recorded approval drains at once: the turn left running is closed lost first", async () => {
    // The kernel stopped mid-turn: the turn row is still running, its session ended unwatched, and the owner's
    // approval of that session's card was recorded. Nothing has read the thread since.
    const { deps, fake, ws } = env();
    const now = T0.toISOString();
    const thread = Number(store.prepare("INSERT INTO requirement_threads (workspace_id, title, brainstorm, snapshot_json, status, created_at, updated_at) VALUES (?, 't', 1, '{}', 'open', ?, ?)").run(ws, now, now).lastInsertRowid);
    store.prepare("INSERT INTO requirement_turns (thread_id, text, session_id, status, started_at) VALUES (?, 'publish it', 900, 'running', ?)").run(thread, now);
    fake.rows.set(900, { id: 900, agent: "wright", status: "completed" } as unknown as SessionRow);
    store.pragma("foreign_keys = OFF");
    approval(75, 900, "approved");
    expect(relayRequirementDecision(store, "approval:75", T0)).toBe(true);
    const started = await drainRequirementRelays(deps, thread);
    expect(started).toMatchObject({ ok: true });
    expect(threadTurns(store, thread).map((t) => t.status)).toEqual(["lost", "running"]);
    expect(fake.started).toHaveLength(1);
    expect(fake.started[0]).toMatchObject({ continueFrom: 900 });
    expect(fake.started[0]!.prompt).toContain("The owner approved this held step in Studio");
    expect(fake.started[0]!.prompt.endsWith(`\n\n${CHOICES_NOTE}`)).toBe(true);
  });

  it("is not the conversation's for another session, a pending card, or another source", async () => {
    await threadWithEndedTurn();
    store.pragma("foreign_keys = OFF");
    approval(73, 999, "approved");
    approval(74, 300, "pending");
    expect(relayRequirementDecision(store, "approval:73", T0)).toBe(false);
    expect(relayRequirementDecision(store, "approval:74", T0)).toBe(false);
    expect(relayRequirementDecision(store, "telegram:1", T0)).toBe(false);
    expect(relayRequirementDecision(store, null, T0)).toBe(false);
  });
});
