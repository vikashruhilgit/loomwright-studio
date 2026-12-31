// D304: the card for a changed setup, the owner's approve and the runs that go on after it. The script here is a stub in a
// throwaway folder that keeps Loomwright's contract; `d304-setup-approve-real.test.ts` has the one run of the real one.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETUP_APPROVAL_CARD_SOURCE, approvalView, decideApproval, forSession, getApproval, requestApproval } from "../src/approvals/store.js";
import type { ApprovalView } from "../src/approvals/store.js";
import { SETUP_RESUMED, asOwnerStart, eventForSession } from "../src/approvals/setup-state.js";
import { appendEvent } from "../src/loop/internal.js";
import { VOICE_CARDS } from "../src/approvals/voice.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { SETUP_STOP_LINE, setupStopIn, setupStopWords, waitsForApproval } from "../src/automate/setup-stop.js";
import { registerLoomwrightCockpit, setupOrphansDue } from "../src/console/loomwright.js";
import { isSetupReviewAsk, setupReviewPart } from "../src/console/setup-review.js";
import type { ContributedRouteRequest, ContributedRouteResponse, RouteCaller } from "../src/features/contribution.js";
import { approvalCard } from "../src/gateway/cards.js";
import { listPausedRuns, resumeRoutes } from "../src/gui/paused-runs.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import { SETUP_REFUSED } from "../src/automate/setup-stop.js";
import * as setupCards from "../src/loomwright/setup-card.js";
import { approvedSetupView, turnOffSetup } from "../src/loomwright/setup-first.js";
import { pendingSetupCards, rereadSetupCards, setupCardsDue, setupPass, setupStopHeld } from "../src/loomwright/setup-card.js";
import type { SetupCard, SetupCardDeps } from "../src/loomwright/setup-card.js";
import { parseSetupApproval } from "../src/loomwright/setup-review-parse.js";
import { APPROVED_SETUP_FILE, registerSetupReviews, setupReviewsOf } from "../src/loomwright/setup-review.js";
import { enqueueEvent } from "../src/loop/index.js";
import { removeSavedWorkspace, restoreSavedWorkspace } from "../src/console/workspaces.js";
import { engageKillSwitch, releaseKillSwitch } from "../src/api/kill-switch.js";
import { OWNER_STOP_REASON } from "../src/loomwright/lane-owner-stop.js";
import { LANE_STOP_OWNER_EVENT } from "../src/loomwright/lane-one-stop.js";
import { stopOneLane } from "../src/loomwright/lane-page.js";
import { LANE_STOP_EVENT, openLaneStop, stopRunLanes } from "../src/loomwright/lane-stops.js";
import { LANE_AUTH_EVENT, LANE_WATCH_MS, laneStopsDue, startLaneStopTimer, stopAllLanes, watchLanes } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow, LaneWatchSessions } from "../src/loomwright/lane-watch.js";
import type { ScriptRun, StopLaneDeps } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { aboutOf } from "../src/notifications/about.js";
import { Store } from "../src/store/store.js";
import { makePluginDir } from "./session-fakes.js";
import { makeCheckout, writeCrewSettings, writeRunLock } from "./fixtures/loomwright-run-files/harness.js";

const ID = "b".repeat(64);
const ID2 = "c".repeat(64);
const SECRET = "SECRET-LINE-123";
const NAME = "PRIVATE-NAME.md";
const RUN = "automate-2026-12-30-100000";
const T0 = Date.parse("2026-12-30T12:00:00.000Z");

const change = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: "instruction", scope: "repo", name: NAME, label: NAME, change: "changed", refuses_run: true, cannot_approve: null, source: null, entry: "file", not_shown: null,
  added: [{ text: `token ${SECRET}`, masked: [[6, 21]] }], removed: [], lines_added: 1, lines_removed: 0, lines_omitted: 0, ...over,
});
const doc = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema_version: 1, status: "changes", review_id: ID, can_approve: true, lines: "shown", project: "/p", repo_key: "a/b", approved_file: "present", cli: { approved: "1", actual: "1" },
  changes: [change()], counts: { changes: 1, cannot_approve: 0, first_approval: 0, via_git: 0 }, unreadable: [], ...over,
});
const NOTHING = { status: "none", can_approve: false, changes: [], counts: { changes: 0, cannot_approve: 0, first_approval: 0, via_git: 0 } };
const approval = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ schema_version: 1, status: "approved", why: null, review_id: ID, repo_key: "a/b", approved_at: "t", counts: { new: 0, changed: 1, removed: 0 }, cannot_approve: [], ...over });

let tmp: string;
let install: string;
let store: Store;
let project: string;
let now: number;
let killed: boolean;
let unregister: () => void;
let laneCalls: string[][];

/** What the stub answers for a review of `path`, and for the next approve. After an approve it answers `after`. */
const setReview = (d: Record<string, unknown>, path = project): void => writeFileSync(join(tmp, `review-${key(path)}`), JSON.stringify(d));
const key = (path: string): string => path.replace(/[^A-Za-z0-9]/g, "_");
const setApprove = (d: Record<string, unknown> | null, code = 0): void => writeFileSync(join(tmp, "approve.json"), d === null ? "" : JSON.stringify(d)) ?? writeFileSync(join(tmp, "approve.code"), String(code));
const calls = (word = ""): string[] => (existsSync(join(tmp, "log")) ? readFileSync(join(tmp, "log"), "utf8").trim().split("\n") : []).filter((l) => l.startsWith(word));

const deps = (): SetupCardDeps => ({
  store,
  now: () => new Date(now),
  mayStart: () => !killed,
  lanes: {
    installOf: () => install,
    envOf: () => ({ PATH: "/usr/bin" }),
    ps: () => undefined,
    run: async (_s, args) => {
      laneCalls.push([...args]);
      return { code: 0, stdout: `lane-launch: launched ${String(args[1]).split("/").pop()} (pid 9, session s) resume r\n`, stderr: "" };
    },
  },
});
const pass = (): Promise<void> => setupPass(deps());

const refusedRun = (why = "drift", at = "2026-12-30T11:00:00Z", id = RUN): string =>
  [`# Automate Run: ${id}`, "## Status: paused", "## Source", "- prompt", "## Queue", "- [ ] a.md", "## Current", "- item: null | status: null | pr: null | branch: null", `- pause_reason: ${SETUP_REFUSED}`, `- config_integrity: ${why}`, "## Progress", `- ${at} config-integrity: ${why} (instruction:${NAME})`, ""].join("\n");
const driftRun = (id: string, tail: readonly string[] = [], reason = "(CONFIG_INTEGRITY: config_integrity_drift (instruction:x))"): string =>
  [`# Automate Run: ${id}`, "## Status: running", "## Source", "- prompt", "## Queue", "- [ ] a.md", "## Current", "- item: a.md | status: running | pr: null | branch: null", "## Progress", "- 2026-12-30T10:59:00Z picked a.md", `- 2026-12-30T11:00:00Z ran /autonomous — no PR: supervisor_failed_other ${reason}`, ...tail, ""].join("\n");

function writeRun(text: string, id = RUN, at = project): void {
  const dir = join(at, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.md`), text);
}

function saveProject(name: string): string {
  const path = makeCheckout(tmp, name);
  store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', 't', 't')").run(path);
  const source = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { repo: "o/r", checkout: path, playbook: 5, playbook_version: 2, task: null, source_session: 1 } } }).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(source);
  return path;
}

/** A run with lanes L1 and L2, each stopped, its lane files as given. */
function writeLanes(files: Record<string, string>): void {
  writeRun([`# Automate Run: ${RUN}`, "## Status: running", "## Source", "- prompt", "## Queue", "- [ ] a.md", "## Current", "- item: null | status: null | pr: null | branch: null", "## Progress", ""].join("\n"));
  const dir = (lane: string): string => join(lanesRootOf(resolvedPath(project), RUN), lane);
  writeFileSync(
    join(project, ".supervisor", "automate", `${RUN}.lanes`),
    "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n" + Object.keys(files).map((l) => `${l}\t${dir(l)}\t${l}.md\t${RUN}-${l}\t77\tx\ts\tlaunched\t2026-12-30T10:00:00Z\t-\n`).join(""),
  );
  for (const [lane, text] of Object.entries(files)) writeRun(text, `${RUN}-${lane}`, dir(lane));
  store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (846, 'mason', 'completed', ?)").run(project);
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 846, 'mason', '/loomwright:automate x', 't')").run(resolvedPath(project), RUN);
}

async function press(what: "open" | "approve" | "later", id: number, body?: unknown, client: RouteCaller["client"] | undefined = "app"): Promise<ContributedRouteResponse> {
  const route = setupReviewPart.routes.find((r) => r.path === `/loomwright/setup-cards/:id/${what}`)!;
  return route.handler({ store, now: () => new Date(now), body, params: { id: String(id) }, query: {}, ...(client === undefined ? {} : { caller: { client } }) } as unknown as ContributedRouteRequest);
}

const cards = (): SetupCard[] => pendingSetupCards(store).map((c) => c.card);
const cardId = (): number => pendingSetupCards(store)[0]!.row.id;
const view = (id: number): ApprovalView => approvalView(store, getApproval(store, id)!);
const queued = (): string[] => store.prepare<[], string>(`SELECT json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.run_id') FROM event_queue WHERE status = 'pending' AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}.kind') = 'resume' ORDER BY id`).pluck().all();

