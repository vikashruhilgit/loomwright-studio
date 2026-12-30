// D183 (amends D170's "nothing is retried"): an add to the live run that gave no answer (Studio's timeout ended it) or
// met a busy run lock is not a refusal. The start still queues its run as the fallback, and the kernel tries the join
// again on the due tick (`joinRetriesDue`), reading the run file first so no item is ever added twice.
//
// The live case (2026-12-23, workspace 3, run automate-2026-12-17-202218): the owner approved card #332, action run 21,
// `--backlog …/_BACKLOG-2026-12-21-231606-archive-gaps-market-p1s.md` with owner_join, 3 items. Loomwright 19.0.0's add
// ran past the kernel's 150 s at load ~90 and was ended: event 151275 `joined: false, exit: null`, and queue row 16110
// parked `run_queued: run_live: automate-2026-12-17-202218` behind a run that had hours to go. The items were never in
// the run's Queue and the owner was not told. Before D183 every case below that expects a second try read the first
// fallback as final: `joinRetriesDue` did not exist, and the queued run waited behind the whole live run.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { readRunState } from "../src/automate/run-state.js";
import { JOINED_LIVE_RUN, RUN_JOIN_EVENT, RUN_JOIN_SOURCE, getCockpitRun, joinRetriesDue, startCockpitAction } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitTarget } from "../src/loomwright/actions.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ScriptResult, ScriptRun } from "../src/loomwright/lanes.js";
import { queuePageRun, setProjectManager } from "../src/loomwright/project-crew.js";
import { JOIN_RETRY_DELAYS_MS, JOIN_TRIES, QUEUE_ADD_ACTION, QUEUE_ADD_TIMEOUT_MS, addVerdictOf, queueItemsOf } from "../src/loomwright/run-join.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const T0 = new Date("2026-12-23T17:08:52.000Z");
const REPO = "o/r";
const RUN = "automate-2026-12-17-202218";
const PLAN = ".supervisor/requirements/archive-gaps-2026-12-21/_BACKLOG-2026-12-21-231606-archive-gaps-market-p1s.md";
const ITEM = (n: number): string => `.supervisor/requirements/archive-gaps-2026-12-21/2026-12-21-23160${n}-item-${n}.md`;
const ITEMS = [ITEM(1), ITEM(2), ITEM(3)];
const COORD = 902;
const QUEUE_ADD_ARGS = ["add", "<runfile>", "--item", "<items>", "--by", "owner", "--owner-command", "<owner_command>", "--json"] as const;

const runFileText = (queue: readonly string[] = [], status = "running"): string =>
  [
    "# Automate Run: a plan (2026-12-17)",
    `## Status: ${status}`,
    "## Source",
    "- backlog x",
    "## Run Config",
    "- mode: safe (source: default) | limit: 43 | trust_unprotected: false (source: default)",
    "- parallel: 5",
    "- wave_mode: off (source: profile)",
    "## Queue",
    "- [x] .supervisor/requirements/done-1.md",
    ...queue.map((q) => `- [ ] ${q}`),
    "## Current",
    "## Progress",
    "",
  ].join("\n");

let tmp: string;
let store: Store;
let workspace: string;
let ws: number;
let install: string;
let clock: Date;
let runfile: string;

/** One scripted answer of the add: a JSON answer, a process Studio ended (no answer, `code: null`), or raw text. */
type Step = { readonly answer: "added" } | { readonly answer: "timeout"; readonly writes?: readonly string[] } | { readonly answer: "busy" } | { readonly answer: "refused"; readonly code: string } | { readonly answer: "raw"; readonly code: number; readonly text: string };

interface Call {
  readonly items: readonly string[];
  readonly timeoutMs: number;
}

