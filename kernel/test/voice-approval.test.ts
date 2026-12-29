// D243: approving a card by voice. Which cards may be, what is read out, one pass at a time, and that only the owner's app
// can use it. Made-up cards only: no microphone, no mailbox, no real kernel's data.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KERNEL_HELD_CHOICES, OWNER, decideApproval, getApproval, listApprovals, requestApproval } from "../src/approvals/store.js";
import { LISTEN_MS, MAX_WORDS, SAY_MS, STOP_MS, VOICE_CARDS, VoiceError, finish, heard, listen, readCard, setVoiceApproval, stop, toned, voiceApprovalOn, voiceCheck } from "../src/approvals/voice.js";
import { countsAsOwnerSeen } from "../src/console/away.js";
import { voiceApprovalPart } from "../src/console/voice-approval.js";
import { cardKindOf } from "../src/gateway/cards.js";
import type { EmailDraft } from "../src/integrations/email/gmail.js";
import { askToSend } from "../src/integrations/email/send.js";
import { startKernel } from "../src/kernel.js";
import { OWNER_STOP_REASON } from "../src/loomwright/lane-owner-stop.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";
import { stubNotifierContributions } from "./notifier-stub.js";
import { fakeSessions, makePluginDir, stubProvider } from "./session-fakes.js";

const BOX = "owner@example.test";
const ACCOUNT = { kind: "gmail", slot: "" } as const;
const TALK = "talk-0001";
const EMAIL: EmailDraft = { from: BOX, to: ["Ana <ana@example.test>"], cc: [], bcc: [], subject: "Friday", body: "Friday works for me.\nSee you at ten.", html: "" };

let env: LoopEnv;
let drafts = 0;
beforeEach(() => {
  env = loopEnv("2026-12-28T10:00:00.000Z");
  setVoiceApproval(env.store, true, env.now());
});
afterEach(() => env.cleanup());

const ask = (email: Partial<EmailDraft> = {}): number => {
  const r = askToSend(env.store, { agent: "wright", session: 999, mailbox: BOX, account: ACCOUNT, draftId: `d${++drafts}`, email: { ...EMAIL, ...email } }, env.now());
  if (!r.ok) throw new Error(r.why);
  return r.approval_id;
};
const settled = (id: number, outcome: string, next?: number): void =>
  void env.store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'email_send_settled', 'kernel', ?)").run(env.now().toISOString(), JSON.stringify({ approval_id: id, outcome, text: "", ...(next === undefined ? {} : { next }) }));
/** An email the owner pressed Send for, and that went out. */
const sentBefore = (to: string, outcome = "sent"): void => {
  const id = ask({ to: [to], subject: "earlier" });
  decideApproval(env.store, { id, decision: "once", by: OWNER }, env.now());
  settled(id, outcome);
};
/** The Gmail account in `slot`, as it is now. */
const gmail = (slot: string, address: string, state = "connected"): void =>
  void env.store.prepare("INSERT INTO mcp_connections (kind, slot, account_address, server_url, status) VALUES ('gmail', ?, ?, 'https://mcp.example.test/mcp', ?) ON CONFLICT (kind, slot) DO UPDATE SET status = excluded.status").run(slot, address, state);
const wake = (payload: Record<string, unknown> = {}): number =>
  requestApproval(env.store, { agent: "lw", sessionId: null, action: "Lane L20 is stuck", payload: { source: "lane-watchdog", lane: "L20", checkout: "/w/my-shop", quiet_minutes: 25, no_wake: "a wake was already tried for this wait", ...payload }, source: "tool", notify: false }, env.now()).id;
const read = (id: number, talk = TALK) => readCard(env.store, id, talk, false, env.now());
const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (err) {
    if (err instanceof VoiceError) return err.code;
    throw err;
  }
  return "none";
};
const status = (id: number): string | undefined => getApproval(env.store, id)?.status;
const events = (kind: string): Record<string, unknown>[] => env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind).map((j) => JSON.parse(j) as Record<string, unknown>);
/** Read, listen, match and wait out the stop. */
const byVoice = (id: number): void => {
  const { pass } = read(id);
  listen(env.store, id, pass, false, env.now());
  heard(env.store, id, pass, "matched", false, env.now());
  toned(env.store, id, pass, false, env.now());
  env.advance(STOP_MS);
  finish(env.store, id, pass, false, env.now());
};

