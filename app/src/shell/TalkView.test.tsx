// @vitest-environment jsdom
// What the owner sees of a talk, in the whole window: the control, the strip, Wright, the first-use panel and each way a
// talk can't be. The microphone, macOS and the kernel are stand-ins; the rules themselves are in `talk.test.ts`.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { TALK_LIMITS } from "../api/contract";
import type { MicrophoneState, StudioBridge, TalkEvent, TalkSpeak, TalkStart } from "../api/contract";
import { createCommandRegistry } from "../commands/registry";
import { fakeBridge, ok } from "../store/fake-bridge";
import { GAP_MS, NEEDS_YOU } from "./talk";
import { DRAG_FROM, DRAG_MOVES, READ_MS } from "./talk-place";
import { TALK_LINES, talkOf } from "./TalkView";

beforeEach(() => {
  window.location.hash = "#/approvals";
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function show(answers: TalkStart[] = ["started"], asked: MicrophoneState = "allowed") {
  const fake = fakeBridge();
  const seen: string[] = [];
  const spoken: TalkSpeak[] = [];
  let hear: (event: TalkEvent) => void = () => undefined;
  fake.route("POST /ask", () => (seen.push("ask"), ok({ message_id: 1, queue_id: 1 })));
  let row: unknown = { id: 1, status: "running", session_id: 9, reply_text: null };
  fake.route("GET /messages/:id", () => ok(row));
  const api: StudioBridge = {
    ...fake.bridge,
    microphone: { get: async () => "ask", ask: async () => (seen.push("macOS"), asked), openSettings: async () => (seen.push("system"), false) },
    talk: { start: async () => (seen.push("open"), answers.shift() ?? "started"), stop: async () => void seen.push("close"), tone: async () => "off", setTone: async (tone) => tone, hold: async () => void seen.push("hold"), mute: async () => (seen.push("mute"), true), limits: async () => TALK_LIMITS, setLimits: async () => TALK_LIMITS, speak: async (part) => void spoken.push(part), cards: async (which) => (seen.push(JSON.stringify(which)), true), stopCard: async () => void seen.push("stop card"), onEvent: (l) => ((hear = l), () => undefined) },
  };
  render(<App api={api} registry={createCommandRegistry()} />);
  const settle = (): Promise<void> => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  await settle();
  return {
    api,
    fake,
    seen,
    spoken,
    settle,
    replied: (text: string) => (row = { id: 1, status: "replied", session_id: 9, reply_text: text }),
    hear: async (event: TalkEvent) => (act(() => hear(event)), settle()),
    press: async (name: string) => (fireEvent.click(screen.getByRole("button", { name })), settle()),
  };
}
const strip = () => screen.queryByTestId("talk-strip");
const cmdJ = () => fireEvent.keyDown(document.body, { key: "j", code: "KeyJ", metaKey: true });

describe("a talk", () => {
  it("the control starts and ends it, and always says whether the microphone is on", async () => {
    const t = await show();
    expect(screen.getByTestId("talk-mic").textContent).toBe("Off: microphone off");
    expect(strip()).toBeNull();
    await t.press("Start talk");
    expect(screen.getByTestId("talk-mic").textContent).toBe("Talking: microphone on");
    expect(strip()?.textContent).toContain("Getting ready");
    expect(screen.queryByRole("button", { name: /mute|microphone/i })).toBeNull();
    await t.hear({ t: "ready" });
    expect(strip()?.textContent).toContain("Listening");
    expect(screen.queryByRole("button", { name: "Talk to Wright" })).toBeNull();
    await t.press("End talk");
    expect(t.seen).toEqual(["open", "close"]);
    expect(strip()).toBeNull();
    expect(screen.getByTestId("talk-mic").textContent).toBe("Off: microphone off");
  });

  it("⌘J and Wright in the bottom bar both start a talk", async () => {
    const t = await show();
    cmdJ();
    await t.settle();
    cmdJ();
    await t.settle();
    await t.press("Talk to Wright");
    expect(t.seen).toEqual(["open", "close", "open"]);
  });

  it("Wright keeps his place in the bottom bar: a press starts, holds and carries on, and none starts a second talk", async () => {
    const t = await show();
    const icon = screen.getByRole("button", { name: "Talk to Wright" });
    const says = () => [icon.getAttribute("aria-label"), icon.getAttribute("data-tip"), icon.hasAttribute("data-lit")];
    const press = async () => (fireEvent.click(icon), t.settle());
    expect(icon.previousElementSibling?.getAttribute("aria-label")).toBe("Collapse sidebar");
    expect(says()).toEqual(["Talk to Wright", "Talk to Wright  ⌘J", false]);
    await press();
    expect(says()).toEqual(["The talk is starting", "The talk is starting", true]);
    expect(icon.getAttribute("aria-disabled")).toBe("true");
    await press();
    expect(t.seen).toEqual(["open"]);
    await t.hear({ t: "ready" });
    expect(says()).toEqual(["Put the talk on hold", "Put the talk on hold", true]);
    expect(icon.hasAttribute("aria-disabled")).toBe(false);
    await press();
    expect(says()).toEqual(["Carry on talking", "Carry on talking  ⌘J", true]);
    await press();
    await press();
    expect(t.seen).toEqual(["open", "hold", "open"]);
    await t.press("End talk");
    expect(says()).toEqual(["Talk to Wright", "Talk to Wright  ⌘J", false]);
    expect(screen.getByRole("button", { name: "Talk to Wright" })).toBe(icon);
  });

  it("shows the words, the pause, the work and the answer, on whatever screen is open", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await t.hear({ t: "live", text: "Compare it with" });
    await t.hear({ t: "thinking" });
    expect(strip()?.textContent).toMatch(/Take your time.*Compare it with/);
    await t.hear({ t: "turn", text: "Compare it with lane 35." });
    expect(strip()?.textContent).toMatch(/Working.*You: Compare it with lane 35\./);
    await act(async () => void (window.location.hash = "#/budget"));
    expect(strip()?.textContent).toContain("Working");
    t.replied("Lane 35 is newer.");
    await vi.waitFor(() => expect(strip()?.textContent).toContain("Lane 35 is newer."), { timeout: 3_000 });
    expect(strip()?.textContent).toContain("Wright answered in Chat");
  });

  it("says that a yes goes ahead, once a change was read back to its end", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await t.hear({ t: "turn", text: "Add a task" });
    t.replied("This is what I understood: add a task called “Call Ana”. Shall I go ahead?");
    await vi.waitFor(() => expect(strip()?.textContent).toContain("Listening"), { timeout: 3_000 });
    expect(strip()?.textContent).not.toContain("to go ahead");
    await t.hear({ t: "voice", s: "on", n: 1, i: 1 });
    // A yes said over the voice isn't sent, so it isn't asked for yet.
    expect(strip()?.textContent).not.toContain("to go ahead");
    await t.hear({ t: "voice", s: "done", n: 1 });
    expect(strip()?.textContent).toMatch(/Listening.*Say “yes” to go ahead.*Call Ana/);
  });

  it("shows the sentence being said, that it was cut off, and a voice that failed; the answer stays", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.press("Give the talk its own row");
    await t.hear({ t: "ready" });
    await t.hear({ t: "turn", text: "What is running?" });
    act(() => t.fake.emit({ type: "reply_text", message_id: 1, agent: "wright", from: 0, text: "Two lanes are running. One waits for you. ", whole: false }));
    expect(strip()?.textContent).toMatch(/Answering.*Two lanes are running\. One waits for you\./);
    expect(t.spoken.map((s) => (s.t === "say" ? s.text : s.t))).toEqual(["hush", "Two lanes are running.", "One waits for you."]);
    await t.hear({ t: "voice", s: "on", n: 1, i: 1 });
    expect(within(strip() as HTMLElement).getByRole("status").textContent).toBe("Speaking");
    expect(strip()?.querySelector(".talk-words")?.textContent).toBe("Wright: One waits for you. ");
    expect(strip()?.querySelector(".wright-figure")?.getAttribute("data-pose")).toBe("speak");
    await t.hear({ t: "voice", s: "cut", n: 1 });
    expect(strip()?.textContent).toMatch(/Answering.*The rest is in Chat.*Two lanes are running/);
    t.replied("Two lanes are running. One waits for you.");
    await vi.waitFor(() => expect(strip()?.textContent).toContain("You spoke, so Wright stopped. The rest is in Chat"), { timeout: 3_000 });
    await t.hear({ t: "voice", s: "failed", n: 1 });
    expect(strip()?.textContent).toMatch(/This Mac's voice didn't work\. The answer is in Chat.*Two lanes are running/);
  });

  it("the sound redraws the bars alone, and nothing is announced but the state", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    const words = strip()?.querySelector(".talk-words");
    await t.hear({ t: "level", n: 4 });
    expect(strip()?.querySelector(".talk-level")?.getAttribute("data-level")).toBe("4");
    expect(strip()?.querySelector(".talk-words")).toBe(words);
    expect(within(strip() as HTMLElement).getByRole("status").textContent).toBe("Listening");
  });

  it("on hold it says that the microphone is off, and Carry on, ⌘J and Wright go on", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.press("Give the talk its own row");
    expect(screen.queryByRole("button", { name: "Put on hold" })).toBeNull();
    await t.hear({ t: "ready" });
    await t.press("Put on hold");
    expect(screen.getByTestId("talk-mic").textContent).toBe("On hold: microphone off");
    expect(strip()?.querySelector(".talk-words")?.textContent).toBe("Microphone off. Wright kept its place.");
    expect(strip()?.querySelector(".wright-figure")?.getAttribute("data-pose")).toBe("muted");
    expect(strip()?.querySelector(".talk-level")).toBeNull();
    for (const carryOn of [...[0, 1].map((n) => () => fireEvent.click(within(strip() as HTMLElement).getAllByRole("button", { name: "Carry on" })[n] as HTMLElement)), cmdJ]) {
      carryOn();
      await t.settle();
      await t.hear({ t: "ready" });
      expect(within(strip() as HTMLElement).getByRole("status").textContent).toBe("Listening");
      await t.hear({ t: "turn", text: "Hold on." });
    }
    await t.press("End talk");
    expect(strip()).toBeNull();
    expect(t.seen).toEqual(["open", "hold", "open", "hold", "open", "hold", "open", "hold", "close"]);
  });

  it("says why it is on hold when the owner didn't ask, and counts down before a quiet one", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await t.hear({ t: "last-minute" });
    expect(strip()?.textContent).toContain("This talk ends in a minute");
    await t.hear({ t: "ended", why: "locked" });
    expect(strip()?.textContent).toContain("Your Mac was locked. Wright kept its place.");
    cleanup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const quiet = await show();
    await quiet.press("Start talk");
    await quiet.hear({ t: "ready" });
    await act(async () => void (await vi.advanceTimersByTimeAsync(53_000)));
    expect(strip()?.textContent).toMatch(/Quiet.*Say anything to go on.*On hold in [67] s/);
  });

  it("sits in the bottom bar, between its icons, and the title bar shows nothing", async () => {
    const t = await show();
    const icons = () => within(screen.getByTestId("dock")).getAllByRole("button").filter((b) => !strip()?.contains(b)).map((b) => b.getAttribute("aria-label")?.replace(/^(?:Talk to Wright|The talk is starting|Put the talk on hold)$/, "Wright"));
    const before = icons();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    expect(icons()).toEqual(before);
    expect(screen.getByTestId("dock").contains(strip())).toBe(true);
    expect([strip()?.parentElement?.className, strip()?.nextElementSibling?.className]).toEqual(["dock", "dock-end"]);
    expect(within(screen.getByTestId("talk-control")).queryByRole("button")).toBeNull();
    expect(screen.getByTestId("talk-mic").className).toBe("vh");
    expect(screen.getByRole("button", { name: "Put the talk on hold" }).hasAttribute("data-lit")).toBe(true);
    // Icons only, each with its words; "Listening" is for a screen reader.
    expect(within(strip() as HTMLElement).getAllByRole("button").map((b) => [b.textContent, b.getAttribute("aria-label"), b.getAttribute("data-tip")])).toEqual([
      ["", "Give the talk its own row", "Give the talk its own row"],
      ["", "Mute", "Mute"],
      ["", "End talk", "End talk  ⌘J"],
    ]);
    expect(within(strip() as HTMLElement).getByRole("status").className).toBe("vh");
    await t.press("End talk");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Start talk" }));
  });

  it("the arrow moves it to its own row and back, keeps the focus, and is remembered", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await t.press("Give the talk its own row");
    expect([strip()?.dataset.place, screen.getByTestId("dock").contains(strip())]).toEqual(["row", false]);
    expect(strip()?.querySelector(".wright-figure")).not.toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Put it in the bottom bar" }));
    cleanup();
    const again = await show();
    await again.press("Start talk");
    expect(strip()?.dataset.place).toBe("row");
    await again.press("Put it in the bottom bar");
    expect(strip()?.dataset.place).toBe("bar");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Give the talk its own row" }));
  });

  it("dragged far enough it moves; a shaky hand on Mute or End, a drag sideways, the wrong way or ended with Esc doesn't", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    const at = (type: string, x: number, y: number) => new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    const button = (name: string) => within(strip() as HTMLElement).getByRole("button", { name });
    /** Pressed on `on`, moved, let go there; the click follows, as in the browser. */
    const drag = (on: Element, x: number, y: number, esc = false) => {
      fireEvent(on, at("pointerdown", 100, 100));
      fireEvent(window, at("pointermove", 100 + x, 100 + y));
      const dragged = strip()?.dataset.dragged !== undefined;
      const left = esc ? fireEvent.keyDown(document.body, { key: "Escape" }) : true;
      fireEvent(window, at("pointerup", 100 + x, 100 + y));
      fireEvent(on, at("click", 100 + x, 100 + y));
      return [dragged, left, strip()?.dataset.place, strip()?.dataset.dragged];
    };
    expect(drag(button("Mute"), 0, -(DRAG_FROM - 1))).toEqual([false, true, "bar", undefined]);
    // That was a press.
    expect(talkOf(t.api).snapshot().muted).toBe(true);
    await t.settle();
    expect(drag(button("End talk"), 0, -(DRAG_MOVES - 1))).toEqual([true, true, "bar", undefined]);
    await t.settle();
    expect(drag(button("End talk"), 80, -40)).toEqual([false, true, undefined, undefined]);
    // Sideways it isn't a drag, so that one ended the talk.
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    const words = () => strip()?.querySelector(".talk-words") as Element;
    expect(drag(words(), 0, 40)).toEqual([false, true, "bar", undefined]);
    expect(drag(button("End talk"), 0, -60, true)).toEqual([true, false, "bar", undefined]);
    await t.settle();
    expect(drag(button("Mute"), 0, -DRAG_MOVES)).toEqual([true, true, "row", undefined]);
    await t.settle();
    expect(talkOf(t.api).snapshot()).toMatchObject({ phase: "on", muted: false });
    expect(drag(words(), 0, DRAG_MOVES)).toEqual([true, true, "bar", undefined]);
    await t.settle();
    // The next press is a press.
    await t.press("Mute");
    expect(talkOf(t.api).snapshot().muted).toBe(true);
  });

  it("muted it says so, in words, and the button turns the microphone on again", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await t.hear({ t: "live", text: "And tell Ana that" });
    await t.press("Mute");
    expect(t.seen).toEqual(["open", "mute"]);
    expect(screen.getByTestId("talk-mic").textContent).toBe("Muted: microphone off");
    expect(strip()?.dataset.place).toBe("bar");
    const says = within(strip() as HTMLElement).getByRole("status");
    expect([says.textContent, says.className]).toEqual(["Muted", ""]);
    expect(strip()?.textContent).toContain("Not sent, because you muted first: “And tell Ana that”");
    expect(strip()?.querySelector(".talk-level")).toBeNull();
    expect(strip()?.textContent).not.toMatch(/\bsay\b/i);
    await t.press("Unmute");
    await t.hear({ t: "ready" });
    expect(within(strip() as HTMLElement).getByRole("status").textContent).toBe("Listening");
    expect(t.seen).toEqual(["open", "mute", "open"]);
  });

  it("what has to be read opens the row by itself, and it closes again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "keychain" });
    expect(strip()?.dataset.place).toBe("row");
    // There to be read, it stays there.
    expect(screen.queryByRole("button", { name: "Put it in the bottom bar" })).toBeNull();
    await t.hear({ t: "ready" });
    expect(strip()?.dataset.place).toBe("bar");
    await t.hear({ t: "card", s: "reading", id: 7, now: "An email to ana at example dot org.", rest: "It says: Saturday works." });
    expect(strip()?.dataset.place).toBe("row");
    await t.hear({ t: "card", s: "over", id: 7, how: "wrong" });
    expect([strip()?.dataset.place, strip()?.textContent?.includes("Not approved")]).toEqual(["row", true]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(READ_MS + 10)));
    expect(strip()?.dataset.place).toBe("bar");
    // One that needs nothing from the owner doesn't take the room.
    await t.hear({ t: "card", s: "over", id: 7, how: "kept" });
    expect(strip()?.dataset.place).toBe("bar");
    await t.hear({ t: "kept-back" });
    expect(strip()?.dataset.place).toBe("row");
  });

  it("says once that something new waits, and not what waited already", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const card = (id: number) => ({ id, status: "pending", payload: {}, requesting_session: null, requesting_agent: "crew", action: "x", requested_at: "2026-12-30T10:00:00Z", decision: null, decided_by: null, decided_at: null, playbook: null });
    const t = await show();
    t.fake.route("GET /approvals", () => ok({ approvals: [card(1)] }));
    await act(async () => talkOf(t.api).waits([{ id: 1, session: null, answer: null }]));
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await act(async () => talkOf(t.api).waits([1, 2].map((id) => ({ id, session: null, answer: null }))));
    await act(async () => void (await vi.advanceTimersByTimeAsync(3 * GAP_MS)));
    expect(t.spoken.filter((s) => s.t === "say").map((s) => s.t === "say" && s.text)).toEqual([NEEDS_YOU]);
    expect(strip()?.querySelector(".talk-words")?.textContent).toBe("Wright: Something needs you, in Approvals");
    await t.press("Give the talk its own row");
    expect(strip()?.querySelector(".talk-words")?.textContent).toBe(`Wright: ${NEEDS_YOU}`);
  });

  it("the kill switch ends it", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    act(() => talkOf(t.api).end("killed"));
    expect(screen.getByRole("alert").textContent).toContain("The kill switch is on");
    expect(t.seen).toEqual(["open", "close"]);
  });
});

