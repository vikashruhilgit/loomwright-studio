// D167: the Manager answers "resume the lane held for the guard's opt-out" itself, never hands the owner a shell, env or
// CLI step, and never asks the owner to merge or review a PR that is already merged.
// The live case (run automate-2026-12-17-202218, lane L7, 2026-12-21, read-only `studio.db`): approvals 270, 271 and
// 273 (Manager sessions 952, 954, 956 on coordinator stops 951, 953, 955), events 137884 and 139744 (Dec 19, "Keep
// stopped" and "Hold both for the owner"), 142411 (the escalation of card 270). The texts below are those rows'.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_PR_READS, prsAskedOf, settledPrsOf } from "../src/automate/escalation-prs.js";
import { ownerStepIn } from "../src/automate/owner-words.js";
import { ANSWERED_KIND, OPTOUT_PRIOR_MOOT, checkPriorAcks, optoutGateInstalled, priorAnswers } from "../src/automate/prior-answers.js";
import type { PriorAnswer } from "../src/automate/prior-answers.js";
import { ESCALATED_EVENT, OWNER_STEP_REFUSED, SETTLED_PR_REFUSED, answerRunQuestion, escalateRunQuestion, escalateRunQuestionChecked, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { optoutStopLines, resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { namesGateOptout } from "../src/loomwright/gate-optout-env.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";
import { LIVE_RUN_ID, installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const T0 = new Date("2026-12-21T09:00:00.000Z");
const T1 = new Date("2026-12-21T12:47:00.000Z");
const T2 = new Date("2026-12-21T12:49:11.000Z");
const MANAGER = "lwm";
const REPO = "vikashruhilgit/loomwright";
/** The fixture's open run stands for automate-2026-12-17-202218. */
const RUN = LIVE_RUN_ID;
const BRIEF = ".supervisor/jobs/in-progress/2026-12-21-l7.md";
const BRIEF_TEXT = "# Brief\n\nthe job edits hooks.json and guard-backstop.sh, which the test-integrity guard denies unless the lane runs with the opt-out\n";
const cite = [{ file: BRIEF, quote: "the test-integrity guard denies unless the lane runs with the opt-out" }];

/** Loomwright 18.32.2's catalog row for the opt-out gate (every option owner-only), and one without it (18.29.0). */
const OPTOUT_ROW = "AUT-OPTOUT\thuman-only\tRelaunch with the opt-out|Go on without it|Abort the item\tp\tRelaunch with the opt-out|Go on without it|Abort the item";
const CATALOG: CatalogRead = { ok: true, version: "18.32.2", rows: parseCatalog(OPTOUT_ROW) };
const OLD_CATALOG: CatalogRead = { ok: true, version: "18.29.0", rows: parseCatalog("AUT-SUMMARY\tallowed\tKeep summary|Drop summary\tp") };

/** Approval 270's recommendation and reason (event 142411), approval 273's recommendation, verbatim. */
const REC_270 =
  "Owner: export the setting and resume the run for L7 (or stop/drop L7). Open .supervisor/jobs/done/2026-12-21-telemetry-privacy-github-token-prefixes.md and decide fixture vs. secret. Review #1253 yourself. Nothing was merged or relaunched.";
const REASON_270 =
  "Run needs owner-only decisions: L7 needs the setting allowing edits to gate config (my earlier answer 139744 held it for the owner); L8 (PR #1262) job record was flagged by the privacy scrub for a token-like string, and someone must check whether it is a fixture or a real secret. Also review merge state of PRs #1233, #1245, #1253 (#1253 touches the merge gate).";
const REC_273 =
  "1) Keep L7 stopped until the owner relaunches it from a shell with the gate-config opt-out on. This repeats answer 139744 (Hold for the owner). L9 stays serialized behind L7. 2) The owner reviews and merges PR #1262. 3) Have the L8 job note scrubbed of the token-prefix test text, or have the privacy scan fixed, so the metadata push can go through.";
const REASON_273 = "The run asks for three owner-only decisions: relaunch L7 with the gate-config opt-out setting on (or stop it), merge PR #1262, and decide how to handle the privacy-scan hit in the L8 job note. I can't set the opt-out, merge, or edit the note.";
/** Session 955's last words (approval 273's stop), shortened to its L7 and L8 paragraphs. */
const STOP_955 =
  "Nothing moved forward this time. Three lanes are still open, and each one needs a decision from you.\n\n- **L7 is stalled** (the \"armed runs deny writes outside the worktrees\" item). It stopped during the build step. The lane needs the gate-config opt-out setting turned on, and this session doesn't have it. Relaunching it is your call. Either restart it from a shell where that setting is on, or stop the lane.\n- **L8 is waiting on a metadata push** (the telemetry privacy item, PR #1262). The pull request is ready for you to merge.\n\n**What I need from you.**\n1. Decide whether to relaunch L7 with the opt-out on, or stop that lane.\n2. Merge PR #1262, and decide how the privacy-scan hit in the L8 job note should be handled.";
/** Event 137884's question and answer, and 139744's answer (the two priors), verbatim but shortened. */
const Q_137884 = "Lane L7 has been resumed 4 times, and LOOMWRIGHT_ALLOW_GATE_CONFIG_EDITS=1 is still missing from this session every time (just checked again). What should this lane do?";
const A_139744 = "Hold both for the owner. Do not drop or defer L7 and do not relaunch it from this session. The setting that allows edits to the gate and its config is the owner's to set, so L7 stays stopped until the owner resumes it from a session with that setting.";
/** The answer the Manager should have given (what the owner's reply did at 13:07:19Z: L7 then asked AUT-OPTOUT). */
const RESUME_L7 = "Resume L7 as you normally would, without the opt-out, so the lane asks the owner its AUT-OPTOUT question. Leave L8 and L9 as they are.";

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d167-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright", `https://github.com/${REPO}.git`);
  installRunFiles(checkout, "live");
  mkdirSync(join(checkout, ".supervisor", "jobs", "in-progress"), { recursive: true });
  writeFileSync(join(checkout, BRIEF), BRIEF_TEXT);
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?)").run(checkout, REPO, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'turtle', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, T0)).toEqual({ ok: true });
  runSession("running");
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function runSession(status: string, endedAt: string | null = null): number {
  const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd, ended_at) VALUES (?, ?, ?, ?)").run(MANAGER, status, checkout, endedAt).lastInsertRowid);
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: REPO, workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}
const manager = (): number => Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);
/** A coordinator stop whose last words are `text`. */
function stop(text: string, at = T1): number {
  const ended = runSession("completed", at.toISOString());
  store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 1, 'assistant_text', ?)").run(ended, JSON.stringify({ text }));
  return ended;
}
const seen = (version: string): void => {
  store.prepare("INSERT INTO loomwright_contract_seen (install_path, plugin_version, contract_schema_version, contract_json, first_seen_at) VALUES (?, ?, 1, '{}', ?)").run(`/plugins/loomwright/${version}`, version, T0.toISOString());
};
/** The two Dec 19 priors, as the kernel recorded them (a lane answer on L7, a stop answer naming L6 and L7). */
function priorsOfDec19(): void {
  const add = (payload: Record<string, unknown>): void => {
    store.prepare("INSERT INTO events (kind, actor, payload_json, at) VALUES (?, 'kernel', ?, ?)").run(ANSWERED_KIND, JSON.stringify({ by: MANAGER, workspace_id: ws, run_id: RUN, ...payload }), "2026-12-19T05:13:10.020Z");
  };
  add({ kind: "L7 blocked", lane: "L7", question: Q_137884, answer: "Keep stopped" });
  add({ kind: "run_stop_question", question: "Two lanes of the run need you. Lane L6 (PR #1253) and Lane L7: it is waiting on a setting that allows edits to the gate and its config.", answer: A_139744 });
}
const pr = (number: number, state: string): void => {
  store.prepare("INSERT INTO pr_tracks (repo, number, state) VALUES (?, ?, ?)").run(REPO, number, state);
};
const wakeText = (ref: string): string => (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(ref) as string) as { text: string }).text;

