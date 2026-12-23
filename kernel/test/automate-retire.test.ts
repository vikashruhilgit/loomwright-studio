// Phase 8 item 27b: the owner's Retire for an old paused or stranded run.
//
//   - AC3: `POST /automate/paused-runs/:run_id/retire` (body exactly `{agent, checkout}`)
//     records one `automate_run_retired` event; the run is no longer listed by
//     `GET /automate/paused-runs` nor resumable (Resume and Reply answer 404); a run
//     that is live or has a resume or continuation queued is refused 409. The kernel
//     never writes, moves or deletes the run file (invariant 4).
//   - AC4 (the retire route): a later `kernel_automate_prepare` drops the retired
//     run's unfinished items `run_retired`, even after the run file is deleted.
//
//   - 28c: Retire also closes the run for Loomwright through its own abandon path
//     (queue-checkoff … abandoned per unchecked queue item, then the driver once),
//     recording the outcome on the event; refusals run nothing.
//   - D125: on a --parallel run, fleet-closeout runs before the checkoffs, so an item
//     whose lane PR merged is checked off done by Loomwright and never abandoned.
//
// A temp store and checkout, a stand-in Loomwright install (bash scripts that log
// their argv and cwd and answer canned output), no network, never the SDK or a model.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostname } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { beginDiscard, endDiscard } from "../src/automate/discard-guard.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { RUN_RETIRED_EVENT } from "../src/automate/retired-runs.js";
import { createAutomateRunnerTools } from "../src/automate/runner.js";
import { checkoutBusy } from "../src/automate/run-queue.js";
import { BACKLOG_FILE, STUDIO_ITEMS_DIR, itemFileName } from "../src/automate/tickets-to-items.js";
import type { ContributedRouteResponse } from "../src/features/contribution.js";
import { discardAttemptRoutes } from "../src/gui/discard-attempt.js";
import { listPausedRuns, resumeRoutes } from "../src/gui/paused-runs.js";
import { RETIRE_REASON, parseFleetCloseout, parseNextStep, recordedClaimHolder, runParallelOf, uncheckedQueueItems } from "../src/loomwright/run-close.js";
import { studioClaimHolder } from "../src/sessions/kernel-env.js";
import { enqueueEvent } from "../src/loop/index.js";
import { toolEnv, writeRunLock } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN_ID = "automate-2026-11-20-001";
const issue = (n: number) => ({ ref: `o/r#${n}`, title: `Issue ${n}`, link: `https://github.com/o/r/issues/${n}`, body: "Do it." });
const NAME_21 = itemFileName("o/r#21");
const NAME_12 = itemFileName("o/r#12");
const rel = (name: string): string => `${STUDIO_ITEMS_DIR}/${name}`;

/** The old run, as the 2026-11-20 run file read: paused on #21, with #12 still queued (and #21 named twice). */
const OLD_RUN = [
  "# Automate Run: Studio tickets — o/r",
  "## Status: paused",
  "## Source",
  `- backlog ${STUDIO_ITEMS_DIR}/${BACKLOG_FILE}`,
  "## Queue",
  `- [ ] ${rel(NAME_21)}`,
  `- [ ] ${rel(NAME_12)}`,
  "## Current",
  `- item: ${rel(NAME_21)} | status: awaiting_merge | pr: https://github.com/o/r/pull/9 | branch: feature/21`,
  "- pause_reason: trail_pr_open",
  "",
].join("\n");

let env: ToolEnv;
let live: { playbook: number };

const runPath = (runId = RUN_ID): string => join(env.checkout, ".supervisor", "automate", `${runId}.md`);

function writeRun(text: string, runId = RUN_ID): void {
  mkdirSync(join(env.checkout, ".supervisor", "automate"), { recursive: true });
  writeFileSync(runPath(runId), text);
}

/** The kernel run event an earlier handover queued for this checkout: what Resume is attributed to. */
function queueSourceLaunch(): void {
  const run = { repo: "o/r", backlog: join(env.checkout, STUDIO_ITEMS_DIR, BACKLOG_FILE), checkout: env.checkout, playbook: live.playbook, playbook_version: 1, task: null, source_session: 99 };
  const id = enqueueEvent(env.store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }).id;
  env.store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(id);
}

async function post(action: "retire" | "resume" | "reply" | "close", body: unknown, runId = RUN_ID): Promise<ContributedRouteResponse> {
  const route = resumeRoutes.find((r) => r.path === `/automate/paused-runs/:run_id/${action}`);
  if (route === undefined) throw new Error(`no ${action} route`);
  return route.handler({ params: { run_id: runId }, query: {}, body, store: env.store, now: () => new Date("2026-11-25T09:00:00.000Z") } as never);
}

const retire = (body: unknown = { agent: "mason", checkout: env.checkout }, runId = RUN_ID) => post("retire", body, runId);

const retiredRows = (): { at: string; payload: unknown }[] =>
  env.store
    .prepare<[string], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? ORDER BY id")
    .all(RUN_RETIRED_EVENT)
    .map((r) => ({ at: r.at, payload: JSON.parse(r.payload_json) as unknown }));

beforeEach(() => {
  env = toolEnv("studio-retire-");
  live = { playbook: env.playbook("live") };
  env.store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  writeRun(OLD_RUN);
});

afterEach(() => {
  env.close();
});

