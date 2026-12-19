// D158: Loomwright 18.30.0's owner-only AUT-OPTOUT gate (loomwright#1255). The owner's "Relaunch with the opt-out" goes
// through `lane-answer --answered-by owner`, which relaunches that one lane once with the test-integrity guard's opt-out
// in that child only; nobody else's answer ever reaches Loomwright. The live case it answers: run
// automate-2026-12-17-202218 lane L7 (approval 252, the owner's "Relaunch with opt-out (Recommended)" at 04:43:33Z, and
// approval 253, where lw-manager answered "Stop here" at 04:47:14Z). Never a real Loomwright, lane or model: the lane
// script is a fake, the install a directory with a plugin.json.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { standingRefusal } from "../src/approvals/standing-answers.js";
import { answerLaneQuestion, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep } from "../src/automate/run-events.js";
import { ownerOnlyPick } from "../src/loomwright/gate-catalog.js";
import { GATE_OPTOUT_ENV, LANE_GUARD_OFF_EVENT, OPTOUT_ANSWER_FORM } from "../src/loomwright/gate-optout-env.js";
import { guardOffOf } from "../src/loomwright/lane-guard-off.js";
import { answerLane, notifyLaneQuestions, optoutAnswerOf } from "../src/loomwright/lane-view.js";
import { lanesRootOf, parseLaneInbox } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { optoutRelayDenial, relaysOptoutQuestion } from "../src/sessions/lane-answer-relay.js";
import { Store } from "../src/store/index.js";
import { LIVE_RUN_ID, installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const RUN = LIVE_RUN_ID;
const MANAGER = "lw-manager";
const T0 = new Date("2026-12-19T04:00:00.000Z");
const T1 = new Date("2026-12-19T09:30:00.000Z");
const TOOL = "toolu_01OptoutL7aaaaaaaaaaaaaa";
const RELAUNCH = "Relaunch with the opt-out";
const OPTIONS = [RELAUNCH, "Go on without it", "Abort the item"];
const IDS = ["relaunch_with_optout", "go_on_without", "abort_item"];
const QUESTION = "L7's saved brief names files the test-integrity guard protects (loomwright/scripts/test-automate-lanes.sh), and this launch runs without the guard's opt-out. Relaunch with it, go on without it, or abort the item?";
/** Loomwright 18.30.0's catalog row, as `lane-policy.sh catalog` prints it (the fifth column marks every option). */
const CATALOG: CatalogRead = {
  ok: true,
  version: "18.30.0",
  rows: parseCatalog(`AUT-OPTOUT\thuman-only\tRelaunch with the opt-out?|Go on without it|Abort the item\tRUN entry opt-out ask\t${OPTIONS.join("|")}`),
};
const UNREADABLE: CatalogRead = { ok: false, reason: "lane-policy.sh timed out" };

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let coord: number;
let laneRunId: number;
let install: string;
let laneAnswerCode = 0;
let laneAnswerOut = "lane-launch: launched L7 (pid 92774) (resume after answer via studio)\nlane-answer: L7 relaunched once with the test-integrity guard's opt-out set in that process only\n";
const calls: { args: string[]; env: NodeJS.ProcessEnv | undefined; input: string | undefined }[] = [];
let pending: boolean;
/** The inbox as an install that marks nothing prints it (no owner_only, no option_ids). */
let unmarked = false;

const laneDir = (): string => join(lanesRootOf(resolvedPath(checkout), RUN), "L7");
const questionFile = (): string => join(laneDir(), ".supervisor", "inbox", "questions", `${TOOL}.json`);
/** The inbox entry Loomwright 18.30.0 prints for the question (`owner_only` and `option_ids` appended last). */
const entry = (): Record<string, unknown> => ({
  lane: "L7", tool_use_id: TOOL, question: QUESTION, asked_at: "2026-12-19T09:20:00Z", header: "AUT-OPTOUT", options: OPTIONS, multiSelect: false,
  ...(unmarked ? {} : { owner_only: OPTIONS, option_ids: IDS }),
});
const scripts: ScriptRun = async (_s, args, opts) => {
  calls.push({ args: [...args], env: opts.env, input: opts.input });
  if (args[0] === "lane-status") {
    const doc = args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: pending ? [entry()] : [] } : { lanes: [{ lane: "L7", path: laneDir(), state: "awaiting_input", questions: pending ? [TOOL] : [] }] };
    return { code: 0, stdout: `${JSON.stringify(doc)}\n`, stderr: "" };
  }
  if (args[0] === "lane-answer") {
    if (laneAnswerCode === 0) pending = false;
    return { code: laneAnswerCode, stdout: laneAnswerOut, stderr: "" };
  }
  return { code: 1, stdout: "", stderr: "unexpected" };
};
/** The lane command env Studio hands lane-answer: the session manager's, which never carries the opt-out (D156). */
const laneEnv = (): NodeJS.ProcessEnv => ({ PATH: "/usr/bin" });
const deps = (over: Record<string, unknown> = {}) => ({ run: scripts, installOf: (id: number) => (id === coord ? install : undefined), envOf: laneEnv, now: () => T1, ...over });
const laneAnswers = () => calls.filter((c) => c.args[0] === "lane-answer");
const guardOffEvents = (): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(LANE_GUARD_OFF_EVENT) as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);
const manager = (): number => Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);
const lane = { parent_run_id: RUN, lane: "L7", tool_use_id: TOOL };
const owner = (label: string) => answerLane(store, checkout, { ...lane, label }, deps({ client: "app" }));