describe("no shell, env or CLI step in a recommendation (ownerStepIn)", () => {
  it("finds the live cards' steps: exporting the setting (270) and relaunching from a shell (273)", () => {
    expect(ownerStepIn(REC_270)).toMatchObject({ kind: "env", sentence: "Owner: export the setting and resume the run for L7 (or stop/drop L7)." });
    expect(ownerStepIn(REC_273)).toMatchObject({ kind: "shell" });
  });

  it("finds each kind, as prose or code", () => {
    for (const t of ["Set LOOMWRIGHT_ALLOW_GATE_CONFIG_EDITS before you resume.", "Relaunch with FOO=1 on.", "Export the gate-config opt-out and resume.", "Set the env var and resume.", "Turn it on in your environment variables."]) expect(ownerStepIn(t)?.kind, t).toBe("env");
    for (const t of ["Relaunch it from a terminal.", "Use the CLI to resume it.", "Run it from the command line."]) expect(ownerStepIn(t)?.kind, t).toBe("shell");
    for (const t of ["Run `/automate --resume automate-2026-12-17-202218` again.", "Re-run /loomwright:automate to continue.", "Run lane-launch L7 to continue.", "Pass --continue to it.", "Run git pull first.", "Use `bash scripts/fix.sh`."]) expect(ownerStepIn(t)?.kind, t).toBe("command");
    expect(ownerStepIn("Fine.\n```\nexport X=1\n```")?.kind).toBe("command");
  });

  it("passes Studio's own words, a code name, a PR, a file name and the lane card's recommendation (event 142799)", () => {
    for (const t of [
      "Relaunch with the opt-out, but only if you want L7's changes to the guard files. It applies to that one launch only. Otherwise choose Abort the item.",
      "Answer L7's AUT-OPTOUT question on the Lanes page.",
      "Approve to resume the run; L9 waits on L7.",
      "Merge PR #1262 once its checks pass.",
      "Open .supervisor/jobs/done/x.md and decide fixture vs. secret.",
      "Reply on the run's card in Tasks with what you want.",
      "Studio or Loomwright needs a fix: the privacy scan blocks the lane's close-out.",
    ]) {
      expect(ownerStepIn(t), t).toBeUndefined();
    }
  });

  it("the kernel refuses such a recommendation, records nothing, holds no card; said in Studio's words it is carded", () => {
    const ended = stop(STOP_955);
    const r = escalateRunQuestion(store, manager(), { session_id: ended, reason: REASON_273, ground: "risky", recommendation: "Keep L7 stopped until the owner relaunches it from a shell with the gate-config opt-out on.", evidence: cite }, T2);
    expect(r).toMatchObject({ ok: false, error: OWNER_STEP_REFUSED });
    expect((r as { message: string }).message).toContain("a shell, terminal or command line");
    expect((r as { message: string }).message).toContain("AUT-OPTOUT");
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(ESCALATED_EVENT)).toBe(0);
    expect(store.prepare("SELECT COUNT(*) FROM approvals").pluck().get()).toBe(0);
    expect(escalateRunQuestion(store, manager(), { session_id: ended, reason: "L8's close-out is refused by the privacy scan.", ground: "risky", recommendation: "Studio or Loomwright needs a fix: the privacy scan refuses L8's job record, which blocks its close-out.", evidence: cite }, T2)).toMatchObject({ ok: true, escalated: true });
  });

  it("refuses a lane escalation's recommendation the same way, before any card", () => {
    const coord = runSession("running");
    store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, '/loomwright:automate --parallel 5', ?)").run(resolvedPath(checkout), RUN, coord, MANAGER, T0.toISOString());
    const lane = { parent_run_id: RUN, lane: "L7", tool_use_id: "toolu_011kgeuRauHGiRUmCyD1YQNN" };
    const r = escalateRunQuestion(store, manager(), { lane, reason: "All three options are owner-only.", ground: "cannot_answer", recommendation: "Export LOOMWRIGHT_ALLOW_GATE_CONFIG_EDITS=1 and relaunch L7." }, T2);
    expect(r).toMatchObject({ ok: false, error: OWNER_STEP_REFUSED });
    expect(store.prepare("SELECT COUNT(*) FROM approvals").pluck().get()).toBe(0);
    expect(escalateRunQuestion(store, manager(), { lane, reason: "All three options are owner-only.", ground: "cannot_answer", recommendation: "Relaunch with the opt-out, but only if you want L7's changes to the guard files." }, T2)).toMatchObject({ ok: true, escalated: true, card_created: true });
  });
});