describe("POST /automate/paused-runs/:run_id/retire (27b)", () => {
  it("records one automate_run_retired event with the run file's studio items, and answers them", async () => {
    queueSourceLaunch();
    const res = await retire();
    // 28c: no kernel run session recorded a Loomwright install here, so nothing closes the run for Loomwright, and the answer says so.
    const loomwright = { abandoned: [], close: { outcome: "unsupported", reason: "no_install: no Loomwright install is recorded for a kernel run session in this checkout" } };
    expect(res).toEqual({
      status: 200,
      body: { run_id: RUN_ID, agent: "mason", checkout: env.checkout, items: [NAME_21, NAME_12], loomwright, loomwright_closed: false, note: expect.stringContaining("could not close it for Loomwright") },
    });
    expect(retiredRows()).toEqual([{ at: "2026-11-25T09:00:00.000Z", payload: { checkout: env.checkout, run_id: RUN_ID, items: [NAME_21, NAME_12], loomwright } }]);
  });

  it("retired run not listed: GET /automate/paused-runs no longer shows it, while another paused run in the checkout stays", async () => {
    writeRun("# Automate Run: other\n## Status: paused\n", "automate-2026-11-21-001");
    expect(listPausedRuns(env.store).runs.map((r) => r.run_id)).toEqual([RUN_ID, "automate-2026-11-21-001"]);
    expect((await retire()).status).toBe(200);
    expect(listPausedRuns(env.store).runs.map((r) => r.run_id)).toEqual(["automate-2026-11-21-001"]);
  });

  it("Resume answers 404 after a retire, and so do Reply and a second Retire; nothing is queued", async () => {
    queueSourceLaunch();
    expect(listPausedRuns(env.store).runs[0]).toMatchObject({ run_id: RUN_ID, blocked: null });
    expect((await retire()).status).toBe(200);
    const body = { agent: "mason", checkout: env.checkout };
    expect(await post("resume", body)).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(await post("reply", { ...body, text: "Redo it." })).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(await retire()).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(retiredRows()).toHaveLength(1);
    const pending = env.store.prepare("SELECT COUNT(*) FROM event_queue WHERE status = 'pending'").pluck().get();
    expect(pending).toBe(0);
  });

  it("run file unchanged and not moved: the kernel reads Loomwright's file and never writes, moves or deletes it", async () => {
    const folder = join(env.checkout, ".supervisor", "automate");
    const before = { names: readdirSync(folder).sort(), bytes: readFileSync(runPath()), mtime: statSync(runPath()).mtimeMs };
    expect((await retire()).status).toBe(200);
    expect(readdirSync(folder).sort()).toEqual(before.names);
    expect(readFileSync(runPath()).equals(before.bytes)).toBe(true);
    expect(statSync(runPath()).mtimeMs).toBe(before.mtime);
  });

  it("a block that only stops a Resume does not stop a retire: a run Studio never started is retired", async () => {
    expect(listPausedRuns(env.store).runs[0]?.blocked).toBe("no_kernel_run");
    expect((await retire()).status).toBe(200);
  });

  it("28c: another run already retired, whose file still reads running, does not make this one live", async () => {
    const stranded = "automate-2026-11-19-001";
    writeRun(OLD_RUN.replace("## Status: paused", "## Status: running"), stranded);
    // The stranded run blocks this one while it is not retired: two run files, one still running.
    expect(await retire()).toEqual({ status: 409, body: { error: "run_live" } });
    expect((await retire(undefined, stranded)).status).toBe(200);
    expect((await retire()).status).toBe(200);
    expect(listPausedRuns(env.store).runs).toEqual([]);
  });

  it("28c: the paused-runs list does not block a Resume on another run that is retired but still reads running", async () => {
    queueSourceLaunch();
    const stranded = "automate-2026-11-19-001";
    writeRun(OLD_RUN.replace("## Status: paused", "## Status: running"), stranded);
    // Before the retire, the stranded run is listed too, and it is a second drain for the other's resume: since lq1
    // (D55) the list offers the Resume and the launch queues it behind (`checkoutBusy`).
    expect(checkoutBusy(env.store, env.checkout, { kind: "resume", run_id: RUN_ID })).toBe(`run_live: ${stranded}`);
    expect((await retire(undefined, stranded)).status).toBe(200);
    const runs = listPausedRuns(env.store).runs;
    expect(runs.map((r) => r.run_id)).toEqual([RUN_ID]);
    expect(runs[0]?.blocked).toBeNull();
    expect(checkoutBusy(env.store, env.checkout, { kind: "resume", run_id: RUN_ID })).toBeUndefined();
  });

  it("refuses 409 a run that is live (a live lock holder), even one Studio never started, and records nothing", async () => {
    writeRunLock(env.checkout, process.pid);
    // The list names its first block (`no_kernel_run`), but the run is live all the same.
    expect(listPausedRuns(env.store).runs[0]?.blocked).toBe("no_kernel_run");
    expect(await retire()).toEqual({ status: 409, body: { error: "run_live" } });
    queueSourceLaunch();
    // lq1 (D55): another run live in the checkout no longer blocks the Resume in the list (it queues); Retire still refuses.
    expect(listPausedRuns(env.store).runs[0]?.blocked).toBeNull();
    expect(await retire()).toEqual({ status: 409, body: { error: "run_live" } });
    expect(retiredRows()).toEqual([]);
    expect(listPausedRuns(env.store).runs.map((r) => r.run_id)).toEqual([RUN_ID]);
  });

  it("refuses 409 a run with a resume queued, or a continuation queued, and records nothing", async () => {
    queueSourceLaunch();
    expect((await post("resume", { agent: "mason", checkout: env.checkout })).status).toBe(200);
    expect(await retire()).toEqual({ status: 409, body: { error: "resume_queued" } });
    env.store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    enqueueEvent(env.store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "continue", run_id: RUN_ID, checkout: env.checkout } } });
    expect(listPausedRuns(env.store).runs[0]?.blocked).toBe("continuation_queued");
    expect(await retire()).toEqual({ status: 409, body: { error: "continuation_queued" } });
    expect(retiredRows()).toEqual([]);
  });

  it("refuses 409 approval_pending while a run session in the checkout holds a pending approval, and retires once it is decided", async () => {
    queueSourceLaunch();
    // A backlog run session that ended its turn on a held push: its launch names no run id.
    const sessionId = Number(env.store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('mason', 'completed', ?)").run(env.checkout).lastInsertRowid);
    const run = { repo: "o/r", backlog: join(env.checkout, STUDIO_ITEMS_DIR, BACKLOG_FILE), checkout: env.checkout, playbook: live.playbook, playbook_version: 1, task: null, source_session: 99 };
    const launch = enqueueEvent(env.store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }).id;
    env.store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(launch);
    env.store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${launch}:automate-run`, JSON.stringify({ session_id: sessionId }));
    const approval = Number(
      env.store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json) VALUES ('mason', ?, 'Bash', '{}')").run(sessionId).lastInsertRowid,
    );
    expect(await retire()).toEqual({ status: 409, body: { error: "approval_pending" } });
    // The owner decides it.
    env.store.prepare("UPDATE approvals SET status = 'denied' WHERE id = ?").run(approval);
    // Deciding it queues a continuation of that backlog session, which names no run id: still refused.
    const cont = enqueueEvent(env.store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { ...run, kind: "continue", of: "backlog", session: sessionId, prompt: "Denied." } } }).id;
    expect(await retire()).toEqual({ status: 409, body: { error: "continuation_queued" } });
    expect(retiredRows()).toEqual([]);
    env.store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(cont);
    expect((await retire()).status).toBe(200);
  });

  it("a pending approval of a crew session that is no run session does not stop a retire", async () => {
    const sessionId = Number(env.store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('mason', 'completed', ?)").run(env.checkout).lastInsertRowid);
    env.store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json) VALUES ('mason', ?, 'Bash', '{}')").run(sessionId);
    expect((await retire()).status).toBe(200);
  });

  it("refuses what the list would not show 404, and a bad id or body 400, recording nothing", async () => {
    expect(await retire({ agent: "mason", checkout: env.checkout }, "automate-2026-11-20-002")).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(await retire({ agent: "ghost", checkout: env.checkout })).toMatchObject({ status: 404 });
    expect(await retire({ agent: "mason", checkout: join(env.root, "elsewhere") })).toMatchObject({ status: 404 });
    expect(await retire({ agent: "mason", checkout: env.checkout }, "../etc")).toEqual({ status: 400, body: { error: "invalid_run_id" } });
    for (const body of [undefined, null, [], { agent: "mason" }, { agent: "mason", checkout: env.checkout, extra: 1 }, { agent: 1, checkout: env.checkout }]) {
      expect(await post("retire", body), JSON.stringify(body)).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    }
    expect(retiredRows()).toEqual([]);
  });

  it("records a run that names no studio item with no items: its card still goes", async () => {
    writeRun("# Automate Run: early\n## Status: paused\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: trail_pr_open\n");
    expect(await retire()).toMatchObject({ status: 200, body: { items: [] } });
    expect(listPausedRuns(env.store).runs).toEqual([]);
  });
});

describe("Retire closes the run for Loomwright through its abandon path (28c)", () => {
  /** The queue's unchecked items, as Loomwright's queue-checkoff matches them (the text after `- [ ] `). */
  const Q21 = rel(NAME_21);
  const Q12 = rel(NAME_12);
  const DONE_ITEM = rel(itemFileName("o/r#7"));
  /** The run file with one item already checked off (skipped earlier): it is never passed again. */
  const RUN = OLD_RUN.replace("## Queue\n", `## Queue\n- [x] ${DONE_ITEM}  # skipped: closed upstream\n`);
  const DONE_LINE = JSON.stringify({ do: "done", step: "terminate", run_id: RUN_ID, status: "done", remaining: 0 });
  const PARK_LINE = JSON.stringify({ do: "park", step: "park", run_id: RUN_ID, pause_reason: "trail_pr_open", status: "paused" });

  let lw: string;

  /**
   * A stand-in Loomwright install: `automate-helpers.sh` and `automate-next-step.sh` log `<script>\t<cwd>\t<args…>`
   * to calls.log. queue-checkoff flips the line as Loomwright does (unless `helpers.noop`), or fails with
   * `helpers.fail`'s text; the driver sleeps `next.sleep` seconds, prints `next.out`, writes `## Status: done` with
   * `next.done`, and exits `next.exit` (printing `next.err` to stderr).
   */
  function fakeInstall(): void {
    lw = join(env.root, "loomwright-18.3.0");
    mkdirSync(join(lw, "scripts"), { recursive: true });
    const log = (name: string) => `{ printf '%s\\t%s' ${name} "$(pwd -P)"; for a in "$@"; do printf '\\t%s' "$a"; done; printf '\\n'; } >> "$LW/calls.log"`;
    writeFileSync(
      join(lw, "scripts", "automate-helpers.sh"),
      [
        "#!/usr/bin/env bash",
        `LW=${JSON.stringify(lw)}`,
        log("automate-helpers.sh"),
        'if [ -f "$LW/helpers.fail" ]; then cat "$LW/helpers.fail" >&2; exit 1; fi',
        '[ -f "$LW/helpers.noop" ] && exit 0',
        'out="$2"; tmp="$out.tmp"',
        'AH_ITEM="$3" AH_REASON="$4" AH_MARK="$5" awk \'BEGIN{i=ENVIRON["AH_ITEM"];r=ENVIRON["AH_REASON"];m=ENVIRON["AH_MARK"]} { if ($0 ~ /^- \\[ \\] / && substr($0,7)==i) { print "- [x] " i "  # " m ": " r; next } print }\' "$out" > "$tmp" && mv "$tmp" "$out"',
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(lw, "scripts", "automate-next-step.sh"),
      [
        "#!/usr/bin/env bash",
        `LW=${JSON.stringify(lw)}`,
        log("automate-next-step.sh"),
        'printf \'%s\\n\' "${LOOMWRIGHT_CLAIM_HOLDER:-unset}" >> "$LW/holder.log"',
        'printf \'%s\\n\' "${LOOMWRIGHT_CLAIM_OWNERS:-unset}" >> "$LW/owners.log"',
        '[ -f "$LW/next.sleep" ] && sleep "$(cat "$LW/next.sleep")"',
        'if [ -f "$LW/next.done" ]; then f="$2/$4.md"; awk \'/^## Status:/{print "## Status: done"; next} {print}\' "$f" > "$f.tmp" && mv "$f.tmp" "$f"; fi',
        'cat "$LW/next.out" 2>/dev/null',
        '[ -f "$LW/next.err" ] && cat "$LW/next.err" >&2',
        'exit "$(cat "$LW/next.exit" 2>/dev/null || echo 0)"',
        "",
      ].join("\n"),
    );
    // `automate-lanes.sh` (a parallel run's close), as `fleet-closeout` behaves (wave.sh, Loomwright 18.25.0): logs;
    // checks each item in `lanes.merged` (a merged lane's, one per line) off as `- [x] <item>`, its step 3; with
    // `lanes.done`, writes `## Status: done` only once the Queue reads no `- [ ]` line (its finalize skips otherwise);
    // prints `lanes.out.<n>` on its n-th call when that file exists, else `lanes.out`; exits `lanes.exit`.
    writeFileSync(
      join(lw, "scripts", "automate-lanes.sh"),
      [
        "#!/usr/bin/env bash",
        `LW=${JSON.stringify(lw)}`,
        log("automate-lanes.sh"),
        'printf \'%s\\n\' "${LOOMWRIGHT_CLAIM_HOLDER:-unset}" >> "$LW/holder.log"',
        'f="$2"; n="$(grep -c \'^automate-lanes.sh\' "$LW/calls.log")"',
        'if [ -f "$LW/lanes.merged" ]; then while IFS= read -r it; do [ -n "$it" ] || continue; AH_ITEM="$it" awk \'BEGIN{i=ENVIRON["AH_ITEM"]} { if ($0 ~ /^- \\[ \\] / && substr($0,7)==i) { print "- [x] " i; next } print }\' "$f" > "$f.tmp" && mv "$f.tmp" "$f"; done < "$LW/lanes.merged"; fi',
        'if [ -f "$LW/lanes.done" ] && ! grep -q \'^- \\[ \\] \' "$f"; then awk \'/^## Status:/{print "## Status: done"; next} {print}\' "$f" > "$f.tmp" && mv "$f.tmp" "$f"; fi',
        'if [ -f "$LW/lanes.out.$n" ]; then cat "$LW/lanes.out.$n"; else cat "$LW/lanes.out" 2>/dev/null; fi',
        'exit "$(cat "$LW/lanes.exit" 2>/dev/null || echo 0)"',
        "",
      ].join("\n"),
    );
  }

  /** A kernel run session in the checkout that recorded `lw` as its Loomwright install. */
  function runSessionWithInstall(): void {
    const run = { kind: "resume", run_id: RUN_ID, repo: "o/r", checkout: env.checkout, playbook: live.playbook, playbook_version: 1, task: null, source_session: 99 };
    const q = enqueueEvent(env.store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }).id;
    env.store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
    const session = Number(env.store.prepare("INSERT INTO sessions (agent, status, cwd, loomwright_path) VALUES ('mason', 'completed', ?, ?)").run(env.checkout, lw).lastInsertRowid);
    env.store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: session }));
  }

  const set = (name: string, text: string): void => writeFileSync(join(lw, name), text);
  const calls = (): string[][] => (existsSync(join(lw, "calls.log")) ? readFileSync(join(lw, "calls.log"), "utf8").trim().split("\n").map((l) => l.split("\t")) : []);
  const automateDir = (): string => join(env.checkout, ".supervisor", "automate");
  const cwd = (): string => realpathSync(env.checkout);
  const checkoff = (item: string): string[] => ["automate-helpers.sh", cwd(), "queue-checkoff", runPath(), item, RETIRE_REASON, "abandoned"];
  const driver = (): string[] => ["automate-next-step.sh", cwd(), "--resume", automateDir(), "--run", RUN_ID, "--session-id", `studio-retire-${RUN_ID}`, "--inline-phases"];
  const holders = (): string[] => (existsSync(join(lw, "holder.log")) ? readFileSync(join(lw, "holder.log"), "utf8").trim().split("\n") : []);
  const lastPayload = (): Record<string, unknown> => retiredRows().at(-1)?.payload as Record<string, unknown>;
  const owners = (): string[] => (existsSync(join(lw, "owners.log")) ? readFileSync(join(lw, "owners.log"), "utf8").trim().split("\n") : []);

  beforeEach(() => {
    fakeInstall();
    runSessionWithInstall();
    writeRun(RUN);
  });

  it("done: each unchecked item is checked off through queue-checkoff, then the driver runs once; the event records done", async () => {
    set("next.out", `some progress line\n${DONE_LINE}\n`);
    set("next.done", "");
    const res = await retire();
    expect(calls()).toEqual([checkoff(Q21), checkoff(Q12), driver()]);
    // 28h: a run file recording no holder: the driver runs with the repo's holder, the one PICK would record.
    expect(holders()).toEqual([studioClaimHolder("o/r", hostname())]);
    const loomwright = { abandoned: [Q21, Q12], close: { outcome: "done", do: "done", status: "done" } };
    // `items` is every studio item the run file names (27b), the one already checked off included.
    const items = [itemFileName("o/r#7"), NAME_21, NAME_12];
    expect(res).toEqual({ status: 200, body: { run_id: RUN_ID, agent: "mason", checkout: env.checkout, items, loomwright, loomwright_closed: true, note: null } });
    expect(retiredRows()).toEqual([{ at: "2026-11-25T09:00:00.000Z", payload: { checkout: env.checkout, run_id: RUN_ID, items, loomwright } }]);
    // Loomwright (the stand-in) wrote its own file: every queue line checked, the run done.
    const text = readFileSync(runPath(), "utf8");
    expect(text).toContain(`- [x] ${Q21}  # abandoned: ${RETIRE_REASON}`);
    expect(text).toContain(`- [x] ${DONE_ITEM}  # skipped: closed upstream`);
    expect(text).toContain("## Status: done");
    expect(listPausedRuns(env.store).runs).toEqual([]);
    expect(await retire()).toMatchObject({ status: 404, body: { error: "not_found" } });
  });

  // 28l: the close runs out of Loomwright's claim scope when the run's playbook has pr_claim off (unset reads off), as its
  // sessions did; on names the run's repo owner (`o` of `o/r`), since Loomwright 19 has no default scope. An inherited
  // value never reaches it.
  it.each([
    [null, "studio.claim-off"],
    ["off", "studio.claim-off"],
    ["on", "o"],
  ] as const)("28l: a playbook with pr_claim %s: the driver runs with LOOMWRIGHT_CLAIM_OWNERS %s, an inherited value dropped", async (value, want) => {
    env.store.prepare("UPDATE playbooks SET pr_claim = ? WHERE id = ?").run(value, live.playbook);
    set("next.out", `${DONE_LINE}\n`);
    set("next.done", "");
    const before = process.env.LOOMWRIGHT_CLAIM_OWNERS;
    process.env.LOOMWRIGHT_CLAIM_OWNERS = "vikashruhilgit";
    try {
      expect((await retire()).status).toBe(200);
    } finally {
      if (before === undefined) delete process.env.LOOMWRIGHT_CLAIM_OWNERS;
      else process.env.LOOMWRIGHT_CLAIM_OWNERS = before;
    }
    expect(owners()).toEqual([want]);
  });

  describe("a --parallel parent run is closed by fleet-closeout, never the per-item driver", () => {
    /** The run as a `--parallel 3` parent reads (`## Run Config` gains `- parallel: N`, lanes.md §14). */
    const PARALLEL_RUN = RUN.replace("## Queue", "## Run Config\n- parallel: 3\n## Queue");
    /** fleet-closeout's lines as it printed them live on 2026-12-08 (run automate-2026-12-08-223227, Loomwright 18.11.4). */
    const CLOSED_OUT = [
      "fleet-closeout: pull — pulled loomwright-meta",
      "fleet-closeout: lane — L1 abandoned",
      "fleet-closeout: sync — pulled main",
      "fleet-closeout: leaks — leaks: none",
      "fleet-closeout: main health — ci success on origin/main 1166b0773a4d",
      "fleet-closeout: finalize — finalized (## Status: done, pause_reason: null, wave line cleared)",
      "fleet-closeout: finalize — trail-pr: meta-pushed loomwright-meta",
      "fleet-closeout: wave closed — lock released",
      "",
    ].join("\n");
    /** The per-item driver's answer on such a run, as seen live the same day: `done`, while writing nothing. */
    const COORDINATOR_RUN_LINE = JSON.stringify({ do: "done", step: "rebuild", run_id: RUN_ID, status: "stopped", stop: "coordinator_run", parallel: 3 });
    const fleet = (): string[] => ["automate-lanes.sh", cwd(), "fleet-closeout", runPath()];

    beforeEach(() => {
      writeRun(PARALLEL_RUN);
      // Were the driver ever run, it would answer as it did live: done, writing nothing.
      set("next.out", `${COORDINATOR_RUN_LINE}\n`);
    });

    it("no lane closed out: fleet-closeout runs, each item is checked off, then fleet-closeout again and never the driver; its wave closed line is done", async () => {
      set("lanes.out", CLOSED_OUT);
      set("lanes.done", "");
      const res = await retire();
      expect(calls()).toEqual([fleet(), checkoff(Q21), checkoff(Q12), fleet()]);
      expect(holders()).toEqual([studioClaimHolder("o/r", hostname()), studioClaimHolder("o/r", hostname())]);
      expect(res).toMatchObject({ status: 200, body: { loomwright_closed: true, note: null, loomwright: { abandoned: [Q21, Q12], close: { outcome: "done" } } } });
      expect(readFileSync(runPath(), "utf8")).toContain("## Status: done");
    });

    // Seen live 2026-12-17, run automate-2026-12-09-005520: wave PR loomwright#1230 merged at 10:05Z with lane PRs
    // #1221 (L21) and #1222 (L22), both MERGED, their lanes parked awaiting_merge under pause_after_wave. The owner's
    // Retire at 10:15Z checked every unchecked item off first, so L21's and L22's read `# abandoned: retired by the
    // owner…` and were listed among the event's 23 abandoned; fleet-closeout then closed both lanes out, but its
    // check-off found their items already checked and wrote no `fleet closeout: L21 … done` line.
    it("a lane whose PR merged through the wave PR is closed out as done by fleet-closeout first, and never abandoned", async () => {
      // Pass 1, as wave.sh prints it with a Queue item left: L21's backstop closes it out and step 3 checks its item off.
      set(
        "lanes.out.1",
        [
          "fleet-closeout: pull — pulled loomwright-meta",
          "fleet-closeout: backstop — L21 lane-convert-ready (exit 0) — lane-convert-ready: finalize — finalized; now ## Status: done",
          `fleet-closeout: check-off — L21 ${Q21}`,
          "fleet-closeout: sync — pulled main",
          "fleet-closeout: remove — L21 removed (salvage kept under <primary>-lanes/automate-2026-11-20-001/salvage/)",
          "fleet-closeout: leaks — leaks: none",
          "fleet-closeout: main health — ci success on origin/main 1166b0773a4d",
          "fleet-closeout: lock kept — 1 Queue item(s) remain unchecked (the next wave runs under it)",
          "",
        ].join("\n"),
      );
      set("lanes.out", CLOSED_OUT);
      set("lanes.merged", `${Q21}\n`);
      set("lanes.done", "");
      const res = await retire();
      // fleet-closeout first, then only the item no lane closed out is abandoned, then fleet-closeout finalizes.
      expect(calls()).toEqual([fleet(), checkoff(Q12), fleet()]);
      expect(res).toMatchObject({ status: 200, body: { loomwright_closed: true, note: null, loomwright: { abandoned: [Q12], close: { outcome: "done" } } } });
      expect(lastPayload()).toMatchObject({ loomwright: { abandoned: [Q12] } });
      const text = readFileSync(runPath(), "utf8");
      expect(text).toContain(`- [x] ${Q21}\n`);
      expect(text).not.toContain(`${Q21}  # abandoned`);
      expect(text).toContain(`- [x] ${Q12}  # abandoned: ${RETIRE_REASON}`);
      expect(text).toContain("## Status: done");
    });

    it("every item closed out by fleet-closeout's first pass: nothing is abandoned and it is not run again", async () => {
      set("lanes.out", CLOSED_OUT);
      set("lanes.merged", `${Q21}\n${Q12}\n`);
      set("lanes.done", "");
      const res = await retire();
      expect(calls()).toEqual([fleet()]);
      expect(res).toMatchObject({ status: 200, body: { loomwright_closed: true, loomwright: { abandoned: [], close: { outcome: "done" } } } });
    });

    it("a first pass that finalized and moved the run file away is closed, with nothing abandoned and no second pass", async () => {
      set("lanes.out", CLOSED_OUT);
      // The stand-in moves the run file away as its last step, as a Loomwright that archives a closed run would.
      const script = join(lw, "scripts", "automate-lanes.sh");
      writeFileSync(script, readFileSync(script, "utf8").replace(/^exit .*$/m, 'mv "$2" "$2.closed"\n$&'));
      const res = await retire();
      expect(calls()).toEqual([fleet()]);
      expect(res).toMatchObject({ status: 200, body: { loomwright_closed: true, loomwright: { abandoned: [], close: { outcome: "done" } } } });
    });

    it("a first fleet-closeout pass that fails checks nothing off: a merged lane's item is never abandoned on a guess", async () => {
      set("lanes.out", `fleet-closeout: check-off FAILED — L21 ${Q21}: queue-checkoff: rewrite failed\n`);
      const res = await retire();
      expect(calls()).toEqual([fleet()]);
      expect(res).toMatchObject({ status: 200, body: { loomwright_closed: false, loomwright: { abandoned: [], close: { outcome: "failed", reason: expect.stringContaining("fleet_closeout_failed") } } } });
      expect(readFileSync(runPath(), "utf8")).toBe(PARALLEL_RUN);
    });

    it("a wave closed line while the run file still reads running is not believed: failed run_file_not_done", async () => {
      set("lanes.out", CLOSED_OUT);
      const res = await retire();
      expect(res).toMatchObject({ status: 200, body: { loomwright_closed: false, loomwright: { close: { outcome: "failed", reason: expect.stringContaining("run_file_not_done") } } } });
    });

    it("a lane it must wait for is parked lanes_waiting, and the answer says Loomwright did not close it", async () => {
      set("lanes.out", "fleet-closeout: pull — pulled loomwright-meta\nfleet-closeout: lane — waiting — L2 awaiting_merge\n");
      const res = await retire();
      expect(res).toMatchObject({ status: 200, body: { loomwright_closed: false, loomwright: { close: { outcome: "parked", pause_reason: "lanes_waiting" } }, note: expect.stringContaining("lanes_waiting") } });
    });

    it("a FAILED step line is failed with that step, even on exit 0", async () => {
      set("lanes.out", "fleet-closeout: finalize — finalize FAILED — trail-pr refused\n");
      const res = await retire();
      expect(res).toMatchObject({ body: { loomwright_closed: false, loomwright: { close: { outcome: "failed", reason: expect.stringContaining("fleet_closeout_failed") } } } });
    });

    it("today's case end to end: Retire fails to close, the run stays listed unclosed, and Try closing again closes it", async () => {
      // The first close: fleet-closeout prints its wave closed line but the run file is left running.
      set("lanes.out", CLOSED_OUT);
      expect(await retire()).toMatchObject({ body: { loomwright_closed: false } });
      expect(listPausedRuns(env.store).runs).toEqual([]);
      expect(listPausedRuns(env.store).unclosed).toEqual([
        { agent: "mason", checkout: env.checkout, run_id: RUN_ID, title: "Studio tickets — o/r", outcome: "failed", reason: expect.stringContaining("run_file_not_done"), pause_reason: null },
      ]);
      // Try closing again: the queue is already checked off, so fleet-closeout runs once, and now it finalizes.
      set("lanes.done", "");
      const again = await post("close", { agent: "mason", checkout: env.checkout });
      expect(calls()).toEqual([fleet(), checkoff(Q21), checkoff(Q12), fleet(), fleet()]);
      expect(again).toMatchObject({ status: 200, body: { run_id: RUN_ID, loomwright_closed: true, note: null, items: [itemFileName("o/r#7"), NAME_21, NAME_12] } });
      // One newer record holds the new outcome; the run is no longer unclosed, and a second close is 404.
      expect(retiredRows().map((r) => (r.payload as { loomwright: { close: { outcome: string } } }).loomwright.close.outcome)).toEqual(["failed", "done"]);
      expect(listPausedRuns(env.store).unclosed).toEqual([]);
      expect(await post("close", { agent: "mason", checkout: env.checkout })).toMatchObject({ status: 404, body: { error: "not_found" } });
    });

    it("an install without automate-lanes.sh is unsupported for a parallel run: nothing is checked off, and the driver is not run in its place", async () => {
      rmSync(join(lw, "scripts", "automate-lanes.sh"));
      const res = await retire();
      expect(calls()).toEqual([]);
      expect(res).toMatchObject({ body: { loomwright_closed: false, loomwright: { abandoned: [], close: { outcome: "unsupported", reason: expect.stringContaining("automate-lanes.sh") } } } });
      expect(readFileSync(runPath(), "utf8")).toBe(PARALLEL_RUN);
    });
  });

  it("close again: a run never retired, a closed one and a bad body run nothing; a live run is refused 409", async () => {
    expect(await post("close", { agent: "mason", checkout: env.checkout })).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(await post("close", { agent: "mason" })).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    expect(await post("close", { agent: "mason", checkout: env.checkout }, "../x")).toMatchObject({ status: 400, body: { error: "invalid_run_id" } });
    set("next.out", `${DONE_LINE}\n`);
    set("next.done", "");
    expect(await retire()).toMatchObject({ body: { loomwright_closed: true } });
    expect(listPausedRuns(env.store).unclosed).toEqual([]);
    expect(await post("close", { agent: "mason", checkout: env.checkout })).toMatchObject({ status: 404 });
    expect(calls().filter((c) => c[0] === "automate-next-step.sh")).toHaveLength(1);
  });

  it("close again on a sequential run: the driver runs again (no checkoff left), and a live lock holder refuses it 409", async () => {
    set("next.out", `${DONE_LINE}\n`);
    expect(await retire()).toMatchObject({ body: { loomwright_closed: false, loomwright: { close: { reason: expect.stringContaining("run_file_not_done") } } } });
    writeRunLock(env.checkout, process.pid);
    expect(await post("close", { agent: "mason", checkout: env.checkout })).toMatchObject({ status: 409 });
    expect(calls().filter((c) => c[0] === "automate-next-step.sh")).toHaveLength(1);
  });

  it("28h: the driver runs with the holder the run file records, and recordedClaimHolder reads only a valid one in ## Run Config", async () => {
    const recorded = "loomwright@host/20261124-133823";
    writeRun(RUN.replace("## Queue", `## Run Config\n- claim_holder: ${recorded}\n## Queue`));
    set("next.out", `${DONE_LINE}\n`);
    set("next.done", "");
    await retire();
    expect(holders()).toEqual([recorded]);
    expect(recordedClaimHolder(`## Run Config\n- claim_holder: ${recorded}\n`)).toBe(recorded);
    expect(recordedClaimHolder("## Run Config\n- claim_holder: someone@h/x\n")).toBeUndefined();
    expect(recordedClaimHolder(`## Progress\n- claim_holder: ${recorded}\n`)).toBeUndefined();
  });

  it("parked: the driver pauses the run (trail_pr_open); the retire is recorded and the answer says Loomwright did not close it", async () => {
    set("next.out", `${PARK_LINE}\n`);
    const res = await retire();
    expect(calls()).toEqual([checkoff(Q21), checkoff(Q12), driver()]);
    const close = { outcome: "parked", do: "park", status: "paused", pause_reason: "trail_pr_open" };
    expect(res).toMatchObject({ status: 200, body: { loomwright: { abandoned: [Q21, Q12], close }, loomwright_closed: false } });
    const note = (res.body as { note: string }).note;
    expect(note).toContain("Loomwright did not close it");
    expect(note).toContain("trail_pr_open");
    expect(note).toContain("run file is still open");
    expect(lastPayload()["loomwright"]).toEqual({ abandoned: [Q21, Q12], close });
    // The kernel treats it as gone all the same.
    expect(listPausedRuns(env.store).runs).toEqual([]);
  });

  it("driver failure: a non-zero exit with its next-step line is recorded failed with that reason, and the retire stands", async () => {
    set("next.err", "next-step: run_lock_held (held by automate:other)\nmore detail\n");
    set("next.exit", "2");
    const res = await retire();
    expect(calls().map((c) => c[0])).toEqual(["automate-helpers.sh", "automate-helpers.sh", "automate-next-step.sh"]);
    const close = { outcome: "failed", reason: "next_step: run_lock_held (held by automate:other)" };
    expect(res).toMatchObject({ status: 200, body: { loomwright: { abandoned: [Q21, Q12], close }, loomwright_closed: false } });
    expect((res.body as { note: string }).note).toContain("closing it for Loomwright failed (next_step: run_lock_held (held by automate:other))");
    expect(lastPayload()["loomwright"]).toEqual({ abandoned: [Q21, Q12], close });
    expect(listPausedRuns(env.store).runs).toEqual([]);
  });

  it("a driver that answers done while the run file does not read done is recorded failed (claims are checked)", async () => {
    set("next.out", `${DONE_LINE}\n`);
    const res = await retire();
    expect(res).toMatchObject({ status: 200, body: { loomwright_closed: false, loomwright: { close: { outcome: "failed", do: "done", reason: expect.stringContaining("run_file_not_done") } } } });
  });

  it("a failing queue-checkoff stops before the driver: the driver would pick the item left", async () => {
    set("helpers.fail", "automate-helpers: queue-checkoff: refused — not a run file\n");
    const res = await retire();
    expect(calls()).toEqual([checkoff(Q21)]);
    expect(res).toMatchObject({
      status: 200,
      body: { loomwright: { abandoned: [], close: { outcome: "failed", reason: "queue_checkoff_failed: automate-helpers: queue-checkoff: refused — not a run file" } }, loomwright_closed: false },
    });
  });

  it("the kernel never writes the run file: with a queue-checkoff that changes nothing, the file is byte-identical and the driver is not run", async () => {
    set("helpers.noop", "");
    set("next.out", `${DONE_LINE}\n`);
    const before = { bytes: readFileSync(runPath()), mtime: statSync(runPath()).mtimeMs, names: readdirSync(automateDir()).sort() };
    const res = await retire();
    expect(calls()).toEqual([checkoff(Q21), checkoff(Q12)]);
    expect(res).toMatchObject({ status: 200, body: { loomwright: { abandoned: [Q21, Q12], close: { outcome: "failed", reason: expect.stringContaining("queue_items_left: 2") } } } });
    expect(readFileSync(runPath()).equals(before.bytes)).toBe(true);
    expect(statSync(runPath()).mtimeMs).toBe(before.mtime);
    expect(readdirSync(automateDir()).sort()).toEqual(before.names);
  });

  it("a queue line that can't be passed on exactly (a carriage return) runs nothing", async () => {
    writeRun(RUN.replace(`- [ ] ${Q12}\n`, `- [ ] ${Q12}\r\n`));
    const res = await retire();
    expect(calls()).toEqual([]);
    expect(res).toMatchObject({ status: 200, body: { loomwright: { abandoned: [], close: { outcome: "failed", reason: expect.stringContaining("queue_unusable: 1") } } } });
  });

  it("no install recorded, or its scripts missing: unsupported, nothing run, and the answer says so", async () => {
    env.store.prepare("UPDATE sessions SET loomwright_path = NULL").run();
    const res = await retire();
    expect(calls()).toEqual([]);
    expect(res).toMatchObject({ status: 200, body: { loomwright: { abandoned: [], close: { outcome: "unsupported", reason: expect.stringContaining("no_install") } }, loomwright_closed: false } });
    expect((res.body as { note: string }).note).toContain("run file is still open");

    writeRun(RUN, "automate-2026-11-21-001");
    env.store.prepare("UPDATE sessions SET loomwright_path = ?").run(lw);
    rmSync(join(lw, "scripts", "automate-next-step.sh"));
    const missing = await retire(undefined, "automate-2026-11-21-001");
    expect(calls()).toEqual([]);
    expect(missing).toMatchObject({ status: 200, body: { loomwright: { close: { outcome: "unsupported", reason: expect.stringContaining("scripts_missing") } } } });
  });

  it("refusals run nothing: a live run, a queued resume and a bad body leave no Loomwright call and no record", async () => {
    writeRunLock(env.checkout, process.pid);
    expect(await retire()).toEqual({ status: 409, body: { error: "run_live" } });
    rmSync(join(env.checkout, ".supervisor", "run.lock"), { recursive: true });
    expect((await post("resume", { agent: "mason", checkout: env.checkout })).status).toBe(200);
    expect(await retire()).toEqual({ status: 409, body: { error: "resume_queued" } });
    expect(await retire({ agent: "mason" })).toMatchObject({ status: 400 });
    expect(await retire({ agent: "mason", checkout: env.checkout }, "automate-2026-11-20-002")).toMatchObject({ status: 404 });
    expect(calls()).toEqual([]);
    expect(retiredRows()).toEqual([]);
  });

  it("a Retire while a Discard clears the checkout answers 409 discard_running and runs nothing", async () => {
    const mark = beginDiscard(env.checkout);
    try {
      expect(await retire()).toEqual({ status: 409, body: { error: "discard_running" } });
    } finally {
      if (mark !== null) endDiscard(mark);
    }
    expect(calls()).toEqual([]);
    expect(retiredRows()).toEqual([]);
  });

  it("while Loomwright's scripts run, a second Retire, a Resume and a Discard answer 409 retire_running and the list says so; after it, 404", async () => {
    set("next.sleep", "1");
    set("next.out", `${DONE_LINE}\n`);
    set("next.done", "");
    const first = retire();
    // The first retire holds the checkout's mark from before its checks.
    expect(await retire()).toEqual({ status: 409, body: { error: "retire_running" } });
    expect(await post("resume", { agent: "mason", checkout: env.checkout })).toEqual({ status: 409, body: { error: "retire_running" } });
    expect(listPausedRuns(env.store).runs[0]?.blocked).toBe("retire_running");
    const discard = discardAttemptRoutes.find((r) => r.method === "POST");
    const answer = await discard?.handler({ params: { run_id: RUN_ID }, query: {}, body: { agent: "mason", checkout: env.checkout, plan_id: "x", remote: false }, store: env.store, now: () => new Date() } as never);
    expect(answer).toEqual({ status: 409, body: { error: "retire_running" } });
    expect((await first).status).toBe(200);
    expect(calls().filter((c) => c[0] === "automate-next-step.sh")).toHaveLength(1);
    expect(retiredRows()).toHaveLength(1);
    expect(await retire()).toMatchObject({ status: 404, body: { error: "not_found" } });
  });
});

