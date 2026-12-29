// @vitest-environment jsdom
// Chat's composer: POST /ask with the thread's agent, the workspace picker
// (only the agent's listed workspaces, none for Wright), the blank guard, and
// a refusal that keeps the typed text, and the picker's per-agent memory.
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ok } from "../../store/fake-bridge";
import type { ThreadFigures, ThreadItem } from "../../api/contract";
import { clock } from "./model";
import { navigation } from "../../shell/navigation";
import { agent, go, kit, message, renderChat, resetChat, thread } from "./testkit";
import type { Kit } from "./testkit";

afterEach(resetChat);

function composer(name = "Wright"): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: `Message ${name}` }) as HTMLTextAreaElement;
}

async function type(text: string, name = "Wright"): Promise<void> {
  await act(async () => {
    fireEvent.change(composer(name), { target: { value: text } });
  });
}

async function send(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Send/ }));
  });
}

describe("composer", () => {
  it("sends POST /ask with agent wright", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    await renderChat(k);
    await type("What changed overnight?");
    await send();
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: "What changed overnight?", agent: "wright" });
    // A 202 clears the composer.
    await waitFor(() => expect(composer().value).toBe(""));
  });

  it("Enter sends and Shift+Enter does not", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    await renderChat(k);
    await type("line one");
    await act(async () => {
      fireEvent.keyDown(composer(), { key: "Enter", shiftKey: true });
    });
    expect(k.posted("POST /ask")).toHaveLength(0);
    await act(async () => {
      fireEvent.keyDown(composer(), { key: "Enter" });
    });
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
  });

  it("crew thread sends agent: pim", async () => {
    const k = kit({ threads: { pim: thread([]) } });
    await renderChat(k, "#/chat/pim");
    await type("Skip PR 12", "Pim");
    await send();
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    // Pim's one workspace is preselected and sent (AC2).
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: "Skip PR 12", agent: "pim", workspace: "~/work/a" });
  });

  it("workspace picker offers only listed workspaces", async () => {
    const k = kit({ threads: { pim: thread([]) } });
    await renderChat(k, "#/chat/pim");
    const picker = (await screen.findByRole("combobox", { name: "Workspace" })) as HTMLSelectElement;
    await waitFor(() => expect([...picker.options].map((o) => o.textContent)).toEqual(["No workspace", "~/work/a"]));
    expect(screen.queryAllByRole("textbox").map((t) => t.getAttribute("aria-label"))).toEqual(["Message Pim"]);
    // The sole workspace is preselected: choose "No workspace" first, so the first send checks that nothing is sent.
    await act(async () => {
      fireEvent.change(picker, { target: { value: "" } });
    });
    // A workspace not in the list cannot be chosen: the select keeps no such value, and nothing unlisted is sent.
    await act(async () => {
      fireEvent.change(picker, { target: { value: "~/elsewhere" } });
    });
    expect(picker.value).not.toBe("~/elsewhere");
    await type("one", "Pim");
    await send();
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: "one", agent: "pim" });

    await act(async () => {
      fireEvent.change(picker, { target: { value: "~/work/a" } });
    });
    await type("two", "Pim");
    await send();
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(2));
    expect(k.posted("POST /ask")[1]?.body).toEqual({ text: "two", agent: "pim", workspace: "~/work/a" });
  });

  it("a null workspace list offers only No workspace", async () => {
    const k = kit({ threads: { pim: thread([]) }, workspaces: { pim: null } });
    await renderChat(k, "#/chat/pim");
    await waitFor(() => expect(k.fake.requestsTo("GET /agents/:id")).toHaveLength(1));
    const picker = screen.getByRole("combobox", { name: "Workspace" }) as HTMLSelectElement;
    expect([...picker.options].map((o) => o.textContent)).toEqual(["No workspace"]);
  });

  it("Wright shows no workspace picker", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    await renderChat(k);
    await screen.findByTestId("chat-empty");
    expect(screen.queryByRole("combobox", { name: "Workspace" })).toBeNull();
    expect(k.fake.requestsTo("GET /agents/:id")).toHaveLength(0);
  });

  it("blank text cannot send", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    await renderChat(k);
    await act(async () => composer().focus());
    await send();
    await type("   \n  ");
    await send();
    await act(async () => {
      fireEvent.keyDown(composer(), { key: "Enter" });
    });
    expect(k.posted("POST /ask")).toHaveLength(0);
  });

  it("refusal keeps the typed text", async () => {
    const k = kit({ threads: { pim: thread([]) } });
    k.state.posts["POST /ask"] = () => ({ ok: false, status: 409, body: { error: "workspace_not_listed", message: "~/work/b is not one of pim's workspaces" } });
    await renderChat(k, "#/chat/pim");
    await type("Look at ~/work/b", "Pim");
    await send();
    const alert = await screen.findByRole("alert");
    // Phase 8 item 17c AC6: plain words, never the bare code, with the kernel's own words kept.
    expect(alert.textContent).not.toContain("workspace_not_listed");
    expect(alert.textContent).toContain("That workspace isn't one this agent may use");
    expect(alert.textContent).toContain("is not one of pim's workspaces");
    expect(composer("Pim").value).toBe("Look at ~/work/b");
  });

  it("a double Enter while the first ask is in flight sends once", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      release = done;
    });
    k.fake.route("POST /ask", async () => {
      await held;
      return { ok: true, status: 202, body: { message_id: 1, queue_id: 1 } };
    });
    await renderChat(k);
    await type("once only");
    await act(async () => {
      fireEvent.keyDown(composer(), { key: "Enter" });
      fireEvent.keyDown(composer(), { key: "Enter" });
    });
    await act(async () => release());
    await waitFor(() => expect(composer().value).toBe(""));
    expect(k.posted("POST /ask")).toHaveLength(1);
  });

  it("a 202 clears only the text it sent: what the owner typed while it was in flight stays; Send shows busy", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    let release: () => void = () => undefined;
    k.fake.route("POST /ask", async () => {
      await new Promise<void>((go) => {
        release = go;
      });
      return { ok: true, status: 202, body: { message_id: 1, queue_id: 1 } };
    });
    await renderChat(k);
    await type("first");
    await send();
    const button = screen.getByRole("button", { name: /^Send/ });
    expect(button.getAttribute("aria-busy")).toBe("true");
    await type("second, typed while the first was in flight");
    await act(async () => release());
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBeNull());
    expect(k.posted("POST /ask").map((r) => r.body)).toEqual([{ text: "first", agent: "wright" }]);
    expect(composer().value).toBe("second, typed while the first was in flight");
  });

  it("the composer holds at most 8000 characters", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    await renderChat(k);
    expect(composer().maxLength).toBe(8000);
  });
});