const listen = (): (() => void) => registerSetupReviews({ store, now: () => new Date(now), installOf: () => install, baseEnv: { HOME: join(tmp, "home"), PATH: process.env.PATH ?? "/usr/bin:/bin" }, platform: "darwin", turnsOff: () => true, projects: () => store.prepare<[], { workspace_id: number; path: string }>("SELECT id AS workspace_id, path FROM saved_workspaces ORDER BY id").all() });

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-d304-")));
  install = join(tmp, "loomwright");
  mkdirSync(join(install, "scripts"), { recursive: true });
  mkdirSync(join(tmp, "home", dirname(APPROVED_SETUP_FILE)), { recursive: true });
  writeFileSync(join(tmp, "home", APPROVED_SETUP_FILE), "{}");
  store = new Store({ dataDir: join(tmp, "data") });
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'x', 2, 'live', 'none', 'enabled')").run();
  project = saveProject("proj");
  writeCrewSettings(store.dataDir, "mason", [project]);
  writeFileSync(
    join(install, "scripts", "config-integrity.sh"),
    `#!/bin/bash
echo "$*" >> "${tmp}/log"
if [ "$1" = approve ]; then
  [ -f "${tmp}/after" ] && cp "${tmp}/after" "${tmp}/$(cat "${tmp}/after.name")"
  cat "${tmp}/approve.json"; exit "$(cat "${tmp}/approve.code")"
fi
if [ "$1" = revoke ]; then
  rm -f "${tmp}/home/${APPROVED_SETUP_FILE}"
  echo '{"schema_version":1,"status":"revoked","why":null}'; exit 0
fi
f="${tmp}/review-$(printf %s "$4" | tr -c 'A-Za-z0-9' _)"
[ -f "$f" ] || exit 2
cat "$f"
`,
  );
  now = T0;
  killed = false;
  laneCalls = [];
  setApprove(approval());
  unregister = listen();
});
afterEach(() => {
  unregister();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** A refused run with its card, opened by the owner. */
async function opened(): Promise<number> {
  writeRun(refusedRun());
  setReview(doc());
  await pass();
  const id = cardId();
  expect(await press("open", id)).toMatchObject({ status: 200 });
  return id;
}

describe("which stops wait for the owner", () => {
  const stop = (text: string): unknown => setupStopIn(text.split("\n"), /## Status: (\w+)/.exec(text)![1]!, /pause_reason: (\w+)/.exec(text)?.[1] ?? null);
  it("reads Loomwright's two forms, and nothing else as one", () => {
    expect(stop(refusedRun())).toEqual({ why: "drift", at: "2026-12-30T11:00:00Z" });
    expect(stop(refusedRun("cli_below_min"))).toMatchObject({ why: "cli_below_min" });
    expect(stop(refusedRun("$(evil)"))).toMatchObject({ why: "unknown" });
    expect(stop(driftRun(RUN))).toEqual({ why: "drift", at: "2026-12-30T11:00:00Z" });
    // It has picked again since, it stopped for another reason, or it is only talked about.
    expect(stop(driftRun(RUN, ["- 2026-12-30T11:05:00Z picked b.md"]))).toBeUndefined();
    expect(stop(driftRun(RUN, [], "(worker_failed)"))).toBeUndefined();
    expect(stop(refusedRun().replace(SETUP_REFUSED, "owner_pause"))).toBeUndefined();
    expect(stop(refusedRun().replace("paused", "done"))).toBeUndefined();
  });

  it("an approval ends neither an old Claude tool nor hooks that didn't load, and the words say which", () => {
    expect(["drift", "unreadable", "unknown", "cli_below_min", "hooks_not_loaded"].map((why) => waitsForApproval({ why: why as "drift", at: null }))).toEqual([true, true, true, false, false]);
    for (const why of ["drift", "unreadable", "unknown", "cli_below_min", "hooks_not_loaded"] as const) expect(setupStopWords({ why, at: null })).not.toMatch(/config|integrity|terminal|_/);
    expect(SETUP_STOP_LINE).not.toMatch(/config-integrity|\.sh\b/);
  });

  it("listPausedRuns says it on the run; a live run isn't in one", () => {
    writeRun(driftRun(RUN));
    expect(listPausedRuns(store).runs).toMatchObject([{ run_id: RUN, stranded: true, setup_stop: { why: "drift" } }]);
    writeRunLock(project, process.pid);
    expect(JSON.stringify(listPausedRuns(store))).not.toContain("setup_stop");
  });
});

describe("the card", () => {
  it("one card for the project, for every run and lane that waits, holding counts and no name or line", async () => {
    writeRun(refusedRun());
    writeRun(refusedRun("drift", "2026-12-30T11:10:00Z", `${RUN}b`), `${RUN}b`);
    setReview(doc());
    await pass();
    await pass();
    expect(cards()).toMatchObject([{ source: SETUP_APPROVAL_CARD_SOURCE, project: "proj", lane: null, state: "changes", review_id: ID, can_approve: true, counts: { changes: 1 }, kinds: ["instruction"], waiting: expect.arrayContaining([{ run_id: RUN, lane: null, at: "2026-12-30T11:00:00Z", title: expect.any(String) as string }]) }]);
    expect(cards()[0]!.waiting).toHaveLength(2);
    // The same stops are read once.
    expect(calls("review")).toHaveLength(1);
    // One notice, and it names its card for the click on it (D312).
    const notices = store.prepare<[], { id: number; source: string }>("SELECT id, source FROM notifications").all();
    expect(notices.map((n) => [n.source, aboutOf(store, n.id)?.card])).toEqual([["kernel:setup-approval", { id: cardId(), pending: true }]]);
    const listed = await resumeRoutes[0]!.handler({ store, params: {}, query: {} } as unknown as ContributedRouteRequest);
    expect((listed.body as { runs: { setup_cards?: unknown }[] }).runs.map((r) => r.setup_cards)).toEqual([[{ lane: null, card: cardId() }], [{ lane: null, card: cardId() }]]);
  });

  it("no card and no read while nothing stopped for the setup; none where the check isn't on or Loomwright can't review", async () => {
    writeRun(refusedRun().replace(SETUP_REFUSED, "owner_pause"));
    setReview(doc());
    await pass();
    expect(calls()).toEqual([]);
    writeRun(refusedRun());
    setReview(doc({ approved_file: "absent" }));
    await pass();
    expect(cards()).toEqual([]);
    rmSync(join(tmp, `review-${key(project)}`));
    writeRun(refusedRun("drift", "2026-12-30T11:20:00Z"));
    await pass();
    expect(calls("review")).toHaveLength(2);
    expect(cards()).toEqual([]);
  });

  it("an old Claude tool or missing hooks get no card", async () => {
    writeRun(refusedRun("cli_below_min"));
    setReview(doc());
    await pass();
    expect(calls()).toEqual([]);
  });

  it("a setup that can't be read gets a card that can't be approved; opening it again reads again", async () => {
    writeRun(refusedRun("drift"));
    setReview(doc({ status: "unreadable", unreadable: [{ kind: "tool", name: "jq", why: "missing" }] }));
    writeFileSync(join(tmp, "x"), "");
    // Exit 1 is Loomwright's for unreadable; the stub answers 0, which the parser refuses: unreadable either way.
    await pass();
    const id = cardId();
    expect(cards()).toMatchObject([{ state: "unreadable", review_id: null, can_approve: false }]);
    await press("open", id);
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ status: 409, body: { error: "not_shown" } });
    expect(calls("approve")).toEqual([]);
    setReview(doc());
    expect(await press("open", id)).toMatchObject({ status: 200, body: { card: { id, payload: { state: "changes", review_id: ID } } } });
  });

  it("no card where nothing was ever approved, also when Loomwright couldn't read the setup", async () => {
    writeRun(refusedRun("unreadable"));
    setReview({ broken: true });
    await pass();
    expect(cards()).toEqual([]);
    expect(store.prepare("SELECT count(*) FROM notifications").pluck().get()).toBe(0);
  });

  it("is updated where it is when the setup moves on, and withdrawn when nothing waits or the change is gone", async () => {
    const id = await opened();
    setReview(doc({ review_id: ID2, counts: { changes: 2, cannot_approve: 0, first_approval: 0, via_git: 0 }, changes: [change(), change({ name: "b" })] }));
    expect(await press("open", id)).toMatchObject({ body: { review: { review_id: ID2 }, card: { id, payload: { review_id: ID2, counts: { changes: 2 } } } } });
    expect(cards()).toHaveLength(1);
    setReview(doc(NOTHING));
    await press("open", id);
    expect(view(id)).toMatchObject({ status: "denied", decided_by: "kernel", setup: { outcome: "matches", runs: [] } });
    await pass();
    expect(queued()).toEqual([]);

    writeRun(refusedRun("drift", "2026-12-30T11:30:00Z"));
    setReview(doc());
    await pass();
    const next = cardId();
    writeRun(refusedRun().replace("paused", "done"));
    await pass();
    expect(view(next)).toMatchObject({ status: "denied", setup: { outcome: "over" } });
  });

  it("turning the approved setup off closes the card; the run stays stopped, is woken by nobody and gets no new card (D334)", async () => {
    const id = await opened();
    const at = "2026-12-30T11:00:00Z";
    const held = (when = at): boolean => setupStopHeld(store, RUN, null, { why: "drift", at: when }, new Date(now));
    expect(await turnOffSetup(deps())).toMatchObject({ outcome: "off" });
    expect(view(id)).toMatchObject({ status: "denied", decided_by: "kernel", setup: { outcome: "off", runs: [] } });
    now += 24 * 60 * 60_000;
    const read = calls("review").length;
    // What a read answers with no approval, and with no approval and nothing to approve.
    for (const d of [doc({ approved_file: "absent" }), doc({ ...NOTHING, approved_file: "absent" })]) {
      setReview(d);
      await pass();
    }
    expect(cards()).toEqual([]);
    expect(queued()).toEqual([]);
    expect(calls("review")).toHaveLength(read);
    expect(held()).toBe(true);
    // Another stop of that run is another matter.
    expect(held("2026-12-30T12:00:00Z")).toBe(false);
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ status: 409 });
  });

  it("turned on again with that run still stopped: no card, no notice, and an approval starts it no more (D334)", async () => {
    await opened();
    const at = "2026-12-30T11:00:00Z";
    const notices = (): unknown => store.prepare("SELECT count(*) FROM notifications").pluck().get();
    await turnOffSetup(deps());
    // The first approval is recorded and the project still differs, as in the middle of the owner's press.
    writeFileSync(join(tmp, "home", APPROVED_SETUP_FILE), "{}");
    const before = notices();
    await pass();
    expect(cards()).toEqual([]);
    setReview(doc(NOTHING));
    rereadSetupCards(store, new Date(now));
    await pass();
    await pass();
    expect(queued()).toEqual([]);
    expect(notices()).toBe(before);
    now += 24 * 60 * 60_000;
    expect(setupStopHeld(store, RUN, null, { why: "drift", at }, new Date(now))).toBe(true);
    // Once the owner resumed it and it stopped anew, it asks like any other.
    writeRun(refusedRun("drift", "2026-12-31T11:00:00Z"));
    setReview(doc());
    await pass();
    expect(cards()).toHaveLength(1);
  });

  it("a stop without a card yet is counted and stays the owner's too, also one that comes just after (D334)", async () => {
    writeRun(refusedRun());
    const count = (): number => approvedSetupView(store, setupReviewsOf(store)!).stopped_runs;
    expect(count()).toBe(1);
    await turnOffSetup(deps());
    writeRun(refusedRun("drift", "2026-12-30T11:20:00Z", `${RUN}b`), `${RUN}b`);
    await pass();
    now += 24 * 60 * 60_000;
    expect(setupStopHeld(store, RUN, null, { why: "drift", at: "2026-12-30T11:00:00Z" }, new Date(now))).toBe(true);
    expect(setupStopHeld(store, `${RUN}b`, null, { why: "drift", at: "2026-12-30T11:20:00Z" }, new Date(now))).toBe(true);
    expect(calls("review")).toEqual([]);
    // Said once, however often it is looked at; and a session reads no run's name in it.
    const said = store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'approval_setup_stays'").pluck();
    const times = said.all().length;
    await pass();
    expect(said.all()).toHaveLength(times);
    for (const p of said.all()) expect(JSON.stringify(eventForSession({ kind: "approval_setup_stays", payload: JSON.parse(p) as unknown }))).not.toContain(RUN);
  });

  it.each(["unreadable", "something new"])("where the check was never on, a run Loomwright refused for another reason is a stop like any other: %s (D334)", async (why) => {
    rmSync(join(tmp, "home", APPROVED_SETUP_FILE));
    const at = "2026-12-30T11:00:00Z";
    writeRun(refusedRun(why));
    await pass();
    now += 24 * 60 * 60_000;
    await pass();
    const stop = listPausedRuns(store).runs[0]!.setup_stop!;
    expect(stop).toMatchObject({ at });
    expect(waitsForApproval(stop)).toBe(true);
    expect(setupStopHeld(store, RUN, null, stop, new Date(now))).toBe(false);
    expect(store.prepare("SELECT count(*) FROM events WHERE kind = 'approval_setup_stays'").pluck().get()).toBe(0);
  });

  it("a run the owner had approved before it was turned off still goes on, and isn't counted as one that stays (D334)", async () => {
    const id = await opened();
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ body: { outcome: "recorded" } });
    expect(approvedSetupView(store, setupReviewsOf(store)!, new Date(now)).stopped_runs).toBe(0);
    await turnOffSetup(deps());
    await pass();
    expect(queued()).toEqual([RUN]);
  });

  it("turned off while a pass reads: no card and no notice, also when that read fails (D334)", async () => {
    writeRun(refusedRun());
    const reading = pass();
    rmSync(join(tmp, "home", APPROVED_SETUP_FILE));
    await reading;
    expect(cards()).toEqual([]);
    expect(store.prepare("SELECT count(*) FROM notifications").pluck().get()).toBe(0);
  });

  it("turned off outside Studio: the next look closes the card in the same way (D334)", async () => {
    const id = await opened();
    rmSync(join(tmp, "home", APPROVED_SETUP_FILE));
    setReview(doc({ ...NOTHING, approved_file: "absent" }));
    expect(await press("open", id)).toMatchObject({ status: 200 });
    expect(view(id)).toMatchObject({ setup: { outcome: "off" } });
    writeFileSync(join(tmp, "home", APPROVED_SETUP_FILE), "{}");
    writeRun(refusedRun("drift", "2026-12-30T11:30:00Z"));
    setReview(doc());
    await pass();
    const next = cardId();
    rmSync(join(tmp, "home", APPROVED_SETUP_FILE));
    await pass();
    expect(view(next)).toMatchObject({ setup: { outcome: "off" } });
    expect(queued()).toEqual([]);
  });

  it("an approval pressed while it is being turned off starts nothing and turns nothing on (D334)", async () => {
    const id = await opened();
    const off = turnOffSetup(deps());
    const late = press("approve", id, { review_id: ID });
    expect(await off).toMatchObject({ outcome: "off" });
    expect(await late).toMatchObject({ status: 200, body: { outcome: "refused", why: "turned_off" } });
    await pass();
    expect(calls("approve")).toEqual([]);
    expect(view(id)).toMatchObject({ status: "denied", setup: { outcome: "off" } });
    expect(queued()).toEqual([]);
  });

  it("nothing that changed is stored or logged: no name and no line, in the database or any file", async () => {
    const id = await opened();
    await press("approve", id, { review_id: ID });
    await pass();
    store.close();
    for (const f of readdirSync(store.dataDir, { recursive: true, withFileTypes: true })) {
      if (!f.isFile()) continue;
      const text = readFileSync(join(f.parentPath, f.name));
      expect(text.includes(SECRET) || text.includes(NAME), f.name).toBe(false);
    }
  });

  it("the due work looks every 20 seconds, one look at a time", async () => {
    writeRun(refusedRun());
    setReview(doc());
    const first = setupCardsDue(deps());
    expect(first).toBeDefined();
    expect(setupCardsDue(deps())).toBeUndefined();
    await first;
    expect(setupCardsDue(deps())).toBeUndefined();
    now += 20_000;
    await setupCardsDue(deps());
    expect(cards()).toHaveLength(1);
  });
});