describe("before and instead of a talk", () => {
  it("the first press explains, then macOS asks, then the talk starts", async () => {
    const t = await show(["ask", "started"]);
    await t.press("Start talk");
    const panel = screen.getByRole("dialog", { name: "Talk to Wright" });
    expect(panel.textContent).toMatch(/only during a talk.*so can other people's nearby.*No sound is saved or sent.*same access as in Chat.*reads a change back first.*always need your own press/);
    expect(t.seen).toEqual(["open"]);
    await t.press("Continue");
    expect(t.seen).toEqual(["open", "macOS", "open"]);
    expect(strip()).not.toBeNull();
  });

  it("in a requirement chat the first press explains that talk, and Wright's too", async () => {
    const t = await show(["ask", "started"]);
    await act(async () => talkOf(t.api).start({ workspace: 5, thread: 3 }));
    const panel = screen.getByRole("dialog", { name: "Talk to the product owner" });
    expect(panel.textContent).toContain("No card here can be approved by voice.");
    expect(panel.textContent).toContain("Wright reads a change back first");
    await t.press("Continue");
    expect(talkOf(t.api).snapshot()).toMatchObject({ phase: "starting", chat: { workspace: 5, thread: 3 } });
  });

  it("Not now asks nothing", async () => {
    const t = await show(["ask"]);
    await t.press("Start talk");
    await t.press("Not now");
    expect(t.seen).toEqual(["open"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("no answer to macOS leaves everything as it was", async () => {
    const t = await show(["ask"], "ask");
    await t.press("Start talk");
    await t.press("Continue");
    expect(t.seen).toEqual(["open", "macOS"]);
    expect([strip(), screen.queryByTestId("talk-problem")]).toEqual([null, null]);
  });

  it.each(["older", "missing", "refused", "blocked", "none", "restart", "unknown"] as const)("%s has its own line and leaves typing", async (why) => {
    const t = await show([why]);
    await t.press("Start talk");
    expect(screen.getByRole("alert").textContent).toBe(TALK_LINES[why].title + TALK_LINES[why].text);
    expect(strip()).toBeNull();
    expect(screen.queryByRole("button", { name: "Open System Settings" }) !== null).toBe(why === "refused");
    await t.press("Type instead");
    expect(window.location.hash).toBe("#/chat");
    expect(screen.queryByTestId("talk-problem")).toBeNull();
  });

  it("System Settings that didn't open says where to go", async () => {
    const t = await show(["refused"]);
    await t.press("Start talk");
    await t.press("Open System Settings");
    expect(screen.getByRole("alert").textContent).toContain("Studio couldn't open System Settings");
  });

  it("words that never arrived wait in Wright's message box, after what was there", async () => {
    const t = await show();
    t.fake.route("POST /ask", () => ({ ok: false, status: 409, body: { error: "kill_switch_engaged" } }));
    window.location.hash = "#/chat";
    await t.settle();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Wright" }), { target: { value: "Half a thought" } });
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await t.hear({ t: "turn", text: "What is running?" });
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message Wright" }).value).toBe("Half a thought\nWhat is running?");
  });

  it("one refused try is never called three, and the actual error is one press away", async () => {
    const t = await show();
    t.fake.route("POST /ask", () => ({ ok: false, status: 409, body: { error: "settings_invalid" } }));
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await t.hear({ t: "turn", text: "What is running?" });
    expect(screen.getByRole("alert").textContent).toContain("That didn't reach WrightThe kernel refused, so nothing was sent. Your words wait in the message box.");
    expect(screen.getByRole("alert").textContent).not.toContain("three");
    await t.press("Show the actual error");
    expect(screen.getByTestId("failure-details").textContent).toContain("settings_invalid");
  });

  it("words that may have arrived are never called not sent", async () => {
    const t = await show();
    t.fake.route("POST /ask", () => ({ ok: false, status: 500, body: { error: "internal" } }));
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await t.hear({ t: "turn", text: "What is running?" });
    const said = screen.getByRole("alert").textContent;
    expect(said).toContain("That may not have reached Wright");
    expect(said).toContain("Look in the thread before you send it again.");
    expect(said).not.toContain("didn't reach");
  });

  it("a window that can't reach the microphone shows no control", () => {
    render(<App api={fakeBridge().bridge} registry={createCommandRegistry()} />);
    expect(screen.queryByTestId("talk-control")).toBeNull();
  });
});

describe("a card in a talk (D243)", () => {
  const over = (how: Extract<TalkEvent, { t: "card"; s: "over" }>["how"], text?: string): TalkEvent => ({ t: "card", s: "over", id: 7, how, ...(text === undefined ? {} : { text }) });
  it("says each step, and Esc or Cancel keeps it back", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await t.hear({ t: "card", s: "reading", id: 7, now: "An email to ana.", rest: "It says:" });
    expect(strip()?.textContent).toContain("Studio is reading the card");
    fireEvent.keyDown(window, { key: "Escape" });
    await t.hear({ t: "card", s: "listening", id: 7, ask: "To send it, say your approval phrase.", until: Date.now() + 10_000 });
    expect(strip()?.textContent).toContain("Waiting for your phrase");
    await t.hear({ t: "card", s: "again", id: 7, why: "yes" });
    expect(strip()?.textContent).toContain("“Yes” isn't enough");
    await t.hear({ t: "card", s: "heard", id: 7, says: "I heard your approval. After the tone, say no to stop it." });
    expect(strip()?.textContent).toMatch(/That's your phrase.*Say anything to keep it back.*After the tone, say no to stop it\./);
    await t.hear({ t: "card", s: "stopping", id: 7, until: Date.now() + 5_000 });
    expect(strip()?.textContent).toContain("Say anything to keep it back");
    await t.press("Cancel");
    expect(t.seen.filter((s) => s === "stop card")).toHaveLength(2);
    await t.hear({ t: "card", s: "sending", id: 7 });
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await t.hear(over("sent"));
    expect(strip()?.textContent).toContain("You approved it by voice.");
  });

  it("while macOS asks about the Keychain it says why the talk doesn't start, and End talk works", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "keychain" });
    expect(strip()?.textContent).toMatch(/is asking.*Microphone off.*Keychain/);
    expect(screen.getByTestId("talk-mic").textContent).toBe("Waiting for your answer: microphone off");
    await t.press("End talk");
    expect([strip(), t.seen.at(-1)]).toEqual([null, "close"]);
    await t.press("Start talk");
    await t.hear({ t: "keychain" });
    await t.hear({ t: "ready" });
    expect(screen.getByTestId("talk-mic").textContent).toBe("Talking: microphone on");
  });

  it("says how it ended, and that the phrase alone was dropped", async () => {
    const t = await show();
    await t.press("Start talk");
    await t.hear({ t: "ready" });
    await t.hear(over("press", "This is your first email to this address, so it needs your press."));
    expect(strip()?.textContent).toContain("It needs your pressThis is your first email");
    await t.hear(over("quiet"));
    expect(strip()?.textContent).toContain("Nobody answered");
    await t.hear({ t: "kept-back" });
    expect(strip()?.textContent).toContain("Not sent to Wright");
  });
});