describe("the Loomwright close's parsers (28c)", () => {
  const ok = (stdout: string, code: number | null = 0) => ({ code, stdout, stderr: "", timedOut: false, tooLarge: false });
  const DONE_JSON = '{"do":"done","status":"done"}';

  it("parseNextStep keeps only token-shaped fields, and reads anything else as failed", () => {
    expect(parseNextStep(ok('{"do":"done","status":"done","run_id":"x"}\n'))).toEqual({ outcome: "done", do: "done", status: "done" });
    expect(parseNextStep(ok('{"do":"park","pause_reason":"trail_pr_open; rm -rf /"}'))).toEqual({ outcome: "parked", do: "park" });
    expect(parseNextStep(ok('{"do":"run","step":"pick"}'))).toEqual({ outcome: "failed", do: "run", reason: "not_closed: the driver answered do run" });
    expect(parseNextStep(ok("not json"))).toMatchObject({ outcome: "failed", reason: expect.stringContaining("unreadable_output") });
    expect(parseNextStep(ok(""))).toMatchObject({ outcome: "failed" });
    expect(parseNextStep({ ...ok(""), code: null, timedOut: true })).toEqual({ outcome: "failed", reason: "timeout" });
    expect(parseNextStep({ ...ok(""), code: null, tooLarge: true })).toEqual({ outcome: "failed", reason: "output_too_large" });
    expect(parseNextStep({ ...ok(DONE_JSON), code: 1 })).toEqual({ outcome: "failed", reason: "exit 1" });
  });

  it("runParallelOf reads ## Run Config's parallel only, 1 included", () => {
    expect(runParallelOf("## Run Config\n- parallel: 3\n## Queue\n")).toBe(3);
    expect(runParallelOf("## Run Config\n- parallel: 1\n")).toBe(1);
    expect(runParallelOf("## Queue\n- parallel: 3\n")).toBeNull();
    expect(runParallelOf("## Run Config\n- parallel: x\n")).toBeNull();
    expect(runParallelOf(OLD_RUN)).toBeNull();
  });

  it("parseFleetCloseout: done only on wave closed; waiting is parked; FAILED, a non-zero exit or silence is failed", () => {
    const r = (stdout: string, code: number | null = 0) => ({ code, stdout, stderr: "", timedOut: false, tooLarge: false });
    expect(parseFleetCloseout(r("fleet-closeout: wave closed — lock released\n"))).toEqual({ outcome: "done", do: "done", status: "done" });
    expect(parseFleetCloseout(r("fleet-closeout: lane — waiting — L2 escalated\n"))).toMatchObject({ outcome: "parked", pause_reason: "lanes_waiting" });
    expect(parseFleetCloseout(r("fleet-closeout: finalize — finalize FAILED — x\nfleet-closeout: wave closed — lock released\n"))).toMatchObject({ outcome: "failed" });
    expect(parseFleetCloseout(r("fleet-closeout: wave closed — lock released\n", 2))).toMatchObject({ outcome: "failed" });
    expect(parseFleetCloseout(r("fleet-closeout: lock kept — 1 Queue item(s) remain unchecked\n"))).toMatchObject({ outcome: "failed", reason: expect.stringContaining("not_closed") });
    expect(parseFleetCloseout({ ...r(""), timedOut: true })).toEqual({ outcome: "failed", reason: "timeout" });
  });

  it("uncheckedQueueItems reads only ## Queue's unchecked lines, exactly", () => {
    const text = "# Automate Run: x\n## Queue\n- [ ] a b.md\n- [x] c.md  # skipped: y\n- [ ] \n- [ ] d\r\n## Current\n- [ ] not-queue\n";
    expect(uncheckedQueueItems(text)).toEqual({ items: ["a b.md"], unusable: 2 });
  });
});

