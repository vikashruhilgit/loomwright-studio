// The Loomwright screen's pure logic (lc-3, `model.ts`): the overview's sort and counts, a failed report's reason
// (never a count), effect words, the change text, ages, what is running, and the defensive reads of the backlog and
// janitor bodies (shapes taken from a real 18.3.0 run of each report, trimmed).
import { describe, expect, it } from "vitest";
import {
  retryWords,
  EFFECT_WORDS,
  ageText,
  agoText,
  attentionCounts,
  bodyText,
  catchUpDoneText,
  catchUpNote,
  changeText,
  effectWords,
  effectiveMode,
  janitorRowRun,
  linkArgs,
  caughtChart,
  caughtNothing,
  curationCardLines,
  insightBrief,
  insightOmitted,
  insightStatus,
  scorecardChart,
  scorecardFigures,
  readMachineLoad,
  readBacklog,
  readCuration,
  readJanitor,
  readLoopEvidence,
  readScorecard,
  readinessText,
  reportAbsence,
  reportCount,
  reportView,
  routeArgs,
  runningText,
  laneOfRunId,
  runningView,
  sortOverview,
  staleWords,
  unavailableWords,
  isRunBacklogDoc,
  runIdOf,
  uncheckedVersion,
} from "./model";
import { BACKLOG_BODY, JANITOR_BODY, entry, report, row, signal } from "./test-fixtures";

describe("the overview's sort and counts", () => {
  it("puts a blocked row before an attention row, and both before the rest, keeping the kernel's order inside a band", () => {
    const quiet = row(1);
    const attention = row(2, { signals: [signal("s", { severity: "attention" })] });
    const blocked = row(3, { signals: [signal("s", { severity: "info" }), signal("t", { severity: "blocked" })] });
    const attention2 = row(4, { signals: [signal("s", { severity: "attention" })] });
    expect(sortOverview([quiet, attention, blocked, attention2]).map((r) => r.workspace_id)).toEqual([3, 2, 4, 1]);
  });

  it("2026-12-23: puts a workspace with a running run first, ahead of blocked and attention rows; a parked run does not count", () => {
    const blocked = row(1, { signals: [signal("s", { severity: "blocked" })] });
    const running = row(2, { running: { loomwright: { state: "live", run_ids: ["automate-1"] }, sessions: [] } });
    const parked = row(3, { running: { loomwright: { state: "parked", run_ids: ["automate-2"] }, sessions: [] } });
    const quiet = row(4);
    expect(sortOverview([blocked, parked, quiet, running]).map((r) => r.workspace_id)).toEqual([2, 1, 3, 4]);
  });

  it("counts signal hits by severity", () => {
    expect(attentionCounts([signal("a", { severity: "blocked" }), signal("b", { severity: "info" }), signal("c", { severity: "info" })])).toEqual({ blocked: 1, attention: 0, info: 2 });
  });

  it("reads readiness as 'N of M ready', and null with no result", () => {
    expect(readinessText(row(1).readiness)).toBe("5 of 8 ready");
    expect(readinessText({ running: true, result: null })).toBeNull();
  });
});