function picker(): HTMLSelectElement {
  return screen.getByRole("combobox", { name: "Workspace" }) as HTMLSelectElement;
}

/** Wait until the picker offers exactly `listed` (after "No workspace"), i.e. `GET /agents/:id` has answered. */
async function offered(listed: readonly string[]): Promise<void> {
  await waitFor(() => expect([...picker().options].map((o) => o.textContent)).toEqual(["No workspace", ...listed]));
}

async function choose(value: string): Promise<void> {
  await act(async () => {
    fireEvent.change(picker(), { target: { value } });
  });
}

/** Leave for Sessions and come back to `hash`: the thread, and its composer, unmount and mount again. */
async function awayAndBack(hash: string): Promise<void> {
  await go("#/sessions");
  await go(hash);
}

async function sendsWith(k: Kit, text: string, workspace: string | undefined): Promise<void> {
  const before = k.posted("POST /ask").length;
  await type(text, "Pim");
  await send();
  await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(before + 1));
  expect(k.posted("POST /ask")[before]?.body).toEqual({ text, agent: "pim", ...(workspace === undefined ? {} : { workspace }) });
}

describe("composer workspace memory", () => {
  const two = ["~/work/a", "~/work/b"];

  it("a chosen workspace survives going to Sessions and back, and the whole view unmounting (AC1)", async () => {
    const k = kit({ threads: { wright: thread([]), pim: thread([]) }, workspaces: { pim: [...two] } });
    const view = await renderChat(k, "#/chat/pim");
    await offered(two);
    await choose("~/work/b");
    await awayAndBack("#/chat/pim");
    await offered(two);
    expect(picker().value).toBe("~/work/b");
    await sendsWith(k, "after Sessions", "~/work/b");

    // Leaving the Chat screen unmounts it; the same bridge renders it again.
    view.unmount();
    await renderChat(k, "#/chat/pim");
    await offered(two);
    expect(picker().value).toBe("~/work/b");
    await sendsWith(k, "after unmount", "~/work/b");
  });

  it("a sole workspace is preselected; with two and no choice, No workspace is (AC2)", async () => {
    const one = kit({ threads: { pim: thread([]) } });
    await renderChat(one, "#/chat/pim");
    await offered(["~/work/a"]);
    expect(picker().value).toBe("~/work/a");
    resetChat();

    const k = kit({ threads: { pim: thread([]) }, workspaces: { pim: [...two] } });
    await renderChat(k, "#/chat/pim");
    await offered(two);
    expect(picker().value).toBe("");
    await sendsWith(k, "no choice", undefined);
  });

  it("a remembered workspace the list no longer has becomes No workspace, and stays so when listed again (AC3)", async () => {
    const k = kit({ threads: { wright: thread([]), pim: thread([]) }, workspaces: { pim: [...two] } });
    await renderChat(k, "#/chat/pim");
    await offered(two);
    await choose("~/work/b");

    k.state.workspaces.pim = ["~/work/a", "~/work/c"];
    await awayAndBack("#/chat/pim");
    await offered(["~/work/a", "~/work/c"]);
    expect(picker().value).toBe("");
    await sendsWith(k, "b is gone", undefined);

    k.state.workspaces.pim = [...two];
    await awayAndBack("#/chat/pim");
    await offered(two);
    expect(picker().value).toBe("");
  });

  it("a removed workspace with one other left shows No workspace, not the one left (AC3)", async () => {
    const k = kit({ threads: { wright: thread([]), pim: thread([]) }, workspaces: { pim: [...two] } });
    await renderChat(k, "#/chat/pim");
    await offered(two);
    await choose("~/work/b");

    k.state.workspaces.pim = ["~/work/a"];
    await awayAndBack("#/chat/pim");
    await offered(["~/work/a"]);
    expect(picker().value).toBe("");
    // Typing and sending re-render the composer after the list answered: still nothing sent.
    await sendsWith(k, "one left", undefined);
    expect(picker().value).toBe("");

    await awayAndBack("#/chat/pim");
    await offered(["~/work/a"]);
    expect(picker().value).toBe("");
  });

  it("an explicit No workspace sticks: a sole workspace is not preselected again (AC4)", async () => {
    const k = kit({ threads: { wright: thread([]), pim: thread([]) } });
    await renderChat(k, "#/chat/pim");
    await offered(["~/work/a"]);
    expect(picker().value).toBe("~/work/a");
    await choose("");

    await awayAndBack("#/chat/pim");
    await offered(["~/work/a"]);
    expect(picker().value).toBe("");
    await sendsWith(k, "none please", undefined);
  });

  it("the memory is per agent (AC5)", async () => {
    const k = kit({
      roster: [agent("wright"), agent("pim"), agent("quill")],
      threads: { wright: thread([]), pim: thread([]), quill: thread([]) },
      workspaces: { pim: [...two], quill: ["~/quill/x", "~/quill/y"] },
    });
    await renderChat(k, "#/chat/pim");
    await offered(two);
    await choose("~/work/b");

    await go("#/chat/quill");
    await screen.findByRole("textbox", { name: "Message Quill" });
    await offered(["~/quill/x", "~/quill/y"]);
    expect(picker().value).toBe("");

    await go("#/chat/pim");
    await offered(two);
    expect(picker().value).toBe("~/work/b");
  });

  it("a refused list does not drop the choice (AC5)", async () => {
    const k = kit({ threads: { wright: thread([]), pim: thread([]) }, workspaces: { pim: [...two] } });
    let refuse = false;
    k.fake.route("GET /agents/:id", () =>
      refuse
        ? { ok: false, status: 500, body: { error: "boom" } }
        : ok({ agent: agent("pim"), settings: { file: "", content: {}, error: null }, never: null, workspaces: [...two], memory: { dir: "", files: [] }, charter: {} }),
    );
    await renderChat(k, "#/chat/pim");
    await offered(two);
    await choose("~/work/b");

    refuse = true;
    await awayAndBack("#/chat/pim");
    await screen.findByText("Its workspaces couldn't be read: something failed inside the kernel.");
    expect(picker().value).toBe("");

    refuse = false;
    await awayAndBack("#/chat/pim");
    await offered(two);
    expect(picker().value).toBe("~/work/b");
    await sendsWith(k, "still b", "~/work/b");
  });
});