describe("never a card asking to merge or review a merged PR", () => {
  it("reads which PRs a text asks the owner to act on: merge, review or approve as a verb only", () => {
    expect(prsAskedOf(REASON_270)).toEqual([1233, 1245, 1253]);
    expect(prsAskedOf(REC_270)).toEqual([1253]);
    expect(prsAskedOf(REC_273)).toEqual([1262]);
    expect(prsAskedOf("L8's PR #1262 merged at 11:10. #1253 touched the merge gate and was reviewed.")).toEqual([]);
    expect(prsAskedOf("Please merge #12; approve #13; #14 is fine.")).toEqual([12, 13]);
  });

  it("card 270: the tracker holds #1233, #1245 and #1253 merged, so the escalation is refused naming them", () => {
    for (const n of [1233, 1245, 1253]) pr(n, "merged");
    const ended = stop(STOP_955);
    const r = escalateRunQuestion(store, manager(), { session_id: ended, reason: REASON_270, ground: "cannot_answer", recommendation: "Approve to resume the run once L8's job record is cleared.", evidence: cite }, T2);
    expect(r).toMatchObject({ ok: false, error: SETTLED_PR_REFUSED });
    expect((r as { message: string }).message).toContain("#1233 is merged (the kernel's PR tracker); #1245 is merged");
    expect(store.prepare("SELECT COUNT(*) FROM approvals").pluck().get()).toBe(0);
  });

  it("card 273: #1262 is not tracked, GitHub reads it merged, so the checked escalation is refused; an open one is carded", async () => {
    const ended = stop(STOP_955);
    const input = { session_id: ended, reason: "L8 waits on the owner.", ground: "risky" as const, recommendation: "The owner reviews and merges PR #1262.", evidence: cite };
    const reads: string[] = [];
    const merged = await escalateRunQuestionChecked(store, manager(), input, T2, async (repo, n) => (reads.push(`${repo}#${n}`), "merged"));
    expect(merged).toMatchObject({ ok: false, error: SETTLED_PR_REFUSED });
    expect((merged as { message: string }).message).toContain("#1262 is merged (read from GitHub now)");
    expect(reads).toEqual([`${REPO}#1262`]);
    expect(await escalateRunQuestionChecked(store, manager(), input, T2, async () => "open")).toMatchObject({ ok: true, escalated: true });
  });

  it("a failed GitHub read judges nothing (honest limit): the escalation stands", async () => {
    const ended = stop(STOP_955);
    const r = await escalateRunQuestionChecked(store, manager(), { session_id: ended, reason: "L8 waits.", ground: "risky", recommendation: "Merge PR #1262.", evidence: cite }, T2, async () => {
      throw new Error("connector_missing");
    });
    expect(r).toMatchObject({ ok: true, escalated: true });
    expect(await settledPrsOf(store, REPO, [1262], async () => undefined)).toEqual([]);
  });

  it("reads at most MAX_PR_READS PRs from GitHub per escalation; tracked ones cost no read (review of #560)", async () => {
    pr(1, "merged");
    const numbers = Array.from({ length: 40 }, (_, i) => i + 1);
    let reads = 0;
    const settled = await settledPrsOf(store, REPO, numbers, async () => (reads++, "merged"));
    expect(reads).toBe(MAX_PR_READS);
    expect(settled).toHaveLength(MAX_PR_READS + 1);
    expect(settled[0]).toEqual({ number: 1, state: "merged", source: "tracked" });
  });

  it("the stop wake gives the Manager the tracker's state of each PR the stop names", () => {
    pr(1262, "merged");
    const ended = stop(STOP_955);
    wakeManagersOnRunEvents(store, T2, CATALOG);
    expect(wakeText(`lw-manager-stop:${ended}`)).toContain("The kernel's PR tracker reads, for the pull requests these words name: #1262 merged.");
  });
});