describe("a report's line", () => {
  it("a failed, timed-out or unreadable report has no count and shows its reason", () => {
    for (const status of ["failed", "timeout", "unreadable"] as const) {
      const r = report("backlog", { status, reason: "exit 1: no requirements", has_result: false });
      expect(reportCount(r, [])).toBeNull();
      const view = reportView(r, []);
      expect(view.kind).toBe("failed");
      expect(view.text).toContain("exit 1: no requirements");
      expect(view.text).not.toMatch(/\b0\b/);
    }
  });

  it("an ok report counts the hits on it, and a stale one gives its age as the failed refresh's, never the body's", () => {
    const r = report("janitor", { stale: true, age_seconds: 7200 });
    expect(reportView(r, [signal("a"), signal("b", { report: "backlog" })]).text).toBe("janitor: 1 signal (stale: the last refresh failed 2 h ago)");
    expect(reportView(report("janitor", { age_seconds: 7200 }), [signal("a")]).text).toBe("janitor: 1 signal, 2 h ago");
  });

  it("a failed report that keeps an earlier good result says so with the failed refresh's age", () => {
    const r = report("backlog", { status: "failed", reason: "exit 1", stale: true, has_result: true, age_seconds: 600 });
    expect(reportView(r, []).text).toBe("backlog failed: exit 1 (stale: the last refresh failed 10 min ago; an earlier good result is kept)");
    expect(staleWords({ age_seconds: null })).toBe("the last refresh failed");
  });

  it("D155: a timed-out report says when Studio retries it on its own, or that its tries are spent; other failures say nothing more", () => {
    const live = report("backlog", { status: "timeout", reason: "timed out", stale: true, has_result: true, age_seconds: 86_400 });
    expect(reportView({ ...live, retry: { next_in_seconds: 600, tries_left: 3, max_tries: 3 } }, []).text).toBe(
      "backlog timed out: timed out (stale: the last refresh failed 1 d ago; an earlier good result is kept). Studio tries it again on its own in 10 min, when the machine is not busy (3 of 3 tries left)",
    );
    expect(reportView({ ...live, retry: { next_in_seconds: 0, tries_left: 1, max_tries: 3 } }, []).text).toContain("Studio tries it again on its own shortly, when the machine is not busy (1 of 3 tries left)");
    expect(reportView({ ...live, retry: { next_in_seconds: null, tries_left: 0, max_tries: 3 } }, []).text).toContain(". Studio tried it again 3 times on its own; refresh to run it again");
    // A kernel from before D155 sends no retry; a failed run is never retried.
    expect(reportView(live, []).text).toBe("backlog timed out: timed out (stale: the last refresh failed 1 d ago; an earlier good result is kept)");
    expect(retryWords({ status: "failed", retry: { next_in_seconds: 0, tries_left: 3, max_tries: 3 } })).toBe("");
  });

  it("an age under a minute reads 'just now', never 'just now ago'", () => {
    expect(staleWords({ age_seconds: 0 })).toBe("the last refresh failed just now");
    expect(staleWords({ age_seconds: 59 })).toBe("the last refresh failed just now");
    expect(reportView(report("janitor", { age_seconds: 30 }), [signal("a")]).text).toBe("janitor: 1 signal, just now");
    expect(reportView(report("janitor", { stale: true, age_seconds: 5 }), [signal("a")]).text).toBe("janitor: 1 signal (stale: the last refresh failed just now)");
  });

  it("a report the install does not declare, or with no result, says so in one line", () => {
    expect(reportAbsence(undefined, undefined, "backlog")).toBe("This Loomwright does not declare a backlog report.");
    expect(reportAbsence(report("backlog", { declared: false }), {}, "backlog")).toBe("This Loomwright does not declare a backlog report.");
    expect(reportAbsence(report("backlog", { has_result: false, status: null }), undefined, "backlog")).toBe("The backlog report has no result yet. Refresh runs it.");
    expect(reportAbsence(report("backlog"), {}, "backlog")).toBeNull();
  });
});

describe("effects, modes and the change text", () => {
  it("has exactly three effect words, and an undeclared effect reads as outward", () => {
    expect(Object.values(EFFECT_WORDS)).toEqual(["Reads only", "Changes this checkout", "Pushes or opens PRs"]);
    expect(effectWords(null)).toBe("Pushes or opens PRs");
    expect(effectWords("local-write")).toBe("Changes this checkout");
  });

  it("runs a forced action as Manual whatever its stored mode", () => {
    expect(effectiveMode({ mode: "auto", forced_manual: "manual_only" })).toBe("manual");
    expect(effectiveMode({ mode: "ask", forced_manual: null })).toBe("ask");
  });

  it("builds the change text from the kernel's sentence, the args, and a janitor row's what and action", () => {
    const e = entry("backlog", { changes: "It only reads repo; it changes nothing." });
    expect(changeText(e, [])).toBe("It only reads repo; it changes nothing.");
    expect(changeText(e, ["--state", "follow_up"])).toBe("It only reads repo; it changes nothing. With args: --state follow_up.");
    expect(changeText(e, [], { id: "reg-1", what: "pid 10", action: "reap" })).toBe("It only reads repo; it changes nothing. On row reg-1: pid 10 (reap).");
  });

  it("names the live run when single drain refuses", () => {
    expect(unavailableWords(entry("automate", { unavailable: { error: "run_live", message: "run automate-1 is live" } }))).toBe("Unavailable while a Loomwright run is live: run automate-1 is live");
    expect(unavailableWords(entry("automate"))).toBeNull();
  });

  it("carries a word list as one args field and reads it back", () => {
    expect(linkArgs(["--state", "follow_up"])).toEqual({ args: "--state follow_up" });
    expect(linkArgs([])).toEqual({});
    expect(routeArgs({ args: "--state  follow_up", ids: "r1" })).toEqual({ words: ["--state", "follow_up"], input: { ids: "r1" } });
  });
});