/** A `ScriptRun` playing `steps` in order: each call records the items it was given and answers its step. */
function scripted(steps: readonly Step[]): { run: ScriptRun; calls: Call[] } {
  const calls: Call[] = [];
  const run: ScriptRun = async (_script, args, opts): Promise<ScriptResult> => {
    const items = args.flatMap((a, i) => (args[i - 1] === "--item" ? [a] : []));
    calls.push({ items, timeoutMs: opts.timeoutMs });
    const step = steps[calls.length - 1];
    if (step === undefined) throw new Error(`unexpected add #${calls.length}`);
    const text = readFileSync(runfile, "utf8");
    const json = (o: object): string => JSON.stringify({ schema_version: 1, run_id: RUN, added: [], refused: [], limit: null, woke: null, ...o });
    switch (step.answer) {
      case "added":
        // Loomwright's add writes the rows (all or nothing), then answers.
        writeFileSync(runfile, runFileText([...queueItemsOf(text)].filter((i) => !i.includes("done-1")).concat(items)));
        return { code: 0, stdout: json({ added: items.map((item) => ({ item, fill: "start", reason: "can start at the next fill" })), limit: { value: 43, processed: 1, unchecked_after: 3, past_limit: 0 } }), stderr: "" };
      case "timeout":
        // Studio's timeout ended the script's own pid; a child it had already started may still write the rows.
        if (step.writes !== undefined) writeFileSync(runfile, runFileText([...queueItemsOf(text)].filter((i) => !i.includes("done-1")).concat(step.writes)));
        return { code: null, stdout: "", stderr: "" };
      case "busy":
        return { code: 3, stdout: json({ refused: [{ item: "run", code: "run_busy", words: "the run is busy (run lock held) — nothing was added; try again in a moment" }] }), stderr: "" };
      case "refused":
        return { code: 3, stdout: json({ refused: [{ item: "run", code: step.code, words: "x" }] }), stderr: "" };
      case "raw":
        return { code: step.code, stdout: step.text, stderr: "" };
    }
  };
  return { run, calls };
}

function contract(): ResolvedCockpitContract {
  const base = resolveCockpitContract({ plugin_version: "18.3.0", commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).map((name) => ({ name })) });
  return {
    ...base,
    actions: [
      ...base.actions,
      { name: QUEUE_ADD_ACTION, report: null, script: "scripts/automate-queue.sh", args: [...QUEUE_ADD_ARGS], effect: "local-write", manual_only: true, never_from_host: false, needs_input: ["runfile", "items", "owner_command"], refuses: "…", source: "contract" },
    ],
  } as ResolvedCockpitContract;
}

function deps(run: ScriptRun): CockpitActionDeps {
  return {
    store,
    now: () => clock,
    targetOf: (id) => (id === ws ? ({ workspace: { id: ws, path: workspace, repo: REPO }, installPath: install, contract: contract() } satisfies CockpitTarget) : { error: "workspace_unknown", message: "no" }),
    sessions: { startSession: () => Promise.reject(new Error("never")), resumeSession: () => Promise.reject(new Error("never")), getSession: (id: number) => (id === COORD ? ({ id, status: "completed" } as never) : undefined) },
    wrightSettings: () => ({ model: "m", permissionMode: "default" }),
    readRunState: (c) => readRunState(c),
    killSwitchEngaged: () => false,
    laneCommandEnv: (id) => ({ COORDINATOR_ENV: String(id) }),
    queueAddRunner: run,
  };
}

async function startOwner(d: CockpitActionDeps) {
  const s = await startCockpitAction(d, { workspaceId: ws, action: "automate", startedBy: "owner", args: ["--backlog", PLAN], ownerJoin: true });
  if (!s.ok || s.run === null) throw new Error(`not started: ${JSON.stringify(s)}`);
  return s.done;
}

/** Move the clock past the next try and run one due tick, awaiting the tries it started. */
async function tick(d: CockpitActionDeps, ms: number): Promise<number> {
  clock = new Date(clock.getTime() + ms);
  const started = joinRetriesDue(d);
  await Promise.all(started);
  return started.length;
}

const joins = (): Record<string, unknown>[] =>
  store
    .prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
    .pluck()
    .all(RUN_JOIN_EVENT)
    .map((p) => JSON.parse(p) as Record<string, unknown>);