describe("the held lane's resume is the Manager's to answer", () => {
  it("names the opt-out in the live texts, and not in unrelated ones", () => {
    for (const t of [Q_137884, A_139744, STOP_955, REASON_270, "the gate-config opt-out"]) expect(namesGateOptout(t), t).toBe(true);
    for (const t of ["Keep stopped", "L8's privacy scan refused the job record.", "the merge gate", null]) expect(namesGateOptout(t), String(t)).toBe(false);
  });

  it("the stop wake (session 955's words) says resuming the lane is the Manager's and the opt-out the owner's, on an install that asks AUT-OPTOUT", () => {
    const ended = stop(STOP_955);
    wakeManagersOnRunEvents(store, T2, CATALOG);
    const text = wakeText(`lw-manager-stop:${ended}`);
    expect(text).toContain("that is not the owner's decision: answer the stop yourself, telling the run to resume the lane as it normally would, without the opt-out, so that the lane asks the owner");
    expect(text).toContain("Granting the opt-out is the owner's alone, on the lane's AUT-OPTOUT question");
    expect(text).toContain("never recommend setting the opt-out, exporting a setting or variable, or relaunching from a shell or terminal");
  });

  it("says nothing on an install that can't ask it, or for a stop not about the opt-out", () => {
    expect(optoutStopLines(store, OLD_CATALOG, STOP_955)).toEqual([]);
    expect(optoutStopLines(store, CATALOG, "L8 waits on its metadata push.")).toEqual([]);
    // An unreadable catalog falls back to the installs the kernel has seen.
    expect(optoutStopLines(store, { ok: false, reason: "x" }, STOP_955)).toEqual([]);
    seen("18.30.0");
    expect(optoutStopLines(store, { ok: false, reason: "x" }, STOP_955)).toHaveLength(1);
  });

  it("the Dec 19 priors bind before 18.30.0 is seen: the resume is held for the owner as contradicting them (the live failure)", () => {
    priorsOfDec19();
    seen("18.29.0");
    expect(optoutGateInstalled(store)).toBe(false);
    const ended = stop(STOP_955);
    const priors = priorAnswers(store, ws, RUN, { kind: "run_stop_question", lanes: ["L7", "L8", "L9"] });
    expect(priors).toHaveLength(2);
    expect(priors.every((p) => p.moot === undefined)).toBe(true);
    expect(answerRunQuestion(store, manager(), { session_id: ended, answer: RESUME_L7, citations: cite }, CATALOG, T2)).toMatchObject({ ok: false, error: "prior_answers_unacknowledged" });
    const acks = priors.map((p) => ({ id: p.id, stance: "differs" as const, why: "the lane can ask the opt-out itself now" }));
    expect(answerRunQuestion(store, manager(), { session_id: ended, answer: RESUME_L7, citations: cite, prior_answers: acks }, CATALOG, T2)).toMatchObject({ ok: true, applied: false, held: "contradicts_prior" });
  });

  it("once 18.30.0 is seen, they bind nothing: the resume is applied with no acknowledgement, and the wake lists them as not binding", () => {
    priorsOfDec19();
    seen("18.30.0");
    const priors = priorAnswers(store, ws, RUN, { kind: "run_stop_question", lanes: ["L7"] });
    expect(priors.map((p) => p.moot)).toEqual([OPTOUT_PRIOR_MOOT, OPTOUT_PRIOR_MOOT]);
    expect(checkPriorAcks(priors, undefined, { kind: "run_stop_question", answer: RESUME_L7 })).toEqual({ ok: true, differs: [], acks: [] });
    const ended = stop(STOP_955);
    wakeManagersOnRunEvents(store, T2, CATALOG);
    const text = wakeText(`lw-manager-stop:${ended}`);
    expect(text).toContain("These earlier answers in this run no longer bind you (D167)");
    expect(text).toContain("(not binding: it is about the test-integrity guard's opt-out");
    expect(text).not.toContain("pass prior_answers");
    expect(answerRunQuestion(store, manager(), { session_id: ended, answer: RESUME_L7, citations: cite }, CATALOG, T2)).toMatchObject({ ok: true, answered: "stop_question" });
  });

  it("a prior not about the opt-out still binds as before", () => {
    seen("18.32.2");
    store.prepare("INSERT INTO events (kind, actor, payload_json, at) VALUES (?, 'kernel', ?, ?)").run(ANSWERED_KIND, JSON.stringify({ by: MANAGER, workspace_id: ws, run_id: RUN, kind: "run_stop_question", question: "L9 overlaps L7 on capabilities.json.", answer: "Serialize L9 behind L7." }), T0.toISOString());
    const [p] = priorAnswers(store, ws, RUN, { kind: "run_stop_question", lanes: ["L9"] }) as [PriorAnswer];
    expect(p.moot).toBeUndefined();
    expect(checkPriorAcks([p], undefined, { kind: "run_stop_question", answer: "Run L9 beside L7." })).toMatchObject({ ok: false, error: "prior_answers_unacknowledged" });
  });
});