describe("ages and what is running", () => {
  it("writes ages short", () => {
    expect([ageText(5), ageText(300), ageText(7200), ageText(200_000)]).toEqual(["just now", "5 min", "2 h", "2 d"]);
  });

  it("writes how long ago without doubling 'ago' on 'just now'", () => {
    expect([agoText(0), agoText(59), agoText(60), agoText(7200)]).toEqual(["just now", "just now", "1 min ago", "2 h ago"]);
  });

  it("tells runs from lanes by the -L<n> suffix, and lists the kernel sessions", () => {
    const view = runningView({ loomwright: { state: "live", run_ids: ["automate-1", "automate-1-L2"] }, sessions: [{ id: 7, agent: "wright", status: "running" }] });
    expect(view.runs).toEqual(["automate-1"]);
    expect(view.lanes).toEqual(["automate-1-L2"]);
    expect(runningText(view)).toBe("run automate-1; lane automate-1-L2; session 7 (wright, running)");
    expect(runningText(runningView({ loomwright: { state: "idle", run_ids: [] }, sessions: [] }))).toBe("Nothing running");
    expect(runningText(runningView({ loomwright: { error: "run_state_unreadable", message: "bad file" }, sessions: [] }))).toBe("Run state can't be read: bad file");
  });

  it("splits a lane run id into its parent run id and lane name, and nothing else", () => {
    expect(laneOfRunId("automate-2026-12-17-202218-L3")).toEqual({ runId: "automate-2026-12-17-202218", lane: "L3" });
    expect(laneOfRunId("automate-1-L12")).toEqual({ runId: "automate-1", lane: "L12" });
    expect([laneOfRunId("automate-1"), laneOfRunId("-L1"), laneOfRunId("automate-1-L")]).toEqual([null, null, null]);
  });
});