const notes = (): { title: string; body: string }[] => store.prepare<[string], { title: string; body: string }>("SELECT title, body FROM notifications WHERE source = ? ORDER BY id").all(RUN_JOIN_SOURCE);
const queueRow = (id: number) => store.prepare<[number], { status: string; last_error: string | null }>("SELECT status, last_error FROM event_queue WHERE id = ?").get(id);
const inRun = (): string[] => [...queueItemsOf(readFileSync(runfile, "utf8"))].filter((i) => !i.includes("done-1"));

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "d183-join-"));
  store = new Store({ dataDir: join(tmp, "data") });
  workspace = makeCheckout(tmp, "loomwright", `https://github.com/${REPO}.git`);
  install = join(tmp, "lw");
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "automate-queue.sh"), "#!/bin/bash\n");
  mkdirSync(join(workspace, ".supervisor", "requirements", "archive-gaps-2026-12-21"), { recursive: true });
  writeFileSync(join(workspace, PLAN), `# archive gaps\n\n## Status: pending\n\n## Checklist\n${ITEMS.map((i) => `- [ ] ${i}`).join("\n")}\n`);
  runfile = join(workspace, ".supervisor", "automate", `${RUN}.md`);
  mkdirSync(join(runfile, ".."), { recursive: true });
  writeFileSync(runfile, runFileText());
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?)").run(workspace, REPO, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lw-manager', 'lw-manager', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  const file = agentSettingsPath(store.dataDir, "lw-manager");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "m", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: [], workspaces: [] }));
  setProjectManager(store, ws, "lw-manager", T0);
  store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', 'auto', ?, 'owner')").run(ws, T0.toISOString());
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', 'x', ?)").run(workspace, RUN, COORD, T0.toISOString());
  clock = T0;
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("an add with no answer is not a refusal (addVerdictOf, pure)", () => {
  const first = (s: string): string => s.split("\n")[0]?.trim() ?? "";
  it("a timeout, a kill or a crash, and a busy run lock, are tried again; a refusal and a usage exit are final", () => {
    expect(addVerdictOf({ code: null, stdout: "", stderr: "" }, first)).toEqual({ kind: "unanswered", reason: "Loomwright's add gave no answer Studio can read (no answer in time)", busy: false });
    expect(addVerdictOf({ code: 1, stdout: "", stderr: "jq: killed" }, first).kind).toBe("unanswered");
    const busy = JSON.stringify({ schema_version: 1, run_id: RUN, added: [], refused: [{ item: "run", code: "run_busy", words: "w" }], limit: null, woke: null });
    expect(addVerdictOf({ code: 3, stdout: busy, stderr: "" }, first)).toMatchObject({ kind: "unanswered", busy: true });
    const wave = JSON.stringify({ schema_version: 1, run_id: RUN, added: [], refused: [{ item: "run", code: "wave_run", words: "w" }], limit: null, woke: null });
    expect(addVerdictOf({ code: 3, stdout: wave, stderr: "" }, first).kind).toBe("refused");
    expect(addVerdictOf({ code: 2, stdout: "automate-queue: usage: …", stderr: "" }, first).kind).toBe("refused");
  });

  it("a crashed add's control bytes never reach the reason", () => {
    const v = addVerdictOf({ code: 1, stdout: "", stderr: "boom\u0000\u0007x" }, first);
    expect(v).toEqual({ kind: "unanswered", reason: "Loomwright's add gave no answer Studio can read (boom x)", busy: false });
    expect(v.kind === "unanswered" && /[\u0000-\u001f\u007f]/.test(v.reason)).toBe(false);
  });

  it("gives Loomwright's add room on a loaded machine: 117 s at load 8 on the owner's 939 run files", () => {
    expect(QUEUE_ADD_TIMEOUT_MS).toBeGreaterThanOrEqual(600_000);
    expect(JOIN_TRIES).toBe(JOIN_RETRY_DELAYS_MS.length + 1);
  });
});