// Phase 8 item 17c: Reply and its strip (AC1, AC2), refusals in plain words (AC6).
describe("composer: Reply", () => {
  type Msg = Extract<ThreadItem, { type: "message" }>;
  const AT = "2026-10-22T08:04:00.000Z";
  const msg = (id: number, threadId: number, overrides: Partial<Msg> = {}): Msg => ({ ...message(id, { session_id: id + 100, updated_at: AT }), thread_id: threadId, continuation: null, session_title: null, ...overrides });
  const fig = (id: number, title: string): ThreadFigures => ({ id, agent: "wright", title, renamed: false, messages: 2, latest_reply_tokens: 900, summary_estimated_tokens: null });

  function replyKit(): Kit {
    const k = kit({ threads: { wright: thread([msg(4, 4, { reply_text: "Here is the plan.\nStep two" }), msg(8, 8, { reply_text: "Other topic." })], { threads: [fig(4, "Plan the release"), fig(8, "Other topic")] }) } });
    k.state.posts["POST /ask"] = (req) => {
      const body = req.body as { text: string; continues?: number };
      const current = k.state.threads.wright!;
      k.state.threads.wright = { ...current, items: [...current.items, msg(10, body.continues === undefined ? 10 : 4, { text: body.text, status: "queued", reply_text: null })] };
      return { ok: true, status: 202, body: { message_id: 10, queue_id: 10 } };
    };
    return k;
  }

  const replyButton = (): HTMLButtonElement => screen.getAllByRole("button", { name: /^Reply to Wright's message of/ })[0] as HTMLButtonElement;

  it("AC1: a Reply send carries continues and is drawn joined to that thread; a plain send carries none", async () => {
    const k = replyKit();
    await renderChat(k);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Reply to Wright's message of/ })).toHaveLength(2));
    await act(async () => {
      fireEvent.click(replyButton());
    });
    const strip = screen.getByRole("group", { name: "Reply" });
    expect(strip.textContent).toContain("Replying to: Here is the plan.");
    expect(strip.textContent).not.toContain("Step two");
    const field = screen.getByRole("textbox", { name: "Reply to Wright" }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    await act(async () => {
      fireEvent.change(field, { target: { value: "and then?" } });
    });
    await send();
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: "and then?", agent: "wright", continues: 4 });
    await waitFor(() => expect(screen.queryByRole("group", { name: "Reply" })).toBeNull());
    // Drawn on thread 4's rail, under its header, labelled as a reply.
    const label = await screen.findByText(`Reply to Wright · ${clock(AT)}`);
    const row = label.closest("li") as HTMLElement;
    expect(row.className).toContain("chat-thread-joined");
    expect(row.previousElementSibling?.getAttribute("data-item")).toBe("message:4");

    await type("A new topic");
    await send();
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(2));
    expect(k.posted("POST /ask")[1]?.body).toEqual({ text: "A new topic", agent: "wright" });
  });

  it("AC2: × and Esc close the strip, return focus to that message's Reply, and the next send has no continues", async () => {
    const k = replyKit();
    await renderChat(k);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Reply to Wright's message of/ })).toHaveLength(2));
    const reply = replyButton();
    await act(async () => {
      fireEvent.click(reply);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel reply" }));
    });
    expect(screen.queryByRole("group", { name: "Reply" })).toBeNull();
    expect(document.activeElement).toBe(reply);

    await act(async () => {
      fireEvent.click(reply);
    });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Reply to Wright" }), { key: "Escape" });
    });
    expect(screen.queryByRole("group", { name: "Reply" })).toBeNull();
    expect(document.activeElement).toBe(reply);

    await type("fresh");
    await send();
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: "fresh", agent: "wright" });
  });

  it("AC6: a continues_invalid refusal keeps the text and the strip, in plain words", async () => {
    const k = replyKit();
    k.state.posts["POST /ask"] = () => ({ ok: false, status: 409, body: { error: "continues_invalid", reason: "never_started", continues: 4 } });
    await renderChat(k);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Reply to Wright's message of/ })).toHaveLength(2));
    await act(async () => {
      fireEvent.click(replyButton());
    });
    await act(async () => {
      fireEvent.change(screen.getByRole("textbox", { name: "Reply to Wright" }), { target: { value: "keep me" } });
    });
    await send();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The message you replied to never had a session, so there is no conversation to continue. Nothing was sent; cancel the reply to send this as a new topic.");
    expect((screen.getByRole("textbox", { name: "Reply to Wright" }) as HTMLTextAreaElement).value).toBe("keep me");
    expect(screen.getByRole("group", { name: "Reply" })).toBeTruthy();
  });

  it("AC6: the kernel unreachable on send keeps the text, in plain words", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    k.state.posts["POST /ask"] = () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } });
    await renderChat(k);
    await type("still here");
    await send();
    expect((await screen.findByRole("alert")).textContent).toBe("The kernel didn't answer, so Studio can't tell if that worked. Look in the thread before you send it again. Your text is kept.");
    expect(composer().value).toBe("still here");
  });
});

