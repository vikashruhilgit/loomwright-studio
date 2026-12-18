// Which later kernel run session supersedes an earlier one (23s gap 3): only one of the same run, in the same checkout.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTOMATE_RUN_KEY, LATER_RUN_SESSIONS_SQL, laterRunSessionOf, laterRunSessionsOf, runLaunchOf } from "../src/automate/run-sessions.js";
import { Store } from "../src/store/index.js";

let tmp: string;
let store: Store;
let nextEvent = 1;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-run-sessions-"));
  store = new Store({ dataDir: join(tmp, "data") });
  nextEvent = 1;
});
afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** A done `automate-run` step that started `session` from a launch of `run`. */
function launched(session: number, run: Record<string, unknown>): void {
  const id = nextEvent++;
  store.prepare("INSERT INTO event_queue (id, kind, payload_json, status) VALUES (?, 'message', ?, 'done')").run(id, JSON.stringify({ agent: "mason", [AUTOMATE_RUN_KEY]: run }));
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${id}:automate-run`, JSON.stringify({ session_id: session }));
}

const later = (session: number) => {
  const launch = runLaunchOf(store, session);
  return launch === undefined ? "no launch" : laterRunSessionOf(store, session, launch);
};

describe("laterRunSessionOf", () => {
  const RESUME = { kind: "resume", run_id: "automate-2026-11-17-001", repo: "o/r", checkout: "/w/sandbox" };

  it("the live case: a later Resume of the same run supersedes the earlier session", () => {
    launched(226, RESUME);
    launched(227, RESUME);
    expect(later(226)).toBe(227);
    expect(later(227)).toBeUndefined();
  });

  it("a continuation carrying the run (same run_id) supersedes too; the newest session is never superseded", () => {
    launched(227, RESUME);
    launched(228, { ...RESUME, kind: "continue", of: "resume", session: 227, prompt: "approved" });
    expect(later(227)).toBe(228);
    expect(later(228)).toBeUndefined();
  });

  // 23u (review of PR #292): the checkout is compared resolved, as `latestRunSessionOf` compares it; a Resume queued from
  // the paused-runs list carries the workspace as the crew member's settings spell it.
  it("the same checkout spelled differently (a trailing slash, a dot segment) is the same run", () => {
    launched(226, RESUME);
    launched(227, { ...RESUME, checkout: "/w/sandbox/" });
    launched(228, { ...RESUME, checkout: "/w/./sandbox" });
    expect(later(226)).toBe(227);
    expect(later(227)).toBe(228);
  });

  it("another run, another checkout, or another PR drain in the same checkout does not supersede", () => {
    launched(226, RESUME);
    launched(230, { ...RESUME, run_id: "automate-2026-11-18-001" });
    launched(231, { ...RESUME, checkout: "/w/other" });
    launched(232, { kind: "review_pr", repo: "o/r", pr: 18, checkout: "/w/sandbox" });
    expect(later(226)).toBeUndefined();
  });

  it("backlog launches match by backlog; a review drain by repo and PR", () => {
    launched(240, { kind: "backlog", backlog: ".supervisor/b.md", repo: "o/r", checkout: "/w/sandbox" });
    launched(241, { kind: "review_pr", repo: "o/r", pr: 18, checkout: "/w/sandbox" });
    launched(242, { kind: "backlog", backlog: ".supervisor/b.md", repo: "o/r", checkout: "/w/sandbox" });
    launched(243, { kind: "review_pr", repo: "o/r", pr: 18, checkout: "/w/sandbox" });
    expect(later(240)).toBe(242);
    expect(later(241)).toBe(243);
  });
});

// D122: the Manager stop wake asks this for up to 20 stops twice on every 1 s tick. On the owner's 15k-row queue the old
// join scanned every queue row, building its step key, about 10 ms a call (20% of the main thread in a replay's profile).
describe("D122, D145: later run sessions read through migration 43's automate-run step index", () => {
  const RUN = { kind: "resume", run_id: "automate-2026-12-16-001", repo: "o/r", checkout: "/w/sandbox" };

  it("searches work_steps by migration 43's index (its stored session id) and the queue by id, never scanning either", () => {
    const plan = store
      .prepare<[number], { detail: string }>(`EXPLAIN QUERY PLAN ${LATER_RUN_SESSIONS_SQL}`)
      .all(0)
      .map((r) => r.detail);
    expect(plan.some((d) => /SEARCH w USING INDEX work_steps_automate_run_session \(<expr>>\?\)/.test(d))).toBe(true);
    expect(plan.some((d) => /^SCAN w\b/.test(d))).toBe(false);
    expect(plan.some((d) => /SEARCH q USING INTEGER PRIMARY KEY/.test(d))).toBe(true);
    expect(plan.some((d) => /^SCAN q\b/.test(d))).toBe(false);
  });

  it("reads the same sessions as before among steps of other shapes, a decoy key and other kinds of step", () => {
    launched(300, RUN);
    launched(301, RUN);
    // A step key with an extra part reads as queue id 1 to the cast: the key equality still refuses it.
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run("event:1:x:automate-run", JSON.stringify({ session_id: 999 }));
    // Another step of the same queue row, a trigger step and a failed launch: none starts a run session.
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run("event:2:automate-run-reply", JSON.stringify({ session_id: 998 }));
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run("trigger:2:automate-run", JSON.stringify({ session_id: 997 }));
    const id = nextEvent++;
    store.prepare("INSERT INTO event_queue (id, kind, payload_json, status) VALUES (?, 'message', ?, 'done')").run(id, JSON.stringify({ agent: "mason", [AUTOMATE_RUN_KEY]: RUN }));
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'failed', ?)").run(`event:${id}:automate-run`, JSON.stringify({ session_id: 996 }));
    launched(302, RUN);

    const launch = runLaunchOf(store, 300);
    if (launch === undefined) throw new Error("expected a launch");
    expect(laterRunSessionsOf(store, 300, launch)).toEqual([301, 302]);
    expect(laterRunSessionsOf(store, 301, launch)).toEqual([302]);
    expect(laterRunSessionsOf(store, 302, launch)).toEqual([]);
  });
});