describe("only the owner's press in the app approves", () => {
  it("every other door refuses, yes or no, and the card still waits", async () => {
    const id = await opened();
    const tries = [
      { decision: "once", by: "owner", client: "app" },
      { decision: "always", by: "owner", client: "app" },
      { decision: "deny", by: "owner", client: "app" },
      { decision: "once", by: "owner" },
      { decision: "once", by: "lw-manager", client: "session" },
      { decision: "once", by: "owner", client: "app", via: "voice" },
      { decision: "once", by: "owner", client: "app", setupRecorded: true, via: "slack" },
      { decision: "once", by: "lw-manager", client: "app", setupRecorded: true },
      { decision: "once", by: "owner", client: "session", setupRecorded: true },
      { decision: "always", by: "owner", client: "app", setupRecorded: true },
    ];
    for (const t of tries) expect(() => decideApproval(store, { id, ...t } as never, new Date(now)), JSON.stringify(t)).toThrow();
    expect(getApproval(store, id)?.status).toBe("pending");
    expect(calls("approve")).toEqual([]);
    expect(VOICE_CARDS.setup_approval).toBe("press");
  });

  it("the setup flag answers no other card, and a session's own card that borrows the name isn't one", () => {
    const other = requestApproval(store, { agent: "Studio", sessionId: null, action: "x", payload: { source: "health-kill", pid: 1 }, source: "tool" }, new Date(now)).id;
    expect(() => decideApproval(store, { id: other, decision: "once", by: "owner", client: "app", setupRecorded: true }, new Date(now))).toThrow();
    store.prepare("INSERT INTO sessions (id, agent, status) VALUES (5, 'mason', 'running')").run();
    const fake = requestApproval(store, { agent: "mason", sessionId: 5, action: "x", payload: { source: SETUP_APPROVAL_CARD_SOURCE }, source: "tool" }, new Date(now)).id;
    expect(pendingSetupCards(store)).toEqual([]);
    decideApproval(store, { id: fake, decision: "deny", by: "owner" }, new Date(now));
    expect(getApproval(store, fake)?.status).toBe("denied");
  });

  it("the three presses are the app's: a session, the command line and an unnamed caller are refused, before anything runs", async () => {
    const id = await opened();
    const ran = calls().length;
    for (const what of ["open", "approve", "later"] as const) {
      expect(isSetupReviewAsk("POST", `/loomwright/setup-cards/${id}/${what}`)).toBe(true);
      const route = setupReviewPart.routes.find((r) => r.path.endsWith(`/${what}`))!;
      expect(await route.handler({ store, now: () => new Date(now), body: { review_id: ID }, params: { id: String(id) } } as unknown as ContributedRouteRequest)).toMatchObject({ status: 403 });
      for (const client of ["session", "cli"] as const) expect(await press(what, id, { review_id: ID }, client), `${what} ${client}`).toMatchObject({ status: 403, body: { error: "session_refused" } });
    }
    expect(calls()).toHaveLength(ran);
    expect(view(id).setup).toMatchObject({ left_at: null });
  });

  it("a session learns only that a change waits", async () => {
    const id = await opened();
    await press("later", id);
    const seen = JSON.stringify(forSession(view(id)));
    for (const word of [ID, "proj", RUN, "left_at", "counts"]) expect(seen).not.toContain(word);
    expect(seen).toContain("a setup change waits");
  });

  it("an event of a card tells a session only which card it is about", () => {
    const event = { kind: "approval_setup_settled", payload: { approval_id: 4, review_id: ID, goes: [{ run_id: RUN }] } };
    expect(eventForSession(event).payload).toEqual({ approval_id: 4 });
    const other = { kind: "session_status", payload: { a: 1 } };
    expect(eventForSession(other)).toBe(other);
  });

  it("away from the Mac it is text with no button, and says where to answer", async () => {
    const id = await opened();
    const card = approvalCard(store, id);
    expect(card).toMatchObject({ kind: "setup_approval", shape: "text", reason: "setup" });
    expect(JSON.stringify(card)).not.toContain(ID);
  });
});

