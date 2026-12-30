// @vitest-environment jsdom
// A talk in a requirement chat's own message box (D281): what the owner sees, here and on another screen. The microphone and
// the kernel are stand-ins; the rules are in `shell/talk-with.test.ts`.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TALK_LIMITS } from "../../api/contract";
import type { RequirementTurn, StudioBridge, TalkEvent, TalkStart } from "../../api/contract";
import { TalkProblemPanel, TalkStrip, talkOf } from "../../shell/TalkView";
import { SOON_MS } from "../../shell/talk";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { RequirementThread } from "./RequirementThread";
import { AT } from "./test-fixtures";

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

function show(answer: TalkStart = "started", talks = true) {
  const fake = fakeBridge();
  let hear: (event: TalkEvent) => void = () => undefined;
  const turns: RequirementTurn[] = [{ id: 1, thread_id: 3, text: "Shift swaps", session_id: 41, status: "done", outcome: null, reply: "Who is it for?", started_at: AT, ended_at: AT }];
  const live = (): object | null => (turns.at(-1)?.status === "running" ? { id: turns.at(-1)?.session_id, status: "running" } : null);
  fake.route("GET /loomwright/requirement-threads/:id", () => ok({ thread: { id: 3, workspace_id: 5, title: "Shift swaps", refines: null, brainstorm: true, status: "open", created_at: AT, updated_at: AT, turns: turns.length, last_turn: turns.at(-1)?.status, session_ids: turns.map((t) => t.session_id), turns_list: [...turns], files: [], live_session: live() } }));
  fake.route("GET /approvals", () => ok({ approvals: [] }));
  fake.route("POST /loomwright/requirement-threads/:id/turns", (req) => {
    turns.push({ ...(turns[0] as RequirementTurn), id: turns.length + 1, text: (req.body as { text: string }).text, session_id: 41 + turns.length, status: "running", reply: null });
    return ok({ thread: {}, turn: turns.at(-1) });
  });
  fake.route("POST /loomwright/requirement-threads/:id/close", () => ok({ thread: 3, status: "closed" }));
  fake.route("POST /sessions/:id/stop", () => ok({}));
  const api: StudioBridge = talks
    ? { ...fake.bridge, talk: { start: async () => answer, stop: async () => undefined, tone: async () => "off", setTone: async (t) => t, hold: async () => undefined, mute: async () => true, limits: async () => TALK_LIMITS, setLimits: async () => TALK_LIMITS, speak: async () => undefined, cards: async () => true, stopCard: async () => undefined, onEvent: (l) => ((hear = l), () => undefined) } }
    : fake.bridge;
  const settle = (ms = 0): Promise<void> => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
  const page = <RequirementThread api={api} workspace={5} thread={3} pollMs={60_000} />;
  const view = render(<>{page}<TalkStrip api={api} place="bar" /><TalkStrip api={api} place="row" /><TalkProblemPanel api={api} /></>);
  return {
    fake, api, settle, turns,
    leave: () => view.rerender(<><TalkStrip api={api} place="bar" /><TalkStrip api={api} place="row" /><TalkProblemPanel api={api} /></>),
    hear: async (event: TalkEvent) => (act(() => hear(event)), settle()),
    press: async (name: string) => (fireEvent.click(screen.getByRole("button", { name })), settle()),
  };
}
const box = () => screen.queryByTestId("talking-box");
const field = () => screen.getByRole("textbox", { name: "Your reply" }) as HTMLTextAreaElement;

it("Talk turns the box into the talk, and the draft is there again after it, with the cursor", async () => {
  const t = show();
  await t.settle();
  fireEvent.change(field(), { target: { value: "half a thought" } });
  await t.press("Talk");
  await t.hear({ t: "ready" });
  expect(box()?.textContent).toContain("Go ahead. Explain it in pieces");
  expect(document.activeElement).toBe(box());
  expect(screen.queryByRole("textbox")).toBeNull();
  // One place shows it: not the strip too.
  expect(screen.queryByTestId("talk-strip")).toBeNull();
  await t.hear({ t: "live", text: "Staff want to" });
  expect(box()?.textContent).toContain("Staff want to");
  await t.press("End talk");
  expect(field().value).toBe("half a thought");
  expect(document.activeElement).toBe(field());
});

