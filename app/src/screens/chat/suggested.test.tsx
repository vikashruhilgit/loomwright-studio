// @vitest-environment jsdom
// A suggested reply in Chat with Wright (D272): from Wright's newest answer only, a press fills the box and opens the Reply
// to that answer, and nothing is sent without Send.
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TALK_LIMITS, type StudioBridge, type ThreadItem } from "../../api/contract";
import { talkOf } from "../../shell/TalkView";
import { type Kit, approval, eventItem, kit, message, renderChat, resetChat, thread } from "./testkit";

afterEach(resetChat);

const ANSWER = "Both would work.\n\nYour decision: which day?\n- **Every Monday** (recommended): a quiet day\n- **Every Friday**: right before the release";

const chatWith = (items: readonly ThreadItem[], more: Parameters<typeof thread>[1] = {}, agent = "wright"): Kit => kit({ threads: { wright: thread([]), [agent]: thread(items, { threads: [], ...more }) } });
const asked = (id = 7, over: Parameters<typeof message>[1] = {}) => message(id, { reply_text: ANSWER, ...over });
const box = (name = "Message Wright") => screen.getByRole<HTMLTextAreaElement>("textbox", { name });
const shown = () => screen.queryByTestId("suggested-use") !== null || screen.queryByTestId("suggested-others") !== null;

describe("a suggested reply in Wright's chat", () => {
  it("shows the recommended choice in grey; Tab fills the box and opens the Reply to that answer; Send sends both", async () => {
    const k = chatWith([asked()]);
    await renderChat(k);
    expect(box().placeholder).toBe("Every Monday.");
    expect(box().value).toBe("");
    fireEvent.keyDown(box(), { key: "Tab" });
    // Without the Reply the message would start a new thread, where Wright knows nothing of the question.
    const reply = box("Reply to Wright");
    expect(reply.value).toBe("Every Monday.");
    expect(screen.getByRole("group", { name: "Reply" }).textContent).toContain("Replying to: Both would work.");
    expect(k.posted("POST /ask")).toHaveLength(0);
    fireEvent.keyDown(reply, { key: "Enter" });
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: "Every Monday.", agent: "wright", continues: 7 });
    await waitFor(() => expect(box().value).toBe(""));
    // The answer is still the newest one read, but it was answered.
    expect(shown()).toBe(false);
  });

  it("the other choice fills it the same way, and Escape puts the grey words aside", async () => {
    const k = chatWith([asked()]);
    await renderChat(k);
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(box().placeholder).toBe("Ask Wright anything, or tell it a duty…");
    expect(screen.getByRole("button", { name: "Every Monday" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Every Friday" }));
    expect(box("Reply to Wright").value).toBe("Every Friday.");
    expect(k.posted("POST /ask")).toHaveLength(0);
  });

  it("still suggests in an opened Reply to that answer, and not in a Reply to another one", async () => {
    await renderChat(chatWith([message(3, { reply_text: "Earlier answer" }), asked()]));
    const [earlier, newest] = screen.getAllByRole("button", { name: /^Reply to Wright's message of/ }) as [HTMLElement, HTMLElement];
    fireEvent.click(newest);
    expect(box("Reply to Wright").placeholder).toBe("Every Monday.");
    fireEvent.click(earlier);
    expect(box("Reply to Wright").placeholder).toBe("Reply to Wright");
    expect(shown()).toBe(false);
  });

  it.each<[string, Kit]>([
    ["an answer without a list of choices", chatWith([asked(7, { reply_text: "Which day do you want?" })])],
    ["a newer message that isn't answered yet", chatWith([asked(), message(8, { status: "running", session_id: 4, reply_text: null })])],
    ["a newer report of a duty", chatWith([asked(), message(8, { source: "trigger:2" })])],
    ["a duty's own report", chatWith([asked(7, { source: "trigger:2" })])],
    ["what came after a card", chatWith([asked(7, { source: "approval:2" })])],
    ["an answer to words said aloud", chatWith([{ ...asked(), spoken: true }])],
    ["a message that failed", chatWith([asked(7, { status: "failed" })])],
    ["a card that waits in the chat", chatWith([asked()], { pending_approvals: [approval(5)] })],
    ["a kernel without replies", chatWith([asked()], { threads: undefined })],
  ])("suggests nothing for %s", async (_, k) => {
    await renderChat(k);
    expect(box()).toBeTruthy();
    expect(shown()).toBe(false);
  });

  it("an event after the answer doesn't take the suggestion away", async () => {
    await renderChat(chatWith([asked(), eventItem(9, "trigger_fired", "A trigger fired", { trigger_id: 1 })]));
    expect(box().placeholder).toBe("Every Monday.");
  });

  it("suggests nothing in a crew member's chat", async () => {
    await renderChat(chatWith([asked(7, { agent: "pim" })], {}, "pim"), "#/chat/pim");
    expect(box("Message Pim").placeholder).toBe("Message Pim…");
    expect(shown()).toBe(false);
  });

  it("is quiet while a talk is on", async () => {
    const k = chatWith([asked()]);
    const talk = { start: async () => "started", stop: async () => {}, tone: async () => "off", hold: async () => {}, limits: async () => TALK_LIMITS, speak: async () => {}, cards: async () => true, stopCard: async () => {}, onEvent: () => () => {} };
    const api = Object.assign(k.fake.bridge, { talk }) as unknown as StudioBridge;
    await renderChat(k);
    expect(shown()).toBe(true);
    await act(async () => void (await talkOf(api).start(null)));
    expect(talkOf(api).snapshot().phase).not.toBe("off");
    expect(shown()).toBe(false);
    await act(async () => void talkOf(api).stop());
    expect(shown()).toBe(true);
  });
});