describe("the live case replayed: timeout, then a try that joins, the items in the run once", () => {
  it("queues the fallback with when it tries again, then joins on the due tick and takes the queued run off the queue", async () => {
    const s = scripted([{ answer: "timeout" }, { answer: "added" }]);
    const d = deps(s.run);
    const row = await startOwner(d);
    expect(row.status).toBe("done");
    const queueId = Number(/run queue (\d+)/.exec(row.outcome ?? "")?.[1]);
    expect(row.outcome).toBe(
      `queued: run queue ${queueId}, lw-manager's run — Loomwright's add gave no answer Studio can read (no answer in time). That is not a refusal, so Studio tries again to add these items to the running run ${RUN} at 17:09 UTC (try 2 of ${JOIN_TRIES}); until then this run waits its turn behind it.`,
    );
    expect(joins()).toEqual([expect.objectContaining({ joined: false, retry: "pending", attempt: 1, queue_id: queueId, exit: null, items: ITEMS })]);
    expect(inRun()).toEqual([]);
    // Not due yet: nothing is tried.
    expect(await tick(d, 30_000)).toBe(0);
    expect(s.calls).toHaveLength(1);
    // Due: one more try, the same items, and it joins.
    expect(await tick(d, 31_000)).toBe(1);
    expect(s.calls.map((c) => c.items)).toEqual([ITEMS, ITEMS]);
    expect(inRun()).toEqual(ITEMS);
    expect(queueRow(queueId)).toEqual({ status: "done", last_error: JOINED_LIVE_RUN });
    expect(queuedRuns(store)).toEqual([]);
    expect(getCockpitRun(store, row.id)).toMatchObject({ status: "done", outcome: `added: Added 3 items to the running run ${RUN}; they start as lanes free up.` });
    expect(joins().at(-1)).toMatchObject({ retry: "joined", joined: true, attempt: 2, queue_id: queueId, dequeued: true });
    expect(notes()).toEqual([{ title: `Your items joined the running run ${RUN}`, body: `Added 3 items to the running run ${RUN}; they start as lanes free up.` }]);
    // Settled: no later tick tries again.
    expect(await tick(d, 3_600_000)).toBe(0);
    expect(s.calls).toHaveLength(2);
  });

  it("the pre-D183 row (queue row 16110's shape): a lost answer recorded as final is picked up and joined", async () => {
    // The store as the live case left it: the start `done` and queued, its join event with no `retry`, no queue id.
    const queueId = queuePageRun(store, ws, "lw-manager", { repo: REPO, checkout: workspace, workspace_id: ws, playbook: null, playbook_version: null, task: null, source_session: null, started_by: "owner" }, join(workspace, PLAN), T0);
    const envelope = { source: "cockpit", kind: "command", args: ["--backlog", PLAN], input: {}, owner_join: true };
    const run = Number(
      store
        .prepare("INSERT INTO loomwright_action_runs (workspace_id, action, args, started_by, mode_at_start, approval_id, session_id, status, outcome, started_at, finished_at) VALUES (?, 'automate', ?, 'owner', 'ask', 332, NULL, 'done', ?, ?, ?)")
        .run(ws, JSON.stringify(envelope), `queued: run queue ${queueId}, lw-manager's run — Loomwright's add gave no answer Studio can read (exit null), so the new run waits its turn.`, T0.toISOString(), "2026-12-23T17:11:24.576Z").lastInsertRowid,
    );
    store
      .prepare("INSERT INTO events (at, kind, actor, task_id, session_id, payload_json) VALUES (?, ?, NULL, NULL, NULL, ?)")
      .run("2026-12-23T17:11:24.574Z", RUN_JOIN_EVENT, JSON.stringify({ action_run: run, workspace_id: ws, run_id: RUN, items: ITEMS, skipped: [], joined: false, reason: "Loomwright's add gave no answer Studio can read (exit null), so the new run waits its turn.", exit: null }));
    clock = new Date("2026-12-23T22:00:00.000Z");
    const s = scripted([{ answer: "added" }]);
    expect(await tick(deps(s.run), 0)).toBe(1);
    expect(s.calls.map((c) => c.items)).toEqual([ITEMS]);
    expect(inRun()).toEqual(ITEMS);
    expect(queueRow(queueId)).toEqual({ status: "done", last_error: JOINED_LIVE_RUN });
    expect(getCockpitRun(store, run)?.outcome).toMatch(/^added: Added 3 items to the running run/);
    expect(joins().at(-1)).toMatchObject({ retry: "joined", attempt: 2, queue_id: queueId });
    expect(notes()).toHaveLength(1);
  });
});