describe("Approve", () => {
  it("hands Loomwright exactly the fingerprint that was shown, for that folder, and settles once it is recorded", async () => {
    const id = await opened();
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ status: 200, body: { outcome: "recorded", card: { status: "approved", decided_by: "owner", setup: { outcome: "recorded", runs: [{ run_id: RUN, lane: null, state: "waiting" }] } } } });
    expect(calls("approve")).toEqual([`approve --confirm --owner-host studio --expect ${ID} --project ${project}`]);
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ status: 409, body: { error: "not_waiting" } });
  });

  it("what was never shown can't be approved: not opened, another fingerprint, or shown before the last answer", async () => {
    writeRun(refusedRun());
    setReview(doc());
    await pass();
    const id = cardId();
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ status: 409, body: { error: "not_shown" } });
    await press("open", id);
    for (const bad of [ID2, "--confirm", ""]) expect(await press("approve", id, { review_id: bad }), bad).toMatchObject({ status: 409 });
    for (const body of [undefined, {}, { review_id: 1 }, { review_id: ID, project: "/etc" }]) expect(await press("approve", id, body)).toMatchObject({ status: 400 });
    expect(calls("approve")).toEqual([]);
    setApprove(approval({ status: "refused", why: "busy", approved_at: null, counts: null }), 1);
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ body: { outcome: "refused", why: "busy" } });
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ status: 409, body: { error: "not_shown" } });
  });

  it("anything moved: nothing is approved, no run goes on, and opening shows the new state", async () => {
    const id = await opened();
    setApprove(approval({ status: "refused", why: "review_moved", approved_at: null, counts: null }), 1);
    setReview(doc({ review_id: ID2 }));
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ body: { outcome: "moved", card: { status: "pending" } } });
    await pass();
    expect(queued()).toEqual([]);
    expect(await press("open", id)).toMatchObject({ body: { review: { review_id: ID2 }, card: { payload: { review_id: ID2 } } } });
  });

  it("recorded with something left that can't be approved: the card stays and no run is started into the same stop", async () => {
    const id = await opened();
    setApprove(approval({ cannot_approve: [{ name: NAME, why: "link" }] }));
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ body: { outcome: "partly", card: { status: "pending" } } });
    await pass();
    expect(queued()).toEqual([]);
  });

  it("no answer: only the next read says whether it was recorded, also after the kernel ended in between", async () => {
    const id = await opened();
    setApprove(null, 3);
    expect(await press("approve", id, { review_id: ID })).toMatchObject({ body: { outcome: "unknown", card: { status: "pending" } } });
    setReview(doc(NOTHING));
    await pass();
    expect(view(id)).toMatchObject({ status: "approved", setup: { outcome: "recorded" } });
    await pass();
    expect(queued()).toEqual([RUN]);
  });

  it("an unanswered press at one fingerprint never counts for another", async () => {
    const id = await opened();
    setApprove(null, 3);
    await press("approve", id, { review_id: ID });
    setReview(doc({ ...NOTHING, review_id: ID2 }));
    await pass();
    expect(view(id)).toMatchObject({ status: "denied", setup: { outcome: "matches" } });
    expect(queued()).toEqual([]);
  });

  it("two presses at once: one approve", async () => {
    const id = await opened();
    const both = await Promise.all([press("approve", id, { review_id: ID }), press("approve", id, { review_id: ID })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(calls("approve")).toHaveLength(1);
  });

  it("the kill switch starts nothing; it goes on once released, and after half an hour it is the owner's", async () => {
    const id = await opened();
    expect(listPausedRuns(store).runs[0]!.blocked).toBeNull();
    await press("approve", id, { review_id: ID });
    killed = true;
    await pass();
    expect(queued()).toEqual([]);
    killed = false;
    now += 31 * 60_000;
    await pass();
    expect(queued()).toEqual([]);
    expect(view(id).setup!.runs).toEqual([{ run_id: RUN, lane: null, state: "not_started" }]);
  });
});

describe("Not now", () => {
  it("the card stays, says when, starts nothing and reminds of nothing", async () => {
    const id = await opened();
    expect(await press("later", id)).toMatchObject({ status: 200, body: { card: { status: "pending", setup: { left_at: new Date(now).toISOString() } } } });
    now += 24 * 3_600_000;
    await pass();
    expect(cards()).toHaveLength(1);
    expect(queued()).toEqual([]);
    expect(store.prepare("SELECT count(*) FROM notifications").pluck().get()).toBe(1);
  });
});