describe("report bodies", () => {
  it("groups the backlog by state in a fixed order, with totals, follow-up and unknown counts and the stale runs", () => {
    const view = readBacklog(BACKLOG_BODY);
    if (view.kind !== "ok") throw new Error("not read");
    expect(view.groups.map((g) => [g.state, g.total, g.items.length])).toEqual([
      ["open", 2, 2],
      ["follow_up", 1, 1],
      ["done", 2, 2],
      ["abandoned", 1, 1],
    ]);
    expect(view.itemCount).toBe(6);
    expect(view.followUp).toBe(1);
    expect(view.unknown).toBe(0);
    expect(view.staleRuns).toEqual([{ runFile: ".supervisor/automate/automate-1-L2.md", item: "a/three", reason: "its item reads done" }]);
    expect(view.groups.find((g) => g.state === "done")?.items[0]).toMatchObject({ pr: "#12", prNumber: 12, prState: "MERGED", run: ".supervisor/automate/automate-1.md", lane: null });
    expect(view.groups.find((g) => g.state === "open")?.items.map((i) => i.item)).toEqual(["a/one", "a/two"]);
  });

  it("never reads a run-level _BACKLOG doc as an item, and reads a run file as its run id", () => {
    expect(["a/_BACKLOG", "_BACKLOG-wave2", "x/y/_backlog.md"].map(isRunBacklogDoc)).toEqual([true, true, true]);
    expect(["a/backlog", "a/item_BACKLOG", "_BACKLOG/x"].map(isRunBacklogDoc)).toEqual([false, false, false]);
    expect(runIdOf(".supervisor/automate/20261206-125135.md")).toBe("20261206-125135");
  });

  it("calls a version unchecked only with no pin and no report the contract declares", () => {
    const base = row(1, { loomwright: { plugin_version: "18.16.0" }, catch_up: { plugin_version: "18.16.0", from_version: null, pending: [], withheld: [], effects: "unread" }, reports: [] });
    expect(uncheckedVersion(base)).toBe("18.16.0");
    expect(uncheckedVersion({ ...base, catch_up: { ...base.catch_up, effects: "declared" } })).toBe("18.16.0");
    expect(uncheckedVersion({ ...base, catch_up: { ...base.catch_up, effects: "pinned" } })).toBeNull();
    expect(uncheckedVersion({ ...base, reports: [report("janitor", { source: "contract" })] })).toBeNull();
    expect(uncheckedVersion({ ...base, loomwright: { error: "loomwright_unavailable", message: "x" } })).toBeNull();
    expect(reportAbsence(undefined, undefined, "backlog", "18.16.0")).toBe("Studio hasn't checked Loomwright 18.16.0 yet, so it doesn't read its backlog report.");
  });

  it("reads a body it does not understand as not understood, never a crash", () => {
    for (const body of [null, "text", [], { totals: 3 }, { groups: "x" }]) {
      expect(readBacklog(body).kind).toBe("not_understood");
    }
    expect(readJanitor({ summary: {} }).kind).toBe("not_understood");
  });

  it("reads janitor groups and rows, a group with null rows included", () => {
    const view = readJanitor(JANITOR_BODY);
    if (view.kind !== "ok") throw new Error("not read");
    expect(view.actionable).toBe(1);
    expect(view.groups.map((g) => [g.title, g.rows.length])).toEqual([
      ["Processes", 2],
      ["Run locks", 1],
      ["Empty", 0],
    ]);
  });

  it("gives a row with an action its own Run, and a 'none' row or a force-unlock row its reason", () => {
    const view = readJanitor(JANITOR_BODY);
    if (view.kind !== "ok") throw new Error("not read");
    const rows = view.groups.flatMap((g) => g.rows);
    expect(rows.map((r) => janitorRowRun(r).kind)).toEqual(["run", "reason", "reason"]);
    expect(janitorRowRun(rows[1] as (typeof rows)[number])).toEqual({ kind: "reason", text: "running within its cap" });
    expect(janitorRowRun(rows[2] as (typeof rows)[number])).toMatchObject({ kind: "reason", text: expect.stringContaining("never breaks the run lock") });
  });

  it("shows a body as escaped text: control characters written out, newlines kept, a long body clipped", () => {
    expect(bodyText({ a: "x\u001b[31my" })).toBe('{\n  "a": "x\\u001b[31my"\n}');
    expect(bodyText("a\u0007b\nc")).toBe("a\\x07b\nc");
    expect(bodyText("x".repeat(20), 5)).toBe("xxxxx\n… (15 more characters)");
  });
});

describe("catch up", () => {
  const withheld = [{ kind: "report" as const, name: "backlog", script: "scripts/automate-helpers.sh", reason: "differs" }];

  it("says which scripts changed and that unread command effects stay outward", () => {
    expect(catchUpNote({ plugin_version: "18.11.0", from_version: "18.7.1", pending: [], withheld, effects: "unread" })).toBe(
      "Left unread because the script changed: backlog (scripts/automate-helpers.sh). Command effects for Loomwright 18.11.0 are still unread, so each command stays outward until a pin is written.",
    );
    expect(catchUpNote({ plugin_version: "18.3.0", from_version: null, pending: [], withheld: [], effects: "pinned" })).toBeNull();
    expect(catchUpNote(undefined)).toBeNull();
  });

  it("the notice after a press names what was caught up and what was left out", () => {
    expect(
      catchUpDoneText({
        workspace_id: 1,
        plugin_version: "18.11.0",
        from_version: "18.7.1",
        adopted: [{ kind: "report", name: "janitor", script: "scripts/janitor-report.sh", reason: "same" }],
        withheld,
        effects: "unread",
        projects: [{ workspace_id: 1, started: ["janitor"], refresh_error: null, readiness_started: true }],
      }),
    ).toBe(
      "Caught up janitor. Left out: backlog (scripts/automate-helpers.sh). Command effects for Loomwright 18.11.0 are still unread, so each command stays outward until a pin is written.",
    );
  });
});

