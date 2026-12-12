// The history's sentences and actors: what each event reads as, who it happened under, and that no JSON object
// from a payload can reach the screen.
import { describe, expect, it } from "vitest";
import type { EventFrame } from "../../api/contract";
import { actorOf, historyLine } from "./history";
import type { HistoryContext } from "./history";

const ESC = String.fromCharCode(0x1b);
const RLO = String.fromCharCode(0x202e);

function event(kind: string, payload: unknown, sessionId: number | null = null, id = 5): EventFrame {
  return { type: "event", id, at: "2026-10-30T12:00:00.000Z", kind, session_id: sessionId, task_id: 9, payload };
}

const none: HistoryContext = { sessions: [], card: { creator_agent: null, creator_session: null } };

describe("the sentences", () => {
  it("reads task_created as Created “<title>” · state <state>", () => {
    expect(historyLine(event("task_created", { title: "Review PR #3", state: "working" }), none).sentence).toBe("Created “Review PR #3” · state working");
    expect(historyLine(event("task_created", { title: "Decide how often", state: "waiting on owner" }), none).sentence).toBe("Created “Decide how often” · state waiting on owner");
  });

  it("reads task_updated as Changed <fields> · state <state>, with the state only when the event has one", () => {
    expect(historyLine(event("task_updated", { fields: ["state", "next_check_at"], state: "parked" }), none).sentence).toBe("Changed state, next_check_at · state parked");
    expect(historyLine(event("task_updated", { fields: ["title"] }), none).sentence).toBe("Changed title");
  });

  it("still reads a sentence when a payload lacks the usual fields", () => {
    expect(historyLine(event("task_created", {}), none).sentence).toBe("Created the task");
    expect(historyLine(event("task_created", null), none).sentence).toBe("Created the task");
    expect(historyLine(event("task_updated", { fields: "state" }), none).sentence).toBe("Changed the task");
    expect(historyLine(event("task_updated", [1, 2]), none).sentence).toBe("Changed the task");
    expect(historyLine(event("task_created", { title: 5, state: {} }), none).sentence).toBe("Created the task");
  });

  it("reads an event kind with no sentence as '<kind> recorded', with no payload text", () => {
    const line = historyLine(event("draft_output_recorded", { note: "Draft review recorded", nested: { a: 1 } }), none);
    expect(line.sentence).toBe("draft_output_recorded recorded");
    expect(historyLine(event("trigger_fired", {}), none).sentence).toBe("trigger_fired recorded");
    expect(historyLine(event("trigger_fired", null), none).sentence).toBe("trigger_fired recorded");
  });

  it("never shows a JSON object: no brace and no quoted key in any line, whatever the kind or payload", () => {
    const payloads = [{ title: "x", state: "y", extra: { deep: [1, 2] } }, { fields: ["a"], note: "n" }, { a: 1 }, null, [], "text", 7];
    for (const kind of ["task_created", "task_updated", "session_started", "anything_new"]) {
      for (const payload of payloads) {
        const line = historyLine(event(kind, payload), none);
        const shown = `${line.kind} ${line.actor} ${line.sentence}`;
        expect(shown, `${kind} ${JSON.stringify(payload)}`).not.toContain("{");
        expect(shown).not.toContain('"title":');
        expect(shown).not.toContain("}");
      }
    }
  });

  it("escapes every untrusted word and cuts a long one", () => {
    const hostile = historyLine(event(`kind${ESC}`, null), none);
    expect(hostile.kind).toBe("kind\\x1b");
    expect(hostile.sentence).toBe("kind\\x1b recorded");
    const made = historyLine(event("task_created", { title: `Pick${ESC}[31m${RLO}`, state: `wa${ESC}it` }), none);
    expect(made.sentence).toBe("Created “Pick\\x1b[31m\\u202e” · state wa\\x1bit");
    // eslint-disable-next-line no-control-regex
    expect(`${made.sentence}${made.kind}`).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
    const long = historyLine(event("task_created", { title: "x".repeat(1000), state: "working" }), none);
    expect(long.sentence.length).toBeLessThan(300);
    expect(long.sentence.endsWith("… (cut)")).toBe(true);
  });

  it("keeps the event's id and a clock time", () => {
    const line = historyLine(event("task_created", {}, null, 77), none);
    expect(line.id).toBe(77);
    expect(line.time).toMatch(/^\d\d:\d\d:\d\d$/);
    expect(historyLine({ ...event("task_created", {}), at: "not a time" }, none).time).toBe("");
  });
});

describe("the actor", () => {
  const ctx: HistoryContext = { sessions: [{ id: 41, agent: "mason" }, { id: 42, agent: null }], card: { creator_agent: "wright", creator_session: 81 } };

  it("is the agent of the event's session, from the history's sessions", () => {
    expect(actorOf(event("x", {}, 41), ctx)).toBe("mason");
  });

  it("is the card's creator agent when the session is its creator_session (not among the history's sessions)", () => {
    expect(actorOf(event("task_created", {}, 81), ctx)).toBe("wright");
  });

  it("is 'kernel' when the event has no session", () => {
    expect(actorOf(event("trigger_fired", {}, null), ctx)).toBe("kernel");
  });

  it("is 'session #N' for any other session, and when the session's agent is unknown", () => {
    expect(actorOf(event("x", {}, 99), ctx)).toBe("session #99");
    expect(actorOf(event("x", {}, 42), ctx)).toBe("session #42");
    // The creator session with no creator agent recorded.
    expect(actorOf(event("x", {}, 81), { sessions: [], card: { creator_agent: null, creator_session: 81 } })).toBe("session #81");
  });

  it("escapes the agent", () => {
    expect(actorOf(event("x", {}, 41), { sessions: [{ id: 41, agent: `ma${ESC}son` }], card: { creator_agent: null, creator_session: null } })).toBe("ma\\x1bson");
  });
});