it("a spoken message shows in the chat at once, and the question says what to say", async () => {
  const t = show();
  await t.settle();
  await t.press("Talk");
  await t.hear({ t: "ready" });
  await t.hear({ t: "turn", text: "Staff want to swap shifts." });
  await t.settle(50);
  expect(screen.getAllByTestId("lw-req-turn")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Stop the product owner's answer" })).toBeTruthy();
  t.turns[1] = { ...(t.turns[1] as RequirementTurn), status: "done", reply: "I'll write that staff swap shifts. Is that everything?" };
  await t.settle(1_200);
  await t.hear({ t: "voice", s: "on", n: 1, i: 0 });
  expect(box()?.textContent).toContain("Speaking");
  expect(box()?.textContent).toContain("Product owner: I'll write");
  await t.hear({ t: "voice", s: "on", n: 1, i: 1 });
  await t.hear({ t: "voice", s: "done", n: 1 });
  expect(box()?.textContent).toContain("Say “yes” to have it written, or add more");
  expect(box()?.textContent).toContain("Product owner: Is that everything?");
  expect(box()?.textContent).not.toContain("I'll write");
  expect(screen.getAllByTestId("lw-req-reply")).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Stop the product owner's answer" })).toBeNull();
});

it("what it says it did is shown as its own words, a waiting card as Studio's, and nothing is published", async () => {
  const t = show();
  await t.settle();
  await t.press("Talk");
  await t.hear({ t: "ready" });
  await t.hear({ t: "turn", text: "That's all." });
  await t.settle(50);
  expect(box()?.textContent).not.toMatch(/written|saved|published/i);
  t.fake.route("GET /approvals", () => ok({ approvals: [{ id: 12, status: "pending", payload: {}, requesting_session: 42, requesting_agent: "wright", action: "x", requested_at: AT, decision: null, decided_by: null, decided_at: null, playbook: null }] }));
  t.turns[1] = { ...(t.turns[1] as RequirementTurn), status: "done", reply: "It's written." };
  await t.settle(1_200);
  await t.hear({ t: "voice", s: "done", n: 1 });
  expect(box()?.querySelector(".talking-words")?.textContent).toBe("Product owner: It's written. A card waits for your press.");
  await t.press("End talk");
  expect(t.fake.requests.filter((r) => r.req.method !== "GET").map((r) => r.req.path)).toEqual(["/loomwright/requirement-threads/:id/turns"]);
});

it("a quiet talk warns in the box before it goes on hold, as every talk does", async () => {
  const t = show();
  (t.api.talk as { limits: unknown }).limits = async () => ({ ...TALK_LIMITS, quiet: SOON_MS / 1000 + 0.3 });
  await t.settle();
  await t.press("Talk");
  await t.hear({ t: "ready" });
  await t.settle(400);
  expect(box()?.textContent).toMatch(/On hold in \d+ s.*Quiet.*Say anything to go on/);
  await t.hear({ t: "live", text: "Staff want to" });
  expect(box()?.textContent).toContain("Staff want to");
  expect(box()?.textContent).not.toContain("On hold in");
});

it("on another screen the strip has the talk, says with whom, and leads back", async () => {
  const t = show();
  await t.settle();
  await t.press("Talk");
  await t.hear({ t: "ready" });
  t.leave();
  await t.settle();
  expect(screen.getByRole("region", { name: "Talk with the product owner" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open the chat" }).getAttribute("href")).toBe("#/loomwright/5/requirements?thread=3");
  expect(talkOf(t.api).snapshot().phase).toBe("on");
});

it("on hold it can carry on from the box; closing the chat ends it", async () => {
  const t = show();
  await t.settle();
  await t.press("Talk");
  await t.hear({ t: "ready" });
  act(() => talkOf(t.api).hold());
  expect(box()?.textContent).toContain("Microphone off");
  expect(box()?.textContent).toContain("The product owner kept its place.");
  await t.press("Carry on");
  expect(talkOf(t.api).snapshot().phase).not.toBe("hold");
  await t.press("Close chat");
  expect(talkOf(t.api).snapshot().phase).toBe("off");
});

it("Mute is in the box too: it says so, and the talk goes on", async () => {
  const t = show();
  await t.settle();
  await t.press("Talk");
  await t.hear({ t: "ready" });
  await t.hear({ t: "live", text: "Staff want" });
  await t.press("Mute");
  expect(talkOf(t.api).snapshot()).toMatchObject({ phase: "on", muted: true });
  expect(box()?.querySelector("[role=status]")?.textContent).toBe("Muted");
  expect(box()?.textContent).toContain("Not sent, because you muted first: “Staff want”");
  await t.hear({ t: "turn", text: "Staff want to swap shifts." });
  expect(t.turns).toHaveLength(1);
  await t.press("Unmute");
  await t.hear({ t: "ready" });
  await t.hear({ t: "turn", text: "Staff want to swap shifts." });
  await t.settle(50);
  expect(t.turns).toHaveLength(2);
});

it("a talk that can't start says so in the product owner's name, and Type instead stays in this chat", async () => {
  const t = show("blocked");
  await t.settle();
  await t.press("Talk");
  expect(screen.getByTestId("talk-problem").textContent).not.toContain("Wright");
  await t.press("Type instead");
  expect(window.location.hash).toBe("#/loomwright/5/requirements?thread=3");
});

it("no Talk where Studio can't talk", async () => {
  const t = show("started", false);
  await t.settle();
  expect(screen.queryByRole("button", { name: "Talk" })).toBeNull();
  expect(field()).toBeTruthy();
});