describe("Insights readings", () => {
  it("names the three project reports in words, and keeps an unknown report's own name", () => {
    expect(insightBrief("feature-scorecard").title).toBe("Which checks earn their cost");
    expect(insightBrief("curation-status").title).toBe("When reflection last ran");
    expect(insightBrief("loop-evidence").title).toBe("How unattended work held up");
    expect(insightBrief("other").title).toBe("other");
  });

  it("says when a reading was taken, and names a report that is not about this project", () => {
    expect(insightStatus(report("feature-scorecard", { age_seconds: 300 }))).toBe("Read 5 min ago.");
    expect(insightStatus(report("feature-scorecard", { has_result: false, status: null }))).toBe("No reading yet.");
    expect(insightOmitted([report("machine-load", { scope: "machine" }), report("feature-scorecard")])).toBe(
      "Not on this tab: machine-load (machine). This tab is for this project's reports only.",
    );
    expect(insightOmitted([report("feature-scorecard")])).toBeNull();
  });

  it("reads a scorecard as suggestions, never turning a missing count into zero", () => {
    const view = readScorecard({
      schema_version: 1,
      status: "ok",
      error: null,
      since: "2026-12-01",
      features: [
        { id: "review-heal", critical: false, runs_available: 10, ran: 10, caught: 0, catch_rate: 0, cost_total: "unknown", verdict: "review: costs without catching" },
        { id: "orientation", critical: true, runs_available: 4, ran: 4, caught: 2, catch_rate: 0.5, verdict: "keep" },
        { id: "dream-log", verdict: "no record", runs_available: null, ran: null, caught: null },
        { id: "<b>markup</b>", verdict: "unreadable: bad record" },
      ],
      needs_emitter: ["new-gate"],
      unregistered: [],
    });
    if (view.kind !== "ok") throw new Error("not read");
    expect(view.summary).toBe("1 worth a look, 1 could not be read, 1 to keep, 1 with no record yet.");
    expect(view.features.map((f) => f.label)).toEqual(["Could not read", "Worth a look", "Keep", "No record"]);
    expect(view.features[1]).toMatchObject({ id: "review-heal", words: "It has run enough times and caught nothing." });
    expect(view.features[1]?.detail).toContain("Cost not known.");
    expect(view.features[1]?.detail).not.toContain("Cost 0");
    expect(view.features[2]?.words).toContain("marked critical");
    expect(view.features[3]?.detail).toBe("");
    expect(view.features[0]?.id).toBe("<b>markup</b>");
    expect(view.needsEmitter).toEqual(["new-gate"]);
    expect(view.features.map((f) => f.caught)).toEqual([null, 0, 2, null]);
    expect(scorecardChart(view.features).map((row) => [row.label, row.text])).toEqual([
      ["Worth a look", "1"],
      ["Keep", "1"],
      ["No record", "1"],
      ["Could not read", "1"],
    ]);
    expect(caughtChart(view.features).map((row) => [row.label, row.text])).toEqual([["Orientation", "2"]]);
    expect(caughtNothing(view.features)).toBe(1);
    expect(scorecardFigures(view.features).map((figure) => figure.value)).toEqual(["1", "1"]);
    expect(readScorecard({ features: ["<b>x</b>"] }).kind).toBe("not_understood");
  });

  it("counts a check with no record apart from one with too few runs", () => {
    const only = readScorecard({ features: [{ id: "dream-log", verdict: "no record" }, { id: "new-gate", verdict: "no record" }] });
    if (only.kind !== "ok") throw new Error("not read");
    expect(only.summary).toBe("2 with no record yet.");
    expect(scorecardChart(only.features).map((row) => [row.label, row.text])).toEqual([["No record", "2"]]);

    const mix = readScorecard({
      features: [
        { id: "a", verdict: "insufficient data" },
        { id: "b", verdict: "no record" },
        { id: "c", verdict: "no record" },
        { id: "d", verdict: "keep" },
        { id: "e", verdict: "" },
        { id: "f", verdict: "retire soon" },
      ],
    });
    if (mix.kind !== "ok") throw new Error("not read");
    expect(mix.summary).toBe("1 to keep, 1 not enough to judge, 2 with no record yet, 1 with no suggestion, 1 with another suggestion.");
    expect(scorecardChart(mix.features).map((row) => [row.label, row.text])).toEqual([
      ["Keep", "1"],
      ["Not enough", "1"],
      ["No record", "2"],
      ["No suggestion", "1"],
      ["Other", "1"],
    ]);
  });

  it("reads curation cadence without inventing a figure", () => {
    const view = readCuration({
      schema_version: 2,
      jq: true,
      thresholds_unvalidated: true,
      commands: {
        dreaming: { last_run: "never", age_days: "unknown", pending: 4, threshold: 15, ready: "no", window: 5, decline_message: "Not enough yet." },
        insights: { last_run: "unknown", age_days: "unknown", pending: "unknown", threshold: 10, ready: "unknown", window: "all", decline_message: "" },
        pr_postmortem: { last_run: "2026-12-01T14:16:02Z", age_days: 3, pending: 1, threshold: "none", ready: "always", window: "one_pr", decline_message: "" },
      },
    });
    if (view.kind !== "ok") throw new Error("not read");
    expect(view.notice).toBe("The numbers that decide ready are starting guesses, not measured.");
    expect(view.commands.map((c) => c.name)).toEqual(["Dreaming", "Insights dashboard", "Pull-request postmortem"]);
    expect(view.commands[0]?.lines).toEqual(["Never run.", "4 waiting. Ready once 15 are waiting.", "Not ready.", "Not enough yet."]);
    expect(view.commands[1]?.lines).toContain("How much is waiting is not known.");
    expect(view.commands[1]?.lines.join(" ")).not.toContain("0 waiting");
    expect(view.commands[2]?.lines[0]).toContain("3 days ago");
    expect(curationCardLines(["Never run.", "x".repeat(200)])).toEqual(["Never run."]);
    expect(readCuration({ commands: { dreaming: "nope" } }).kind).toBe("not_understood");
    const mac = readMachineLoad({ state: "ok", load1: 6.78, cpus: 12, load_per_cpu: 0.56, mem_pressure: "ok", overloaded_at: 36 });
    if (mac.kind !== "ok") throw new Error("not read");
    expect(mac.headline).toBe("Comfortable");
    expect(mac.load).toBe("6.78");
    expect(mac.memory).toBe("Comfortable");
    expect(mac.bar?.text).toBe("6.78");
    expect(readMachineLoad({ load1: 1 }).kind).toBe("not_understood");
  });

  it("reads loop evidence as the funnel, and a list with no known line as not understood", () => {
    const view = readLoopEvidence([
      { type: "era_bucket", era: "rules seams", runs: "2", landed: "2", clean: "1", durable: "0", avg_heal_iterations: "-", advisory_tokens: "proxy:400B" },
      { type: "run", era: "rules seams", run: "pr-12", version: "18.3.0", landed: "yes", clean: "no", durable: "pending(<14d)", cheap: "insufficient_data" },
      { type: "meta", heal_signal_trend: "insufficient_data (absent)", rubric_column: "self_graded_unverified" },
      { type: "data_quality", notes: ["no session logs"] },
    ]);
    if (view.kind !== "ok") throw new Error("not read");
    expect(view.eras[0]).toContain("rules seams: 2 runs.");
    expect(view.eras[0]).toContain("estimated from transcript size");
    expect(view.runs[0]).toContain("too soon to say");
    expect(view.runs[0]).toContain("Cost not recorded.");
    expect(view.trend).toBe("The heal-signal trend is not recorded.");
    expect(view.rubric).toContain("own grade");
    expect(view.funnel).toEqual({ runs: 2, landed: 2, clean: 1, durable: 0 });
    expect(view.notes).toEqual(["no session logs"]);
    expect(readLoopEvidence([{ type: "other" }]).kind).toBe("not_understood");
    const fine = readLoopEvidence([{ type: "data_quality", notes: ["none — all inputs present and parseable"] }]);
    if (fine.kind !== "ok") throw new Error("not read");
    expect(fine.inputsFine).toBe(true);
    expect(fine.notes).toEqual([]);
  });
});