describe("pr_claim_skipped (28l: a run session started with its playbook's PR claim off)", () => {
  it("reads `PR claim skipped: playbook <name> has it off`, never the raw JSON, and never like a broken claim", () => {
    const line = historyLine(event("pr_claim_skipped", { playbook: 5, playbook_name: "Studio tickets", repo: "o/r", session: 101 }), none);
    expect(line.sentence).toBe("PR claim skipped: playbook Studio tickets has it off");
    expect(line.sentence).not.toMatch(/unreadable|failed|error/);
    for (const hidden of ["{", "}", "o/r"]) expect(line.sentence, hidden).not.toContain(hidden);
  });

  it("falls back to the playbook's id, then to its playbook, and escapes the name", () => {
    expect(historyLine(event("pr_claim_skipped", { playbook: 5 }), none).sentence).toBe("PR claim skipped: playbook 5 has it off");
    expect(historyLine(event("pr_claim_skipped", {}), none).sentence).toBe("PR claim skipped: its playbook has it off");
    expect(historyLine(event("pr_claim_skipped", { playbook_name: `a${ESC}b` }), none).sentence).toBe("PR claim skipped: playbook a\\x1bb has it off");
  });
});

describe("pr_state_changed (the PR tracker's event)", () => {
  const payload = { repo: "vikashruhilgit/studio-sandbox", pr: 21, from: "open", to: "parked", head_sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", approvals: 0, ci: "green", owner_kind: "automate_parked" };

  it("reads as `PR #<pr>: <from> → <to> · CI <ci> · approvals <n>`, never the raw JSON", () => {
    const line = historyLine(event("pr_state_changed", payload), none);
    expect(line.sentence).toBe("PR #21: open → parked · CI green · approvals 0");
    expect(line.kind).toBe("pr_state_changed");
    for (const hidden of ["{", "}", "head_sha", "a1b2c3d4", "owner_kind", "automate_parked", "vikashruhilgit"]) expect(line.sentence, hidden).not.toContain(hidden);
  });

  it("appends the reason when the event carries one", () => {
    expect(historyLine(event("pr_state_changed", { ...payload, reason: "awaiting_merge" }), none).sentence).toBe("PR #21: open → parked · CI green · approvals 0 · reason awaiting_merge");
  });

  it("reads a `from` of null as opened", () => {
    expect(historyLine(event("pr_state_changed", { ...payload, from: null, to: "open", ci: "pending" }), none).sentence).toBe("PR #21: opened → open · CI pending · approvals 0");
  });

  it("reads a change that kept the state (CI or approvals moved) with the same words", () => {
    expect(historyLine(event("pr_state_changed", { ...payload, from: "open", to: "open", approvals: 2, ci: "green" }), none).sentence).toBe("PR #21: open → open · CI green · approvals 2");
  });

  it("leaves out a part whose field is missing or the wrong type, and still reads a sentence", () => {
    expect(historyLine(event("pr_state_changed", { pr: 21, to: "merged" }), none).sentence).toBe("PR #21: merged");
    expect(historyLine(event("pr_state_changed", { pr: "21", from: 3, to: ["x"], ci: {}, approvals: -1, reason: 5 }), none).sentence).toBe("PR changed");
    expect(historyLine(event("pr_state_changed", {}), none).sentence).toBe("PR changed");
    expect(historyLine(event("pr_state_changed", null), none).sentence).toBe("PR changed");
    expect(historyLine(event("pr_state_changed", [1, 2]), none).sentence).toBe("PR changed");
    expect(historyLine(event("pr_state_changed", { pr: 21, to: "parked", ci: "" }), none).sentence).toBe("PR #21: parked");
  });

  it("escapes every word and cuts a long reason", () => {
    const hostile = historyLine(event("pr_state_changed", { pr: 21, from: `op${ESC}en`, to: `pa${RLO}rked`, ci: `gr${ESC}een`, approvals: `1${ESC}/2`, reason: `why${ESC}` }), none).sentence;
    expect(hostile).toBe("PR #21: op\\x1ben → pa\\u202erked · CI gr\\x1been · approvals 1\\x1b/2 · reason why\\x1b");
    const long = historyLine(event("pr_state_changed", { ...payload, reason: "x".repeat(1000) }), none).sentence;
    expect(long.length).toBeLessThan(300);
    expect(long.endsWith("… (cut)")).toBe(true);
  });

  it("carries the event's session for the open card to link, and null for the kernel's own", () => {
    expect(historyLine(event("pr_state_changed", payload, 54), none).session).toBe(54);
    expect(historyLine(event("pr_state_changed", payload, null), none).session).toBeNull();
    expect(historyLine(event("task_created", {}, 41), none).session).toBe(41);
  });

  it("names the actor like any other event: the session's agent, or the kernel", () => {
    const ctx: HistoryContext = { sessions: [{ id: 54, agent: "ada" }], card: { creator_agent: null, creator_session: null } };
    expect(historyLine(event("pr_state_changed", payload, 54), ctx).actor).toBe("ada");
    expect(historyLine(event("pr_state_changed", payload, null), ctx).actor).toBe("kernel");
  });

  it("reads a comment-route event, which the kernel does not record yet, through the generic line: its payload is not shown", () => {
    const line = historyLine(event("comment_routed", { route: "fix_now", fix: 1, reply: 1, answer: 0 }), none);
    expect(line.sentence).toBe("comment_routed recorded");
  });
});