describe("what the owner had open (D216)", () => {
  let stop: () => void = () => undefined;
  afterEach(() => stop());

  async function fromApproval(k: Kit, chat = "#/chat"): Promise<void> {
    window.history.pushState(null, "", "#/approvals");
    stop = navigation.install();
    navigation.name("Approval #12", undefined, { kind: "approval", id: 12 });
    window.history.pushState(null, "", chat);
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await renderChat(k, chat);
  }

  it("is shown before it is sent, and goes with the message", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    await fromApproval(k);
    expect(screen.getByTestId("chat-place").textContent).toBe("You had open: Approval #12");
    await type("explain this card");
    await send();
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: "explain this card", agent: "wright", place: { screen: "approvals", item: { kind: "approval", id: "12" } } });
  });

  it("removed, it is not sent and stays removed", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    await fromApproval(k);
    const remove = screen.getByRole("button", { name: "Don't tell Wright about Approval #12" });
    remove.focus();
    await act(async () => {
      fireEvent.click(remove);
    });
    expect(screen.queryByTestId("chat-place")).toBeNull();
    expect(document.activeElement).toBe(composer());
    for (const text of ["one", "two"]) {
      await type(text);
      await send();
    }
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(2));
    expect(k.posted("POST /ask").map((r) => r.body)).toEqual([
      { text: "one", agent: "wright" },
      { text: "two", agent: "wright" },
    ]);
  });

  it("is never offered or sent to a crew member", async () => {
    const k = kit({ threads: { pim: thread([]) }, workspaces: { pim: [] } });
    await fromApproval(k, "#/chat/pim");
    expect(screen.queryByTestId("chat-place")).toBeNull();
    await type("look", "Pim");
    await send();
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: "look", agent: "pim" });
  });

  it("the sent message says what Wright was told, and one without a place says nothing", async () => {
    const told = { ...message(1, { text: "explain this card" }), place: { screen: "approvals", item: { kind: "approval", id: "12" } } } as ThreadItem;
    const k = kit({ threads: { wright: thread([told, { ...message(2, { text: "hello" }), place: null } as ThreadItem]) } });
    await renderChat(k);
    const lines = await screen.findAllByTestId("chat-sent-place");
    expect(lines.map((l) => l.textContent)).toEqual(["Wright was told you had open: Approval #12"]);
  });
});