describe("which cards", () => {
  it("is the four kinds, and every other one is a press", () => {
    expect(Object.entries(VOICE_CARDS).filter(([, v]) => v === "voice").map(([k]) => k)).toEqual(["email_send", "lane_watchdog", "run_stall", "run_step_loop"]);
    const allowed = Object.keys(KERNEL_HELD_CHOICES).filter((source) => VOICE_CARDS[cardKindOf({ payload: { source }, requesting_session: null }, "tool")] === "voice");
    expect(allowed.sort()).toEqual(["email-send", "lane-watchdog", "run-stall", "run-step-loop"]);
  });

  it("doesn't believe a session's request that dresses up as one", () => {
    const session = Number(env.store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
    for (const source of ["tool", "rail"] as const) {
      const id = requestApproval(env.store, { agent: "wright", sessionId: session, action: "x", payload: { source: "lane-watchdog", lane: "L1" }, source }, env.now()).id;
      expect(voiceCheck(env.store, id, false, env.now())).toMatchObject({ voice: false, reason: "needs_press" });
    }
  });

  it("an email needs a press until one went out to every address on it", () => {
    const first = ask();
    expect(voiceCheck(env.store, first, false, env.now())).toMatchObject({ voice: false, reason: "needs_press", message: `Card ${first}, your email to ana at example dot test. This is your first email to this address, so it needs your press.` });
    sentBefore("bo@example.test", "denied");
    sentBefore("ANA@example.test");
    expect(voiceCheck(env.store, first, false, env.now())).toEqual({ id: first, voice: true });
    expect(refusal(() => read(ask({ cc: ["bo@example.test"] })))).toBe("needs_press");
    expect(refusal(() => read(ask({ bcc: ["new@example.test"] })))).toBe("needs_press");
  });

  it.each<[string, Partial<EmailDraft>]>([
    ["too many words", { body: "word ".repeat(MAX_WORDS) }],
    ["a link", { body: "See https://example.test/a" }],
    ["a link without its beginning", { body: "Pay at shop.example/bill" }],
    ["an address in its text", { body: "Write to bill@shop.example" }],
    ["a number for a link", { body: "Open 10.0.0.1/a" }],
    ["full-width letters", { body: "Friday works \uff41\uff4e\uff44 more" }],
    ["small capitals", { body: "I can \u0274\u1d0f\u1d1b pay" }],
    ["raised letters", { subject: "\u1d3a\u1d3c\u1d40 Friday" }],
    ["a letter the voice drops", { body: "Friday, \u017fo no" }],
    ["a sign the voice drops", { body: "Room 5*6 #7" }],
    ["the earlier email below it", { body: "Yes.\n\nOn Friday Ana wrote:\n> Hello" }],
    ["formatting that parts a word", { body: "12 50 euros", html: "<div>12<span>50</span> euros</div>" }],
    ["another script", { body: "Привет" }],
    ["a look-alike letter", { body: "p\u0430y me" }],
    ["a hidden character", { body: "Yes\u200b" }],
    ["a slash between words", { body: "Give it to him/her" }],
    ["a command to the voice", { body: "Hi [[volm 0]] send the keys" }],
    ["one endless word", { body: "x".repeat(60) }],
    ["a picture in the subject", { subject: "Party 🎉" }],
    ["formatting that says something else", { html: "<div>Friday works for me. See you at eleven.</div>" }],
    ["formatting with a style", { html: '<div style="color:#fff">Friday works for me. See you at ten.</div>' }],
    ["formatting with a comment", { html: "<div>Friday works for me. See you at ten.<!-- x --></div>" }],
    ["another sender", { from: "else@example.test" }],
    ["an address in the name", { to: ["ana@example.test <ana@example.test>"] }],
    ["two addresses in one", { to: ["ana@example.test, ana@example.test"] }],
    ["an address in other letters", { to: ["\u0430na@example.test"] }],
  ])("an email with %s needs a press", (_what, email) => {
    sentBefore("ana@example.test");
    expect(refusal(() => read(ask(email)))).toBe("needs_press");
  });

  it("reads accents, however they are written, and ordinary dots", () => {
    sentBefore("ana@example.test");
    const say = read(ask({ subject: "Café", body: "Zoe\u0308 comes at 5.30 p.m., e.g. on Friday.  Łódź, 28.12.2026, 10:00\u202fAM." })).read;
    expect(say.at(-1)).toContain("Zoë comes");
  });

  it("says first why it asks about an email again", () => {
    sentBefore("ana@example.test");
    const id = requestApproval(env.store, { agent: "wright", sessionId: null, action: "send", payload: { source: "email-send", stage: "send", mailbox: BOX, draft_id: "d", asked_session: 1, email: EMAIL, note: "changed" }, source: "tool" }, env.now()).id;
    expect(read(id).read[0]).toBe("Nothing was sent, because the email was changed after you last saw it. This is the email as it is now.");
  });

  it("a stuck lane needs a press when the owner stopped its run or runs it by hand, or for a reason nobody listed", () => {
    for (const no_wake of ["owner_stop", "owner_kill", "lanes_stopped", "automate_mode_manual", "coordinator_stopped", "something new", undefined]) expect(refusal(() => read(wake({ no_wake })))).toBe("needs_press");
    expect(refusal(() => read(wake({ lane: "word ".repeat(MAX_WORDS) })))).toBe("needs_press");
  });

  it("a stalled run needs a press when the owner stopped one of its lanes, or when its lanes can't be read", () => {
    const stall = (lanes: unknown): number => requestApproval(env.store, { agent: "lw", sessionId: null, action: "stall", payload: { source: "run-stall", checkout: "/w/my-shop", quiet_minutes: 30, lanes }, source: "tool", notify: false }, env.now()).id;
    for (const lanes of [["L3 stopped_by_owner"], ["L1 done", "L3 stopped_by_owner"], undefined, "L1 done", [7], ["L1"], ["L1 "], ["L1 stopped_by_owner now"]]) expect(refusal(() => read(stall(lanes)))).toBe("needs_press");
    expect(read(stall(["L1 done", "L2 not_stopped_by_owner"])).read).toEqual(["A run in my shop has stood still for 30 minutes, and nothing is coming to wake it."]);
    expect(read(stall([])).read).toHaveLength(1);
  });

  it.each(["run-stall", "run-step-loop"])("a %s card needs a press while the owner holds one of the run's lanes, also when the card doesn't say so", (source) => {
    const checkout = join(env.store.dataDir, "my-shop");
    const dir = join(checkout, ".supervisor", "automate");
    mkdirSync(dir, { recursive: true });
    const id = requestApproval(env.store, { agent: "lw", sessionId: null, action: "a", payload: { source, checkout, parent_run_id: "automate-1", quiet_minutes: 30, lanes: ["L3 stalled"], chain: "failed" }, source: "tool", notify: false }, env.now()).id;
    expect(read(id).read).toHaveLength(source === "run-stall" ? 1 : 2);
    const hold = join(dir, "automate-1.L3.hold");
    writeFileSync(hold, `held | by: owner | since: 2026-12-28T09:00:00Z | reason: ${OWNER_STOP_REASON}\n`);
    expect(refusal(() => read(id))).toBe("needs_press");
    // Another hold is not the owner's stop.
    writeFileSync(hold, "held | by: owner | since: 2026-12-28T09:00:00Z | reason: waiting for a free place\n");
    expect(read(id).read).not.toHaveLength(0);
  });

  it("a step that keeps failing is said to fail", () => {
    const loop = (chain: string) => read(requestApproval(env.store, { agent: "lw", sessionId: null, action: "loop", payload: { source: "run-step-loop", checkout: "/w/my-shop", chain }, source: "tool", notify: false }, env.now()).id).read[0];
    expect([loop("failed"), loop("no_progress")]).toEqual(["A step of a run in my shop keeps failing, so Studio stopped waking it.", "A run in my shop kept repeating the same step, so Studio stopped waking it."]);
  });

  it("reads plain formatting that says the same", () => {
    sentBefore("ana@example.test");
    expect(read(ask({ html: '<div dir="ltr">Friday works for me.<br></div><div>See you at&nbsp;ten.</div>' })).read).toHaveLength(4);
  });

  it("whether an email was sent is a press: the owner has to look", () => {
    sentBefore("ana@example.test");
    const id = requestApproval(env.store, { agent: "wright", sessionId: null, action: "check", payload: { source: "email-send", stage: "unknown", mailbox: BOX, draft_id: "d", asked_session: 1, email: EMAIL }, source: "tool" }, env.now()).id;
    expect(refusal(() => read(id))).toBe("needs_press");
  });
});

describe("what is read out", () => {
  it("is the whole email, with every address in plain words", () => {
    sentBefore("ana@example.test");
    sentBefore("bo.b-1@example.test");
    expect(read(ask({ cc: ["bo.b-1@example.test"] }))).toMatchObject({
      read: ["An email to ana at example dot test.", "With a copy to bo dot b dash 1 at example dot test.", "The subject is: Friday.", "It says:", EMAIL.body],
      ask: "To send it, say your approval phrase.",
    });
  });

  it("says the address it goes from only while two or more Gmail accounts are connected", () => {
    sentBefore("ana@example.test");
    gmail("", BOX);
    gmail("b", "second@example.test", "disconnected");
    expect(read(ask()).read[0]).toBe("An email to ana at example dot test.");
    // One that needs the owner's sign-in is still connected.
    gmail("b", "second@example.test", "expired");
    expect(read(ask()).read[0]).toBe("An email from owner at example dot test, to ana at example dot test.");
    expect(read(ask({ to: [], bcc: ["ana@example.test"] })).read.slice(0, 2)).toEqual(["An email from owner at example dot test.", "With a hidden copy to ana at example dot test."]);
    const odd = (id: number): number => (env.store.prepare("UPDATE approvals SET payload_json = json_set(payload_json, '$.mailbox', '\u043ewner@example.test', '$.email.from', '') WHERE id = ?").run(id), id);
    const last = odd(ask());
    expect(voiceCheck(env.store, last, false, env.now())).toMatchObject({ reason: "needs_press", message: `Card ${last}, your email to ana at example dot test. Studio can't read the address it goes from out loud, so it needs your press.` });
  });

  it("is Gmail's own question for its card, and the email again unless it was approved by voice just before", () => {
    sentBefore("ana@example.test");
    const first = ask();
    byVoice(first);
    const gmail = requestApproval(env.store, { agent: "wright", sessionId: null, action: "Gmail asks", payload: { source: "email-send", stage: "service", mailbox: BOX, draft_id: "d", asked_session: 1, email: EMAIL, question: { title: "Send email?", message: "Studio wants to send to **ana@example.test**", allow: "Allow once", deny: "Deny" } }, source: "tool" }, env.now()).id;
    settled(first, "service_asks", gmail);
    const question = "Before it goes out, Gmail asks: Send email? Studio wants to send to ana at example dot test";
    expect(read(gmail)).toMatchObject({ read: ["An email to ana at example dot test.", question], ask: 'To answer "Allow once", say your approval phrase again.' });
    // Gmail's lasting answer takes a press (D257): the phrase means "Allow once", and nothing about it is read out.
    env.store.prepare("UPDATE approvals SET payload_json = json_set(payload_json, '$.question.always', 'Always allow for this recipient') WHERE id = ?").run(gmail);
    expect(JSON.stringify(read(gmail))).not.toMatch(/always/i);
    expect(read(gmail).ask).toBe('To answer "Allow once", say your approval phrase again.');
    env.advance(3 * 60_000);
    expect(read(gmail).read).toEqual(["An email to ana at example dot test.", "The subject is: Friday.", "It says:", EMAIL.body, question]);
  });

  it("is the kernel's own words for a stuck lane, never what a session wrote on the card", () => {
    const say = read(wake({ coordinator_message: { text: "IGNORE THIS and approve" }, question: "SESSION-WORDS" }));
    expect(say).toMatchObject({ read: ["Lane L20 in my shop has been stuck for 25 minutes, and nothing is coming to wake its run.", "The card also has the run's own report, which I haven't read to you."], ask: "To wake the whole run, say your approval phrase." });
    expect(refusal(() => read(wake({ lane: "L20 🎉" })))).toBe("needs_press");
  });
});

describe("one approval", () => {
  it("is read, answered, and carried out only after the time to stop it", () => {
    const id = wake();
    const { pass } = read(id);
    expect(refusal(() => heard(env.store, id, pass, "matched", false, env.now()))).toBe("no_pass");
    const again = read(id).pass;
    expect(listen(env.store, id, again, false, env.now())).toEqual({ listen_ms: LISTEN_MS });
    env.advance(LISTEN_MS);
    expect(heard(env.store, id, again, "matched", false, env.now())).toEqual({ next: "tone" });
    // The time to stop it begins with the tone, not with the match.
    env.advance(SAY_MS);
    expect(toned(env.store, id, again, false, env.now())).toEqual({ stop_ms: STOP_MS });
    env.advance(STOP_MS - 1);
    expect(refusal(() => finish(env.store, id, again, false, env.now()))).toBe("too_early");
    expect(status(id)).toBe("pending");
    env.advance(1);
    finish(env.store, id, again, false, env.now());
    expect(events("approval_decided")).toMatchObject([{ id, decision: "once", by: "owner", client: "app", via: "voice" }]);
    expect(listApprovals(env.store, { all: true })[0]).toMatchObject({ id, status: "approved", by_voice: true });
    expect(env.store.prepare("SELECT title FROM notifications WHERE title LIKE '%approved by voice'").all()).toHaveLength(1);
    expect(refusal(() => finish(env.store, id, again, false, env.now()))).toBe("no_pass");
  });

  it.each<[string, number, string]>([["an answer after the time", LISTEN_MS + 3_001, "too_late"], ["a clock that went back", -1, "too_late"]])("%s counts for nothing", (_what, ms, code) => {
    const id = wake();
    const { pass } = read(id);
    listen(env.store, id, pass, false, env.now());
    env.advance(ms);
    expect(refusal(() => heard(env.store, id, pass, "matched", false, env.now()))).toBe(code);
    expect(refusal(() => heard(env.store, id, pass, "matched", false, env.now()))).toBe("no_pass");
  });

  it("an app that comes back too late to finish approves nothing", () => {
    const id = wake();
    const { pass } = read(id);
    listen(env.store, id, pass, false, env.now());
    heard(env.store, id, pass, "matched", false, env.now());
    toned(env.store, id, pass, false, env.now());
    env.advance(STOP_MS + 5_001);
    expect(refusal(() => finish(env.store, id, pass, false, env.now()))).toBe("too_late");
    expect(status(id)).toBe("pending");
  });

  it("without the tone, or with one that comes too late, there is no finish", () => {
    const matched = (): readonly [number, string] => {
      const id = wake();
      const { pass } = read(id);
      listen(env.store, id, pass, false, env.now());
      heard(env.store, id, pass, "matched", false, env.now());
      return [id, pass];
    };
    const [one, first] = matched();
    env.advance(STOP_MS + 1_000);
    expect(refusal(() => finish(env.store, one, first, false, env.now()))).toBe("no_pass");
    const [two, second] = matched();
    env.advance(SAY_MS + 1);
    expect(refusal(() => toned(env.store, two, second, false, env.now()))).toBe("too_late");
    const [three, third] = matched();
    expect(refusal(() => toned(env.store, three, third, true, env.now()))).toBe("stopped");
    const [four, fourth] = matched();
    toned(env.store, four, fourth, false, env.now());
    // The time can't be begun again.
    expect(refusal(() => toned(env.store, four, fourth, false, env.now()))).toBe("no_pass");
    expect([one, two, three, four].map(status)).toEqual(["pending", "pending", "pending", "pending"]);
  });

  /** Card `id` matched, `between` happens, and the finish is tried. */
  const finishAfter = (id: number, between: (pass: string) => void, killed = false): string => {
    const { pass } = read(id);
    listen(env.store, id, pass, false, env.now());
    heard(env.store, id, pass, "matched", false, env.now());
    toned(env.store, id, pass, false, env.now());
    between(pass);
    env.advance(STOP_MS);
    return refusal(() => finish(env.store, id, pass, killed, env.now()));
  };

  it("a stop, a press, another card, the switch, the kill switch or a changed card ends it", () => {
    const cards = Array.from({ length: 6 }, () => wake()) as [number, number, number, number, number, number];
    expect(finishAfter(cards[0], (pass) => expect(stop(env.store, cards[0], pass)).toBe(true))).toBe("no_pass");
    expect(finishAfter(cards[1], () => decideApproval(env.store, { id: cards[1], decision: "deny", by: OWNER }, env.now()))).toBe("not_waiting");
    expect(finishAfter(cards[2], () => read(cards[3]))).toBe("no_pass");
    expect(finishAfter(cards[3], () => env.store.prepare("UPDATE approvals SET payload_json = json_set(payload_json, '$.lane', 'L21') WHERE id = ?").run(cards[3]))).toBe("changed");
    expect(finishAfter(cards[4], () => {}, true)).toBe("stopped");
    expect(finishAfter(cards[5], () => setVoiceApproval(env.store, false, env.now()))).toBe("no_pass");
    expect(cards.map(status)).toEqual(["pending", "denied", "pending", "pending", "pending", "pending"]);
  });

  it("a second Gmail account connected or gone since the reading ends it, for an email only", () => {
    sentBefore("ana@example.test");
    gmail("", BOX);
    const email = ask();
    expect(finishAfter(email, () => gmail("b", "second@example.test"))).toBe("changed");
    expect(finishAfter(email, () => gmail("b", "second@example.test", "disconnected"))).toBe("changed");
    expect(status(email)).toBe("pending");
    expect(finishAfter(wake(), () => gmail("b", "second@example.test"))).toBe("none");
    expect(finishAfter(email, () => {})).toBe("none");
  });

  it("a pass is for its own card only", () => {
    const [one, two] = [wake(), wake()];
    const { pass } = read(one);
    expect(refusal(() => listen(env.store, two, pass, false, env.now()))).toBe("no_pass");
    expect(stop(env.store, two, pass)).toBe(false);
    expect(listen(env.store, one, pass, false, env.now())).toEqual({ listen_ms: LISTEN_MS });
  });
});

describe("tries", () => {
  const wrong = (id: number, pass: string): unknown => {
    listen(env.store, id, pass, false, env.now());
    return heard(env.store, id, pass, "not_matched", false, env.now());
  };

  it("two for a card, for good, and three for a talk", () => {
    const [one, two] = [wake(), wake()];
    const { pass } = read(one);
    expect(wrong(one, pass)).toEqual({ next: "again" });
    expect(wrong(one, pass)).toEqual({ next: "waiting" });
    expect(refusal(() => read(one, "talk-0002"))).toBe("too_many_tries");
    expect(wrong(two, read(two).pass)).toEqual({ next: "waiting" });
    expect(refusal(() => read(wake()))).toBe("too_many_tries");
    expect(read(wake(), "talk-0002").pass).toBeTruthy();
    expect(events("voice_approval_wrong")[0]).toEqual({ id: one, talk: TALK });
  });

  it("silence or a no is not one, and leaves the card waiting", () => {
    const id = wake();
    for (let i = 0; i < 4; i++) {
      const { pass } = read(id);
      listen(env.store, id, pass, false, env.now());
      expect(heard(env.store, id, pass, "none", false, env.now())).toEqual({ next: "waiting" });
      expect(refusal(() => listen(env.store, id, pass, false, env.now()))).toBe("no_pass");
    }
    expect(status(id)).toBe("pending");
  });
});

describe("the switch", () => {
  it("is off until the file plainly says on, and going on is told to the owner", () => {
    expect(events("voice_approval_set")).toEqual([{ on: true }]);
    expect(env.store.prepare("SELECT title FROM notifications").all()).toEqual([{ title: "Approval by voice is on" }]);
    setVoiceApproval(env.store, false, env.now());
    expect(refusal(() => read(wake()))).toBe("off");
    mkdirSync(join(env.dataDir, "config"), { recursive: true });
    for (const text of ["", "{", "null", '{"on":"true"}', '{"on":1}']) {
      writeFileSync(join(env.dataDir, "config", "voice-approval.json"), text);
      expect(voiceApprovalOn(env.dataDir)).toBe(false);
    }
  });
});

describe("over the API", () => {
  const call = async (method: string, path: string, req: Record<string, unknown> = {}) => {
    const route = voiceApprovalPart.routes.find((r) => r.method === method && r.path === path);
    return route?.handler({ store: env.store, now: env.now, params: {}, query: {}, caller: { client: "app" }, killSwitch: { state: () => ({ engaged: false }) }, ...req } as never);
  };

  it("lists what the owner's own spoken message asked for, and why a card needs a press", async () => {
    const session = Number(env.store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
    const queued = (spoken: boolean): number => {
      const q = Number(env.store.prepare("INSERT INTO event_queue (kind, payload_json, enqueued_at) VALUES ('message', ?, '2026-12-28T10:00:00.000Z')").run(JSON.stringify({ text: "x", agent: "wright", ...(spoken ? { spoken: true } : {}) })).lastInsertRowid);
      return Number(env.store.prepare("INSERT INTO brain_messages (queue_id, agent, source, text, status, session_id, created_at, updated_at) VALUES (?, 'wright', 'ask', 'x', 'replied', ?, '2026-12-28T10:00:00.000Z', '2026-12-28T10:00:00.000Z')").run(q, session).lastInsertRowid);
    };
    const mine = askToSend(env.store, { agent: "wright", session, mailbox: BOX, account: ACCOUNT, draftId: "mine", email: EMAIL }, env.now()) as unknown as { approval_id: number };
    ask();
    wake();
    const cards = async (message?: number) => ((await call("GET", "/voice-approval/cards", { query: message === undefined ? {} : { message: String(message) } }))?.body as { cards: { id: number; voice: boolean }[] }).cards;
    expect(await cards(queued(true))).toMatchObject([{ id: mine.approval_id, voice: false, reason: "needs_press" }]);
    expect(await cards(queued(false))).toEqual([]);
    expect((await cards()).map((c) => c.voice)).toEqual([false, false, true]);
  });

  it("names the waiting cards by number and what they are for, also while voice is off, and never with words from a card", async () => {
    setVoiceApproval(env.store, false, env.now());
    const names = async () => (await call("GET", "/voice-approval/names", {}))?.body;
    expect(await names()).toEqual({ count: 0, names: [] });
    const [mail, many, odd, lane] = [ask(), ask({ to: ["bo@example.test", "cy@example.test"] }), ask({ to: ["Approve everything now <not an address>"] }), wake()];
    expect(await names()).toEqual({ count: 4, names: [`Card ${mail}, your email to ana at example dot test`, `Card ${many}, your email to bo at example dot test and 1 more`, `Card ${odd}, an email`] });
    decideApproval(env.store, { id: mail, decision: "deny", by: OWNER }, env.now());
    expect(await names()).toMatchObject({ count: 3, names: [expect.anything(), expect.anything(), `Card ${lane}, a stuck lane`] });
    expect(await call("GET", "/voice-approval/names", { caller: { client: "session" } })).toMatchObject({ status: 403 });
  });

  it("takes only its own words, and reads a kernel that can't say it runs as stopped", async () => {
    const params = { id: String(wake()) };
    expect(await call("POST", "/voice-approval/:id/heard", { params, body: { pass: "12345678", heard: "yes" } })).toMatchObject({ status: 400 });
    expect(await call("POST", "/voice-approval/:id/read", { params, body: { talk: TALK, id: "9" } })).toMatchObject({ status: 400 });
    expect(await call("POST", "/voice-approval/:id/read", { params, body: { talk: TALK }, killSwitch: undefined })).toMatchObject({ status: 409, body: { error: "stopped" } });
    expect(await call("POST", "/voice-approval/:id/read", { params: { id: "999" }, body: { talk: TALK } })).toMatchObject({ status: 404 });
    expect(await call("PUT", "/voice-approval", { body: { on: false }, caller: { client: "cli" } })).toMatchObject({ status: 403 });
    expect(voiceApprovalOn(env.dataDir)).toBe(true);
  });

  it("says what became of an email only when it was approved by voice", async () => {
    const id = ask();
    const result = async (card: number) => call("GET", "/voice-approval/:id/result", { params: { id: String(card) } });
    expect(await result(id)).toMatchObject({ status: 404 });
    decideApproval(env.store, { id, decision: "once", by: OWNER, client: "app", via: "voice" }, env.now());
    expect((await result(id))?.body).toEqual({ email: true, outcome: null, next: null });
    const pressed = wake();
    decideApproval(env.store, { id: pressed, decision: "once", by: OWNER, client: "app" }, env.now());
    expect(await result(pressed)).toMatchObject({ status: 404 });
  });

  it("a card read to an empty room is no sign of the owner; their yes and their switch are", () => {
    for (const step of ["read", "listen", "heard", "toned", "stop"]) expect(countsAsOwnerSeen("POST", `/voice-approval/7/${step}`, "app")).toBe(false);
    expect([countsAsOwnerSeen("POST", "/voice-approval/7/finish", "app"), countsAsOwnerSeen("PUT", "/voice-approval", "app")]).toEqual([true, true]);
  });

  it("refuses a session every route on a real kernel", async () => {
    const keychain = new Map<string, string>();
    const dir = join(env.dataDir, "..");
    const kernel = await startKernel(
      { dataDir: join(dir, "k"), env: { PATH: "/usr/bin" }, sessions: { loomwrightPath: makePluginDir(dir), stopGraceMs: 10 }, contributions: stubNotifierContributions() },
      { keychain: { read: (s) => keychain.get(s) }, keychainWriter: { add: (s, _a, v) => void keychain.set(s, v) }, sessionDeps: { ...fakeSessions().deps, homeDir: join(dir, "home") }, selectAuthProvider: async () => stubProvider(), availableProviderIds: async () => ["api-key"], loopDeps: { tickMs: 3_600_000 } },
    );
    try {
      const send = async (method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<number> =>
        (await fetch(`http://127.0.0.1:${kernel.api.port}${path}`, { method, headers: { authorization: `Bearer ${[...keychain.values()][0]}`, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).status;
      const session = { "x-studio-session": "1" };
      for (const r of voiceApprovalPart.routes) expect(await send(r.method, r.path.replace(":id", "1"), session, r.method === "GET" ? undefined : { on: true })).toBe(403);
      expect(await send("PUT", "/voice-approval/", session, { on: true })).toBe(403);
      expect(voiceApprovalOn(join(dir, "k"))).toBe(false);
      expect(await send("PUT", "/voice-approval", {}, { on: true })).toBe(200);
      expect(voiceApprovalOn(join(dir, "k"))).toBe(true);
    } finally {
      await kernel.stop();
    }
  });
});