function writeInstall(version: string): void {
  mkdirSync(join(install, ".claude-plugin"), { recursive: true });
  writeFileSync(join(install, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "loomwright", version }));
}

beforeEach(() => {
  resetRunFileSweep();
  calls.length = 0;
  pending = true;
  unmarked = false;
  laneAnswerCode = 0;
  tmp = mkdtempSync(join(tmpdir(), "studio-d158-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  installRunFiles(checkout, "live");
  install = join(tmp, "lw-install");
  writeInstall("18.30.0");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  // Auto mode: the Manager may answer any header, which is exactly where an owner-only gate must still hold (D65, D92).
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, T0)).toEqual({ ok: true });
  coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);
  laneRunId = Number(
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(resolvedPath(checkout), RUN, coord, MANAGER, `/loomwright:automate --resume ${RUN}`, T0.toISOString()).lastInsertRowid,
  );
  mkdirSync(dirname(questionFile()), { recursive: true });
  writeFileSync(questionFile(), `${JSON.stringify({ id: TOOL, questions: [{ question: QUESTION, header: "AUT-OPTOUT", options: OPTIONS.map((label) => ({ label, description: label })), multiSelect: false }] })}\n`);
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("D158 reading Loomwright's contract (pure)", () => {
  it("the inbox's owner_only and option_ids are read as data; ids that don't line up with the options are dropped", () => {
    const [q] = parseLaneInbox(JSON.stringify({ schema_version: 1, questions: [entry()] })) ?? [];
    expect(q?.parts[0]).toMatchObject({ header: "AUT-OPTOUT", ownerOnly: OPTIONS, optionIds: IDS });
    const [short] = parseLaneInbox(JSON.stringify({ schema_version: 1, questions: [{ ...entry(), option_ids: ["relaunch_with_optout"] }] })) ?? [];
    expect(short?.parts[0]?.optionIds).toBeUndefined();
    // An older Loomwright prints neither key: nothing is marked from the inbox.
    const [old] = parseLaneInbox(JSON.stringify({ schema_version: 1, questions: [{ ...entry(), owner_only: undefined, option_ids: undefined }] })) ?? [];
    expect(old?.parts[0]?.ownerOnly).toBeUndefined();
  });

  it("the relaunch is read off the fixed option id, never the label text", () => {
    const [q] = parseLaneInbox(JSON.stringify({ schema_version: 1, questions: [entry()] })) ?? [];
    expect(optoutAnswerOf(q!, [RELAUNCH])).toEqual({ part: 0, relaunch: true });
    expect(optoutAnswerOf(q!, ["Go on without it"])).toEqual({ part: 0, relaunch: false });
    // The same label with no id (an install that predates option_ids) is not taken as the relaunch.
    const [noIds] = parseLaneInbox(JSON.stringify({ schema_version: 1, questions: [{ ...entry(), option_ids: undefined }] })) ?? [];
    expect(optoutAnswerOf(noIds!, [RELAUNCH])).toEqual({ part: 0, relaunch: false });
    expect(optoutAnswerOf({ parts: [{ header: "LP-SAVE", question: null, options: ["Save and exit"] }] }, ["Save and exit"])).toBeUndefined();
  });

  it("AUT-OPTOUT is owner-only on every pick, with the catalog row, without it, and as a standing answer", () => {
    for (const o of OPTIONS) {
      expect(ownerOnlyPick("AUT-OPTOUT", CATALOG.ok ? CATALOG.rows[0] : undefined, o)).toBe(true);
      expect(ownerOnlyPick("AUT-OPTOUT", undefined, o)).toBe(true);
      expect(standingRefusal("AUT-OPTOUT", o, CATALOG)).toMatchObject({ error: "owner_only_option" });
      expect(standingRefusal("AUT-OPTOUT", o, UNREADABLE)).toMatchObject({ error: "owner_only_option" });
    }
    expect(ownerOnlyPick("LP-SAVE", undefined, "Save and exit")).toBe(false);
  });
});

describe("L7 replayed: the owner's answer goes through lane-answer --answered-by owner", () => {
  beforeEach(async () => {
    await notifyLaneQuestions(store, { run: scripts, installOf: deps().installOf, now: () => T1, prCommits: () => async () => [] });
    calls.length = 0;
  });

  it("Relaunch with the opt-out: one lane-answer naming the owner, no opt-out in Studio's env, recorded for the Lanes page", async () => {
    expect(await owner(RELAUNCH)).toMatchObject({ ok: true });
    const sent = laneAnswers();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.args).toEqual(["lane-answer", laneDir(), TOOL, "--owner-command", `/loomwright:automate --resume ${RUN}`, "--via", "studio", "--answered-by", "owner"]);
    expect(JSON.parse(sent[0]?.input ?? "{}")).toEqual({ answers: { "0": RELAUNCH } });
    // Loomwright sets the opt-out in the relaunched child itself; Studio never sets, stores or passes it.
    expect(sent[0]?.env?.[GATE_OPTOUT_ENV]).toBeUndefined();
    expect(sent[0]?.args).not.toContain("--without-gate-optout");
    expect(guardOffEvents()).toEqual([expect.objectContaining({ by: "owner", client: "app", lane_run: laneRunId, lane: "L7", form: OPTOUT_ANSWER_FORM, tool_use_id: TOOL, ok: true })]);
    expect(guardOffOf(store, laneRunId).get("L7")).toEqual({ at: T1.toISOString(), by: "owner", form: OPTOUT_ANSWER_FORM });
  });

  it("Go on without it: the owner still names itself, and nothing reads as a guard-off relaunch", async () => {
    expect(await owner("Go on without it")).toMatchObject({ ok: true });
    expect(laneAnswers()[0]?.args.slice(-2)).toEqual(["--answered-by", "owner"]);
    expect(guardOffEvents()).toEqual([]);
  });

  it("a relaunch Loomwright keeps (the run's load) is recorded as kept, and relaunches when Loomwright delivers it", async () => {
    laneAnswerCode = 4;
    laneAnswerOut = "lane-answer: answer kept pending (x.answer-pending.json) — L7 reads answer_pending; the next /automate --resume poll delivers it\n";
    expect(await owner(RELAUNCH)).toMatchObject({ ok: true, status: "kept" });
    expect(guardOffOf(store, laneRunId).get("L7")).toEqual({ at: T1.toISOString(), by: "owner", form: OPTOUT_ANSWER_FORM, kept: true });
  });

  it("a refused relaunch records nothing", async () => {
    laneAnswerCode = 1;
    laneAnswerOut = "lane-answer: refused — AUT-OPTOUT takes one of its own labels, never a typed answer; nothing written\n";
    expect(await owner(RELAUNCH)).toMatchObject({ ok: false, error: "lane_answer_refused" });
    expect(guardOffEvents()).toEqual([]);
  });

  it("an install older than 18.30.0 is refused before Loomwright runs", async () => {
    writeInstall("18.29.0");
    expect(await owner(RELAUNCH)).toMatchObject({ ok: false, error: "needs_loomwright" });
    expect(laneAnswers()).toEqual([]);
  });

  it("anyone but the owner on the owner's own path is refused before Loomwright runs: the Manager, or a standing answer", async () => {
    expect(await answerLane(store, checkout, { ...lane, label: RELAUNCH }, deps({ by: MANAGER }))).toMatchObject({ ok: false, error: "owner_only_gate" });
    const standing = { role: "owner" as const, agent: null, mode: null, standing: 7 };
    expect(await answerLane(store, checkout, { ...lane, label: RELAUNCH }, deps({ answeredBy: standing }))).toMatchObject({ ok: false, error: "owner_only_gate" });
    expect(laneAnswers()).toEqual([]);
  });
});