describe("Stop in the message box (D279)", () => {
  const running = (id: number, over: Partial<ReturnType<typeof message>> = {}) => message(id, { status: "running", session_id: 40 + id, text: `Question ${id}`, reply_text: null, ...over });
  const stopButton = (name = "Wright") => screen.queryByRole("button", { name: `Stop ${name}'s answer` });

  it("ends the session of the newest answer to the owner, once; then the thread says so and the chat goes on", async () => {
    const k = kit({ threads: { wright: thread([running(1), running(2)]) } });
    k.state.posts["POST /sessions/:id/stop"] = () => {
      k.state.threads.wright = thread([message(1, { reply_text: "One." }), running(2, { status: "failed", detail: "session_stopped: the session ended stopped without a reply" })]);
      return ok({ id: 42, status: "stopped", reason: "owner_stop" });
    };
    await renderChat(k);
    await waitFor(() => expect(stopButton()).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    const stop = stopButton() as HTMLElement;
    await act(async () => {
      fireEvent.click(stop);
      fireEvent.click(stop);
    });
    expect(k.posted("POST /sessions/:id/stop").map((r) => r.params)).toEqual([{ id: 42 }]);
    const line = await screen.findByText("Stopped before it finished.");
    expect(line.className).toBe("chat-state");
    await waitFor(() => expect(stopButton()).toBeNull());
    await type("Something else");
    await send();
    await waitFor(() => expect(k.posted("POST /ask").map((r) => r.body)).toEqual([{ text: "Something else", agent: "wright" }]));
  });

  it("the next message can be typed while it works, and Enter still sends it", async () => {
    const k = kit({ threads: { wright: thread([running(1)]) } });
    await renderChat(k);
    await waitFor(() => expect(composer().placeholder).toBe("Wright is working. Write your next message…"));
    await type("And this too");
    expect(screen.getByText("Enter sends this too, without stopping the answer.")).toBeTruthy();
    await act(async () => void fireEvent.keyDown(composer(), { key: "Enter" }));
    await waitFor(() => expect(k.posted("POST /ask").map((r) => r.body)).toEqual([{ text: "And this too", agent: "wright" }]));
    expect(k.posted("POST /sessions/:id/stop")).toEqual([]);
  });

  it("stops a crew member's answer in its own chat", async () => {
    const k = kit({ threads: { pim: thread([running(1, { agent: "pim" })]) } });
    k.state.posts["POST /sessions/:id/stop"] = () => ok({ id: 41, status: "stopped", reason: "owner_stop" });
    await renderChat(k, "#/chat/pim");
    await waitFor(() => expect(stopButton("Pim")).toBeTruthy());
    await act(async () => void fireEvent.click(stopButton("Pim") as HTMLElement));
    expect(k.posted("POST /sessions/:id/stop").map((r) => r.params)).toEqual([{ id: 41 }]);
  });

  it.each([
    ["waits in the queue", running(1, { status: "queued", session_id: null })],
    ["works on another agent's question", running(1, { from_agent: "pim", source: "agent:pim" })],
    ["works on a card's decision", running(1, { source: "approval:7" })],
  ])("shows no Stop while it %s", async (_, row) => {
    const k = kit({ threads: { wright: thread([row]) } });
    await renderChat(k);
    await screen.findByText("Wright is working on it");
    expect(stopButton()).toBeNull();
  });

  it("a Stop that couldn't be delivered says so and can be pressed again; one that came too late says nothing", async () => {
    const k = kit({ threads: { wright: thread([running(1)]) } });
    k.state.posts["POST /sessions/:id/stop"] = () => ({ ok: false, connection: "disconnected", message: "gone" }) as never;
    const view = await renderChat(k);
    await waitFor(() => expect(stopButton()).toBeTruthy());
    await act(async () => void fireEvent.click(stopButton() as HTMLElement));
    await waitFor(() => expect(view.container.querySelector(".chat-composer .chat-card-refusal")).toBeTruthy());
    expect(stopButton()?.getAttribute("aria-busy")).toBeNull();

    k.state.posts["POST /sessions/:id/stop"] = () => {
      k.state.threads.wright = thread([message(1, { reply_text: "Done after all." })]);
      return { ok: false, status: 409, body: { error: "not_running", status: "completed" } };
    };
    resetChat();
    const again = await renderChat(k);
    await waitFor(() => expect(stopButton()).toBeTruthy());
    await act(async () => void fireEvent.click(stopButton() as HTMLElement));
    await screen.findByText("Done after all.");
    expect(again.container.querySelector(".chat-composer .chat-card-refusal")).toBeNull();
  });

  it("shows no Talk where Studio can't talk", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    await renderChat(k);
    await act(async () => composer().focus());
    expect(screen.queryByRole("button", { name: "Talk" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });
});