describe("what goes on", () => {
  it("only the runs that stopped for the setup, each once; every other paused run stays", async () => {
    writeRun(refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}b`), `${RUN}b`);
    writeRun(refusedRun("cli_below_min", "2026-12-30T11:00:00Z", `${RUN}c`), `${RUN}c`);
    writeRun(refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}d`).replace(SETUP_REFUSED, "awaiting_merge"), `${RUN}d`);
    const id = await opened();
    await press("approve", id, { review_id: ID });
    setReview(doc(NOTHING));
    await pass();
    await pass();
    expect(queued().sort()).toEqual([RUN, `${RUN}b`]);
    // Its resume ran and it stopped again for a new change: a new stop, which waits for a new approval.
    store.prepare("UPDATE event_queue SET status = 'done'").run();
    writeRun(refusedRun("drift", "2026-12-30T12:30:00Z"));
    writeRun(refusedRun().replace("paused", "done"), `${RUN}b`);
    setReview(doc({ review_id: ID2 }));
    await pass();
    expect(queued()).toEqual([]);
    expect(cards()).toMatchObject([{ review_id: ID2, waiting: [{ run_id: RUN, at: "2026-12-30T12:30:00Z" }] }]);
  });

  it("a run that moved on before its turn is left alone", async () => {
    const id = await opened();
    await press("approve", id, { review_id: ID });
    writeRun(refusedRun().replace(SETUP_REFUSED, "owner_pause"));
    await pass();
    expect(queued()).toEqual([]);
    expect(view(id).setup!.runs).toMatchObject([{ state: "moved_on" }]);
  });

  it("one that can't start yet is tried again", async () => {
    const id = await opened();
    store.prepare("UPDATE agents SET status = 'off'").run();
    await press("approve", id, { review_id: ID });
    await pass();
    expect(view(id).setup!.runs).toMatchObject([{ state: "waiting" }]);
    store.prepare("UPDATE agents SET status = 'active'").run();
    await pass();
    expect(queued()).toEqual([RUN]);
    expect(view(id).setup!.runs).toMatchObject([{ state: "started" }]);
  });

  it("the lanes that stopped start again by Loomwright's own resume, once each, and the others don't", async () => {
    writeLanes({ L1: refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}-L1`), L2: driftRun(`${RUN}-L2`), L3: refusedRun("drift", "t", `${RUN}-L3`).replace(SETUP_REFUSED, "awaiting_go") });
    setReview(doc());
    await pass();
    expect(cards()[0]!.waiting.map((w) => w.lane)).toEqual(["L1", "L2"]);
    const id = cardId();
    await press("open", id);
    await press("approve", id, { review_id: ID });
    setReview(doc(NOTHING));
    await pass();
    await pass();
    expect(laneCalls.map((c) => [c[0], c.at(-2), c.at(-1)])).toEqual([["lane-launch", "--resume-run", `${RUN}-L1`], ["lane-launch", "--resume-run", `${RUN}-L2`]]);
    expect(queued()).toEqual([]);
    expect(view(id).setup!.runs.map((r) => [r.lane, r.state])).toEqual([["L1", "started"], ["L2", "started"]]);
  });

  it("a lane Loomwright held is tried again a minute later; one on hold isn't started, and one left in the middle is the owner's", async () => {
    let says = "HELD — L1 — load busy";
    const held = (): SetupCardDeps => ({ ...deps(), lanes: { ...deps().lanes!, run: async (_s, args) => (laneCalls.push([...args]), says === "" ? { code: 0, stdout: "lane-launch: launched L1 (pid 9, session s) resume r\n", stderr: "" } : { code: 4, stdout: `lane-launch: ${says}\n`, stderr: "" }) } });
    const state = (id: number): string => view(id).setup!.runs[0]!.state;
    const begin = async (at: string): Promise<number> => {
      writeRun(refusedRun("drift", at, `${RUN}-L1`), `${RUN}-L1`, join(lanesRootOf(resolvedPath(project), RUN), "L1"));
      setReview(doc());
      await setupPass(held());
      const id = cardId();
      await press("open", id);
      await press("approve", id, { review_id: ID });
      setReview(doc(NOTHING));
      return id;
    };
    writeLanes({ L1: "" });
    const first = await begin("2026-12-30T11:00:00Z");
    await setupPass(held());
    await setupPass(held());
    expect([laneCalls.length, state(first)]).toEqual([1, "waiting"]);
    now += 61_000;
    says = "";
    await setupPass(held());
    expect([laneCalls.length, state(first)]).toEqual([2, "started"]);

    says = "HELD — L1 — hold: owner since t";
    const second = await begin("2026-12-30T11:05:00Z");
    await setupPass(held());
    now += 61_000;
    await setupPass(held());
    expect([laneCalls.length, state(second)]).toEqual([4, "waiting"]);
    now += 31 * 60_000;
    await setupPass(held());
    expect([laneCalls.length, state(second)]).toEqual([4, "not_started"]);

    const third = await begin("2026-12-30T11:10:00Z");
    appendEvent(store, SETUP_RESUMED, { sessionId: null, taskId: null }, { approval_id: third, run_id: RUN, lane: "L1", at: "2026-12-30T11:10:00Z", outcome: "starting" }, new Date(now).toISOString());
    now += 181_000;
    await setupPass(held());
    expect([laneCalls.length, state(third)]).toEqual([4, "not_started"]);
  });

  it("another project's card goes on after the approval too when a read of it failed, or the kernel ended in between", async () => {
    const other = saveProject("other");
    writeCrewSettings(store.dataDir, "mason", [project, other]);
    writeRun(refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}x`), `${RUN}x`, other);
    setReview(doc(), other);
    const id = await opened();
    setReview({ broken: true }, other);
    await press("approve", id, { review_id: ID });
    await pass();
    expect(cards()).toHaveLength(1);
    setReview(doc(NOTHING), other);
    // A new kernel on the same data.
    store.close();
    unregister();
    store = new Store({ dataDir: join(tmp, "data") });
    unregister = listen();
    now += 60_000;
    await pass();
    await pass();
    expect(queued().sort()).toEqual([RUN, `${RUN}x`]);
  });

  /** A run session of the project's page, begun at `at`. */
  const pageSession = (workspace: number, at: string, id?: number): void => {
    const session = id ?? Number(store.prepare("INSERT INTO sessions (agent, status, cwd, created_at) VALUES ('mason', 'completed', ?, ?)").run(project, at).lastInsertRowid);
    const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify({ agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout: project, repo: "o/r", workspace_id: workspace, backlog: "x" } })).lastInsertRowid);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: session }));
  };
  const idOf = (): number => store.prepare<[string], number>("SELECT id FROM saved_workspaces WHERE path = ?").pluck().get(project)!;
  const addAgain = (): number => Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', 't', 't')").run(project).lastInsertRowid);

  it("nothing of a removed project goes on after its approval, also when its folder is added again or it comes back (D313)", async () => {
    writeRun(refusedRun());
    setReview(doc());
    killed = true;
    const id = await opened();
    await press("approve", id, { review_id: ID });
    await pass();
    const old = idOf();
    removeSavedWorkspace(store, old, new Date(now));
    killed = false;
    await pass();
    expect([queued(), view(id).setup!.runs[0]!.state]).toEqual([[], "not_started"]);
    expect(restoreSavedWorkspace(store, old, tmp)?.ok).toBe(true);
    await pass();
    expect(queued()).toEqual([]);
  });

  it("removed and brought back between two looks: what waited to start is over all the same (D313)", async () => {
    writeRun(refusedRun());
    setReview(doc());
    const id = await opened();
    await press("approve", id, { review_id: ID });
    const old = idOf();
    removeSavedWorkspace(store, old, new Date(now));
    expect(restoreSavedWorkspace(store, old, tmp)?.ok).toBe(true);
    await pass();
    expect([queued(), view(id).setup!.runs[0]!.state]).toEqual([[], "not_started"]);
  });

  it("the project's card doesn't name a lane that has its own", async () => {
    writeLanes({ L1: refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}-L1`) });
    const folder = join(lanesRootOf(resolvedPath(project), RUN), "L1");
    setReview(doc(NOTHING));
    setReview(doc(), folder);
    await pass();
    expect(cards()).toMatchObject([{ lane: { lane: "L1" } }]);
    setReview(doc({ review_id: ID2 }));
    writeRun(refusedRun("drift", "2026-12-30T11:20:00Z", `${RUN}b`), `${RUN}b`);
    await pass();
    await pass();
    expect(cards().map((c) => [c.lane?.lane ?? null, c.waiting.map((w) => [w.run_id, w.lane])])).toEqual([["L1", [[RUN, "L1"]]], [null, [[`${RUN}b`, null]]]]);
  });

  it("a removed project's card ends, an Undo brings one back, and a project added at its folder gets none for its run (D313)", async () => {
    const old = idOf();
    pageSession(old, "2026-12-30T10:00:00.000Z");
    writeRun(refusedRun());
    setReview(doc());
    await opened();
    removeSavedWorkspace(store, old, new Date(now));
    await pass();
    expect(cards()).toEqual([]);
    expect(restoreSavedWorkspace(store, old, tmp)?.ok).toBe(true);
    await pass();
    expect(cards()).toHaveLength(1);
    removeSavedWorkspace(store, old, new Date(now));
    const again = addAgain();
    await pass();
    await pass();
    expect(cards()).toEqual([]);
    // A run of the new project does.
    pageSession(again, "2026-12-30T11:30:00.000Z");
    writeRun(refusedRun("drift", "2026-12-30T11:40:00Z"));
    await pass();
    expect(cards()).toMatchObject([{ workspace_id: again }]);
  });

  it("a removed project's lane isn't started for a project added at its folder (D313)", async () => {
    writeLanes({ L1: refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}-L1`) });
    const old = idOf();
    pageSession(old, "2026-12-30T10:00:00.000Z", 846);
    setReview(doc());
    await pass();
    expect(cards()).toHaveLength(1);
    removeSavedWorkspace(store, old, new Date(now));
    addAgain();
    await pass();
    await pass();
    expect([cards(), laneCalls]).toEqual([[], []]);
  });

  it.each([
    ["was stopped since", "2026-12-30T11:05:00.000Z", true, 0],
    ["has a stop that is still tried", "2026-12-30T10:30:00.000Z", false, 0],
    ["was stopped before, and ran again since", "2026-12-30T10:30:00.000Z", true, 1],
  ])("a lane that %s: an approval is no word on a stop (D311)", async (_what, at, done, starts) => {
    writeLanes({ L1: refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}-L1`) });
    setReview(doc());
    await pass();
    const id = cardId();
    await press("open", id);
    const run = store.prepare("SELECT id FROM lane_runs").pluck().get();
    appendEvent(store, LANE_STOP_EVENT, { sessionId: 846, taskId: null }, { lane_run: run, mode: "stop", why: "owner_stop", try: 1, since: at, lanes: [], left: done ? [] : ["L1"], done }, at);
    await press("approve", id, { review_id: ID });
    await pass();
    expect([laneCalls.length, view(id).setup!.runs[0]!.state]).toEqual([starts, starts === 1 ? "started" : "not_started"]);
  });

  describe("a Stop pressed while an approved lane is starting wins (D311)", () => {
    /** A process start as `ps` writes it, in this computer's own time. */
    const lstart = (ms: number): string => {
      const d = new Date(ms).toString();
      return `${d.slice(0, 10)} ${d.slice(16, 24)} ${d.slice(11, 15)}`;
    };
    const LSTART = lstart(T0 - 30 * 60_000);
    const LATER = lstart(T0 + 60_000);
    /** When L1's process started. */
    let l1Start: string;
    let procs: Set<number>;
    let stop: StopLaneDeps;
    let plugin: string;
    let others: { lane: string; pid: number; start?: string }[];
    /** What happens while Loomwright starts L1: before its process is in the lane table. */
    let meanwhile: () => Promise<void> | void;
    const dir = (lane = "L1"): string => join(lanesRootOf(resolvedPath(project), RUN), lane);
    const tableRow = (pid: number, start: string): void =>
      writeFileSync(join(project, ".supervisor", "automate", `${RUN}.lanes`), `#h\nL1\t${dir()}\tL1.md\t${RUN}-L1\t${pid}\t${start}\ts\tlaunched\t2026-12-30T10:00:00Z\t-\n${others.map((o) => `${o.lane}\t${dir(o.lane)}\t${o.lane}.md\t${RUN}-${o.lane}\t${o.pid}\t${o.start ?? LSTART}\ts\tlaunched\t2026-12-30T10:00:00Z\t-\n`).join("")}`);
    const starting = (): SetupCardDeps => ({
      ...deps(),
      lanes: {
        ...deps().lanes!,
        get stop() {
          return stop;
        },
        run: async (_s, args) => {
          laneCalls.push([...args]);
          await meanwhile();
          procs.add(4242);
          tableRow(4242, l1Start);
          return { code: 0, stdout: "lane-launch: launched L1 (pid 4242, session s) resume r\n", stderr: "" };
        },
      },
    });
    const run = (): LaneRunRow => store.prepare<[], LaneRunRow>("SELECT * FROM lane_runs").get()!;
    const sessions = { stopSession: async () => undefined, getSession: () => ({ status: "stopped", loomwright_path: plugin, agent: "mason" }) } as unknown as LaneWatchSessions;

    beforeEach(() => {
      procs = new Set();
      others = [];
      l1Start = LSTART;
      stop = {
        run: async () => ({ code: 1, stdout: "lane-remove: refused: dirty working tree\n", stderr: "" }),
        ps: (pid) => (procs.has(pid) ? { lstart: others.find((o) => o.pid === pid)?.start ?? (pid === 4242 ? l1Start : LSTART), command: `bash /lw/scripts/automate-lanes.sh _lane-run ${dir(pid === 77 ? "L2" : "L1")} x` } : undefined),
        signal: (pid) => void procs.delete(pid),
        sleep: async () => undefined,
      };
      plugin = makePluginDir(tmp);
    });

    const stops = (): Record<string, unknown>[] => store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(LANE_STOP_EVENT).map((p) => JSON.parse(p) as Record<string, unknown>);
    const approveLane = async (launch?: ScriptRun): Promise<number> => {
      writeLanes({ L1: refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}-L1`) });
      store.prepare("UPDATE sessions SET loomwright_path = ? WHERE id = 846").run(plugin);
      setReview(doc());
      await pass();
      const id = cardId();
      await press("open", id);
      await press("approve", id, { review_id: ID });
      if (others.length > 0) tableRow(76, "x");
      const usual = starting();
      await setupPass(launch === undefined ? usual : { ...usual, lanes: { ...usual.lanes!, run: (...asked) => (laneCalls.push([...asked[1]]), launch(...asked)) } });
      return id;
    };

    it("nothing pressed: it runs on", async () => {
      meanwhile = () => undefined;
      const id = await approveLane();
      expect([procs.size, view(id).setup!.runs[0]!.state]).toEqual([1, "started"]);
    });

    /** L2 of the same run works on while L1 is started. */
    const withL2 = (): void => {
      others = [{ lane: "L2", pid: 77 }];
      procs.add(77);
    };
    const ownerStop = (): void => {
      appendEvent(store, "session_status", { sessionId: 846, taskId: null }, { reason: "owner_stop" }, new Date(now).toISOString());
    };
    /** Six passes of the lane watch, as the kernel makes them. */
    const watch = async (): Promise<void> => {
      for (let n = 0; n < 6; n++) {
        now += 35_000;
        watchLanes(store, sessions, new Date(now), stop);
        for (let i = 0; i < 200; i++) await Promise.resolve();
      }
    };

    it("the owner's Stop of the run ends the starting lane, and the others", async () => {
      withL2();
      meanwhile = async () => {
        ownerStop();
        await stopRunLanes(store, sessions, run(), "stop", "owner_stop", stop);
      };
      const id = await approveLane();
      expect([[...procs], view(id).setup!.runs[0]!.state]).toEqual([[], "not_started"]);
    });

    it("the owner's Stop that the watch has not acted on yet: it still ends every lane", async () => {
      withL2();
      meanwhile = ownerStop;
      const id = await approveLane();
      expect(view(id).setup!.runs[0]!.state).toBe("not_started");
      await watch();
      expect([...procs]).toEqual([]);
    });

    it("a lane the owner started again after their Stop, while the start was still under way, is left alone", async () => {
      withL2();
      meanwhile = async () => {
        ownerStop();
        await stopRunLanes(store, sessions, run(), "stop", "owner_stop", stop, { now: () => new Date(now) });
        others = [{ lane: "L2", pid: 77, start: LATER }];
        procs.add(77);
      };
      await approveLane();
      expect([...procs]).toEqual([77]);
    });

    it.each([
      ["started it", true, "started"],
      ["started nothing", false, "not_started"],
    ])("Loomwright gives no answer in time and %s: the card says what the lane table says", async (_, there, state) => {
      const id = await approveLane(async () => {
        if (there) l1Runs();
        return { code: null, stdout: "", stderr: "" };
      });
      expect([[...procs], view(id).setup!.runs[0]!.state]).toEqual([there ? [4242] : [], state]);
      await setupPass(starting());
      expect(laneCalls).toHaveLength(1);
    });

    it("the kernel ended between the Stop and the end of the start: the next one ends the lane", async () => {
      withL2();
      meanwhile = async () => {
        ownerStop();
        await stopRunLanes(store, sessions, run(), "stop", "owner_stop", stop);
        l1Start = lstart(now);
        procs.add(4242);
        tableRow(4242, l1Start);
        store.close();
      };
      const id = await approveLane();
      expect([...procs]).toEqual([4242]);
      store = new Store({ dataDir: join(tmp, "data") });
      unregister();
      unregister = listen();
      await setupPass(starting());
      expect([[...procs], view(id).setup!.runs[0]!.state]).toEqual([[], "not_started"]);
      expect(laneCalls).toHaveLength(1);
    });

    /** The kernel ends once Loomwright's start has made L1's process, before anything looked again. */
    const l1Runs = (start = lstart(now)): void => {
      l1Start = start;
      procs.add(4242);
      tableRow(4242, l1Start);
    };
    const kernelEnds = (): void => {
      l1Runs();
      store.close();
    };
    const nextKernel = (): void => {
      store = new Store({ dataDir: join(tmp, "data") });
      unregister();
      unregister = listen();
    };

    it("Stop all, and the kernel ended before the start was through: the next one ends the lane while the switch is on", async () => {
      withL2();
      meanwhile = async () => {
        engageKillSwitch(store, new Date(now).toISOString());
        await stopAllLanes(store, sessions, stop, () => new Date(now));
        kernelEnds();
      };
      const id = await approveLane();
      expect([...procs]).toEqual([4242]);
      nextKernel();
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      let end = (): void => undefined;
      try {
        end = startLaneStopTimer(store, sessions, () => new Date(now), stop, () => setupCards.endSetupOrphans(starting()));
        vi.advanceTimersByTime(LANE_WATCH_MS);
        for (let i = 0; i < 300; i++) await Promise.resolve();
      } finally {
        end();
        vi.useRealTimers();
      }
      expect([[...procs], view(id).setup!.runs[0]!.state, laneCalls.length]).toEqual([[], "not_started", 1]);
    });

    it("the cockpit has that look ready for the kernel's timer", async () => {
      meanwhile = kernelEnds;
      const id = await approveLane();
      nextKernel();
      await setupOrphansDue(store);
      expect(view(id).setup!.runs[0]!.state).toBe("starting");
      const off = registerLoomwrightCockpit(store, {
        now: () => new Date(now),
        sessions: { resumeSession: () => Promise.reject(new Error("never")), startSession: () => Promise.reject(new Error("never")), getSession: () => undefined },
        wrightSettings: () => undefined,
        baseEnv: {},
        resolveInstall: () => ({ installPath: plugin, contract: {} as never }),
        reportRunner: async () => "{}",
        setupRunner: async () => "",
        gh: async () => "{}",
        readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
        killSwitchEngaged: () => true,
        lanes: { laneCommandEnv: () => ({}), stopSession: async () => undefined },
      });
      try {
        await setupOrphansDue(store);
      } finally {
        off();
      }
      expect(view(id).setup!.runs[0]!.state).toBe("started");
    });

    it("a lane started anew while no kernel ran is not the one that was being started: it is left alone", async () => {
      withL2();
      meanwhile = async () => {
        ownerStop();
        await stopRunLanes(store, sessions, run(), "stop", "owner_stop", stop);
        kernelEnds();
      };
      const id = await approveLane();
      l1Runs(lstart(T0 + 3 * 3_600_000));
      nextKernel();
      now = T0 + 4 * 3_600_000;
      await setupPass(starting());
      expect([[...procs], view(id).setup!.runs[0]!.state]).toEqual([[4242], "moved_on"]);
    });

    it("no Stop at all: the next kernel finds the lane running, and the card says it was started", async () => {
      withL2();
      meanwhile = kernelEnds;
      const id = await approveLane();
      nextKernel();
      now += 20_000;
      await setupPass(starting());
      expect([[...procs].sort(), view(id).setup!.runs[0]!.state, laneCalls.length]).toEqual([[4242, 77], "started", 1]);
    });

    it.each([
      ["ran", true, "started"],
      ["never came", false, "moved_on"],
    ])("the run finished before the next kernel looked, and the lane %s", async (_what, came, word) => {
      meanwhile = came ? kernelEnds : () => store.close();
      const id = await approveLane();
      if (!came) {
        procs.delete(4242);
        tableRow(76, "x");
      }
      nextKernel();
      store.prepare("UPDATE lane_runs SET settled_at = ?").run(new Date(now).toISOString());
      now += 20_000;
      await setupPass(starting());
      expect([view(id).setup!.runs[0]!.state, stops().length]).toEqual([word, 0]);
    });

    it.each([
      ["runs on", true, "started"],
      ["has ended", false, "not_started"],
    ])("Loomwright had started the lane itself a minute before, nobody pressed Stop, and it %s", async (_what, runs, word) => {
      meanwhile = () => store.close();
      const id = await approveLane();
      l1Runs(lstart(now - 60_000));
      if (!runs) procs.delete(4242);
      nextKernel();
      now += 181_000;
      await setupPass(starting());
      expect([procs.has(4242), view(id).setup!.runs[0]!.state, stops().length]).toEqual([runs, word, 0]);
    });

    it("whether the lane runs can't be read: it is asked again, and never called started without a look", async () => {
      meanwhile = () => store.close();
      const id = await approveLane();
      l1Runs(lstart(now - 60_000));
      procs.delete(4242);
      nextKernel();
      now += 181_000;
      const { ps } = stop;
      stop = { ...stop, ps: () => { throw new Error("ps"); } };
      await setupPass(starting());
      expect(view(id).setup!.runs[0]!.state).toBe("starting");
      stop = { ...stop, ps };
      now += 20_000;
      await setupPass(starting());
      expect(view(id).setup!.runs[0]!.state).toBe("not_started");
    });

    it("Loomwright's start outlived the kernel: the next one looks until the lane is there, and starts nothing", async () => {
      withL2();
      meanwhile = async () => {
        ownerStop();
        await stopRunLanes(store, sessions, run(), "stop", "owner_stop", stop);
        store.close();
      };
      const id = await approveLane();
      procs.delete(4242);
      tableRow(76, "x");
      nextKernel();
      now += 20_000;
      await setupPass(starting());
      expect([view(id).setup!.runs[0]!.state, stops().length]).toEqual(["starting", 1]);
      now += 20_000;
      l1Runs();
      await setupPass(starting());
      expect([[...procs], view(id).setup!.runs[0]!.state, laneCalls.length]).toEqual([[], "not_started", 1]);
    });

    /** L1 was being started when its kernel ended, and the owner stopped it while the next one looks for it. */
    const stoppedInTheLook = async (stopIt: () => Promise<void> | void): Promise<number> => {
      withL2();
      meanwhile = () => store.close();
      const id = await approveLane();
      procs.delete(4242);
      tableRow(76, "x");
      nextKernel();
      now += 20_000;
      await setupPass(starting());
      await stopIt();
      now += 20_000;
      return id;
    };
    const wholeStop = async (): Promise<void> => {
      ownerStop();
      await stopRunLanes(store, sessions, run(), "stop", "owner_stop", stop, { now: () => new Date(now) });
    };
    const oneStop = (): void => {
      appendEvent(store, LANE_STOP_OWNER_EVENT, { sessionId: 846, taskId: null }, { lane_run: run().id, lane: "L1", outcome: "stopped" }, new Date(now).toISOString());
    };

    it.each([["the run", wholeStop], ["that lane", oneStop]])("the owner stops %s in that look and starts the lane again: it is left alone", async (_what, stopIt) => {
      const id = await stoppedInTheLook(stopIt);
      const start = async (): Promise<boolean> => {
        now += 5_000;
        l1Runs();
        // A look made while the owner's start is under way ends nothing.
        await setupPass(starting());
        return true;
      };
      await asOwnerStart(store, RUN, "L1", () => new Date(now), start, (ok) => ok);
      expect([...procs]).toContain(4242);
      now += 5_000;
      await setupPass(starting());
      expect([procs.has(4242), view(id).setup!.runs[0]!.state, laneCalls.length]).toEqual([true, "started", 1]);
    });

    it("the owner starts it again and stops it before it is there: it is ended when it comes", async () => {
      const id = await stoppedInTheLook(oneStop);
      await asOwnerStart(store, RUN, "L1", () => new Date(now), async () => true, (ok) => ok);
      now += 5_000;
      oneStop();
      now += 5_000;
      l1Runs();
      await setupPass(starting());
      expect([procs.has(4242), view(id).setup!.runs[0]!.state]).toEqual([false, "not_started"]);
    });

    it("the owner's start did not take: their Stop still counts", async () => {
      const id = await stoppedInTheLook(oneStop);
      await asOwnerStart(store, RUN, "L1", () => new Date(now), async () => false, (ok) => ok);
      l1Runs();
      await setupPass(starting());
      expect([procs.has(4242), view(id).setup!.runs[0]!.state]).toEqual([false, "not_started"]);
    });

    it("Loomwright can't be found for a moment: the look is made again, also long after the start, and is over in the end", async () => {
      const id = await stoppedInTheLook(oneStop);
      l1Runs();
      now += 600_000;
      const lost = (): SetupCardDeps => ({ ...starting(), lanes: { ...starting().lanes!, installOf: () => { throw new Error("no install"); } } });
      await setupPass(lost());
      expect([procs.has(4242), view(id).setup!.runs[0]!.state]).toEqual([true, "starting"]);
      now += 20_000;
      await setupPass(starting());
      expect([procs.has(4242), view(id).setup!.runs[0]!.state]).toEqual([false, "not_started"]);
    });

    it("Loomwright can't be found, and Studio ends again and again before its time is: the look is over half an hour after the start", async () => {
      const id = await stoppedInTheLook(oneStop);
      l1Runs();
      const lost = (): SetupCardDeps => ({ ...starting(), lanes: { ...starting().lanes!, installOf: () => { throw new Error("no install"); } } });
      const said: string[] = [];
      for (let kernels = 0; kernels < 16; kernels++) {
        await setupPass(lost());
        now += 20_000;
        await setupPass(lost());
        said.push(view(id).setup!.runs[0]!.state);
        now += 100_000;
        store.close();
        nextKernel();
      }
      expect([said[0], said[13], said.at(-1)]).toEqual(["starting", "starting", "not_started"]);
    });

    it("a start that never comes is over once its time is", async () => {
      meanwhile = () => store.close();
      const id = await approveLane();
      procs.delete(4242);
      tableRow(76, "x");
      nextKernel();
      now += 181_000;
      await setupPass(starting());
      expect([view(id).setup!.runs[0]!.state, laneCalls.length]).toEqual(["not_started", 1]);
    });

    it("a kernel that ends in that look as well: the one after it looks again, and spares what the owner started since", async () => {
      withL2();
      meanwhile = async () => {
        ownerStop();
        await stopRunLanes(store, sessions, run(), "stop", "owner_stop", stop, { now: () => new Date(now) });
        kernelEnds();
      };
      const id = await approveLane();
      others = [{ lane: "L2", pid: 77, start: LATER }];
      procs.add(77);
      now += 120_000;
      l1Runs(l1Start);
      nextKernel();
      const { signal } = stop;
      const dying = (): void => store.close();
      stop = { ...stop, signal: dying };
      await setupPass(starting()).catch(() => undefined);
      stop = { ...stop, signal };
      nextKernel();
      expect(view(id).setup!.runs[0]!.state).toBe("starting");
      // As when the stop was written and the kernel ended before the start's own word was.
      await stopRunLanes(store, sessions, run(), "stop", "owner_stop", stop, { now: () => new Date(now), spare: { after: String(stops()[0]!.since), but: "L1" } });
      now += 20_000;
      await setupPass(starting());
      expect([[...procs], view(id).setup!.runs[0]!.state]).toEqual([[77], "not_started"]);
    });

    it("Stop all that was released again: a lane the owner started since is left alone", async () => {
      withL2();
      meanwhile = async () => {
        engageKillSwitch(store, new Date(now).toISOString());
        await stopAllLanes(store, sessions, stop, () => new Date(now));
        releaseKillSwitch(store, new Date(now + 1_000).toISOString());
        others = [{ lane: "L2", pid: 77, start: LATER }];
        procs.add(77);
        now += 120_000;
      };
      await approveLane();
      expect([...procs]).toEqual([77]);
    });

    /** The owner's Kill is through, and L2 runs again since. */
    const killedAndL2Again = async (): Promise<void> => {
      appendEvent(store, "session_status", { sessionId: 846, taskId: null }, { reason: "owner_kill" }, new Date(now).toISOString());
      await stopRunLanes(store, sessions, run(), "kill", "owner_kill", stop, { now: () => new Date(now) });
      others = [{ lane: "L2", pid: 77, start: LATER }];
      procs.add(77);
      now += 120_000;
    };

    it("Stop all while the lane is stopped once more: it doesn't settle for that, and ends and names the other lane too", async () => {
      withL2();
      let all: ReturnType<typeof stopAllLanes> | undefined;
      meanwhile = async () => {
        await killedAndL2Again();
        const { run: script } = stop;
        stop = { ...stop, run: async (...a) => {
          if (all === undefined) {
            engageKillSwitch(store, new Date(now).toISOString());
            all = stopAllLanes(store, sessions, stop, () => new Date(now));
          }
          return script(...a);
        } };
      };
      await approveLane();
      const said = await all;
      expect([...procs]).toEqual([]);
      expect(said).toMatchObject([{ lanes: expect.arrayContaining([expect.objectContaining({ lane: "L2", outcome: "stopped" })]) }]);
    });

    it("Stop all cut short while the lane is stopped once more: that stop is not taken for it", async () => {
      withL2();
      meanwhile = async () => {
        await killedAndL2Again();
        const { run: script } = stop;
        let halted = false;
        stop = { ...stop, run: async (...a) => {
          if (!halted) engageKillSwitch(store, new Date((now += 1_000)).toISOString());
          halted = true;
          return script(...a);
        } };
      };
      await approveLane();
      expect([...procs]).toEqual([77]);
      now += 20_000;
      laneStopsDue(store, sessions, new Date(now), stop);
      for (let i = 0; i < 300; i++) await Promise.resolve();
      expect([...procs]).toEqual([]);
      // Once is enough.
      const made = stops().length;
      now += 20_000;
      laneStopsDue(store, sessions, new Date(now), stop);
      for (let i = 0; i < 300; i++) await Promise.resolve();
      expect(stops()).toHaveLength(made);
    });

    it("the stop once more that failed before it reached a lane: its next try ends the lane, and still spares the other", async () => {
      withL2();
      meanwhile = async () => {
        await killedAndL2Again();
        store.prepare("UPDATE sessions SET loomwright_path = NULL WHERE id = 846").run();
      };
      await approveLane();
      expect(stops().at(-1)).toMatchObject({ done: false, left: ["L1"], error: expect.any(String) });
      await watch();
      expect([...procs]).toEqual([77]);
      expect(stops().at(-1)).toMatchObject({ done: true });
    });

    it("a stop under way when the start is through, and one that joins it", async () => {
      withL2();
      let work: Promise<unknown> = Promise.resolve();
      meanwhile = () => {
        ownerStop();
        const slow: StopLaneDeps = { ...stop, run: async (...a) => (await new Promise((r) => setTimeout(r, 60)), stop.run(...a)) };
        work = stopRunLanes(store, sessions, run(), "stop", "owner_stop", slow);
      };
      await approveLane();
      await work;
      expect([...procs]).toEqual([]);
    });

    it("a stop still tried for another lane goes on, and tells the owner in the end", async () => {
      withL2();
      const obeys = stop.signal;
      stop = { ...stop, signal: (pid, sig) => (pid === 77 ? undefined : obeys(pid, sig)) };
      meanwhile = async () => {
        ownerStop();
        await stopRunLanes(store, sessions, run(), "stop", "owner_stop", stop);
      };
      await approveLane();
      expect([...procs]).toEqual([77]);
      expect(openLaneStop(store, run())).toMatchObject({ left: ["L2"] });
      await watch();
      expect(store.prepare("SELECT count(*) FROM events WHERE kind = 'lane_stop_gave_up'").pluck().get()).toBe(1);
    });

    it("Stop all, before it has come to the lanes or after", async () => {
      withL2();
      meanwhile = () => engageKillSwitch(store, new Date(now).toISOString());
      await approveLane();
      // Nothing is written that Stop all would take for its own.
      expect(stops()).toEqual([]);
      await stopAllLanes(store, sessions, stop, () => new Date(now));
      expect([...procs]).toEqual([]);
    });

    it("Stop all that was through before the start is", async () => {
      withL2();
      meanwhile = async () => {
        engageKillSwitch(store, new Date(now).toISOString());
        await stopAllLanes(store, sessions, stop, () => new Date(now));
      };
      await approveLane();
      expect([...procs]).toEqual([]);
      expect(stops()).toMatchObject([{ why: "stop_all", done: true }, { why: "stop_all", mode: "kill", done: true }]);
    });

    it("a lane on a key: the coordinator and every lane are ended by the watch", async () => {
      withL2();
      meanwhile = () => void appendEvent(store, LANE_AUTH_EVENT, { sessionId: 846, taskId: null }, { lane_run: run().id }, new Date(now).toISOString());
      await approveLane();
      expect(stops()).toEqual([]);
      await watch();
      expect([...procs]).toEqual([]);
    });

    it.each([["done before the start is", false], ["still under way when the start is done", true]])("the owner's Stop of that lane, %s", async (_what, slow) => {
      let pressed: Promise<unknown> = Promise.resolve();
      let go = (): void => undefined;
      const hold = join(project, ".supervisor", "automate", `${RUN}.L1.hold`);
      meanwhile = async () => {
        const wait = slow ? new Promise<void>((r) => (go = r)) : Promise.resolve();
        pressed = stopOneLane(store, resolvedPath(project), { parent_run_id: RUN, lane: "L1" }, {
          installOf: () => install,
          now: () => new Date(now),
          stop,
          run: async () => {
            await wait;
            writeFileSync(hold, `held | by: owner | since: 2026-12-30T12:00:00Z | reason: ${OWNER_STOP_REASON}\n`);
            return { code: 0, stdout: "automate-hold: held\n", stderr: "" };
          },
        } as never);
        if (!slow) await pressed;
      };
      const going = approveLane();
      if (slow) setTimeout(() => go(), 300);
      await going;
      await pressed;
      expect(procs.size).toBe(0);
    });
  });

  it("a change taken back long after another approval was not approved by it", async () => {
    const other = saveProject("other");
    writeCrewSettings(store.dataDir, "mason", [project, other]);
    writeRun(refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}x`), `${RUN}x`, other);
    setReview(doc({ review_id: ID2 }), other);
    const id = await opened();
    const their = pendingSetupCards(store).find((c) => c.row.id !== id)!.row.id;
    await press("approve", id, { review_id: ID });
    await pass();
    now += 3 * 3_600_000;
    setReview(doc(NOTHING), other);
    await press("open", their);
    expect(view(their).setup).toMatchObject({ outcome: "matches", runs: [] });
    await pass();
    expect(queued()).toEqual([RUN]);
  });

  it("when only a lane's own folder differs, that lane gets the card and its folder is what is read and approved", async () => {
    writeLanes({ L1: refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}-L1`), L2: refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}-L2`) });
    const folder = (lane: string): string => join(lanesRootOf(resolvedPath(project), RUN), lane);
    setReview(doc(NOTHING));
    setReview(doc(NOTHING), folder("L1"));
    setReview(doc(), folder("L2"));
    await pass();
    expect(cards()).toMatchObject([{ lane: { run_id: RUN, lane: "L2" }, waiting: [{ lane: "L2" }] }]);
    const id = cardId();
    await press("open", id);
    await press("approve", id, { review_id: ID });
    expect(calls("approve")).toEqual([`approve --confirm --owner-host studio --expect ${ID} --project ${folder("L2")}`]);
    await pass();
    expect(laneCalls.map((c) => c.at(-1))).toEqual([`${RUN}-L2`]);
  });

  it("two lanes of one run, each with a change of its own: two cards, and the run names both", async () => {
    writeLanes({ L1: refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}-L1`), L2: refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}-L2`), L3: refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}-L3`) });
    const folder = (lane: string): string => join(lanesRootOf(resolvedPath(project), RUN), lane);
    setReview(doc(NOTHING));
    setReview(doc(), folder("L1"));
    setReview(doc({ review_id: ID2 }), folder("L2"));
    setReview(doc(NOTHING), folder("L3"));
    await pass();
    const by = Object.fromEntries(pendingSetupCards(store).map((c) => [c.card.lane!.lane, c.row.id]));
    expect(Object.keys(by)).toEqual(["L1", "L2"]);
    const listed = async (): Promise<unknown> => {
      const { runs, going } = (await resumeRoutes[0]!.handler({ store, params: {}, query: {} } as unknown as ContributedRouteRequest)).body as Record<"runs" | "going", { setup_cards?: unknown }[]>;
      return [...runs, ...going].map((r) => r.setup_cards);
    };
    expect(await listed()).toEqual([[{ lane: "L1", card: by.L1 }, { lane: "L2", card: by.L2 }]]);
    // One answered: the other is still named, and only the answered lane starts.
    await press("open", by.L1!);
    await press("approve", by.L1!, { review_id: ID });
    await pass();
    expect(await listed()).toEqual([[{ lane: "L2", card: by.L2 }]]);
    expect(laneCalls.map((c) => c.at(-1))).toEqual([`${RUN}-L1`]);
  });

  it("another project stopped by the same change goes on too, without a second press", async () => {
    const other = saveProject("other");
    writeCrewSettings(store.dataDir, "mason", [project, other]);
    writeRun(refusedRun("drift", "2026-12-30T11:00:00Z", `${RUN}x`), `${RUN}x`, other);
    setReview(doc(), other);
    const id = await opened();
    expect(cards()).toHaveLength(2);
    await press("approve", id, { review_id: ID });
    setReview(doc(NOTHING), other);
    await pass();
    await pass();
    expect(queued().sort()).toEqual([RUN, `${RUN}x`]);
    expect(cards()).toEqual([]);
  });

  it("no session is woken for a stop the owner answers; one that gets no card stays everybody's", async () => {
    const at = "2026-12-30T11:00:00Z";
    const held = (when: string | null = at, lane: string | null = null): boolean => setupStopHeld(store, RUN, lane, { why: "drift", at: when }, new Date(now));
    expect(held()).toBe(false);
    expect(held(new Date(now - 60_000).toISOString())).toBe(true);
    const id = await opened();
    expect(held()).toBe(true);
    expect(setupStopHeld(store, RUN, null, { why: "cli_below_min", at }, new Date(now))).toBe(false);
    await press("approve", id, { review_id: ID });
    setReview(doc(NOTHING));
    expect(held()).toBe(true);
    now += 31 * 60_000;
    await pass();
    expect(held()).toBe(false);
  });
});

describe("parseSetupApproval", () => {
  const read = (over: Record<string, unknown>, code: number | null = 0): unknown => parseSetupApproval(code, JSON.stringify(approval(over)), ID);
  it("counts as recorded only a whole answer for the very fingerprint that was pressed", () => {
    expect(read({})).toEqual({ outcome: "recorded", left: 0, repo: "a/b" });
    expect(read({ status: "unchanged" })).toEqual({ outcome: "recorded", left: 0, repo: "a/b" });
    expect(read({ review_id: ID2 })).toEqual({ outcome: "unknown" });
    expect(read({}, 1)).toEqual({ outcome: "unknown" });
    expect(read({ schema_version: 2 })).toEqual({ outcome: "unknown" });
    expect(parseSetupApproval(null, "", ID)).toEqual({ outcome: "unknown" });
    expect(read({ status: "refused", why: "not_studio" }, 1)).toEqual({ outcome: "refused", why: "not_studio" });
    expect(read({ status: "refused", why: "something new" }, 1)).toEqual({ outcome: "refused", why: "failed" });
  });
});