describe("the Manager never answers AUT-OPTOUT (approval 253 replayed)", () => {
  const cite = () => [{ file: questionFile(), quote: "test-integrity guard protects" }];

  it("with no catalog Studio can read and no inbox marks either, the pinned code still holds it", async () => {
    unmarked = true;
    const out = await answerLaneQuestion(store, manager(), { ...lane, answer: RELAUNCH, reason: "the guard blocks the item", citations: cite() }, UNREADABLE, deps());
    expect(out).toMatchObject({ ok: true, applied: false, held: "owner_only_option" });
    expect(laneAnswers()).toEqual([]);
  });

  for (const [name, catalog] of [["with the catalog row", CATALOG], ["with no catalog Studio can read", UNREADABLE]] as const) {
    for (const option of OPTIONS) {
      it(`${name}: "${option}" is held for the owner and no lane-answer runs`, async () => {
        const out = await answerLaneQuestion(store, manager(), { ...lane, answer: option, reason: "the guard blocks the item", citations: cite() }, catalog, deps());
        expect(out).toMatchObject({ ok: true, applied: false, held: "owner_only_option" });
        expect(laneAnswers()).toEqual([]);
      });
    }
  }
});

describe("a run session's own lane-answer on AUT-OPTOUT (Loomwright reads a call with no --answered-by as the owner's)", () => {
  const relay = (labels: string[] | null = [RELAUNCH]) => ({ call: { dir: laneDir(), id: TOOL, label: labels?.join(" / ") ?? null, labels, via: "lw-manager" }, target: { lane_run: laneRunId, parent_run_id: RUN, lane: "L7" } });

  it("is read as AUT-OPTOUT from the lane's own question file, before Studio notified it", () => {
    expect(relaysOptoutQuestion(store, relay())).toBe(true);
    writeFileSync(questionFile(), JSON.stringify({ questions: [{ header: "LP-SAVE" }] }));
    expect(relaysOptoutQuestion(store, relay())).toBe(false);
  });

  it("is refused with no decided card, and with the kernel unable to send one", () => {
    expect(optoutRelayDenial(store, coord, relay(), true)).toMatch(/^owner_only_gate: lane L7's question is AUT-OPTOUT/);
    expect(optoutRelayDenial(store, coord, relay(), false)).toMatch(/^owner_only_gate:/);
    expect(optoutRelayDenial(store, coord, relay(null), true)).toMatch(/^owner_only_gate:/);
  });

  it("another lane question is not this gate's business", () => {
    writeFileSync(questionFile(), JSON.stringify({ questions: [{ header: "AUT-WAIVE" }] }));
    expect(optoutRelayDenial(store, coord, relay(["Keep parked"]), true)).toBeUndefined();
  });
});
