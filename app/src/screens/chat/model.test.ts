// Chat's title-row chip (`titleChipFor`) and the reveal route's helpers, on
// their own: a running session reads working, with pending approvals as the
// meta; the avatar's state (`agentAvatarState`) keeps its order unchanged.
import { describe, expect, it } from "vitest";
import { agentAvatarState, chipFor, messageFromHash, messageHash, titleChipFor } from "./model";
import { agent, approval } from "./testkit";

const RUNNING = agent("wright", { sessions_running: 1 });
const RESTING = agent("wright");

describe("titleChipFor", () => {
  it("AC1: a running session with no approval pending reads working, with no meta", () => {
    expect(titleChipFor(RUNNING, [])).toEqual({ dot: "working", word: "working" });
    expect(titleChipFor(RUNNING, undefined)).toEqual({ dot: "working", word: "working" });
  });

  it("AC2: a running session with N approvals pending reads working, with the meta \"N waiting on you\"", () => {
    expect(titleChipFor(RUNNING, [approval(1)])).toEqual({ dot: "working", word: "working", meta: "1 waiting on you" });
    expect(titleChipFor(RUNNING, [approval(1), approval(2), approval(3)])).toEqual({ dot: "working", word: "working", meta: "3 waiting on you" });
  });

  it("AC3: no session running and N approvals pending reads waiting on you, with the meta \"N\"", () => {
    expect(titleChipFor(RESTING, [approval(1)])).toEqual({ dot: "waiting", word: "waiting on you", meta: "1" });
    expect(titleChipFor(RESTING, [approval(1), approval(2)])).toEqual({ dot: "waiting", word: "waiting on you", meta: "2" });
  });

  it("counts only the agent's own pending approvals", () => {
    const decided = approval(1, { status: "approved" });
    const others = approval(2, { requesting_agent: "pim" });
    expect(titleChipFor(RESTING, [decided, others])).toEqual({ dot: "idle", word: "idle" });
    expect(titleChipFor(RUNNING, [decided, others, approval(3)])).toEqual({ dot: "working", word: "working", meta: "1 waiting on you" });
  });

  it("AC9: a specialist's row reads the same way, from its own entry", () => {
    const pim = agent("pim", { sessions_running: 2 });
    const pending = [approval(1, { requesting_agent: "pim" }), approval(2)];
    expect(titleChipFor(pim, pending)).toEqual({ dot: "working", word: "working", meta: "1 waiting on you" });
    expect(titleChipFor(agent("pim"), pending)).toEqual({ dot: "waiting", word: "waiting on you", meta: "1" });
  });

  it("an agent that is off reads off first; no roster entry reads idle", () => {
    expect(titleChipFor(agent("wright", { status: "off", sessions_running: 1 }), [approval(1)])).toEqual({ dot: "failed", word: "off" });
    expect(titleChipFor(undefined, [approval(1)])).toEqual({ dot: "idle", word: "idle" });
    expect(titleChipFor(RESTING, [])).toEqual(chipFor("idle"));
  });
});

describe("agentAvatarState (AC11: unchanged)", () => {
  it("a pending approval still wins over a running session, for the crew avatars and the Playbooks owner", () => {
    expect(agentAvatarState(RUNNING, [approval(1)])).toBe("waiting");
    expect(agentAvatarState(RUNNING, [])).toBe("working");
    expect(agentAvatarState(RESTING, [approval(1)])).toBe("waiting");
    expect(agentAvatarState(RESTING, [])).toBe("idle");
    expect(agentAvatarState(agent("wright", { status: "off" }), [approval(1)])).toBe("danger");
    expect(agentAvatarState(undefined, [])).toBe("idle");
  });
});

describe("messageHash and messageFromHash", () => {
  it("name a message row and its part in an agent's thread, mirroring the playbook route", () => {
    expect(messageHash("wright", 200, "reply")).toBe("#/chat?reply=200");
    expect(messageHash("wright", 200, "answer")).toBe("#/chat?answer=200");
    expect(messageHash("pim", 7, "reply")).toBe("#/chat/pim?reply=7");
    expect(messageFromHash("#/chat?reply=200")).toEqual({ id: 200, part: "reply" });
    expect(messageFromHash("#/chat/pim?answer=7")).toEqual({ id: 7, part: "answer" });
  });

  it("read a positive id only, with nothing after it", () => {
    for (const hash of ["#/chat?reply=0", "#/chat?reply=07", "#/chat?reply=7x", "#/chat?reply=-7", "#/chat?reply=", "#/chat?view=7", "#/chat", "#/chat?playbook=7", "#/approvals?reply=7", "#/chat?reply=7&answer=8"]) {
      expect(messageFromHash(hash), hash).toBeUndefined();
    }
  });
});