describe("a later handover never carries a retired run's items (27b)", () => {
  const prepare = async (tickets: readonly Record<string, unknown>[]): Promise<Record<string, unknown>> => {
    // No GitHub client and no poll: every earlier ticket the check reaches reads `unverified` (kept), so only the retire drops.
    const tools = createAutomateRunnerTools({ carry: { github: () => undefined } });
    const answer = await env.call(tools, "kernel_automate_prepare", { repo: "o/r", tickets }, live);
    if (answer.isError) throw new Error(`expected an answer, got an error: ${answer.text}`);
    return answer.value as Record<string, unknown>;
  };
  const checklist = (): string[] =>
    readFileSync(join(env.checkout, STUDIO_ITEMS_DIR, BACKLOG_FILE), "utf8")
      .split("\n")
      .filter((l) => l.startsWith("- ["));

  it("later prepare drops retired items run_retired after the run file is deleted", async () => {
    rmSync(runPath());
    await prepare([issue(21), issue(12)]);
    writeRun(OLD_RUN);
    expect((await retire()).status).toBe(200);
    // The owner later removes the file (or Loomwright archives it): the retire record still drops its items.
    rmSync(runPath());
    const out = await prepare([issue(30)]);
    expect(out["dropped"]).toEqual([
      { item: rel(NAME_21), ref: "o/r#21", reason: "run_retired" },
      { item: rel(NAME_12), ref: "o/r#12", reason: "run_retired" },
    ]);
    expect(out["carried"]).toEqual([]);
    expect(out["unverified"]).toEqual([]);
    expect(checklist()).toEqual([`- [ ] ${rel(itemFileName("o/r#30"))}`]);
  });

  it("a retired ticket handed over again is carried at a later handover that does not hand it over (the retire applies only to earlier lines)", async () => {
    rmSync(runPath());
    await prepare([issue(21), issue(12)]);
    writeRun(OLD_RUN);
    expect((await retire()).status).toBe(200);
    rmSync(runPath());
    // The playbook hands #21 over again: its poll lists it open.
    const again = await prepare([issue(21)]);
    expect(again["dropped"]).toEqual([{ item: rel(NAME_12), ref: "o/r#12", reason: "run_retired" }]);
    const out = await prepare([issue(30)]);
    expect(out["dropped"]).toEqual([]);
    expect(out["carried"]).toEqual([rel(NAME_21)]);
    expect(out["unverified"]).toEqual([rel(NAME_21)]);
    expect(checklist()).toEqual([`- [ ] ${rel(NAME_21)}`, `- [ ] ${rel(itemFileName("o/r#30"))}`]);
  });

  it("while the retired run's file is still there, its items are not carried either (the 23i run-file rule)", async () => {
    rmSync(runPath());
    await prepare([issue(21), issue(12), issue(13)]);
    writeRun(OLD_RUN);
    expect((await retire()).status).toBe(200);
    const out = await prepare([issue(30)]);
    expect(out["carried"]).toEqual([rel(itemFileName("o/r#13"))]);
    expect(out["unverified"]).toEqual([rel(itemFileName("o/r#13"))]);
    expect(checklist()).toEqual([`- [ ] ${rel(itemFileName("o/r#13"))}`, `- [ ] ${rel(itemFileName("o/r#30"))}`]);
  });
});