describe("a killed add that wrote anyway: never an item twice", () => {
  it("the first add was ended after it wrote the rows: joined, Loomwright's answer lost, no second run queued", async () => {
    const s = scripted([{ answer: "timeout", writes: ITEMS }]);
    const row = await startOwner(deps(s.run));
    expect(row.outcome).toBe(`added: Added 3 items to the running run ${RUN}; they start as lanes free up. Loomwright's answer was lost, but the run's Queue holds them.`);
    expect(queuedRuns(store)).toEqual([]);
    expect(inRun()).toEqual(ITEMS);
    expect(joins()).toEqual([expect.objectContaining({ joined: true, answer_lost: true, landed: ITEMS })]);
  });

  it("a try ended after it wrote: joined, and no third add", async () => {
    const s = scripted([{ answer: "timeout" }, { answer: "timeout", writes: ITEMS }]);
    const d = deps(s.run);
    const row = await startOwner(d);
    await tick(d, JOIN_RETRY_DELAYS_MS[0] as number);
    expect(s.calls).toHaveLength(2);
    expect(inRun()).toEqual(ITEMS);
    expect(getCockpitRun(store, row.id)?.outcome).toMatch(/^added: .*Loomwright's answer was lost/);
    expect(queuedRuns(store)).toEqual([]);
    expect(await tick(d, 3_600_000)).toBe(0);
  });

  it("rows already in the run's Queue before a try (someone else added one) are never sent again", async () => {
    const s = scripted([{ answer: "timeout" }, { answer: "added" }]);
    const d = deps(s.run);
    await startOwner(d);
    writeFileSync(runfile, runFileText([ITEM(1)]));
    await tick(d, JOIN_RETRY_DELAYS_MS[0] as number);
    expect(s.calls.map((c) => c.items)).toEqual([ITEMS, [ITEM(2), ITEM(3)]]);
    expect(inRun()).toEqual(ITEMS);
  });

  it("every item already there at the try: nothing is sent, the queued run is taken off, the start reads already", async () => {
    const s = scripted([{ answer: "timeout" }]);
    const d = deps(s.run);
    const row = await startOwner(d);
    writeFileSync(runfile, runFileText(ITEMS));
    await tick(d, JOIN_RETRY_DELAYS_MS[0] as number);
    expect(s.calls).toHaveLength(1);
    expect(getCockpitRun(store, row.id)?.outcome).toMatch(/^already: All 3 of its open items are already in the running run/);
    expect(queuedRuns(store)).toEqual([]);
    expect(joins().at(-1)).toMatchObject({ retry: "joined", already: true, joined: false });
  });
});

describe("when the join finally can't happen, the owner is told in plain words", () => {
  it("no answer on every try: the tries stop, the start says so, the owner is notified once, the run waits its turn", async () => {
    const s = scripted(Array.from({ length: JOIN_TRIES }, () => ({ answer: "timeout" }) as const));
    const d = deps(s.run);
    const row = await startOwner(d);
    for (const ms of JOIN_RETRY_DELAYS_MS) await tick(d, ms);
    expect(s.calls).toHaveLength(JOIN_TRIES);
    expect(await tick(d, 3_600_000)).toBe(0);
    expect(getCockpitRun(store, row.id)?.outcome).toMatch(new RegExp(`— Loomwright's add gave no answer Studio can read \\(no answer in time\\)\\. Studio tried ${JOIN_TRIES} times to add these items to the running run ${RUN} and stopped, so this run waits its turn behind it\\.$`));
    expect(queuedRuns(store)).toHaveLength(1);
    expect(joins().map((e) => e.retry)).toEqual(["pending", "pending", "pending", "spent"]);
    expect(notes()).toEqual([{ title: "Your items were not added to the running run", body: expect.stringMatching(/Studio tried 4 times/) }]);
  });

  it("a busy run lock is tried again; Loomwright's refusal on a try is final and told", async () => {
    const s = scripted([{ answer: "busy" }, { answer: "refused", code: "run_not_live" }]);
    const d = deps(s.run);
    const row = await startOwner(d);
    expect(row.outcome).toMatch(/— Couldn't add to the running run: the running run stayed busy .*That is not a refusal, so Studio tries again/);
    await tick(d, JOIN_RETRY_DELAYS_MS[0] as number);
    expect(getCockpitRun(store, row.id)?.outcome).toMatch(/— Couldn't add to the running run: the running run no longer takes items/);
    expect(queuedRuns(store)).toHaveLength(1);
    expect(notes()).toEqual([{ title: "Your items were not added to the running run", body: expect.stringMatching(/no longer takes items/) }]);
    expect(await tick(d, 3_600_000)).toBe(0);
  });

  it("the run ended before the try: nothing is sent, the queued run starts on its own, and the owner is told", async () => {
    const s = scripted([{ answer: "timeout" }]);
    const d = deps(s.run);
    const row = await startOwner(d);
    writeFileSync(runfile, runFileText([], "done"));
    await tick(d, JOIN_RETRY_DELAYS_MS[0] as number);
    expect(s.calls).toHaveLength(1);
    expect(getCockpitRun(store, row.id)?.outcome).toMatch(/— The running run ended before Studio could add these items, so this run starts on its own\.$/);
    expect(queuedRuns(store)).toHaveLength(1);
    expect(notes()).toEqual([{ title: "Your items will run as their own run", body: expect.any(String) }]);
  });

  it("Loomwright's usage exit is final at once: the same command would answer the same", async () => {
    const s = scripted([{ answer: "raw", code: 2, text: "automate-queue: usage: …" }]);
    const d = deps(s.run);
    const row = await startOwner(d);
    expect(row.outcome).toMatch(/— Loomwright's add gave no answer Studio can read \(automate-queue: usage: …\), so the new run waits its turn\.$/);
    expect(await tick(d, 3_600_000)).toBe(0);
  });

  it("a retry's crashed add that printed a NUL is told once, NUL-free, and the tries stop", async () => {
    const s = scripted([{ answer: "timeout" }, { answer: "raw", code: 2, text: "usage\u0000bad" }]);
    const d = deps(s.run);
    await startOwner(d);
    expect(await tick(d, JOIN_RETRY_DELAYS_MS[0] as number)).toBe(1);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]?.body).not.toContain("\u0000");
    expect(notes()[0]?.body).toMatch(/\(usage bad\)/);
    expect(joins().at(-1)).toMatchObject({ retry: "refused", attempt: 2 });
    expect(await tick(d, 3_600_000)).toBe(0);
    expect(s.calls).toHaveLength(2);
  });

  it("a notice that fails never undoes the try: the try is recorded, the outcome revised, the failure noted, no re-run", async () => {
    const s = scripted([{ answer: "timeout" }, { answer: "refused", code: "run_not_live" }]);
    const d = deps(s.run);
    const row = await startOwner(d);
    // The notice's insert fails (a test-only trigger on the table; no seam in the kernel).
    store.prepare("CREATE TRIGGER fail_notice BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'notice refused'); END").run();
    expect(await tick(d, JOIN_RETRY_DELAYS_MS[0] as number)).toBe(1);
    expect(notes()).toEqual([]);
    expect(getCockpitRun(store, row.id)?.outcome).toMatch(/— Couldn't add to the running run: the running run no longer takes items/);
    expect(joins().slice(-2)).toEqual([expect.objectContaining({ retry: "refused", attempt: 2 }), expect.objectContaining({ retry: "refused", attempt: 2, notice_failed: expect.stringMatching(/notice refused/) })]);
    expect(await tick(d, 3_600_000)).toBe(0);
    expect(s.calls).toHaveLength(2);
  });
});
