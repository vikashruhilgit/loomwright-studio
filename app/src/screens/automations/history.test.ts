// The history's words and folding (D326), and how a new first page joins what was read before.
import { describe, expect, it } from "vitest";
import type { AutomationHistoryRow, AutomationHistoryState, PlaybookRun, Trigger } from "../../api/contract";
import { foldFires, resultOf, startedResult, whatHappened, whyNot } from "./history";
import { parseAutomationsHash } from "./route";
import { withNewest } from "./useAutomationHistory";

const NOW = new Date(2026, 11, 31, 12, 0);
const fired = (id: number, o: Partial<AutomationHistoryRow> = {}): AutomationHistoryRow => ({ id, kind: "trigger_fired", at: new Date(2026, 11, 31, 8, 0).toISOString(), trigger_id: 1, scheduled_at: null, reason: null, action: "run_playbook", name: "n", playbook: null, state: "done", count: 1, started: [], ...o });
const missed = (id: number, reason: string, o: Partial<AutomationHistoryRow> = {}): AutomationHistoryRow => fired(id, { kind: "trigger_missed", reason, state: "missed", count: null, ...o });
const trigger = (kind: string, spec: unknown, more: object = {}): Trigger => ({ id: 1, kind, spec, ...more }) as unknown as Trigger;
const run = (status: string, o: Partial<PlaybookRun> = {}): PlaybookRun => ({ id: 1, playbook: 1, version: 1, kind: "fire", status, item_ref: null, item_revision: null, tokens: 5, session: 3, started: "2026-12-31T08:00:00Z", ended: null, ...o });

describe("what happened", () => {
  const pulls = trigger("poll", { source: "github.pulls" });
  it("is the time for a schedule, and what was found for a look", () => {
    expect(whatHappened(fired(1), trigger("cron", {}), NOW)).toMatch(/^It was .*08:00/);
    expect(whatHappened(fired(1), pulls, NOW)).toBe("A pull request changed");
    expect(whatHappened(fired(1, { count: 3 }), pulls, NOW)).toBe("3 pull requests changed");
    expect(whatHappened(fired(1, { count: 0 }), pulls, NOW)).toBe("Looked, nothing new");
    expect(whatHappened(missed(1, "paused"), pulls, NOW)).toBe("It was time to look");
    expect(whatHappened(fired(1), trigger("page", {}, { watch: { waits: "the page changes" } }), NOW)).toBe("The page changed");
    expect(whatHappened(fired(1), trigger("something_new", {}), NOW)).toBe("Something changed");
  });
});

describe("the result", () => {
  it("is the run's own word, a session's state, or why nothing started", () => {
    const of = (state: AutomationHistoryState, status: string) => resultOf(fired(1, { state, started: [{ kind: "run", state, run: run(status) }] })).text;
    expect(of("running", "running")).toBe("Running now");
    expect(of("failed", "failed")).toBe("Failed");
    expect(startedResult({ kind: "session", state: "done", session: 2, status: "completed" })).toEqual({ text: "Done", tone: "ok" });
    expect(startedResult({ kind: "queued", state: "waiting", error: null }).text).toBe("Waits to start");
    expect(resultOf(missed(1, "paused")).text).toBe("Missed · paused");
    expect(resultOf(fired(1, { action: "notify", count: null })).text).toBe("Notice sent");
    expect(resultOf(fired(1, { count: 0 })).text).toBe("Nothing to do");
  });
  it("never guesses: an older fire's result is not known, and several never read as one", () => {
    expect(resultOf(fired(1, { state: "unknown", count: null })).text).toBe("Not known");
    expect(resultOf(fired(1, { count: 3 })).text).toBe("Done, 3 runs");
    expect(resultOf(fired(1, { count: 3, state: "failed" })).text).toBe("Failed, 1 or more of 3");
  });
  it("gives every reason a sentence, and an unknown one as it is", () => {
    for (const code of ["paused", "kill_switch", "playbook_not_enabled", "already_done", "rate_limited", "connector_missing", "source_error"]) expect(whyNot(code)).toMatch(/^(?!The kernel's reason)[^_]+\.$/);
    expect(whyNot("brand_new")).toBe("The kernel's reason: brand_new.");
    expect(whyNot(null)).toBe("Why wasn't kept.");
  });
});

describe("folding", () => {
  it("puts one trigger's same misses and empty looks in a row together, and nothing else", () => {
    const rows = [missed(9, "paused"), missed(8, "paused"), missed(7, "paused", { trigger_id: 2 }), missed(6, "kill_switch"), fired(5, { count: 0 }), fired(4, { count: 0 }), fired(3), fired(2)];
    expect(foldFires(rows).map((r) => [r.key, r.rows.length])).toEqual([[8, 2], [7, 1], [6, 1], [4, 2], [3, 1], [2, 1]]);
  });
});

describe("a new first page", () => {
  const held = { newest: 9, rows: [fired(9), fired(8), fired(5)], cursor: "5" };
  it("joins what was read when the two meet, so older pages stay", () => {
    const next = withNewest(held, { rows: [fired(12), fired(9)], newest: 12, next_before: "8" });
    expect(next.rows.map((r) => r.id)).toEqual([12, 9, 5]);
    expect(next.cursor).toBe("5");
  });
  it("replaces it when fires between them were never read", () => {
    const next = withNewest(held, { rows: [fired(80), fired(60)], newest: 80, next_before: "60" });
    expect(next.rows.map((r) => r.id)).toEqual([80, 60]);
    expect(next.cursor).toBe("60");
  });
});

describe("the addresses", () => {
  it.each([
    ["#/automations", { tab: "home" }],
    ["#/playbooks", { tab: "playbooks" }],
    ["#/schedules", { tab: "schedules" }],
    ["#/automations/table", { tab: "playbooks" }],
    ["#/automations/schedule", { tab: "schedules" }],
    ["#/automations/playbook/4", { tab: "playbooks", id: 4 }],
    ["#/automations/schedule/7", { tab: "schedules", id: 7 }],
    ["#/automations/history/12", { tab: "history", id: 12 }],
    ["#/automations/history/missed", { tab: "history", missed: true }],
    ["#/automations/constructor", { tab: "home" }],
    ["#/automations/playbook/0", { tab: "playbooks" }],
  ])("%s", (hash, route) => expect(parseAutomationsHash(hash)).toEqual(route));
});
