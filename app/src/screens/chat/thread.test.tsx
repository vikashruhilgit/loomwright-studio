// @vitest-environment jsdom
// Chat's thread: message states, the reply bubble, event cards, the inline
// approval at the end, inert untrusted text, paging back, routing, and the
// `#/chat?playbook=<id>` route that scrolls to a playbook's card.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MEMORY_ALWAYS_REFUSED, MEMORY_PROPOSAL_ACTION } from "../approvals/MemoryProposalCard";
import { SKILL_ALWAYS_REFUSED, SKILL_PROPOSAL_ACTION } from "../approvals/SkillProposalCard";
import { MERGE_ALWAYS_REFUSED, MERGE_APPROVAL_ACTION } from "../approvals/subject";
import { ALWAYS_INELIGIBLE } from "./cards";
import { GO_TO_REPLY, WRIGHT_ANSWERED, WorkspaceQuestion, askText, rememberSentReply, sentReplyFor } from "./CharterAsk";
import { messageUnfound, playbookCardHash, playbookFromHash } from "./model";
import { WRIGHT_EMPTY } from "./Thread";
import type { ThreadItem } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { liveStoreFor } from "../../store/react";
import { agent, approval, eventItem, kit, message, playbook, renderChat, resetChat, thread, trigger, go } from "./testkit";
import type { Kit } from "./testkit";

afterEach(resetChat);

const XSS_IMG = "<img src=x onerror=alert(1)>";
const XSS_LINK = "[x](javascript:alert(1))";

/** The feed's event_done: the store refetches every loaded thread. */
async function done(k: Kit): Promise<void> {
  await act(async () => {
    k.fake.emit({ type: "event", id: 1, at: new Date().toISOString(), kind: "event_done", session_id: null, task_id: null, payload: {} });
  });
}

function shown(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll("[data-item]")].map((el) => el.getAttribute("data-item"));
}

/** Focus a button the way a keyboard owner does, then press it. */
async function focusAndClick(button: HTMLElement): Promise<void> {
  await act(async () => {
    button.focus();
    fireEvent.click(button);
  });
}

async function click(name: string | RegExp): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

describe("thread", () => {
  it("reply bubble appears only when replied", async () => {
    const row = message(1, { status: "queued", text: "Summarise my day", reply_text: "Your day: three meetings." });
    const k = kit({ threads: { wright: thread([row]) } });
    await renderChat(k);
    await screen.findByText("Summarise my day");
    expect(screen.getByText("Wright is working on it")).toBeTruthy();
    expect(screen.queryByText("Your day: three meetings.")).toBeNull();

    // The row turns replied; the feed's event_done refetches every loaded thread.
    k.state.threads.wright = thread([{ ...row, status: "replied" }]);
    await act(async () => {
      k.fake.emit({ type: "event", id: 1, at: new Date().toISOString(), kind: "event_done", session_id: null, task_id: null, payload: {} });
    });
    expect(await screen.findByText("Your day: three meetings.")).toBeTruthy();
    expect(screen.queryByText("Wright is working on it")).toBeNull();
  });

  it("renders items oldest first, with event cards between messages", async () => {
    const k = kit({
      threads: { wright: thread([message(1, { text: "first" }), eventItem(2, "session_status", "Session 4 started"), message(3, { text: "second" })]) },
    });
    const view = await renderChat(k);
    await screen.findByText("second");
    const items = [...view.container.querySelectorAll("[data-item]")].map((el) => el.getAttribute("data-item"));
    expect(items).toEqual(["message:1", "event:2", "message:3"]);
    const line = screen.getByRole("status", { name: "" });
    expect(line.getAttribute("data-kind")).toBe("session");
    expect(line.textContent).toContain("Session 4 started");
  });

  it("a message from another agent is a quoted block, never the owner's words", async () => {
    const k = kit({ threads: { pim: thread([message(1, { agent: "pim", from_agent: "wright", source: "agent:wright", text: "Check PR 12" })]) } });
    const view = await renderChat(k, "#/chat/pim");
    await screen.findByText("Check PR 12");
    const quote = view.container.querySelector("blockquote.chat-quote");
    expect(quote?.textContent).toContain("From Wright, not from you");
    expect(view.container.querySelector('[data-from="user"]')).toBeNull();
  });

  describe("a question between two agents' chats (D273)", () => {
    const IVYS = { agent: "ivy", thread: 1, title: "Release notes" };
    const PIMS = { agent: "pim", thread: 2, title: "Nightly build" };
    const figures = (c: typeof IVYS) => ({ id: c.thread, agent: c.agent, title: c.title, renamed: false, messages: 2, latest_reply_tokens: null, summary_estimated_tokens: null });
    const ask = message(1, { agent: "ivy", text: "Write the notes", reply_text: "I'll ask Pim." });
    const question = { ...message(3, { agent: "pim", from_agent: "ivy", source: "agent:ivy", text: "Which fixes?", reply_text: "Two of them.", depth: 1 }), thread_id: 2, between: { asked_in: IVYS, into: PIMS, finished: null } };
    const answer = { ...message(4, { agent: "ivy", from_agent: "pim", source: "agent:pim", text: "Two of them.", reply_text: "The notes are ready.", reply_to: 3, depth: 1 }), thread_id: 1, between: { asked_in: null, into: null, finished: true } };
    const roster = [agent("wright"), agent("pim"), agent("ivy")];
    const open = async (who: string, items: readonly ThreadItem[], threads: ReturnType<typeof figures>[]) => {
      const view = await renderChat(kit({ roster, threads: { [who]: thread(items, { threads }) } }), `#/chat/${who}`);
      await waitFor(() => expect(view.container.querySelector("ol.chat-items")).not.toBeNull());
      return [...view.container.querySelectorAll<HTMLElement>("ol.chat-items > li")];
    };

    it("the asker's chat has one line saying where, with the question folded, and then the answer with who sent it", async () => {
      const li = await open("ivy", [{ ...ask, thread_id: 1 }, question, answer], [figures(IVYS)]);
      expect(li).toHaveLength(3);
      const line = li[1] as HTMLElement;
      expect(line.textContent).toMatch(/^Kernel · .*ivy asked pim in Nightly buildWhat ivy asked · answered /i);
      expect(line.querySelector("a")?.getAttribute("href")).toBe("#/chat/pim?reply=3");
      expect(line.querySelector("details")?.open).toBe(false);
      // It is on the asking thread's rail, and what the other one wrote can't be replied to from here.
      expect(line.className).toContain("chat-thread-joined");
      expect(within(line).queryByRole("button")).toBeNull();
      expect(li[2]?.querySelector("blockquote")?.textContent).toMatch(/^From pim, not from you · .*Two of them\.$/i);
      expect(li[2]?.querySelector('[data-from="user"]')).toBeNull();
    });

    it("the asked one's chat has the question with who asked and from where, and the reply says it went back", async () => {
      const li = await open("pim", [message(2, { agent: "pim", text: "Watch the build" }), question, answer].map((m) => ({ ...m, thread_id: m.id === 3 ? 2 : m.thread_id ?? m.id })), [figures(PIMS)]);
      // The answer is not shown a second time.
      expect(li).toHaveLength(2);
      const asked = li[1] as HTMLElement;
      expect(asked.querySelector("blockquote")?.textContent).toMatch(/^From ivy, not from you · .*Which fixes\?Asked in ivy's chat Release notes$/i);
      expect(asked.querySelector("blockquote a")?.getAttribute("href")).toBe("#/chat/ivy?reply=3");
      expect(asked.textContent).toMatch(/sent back to ivy/i);
    });

    it("says that a question waits, that work was not finished, and that Studio stopped them", async () => {
      const waiting = { ...question, status: "queued" as const, reply_text: null };
      const failed = { ...answer, text: "stopped", between: { ...answer.between, finished: false } };
      const li = await open("ivy", [waiting, failed, eventItem(9, "agent_chain_stopped", "Studio stopped ivy: 20 requests between agents in a row, with no word from you", { agent_id: "ivy" })], [figures(IVYS)]);
      const text = li.map((l) => l.textContent).join("\n");
      expect(text).toContain("Waiting for its turn: after what");
      expect(text).toMatch(/did not finish this:stopped.*is told that it isn't done\./i);
      expect(screen.getByTestId("chat-chain-stopped").textContent).toMatch(/20 requests between agents in a row, with no word from you\.Write here and .* can go on\./);
    });
  });

  it("pending approval inline at the end, Allow once approves once", async () => {
    const k = kit({ threads: { wright: thread([message(1), eventItem(2, "approval_requested", "Wright requested github_comment")], { pending_approvals: [approval(7)] }) } });
    const view = await renderChat(k);
    await screen.findByText("Post a comment (approval 7)");
    const list = view.container.querySelector("ol.chat-items");
    expect(list?.lastElementChild?.getAttribute("data-testid")).toBe("chat-pending-approval");
    await click(/^Allow once/);
    await waitFor(() => expect(k.posted("POST /approvals/:id/approve")).toHaveLength(1));
    const req = k.posted("POST /approvals/:id/approve")[0];
    expect(req?.params).toEqual({ id: 7 });
    expect(req?.body).toEqual({ decision: "once" });
  });

  it("Deny posts deny", async () => {
    const k = kit({ threads: { wright: thread([], { pending_approvals: [approval(7)] }) } });
    await renderChat(k);
    await screen.findByText("Post a comment (approval 7)");
    await click(/^Deny/);
    await waitFor(() => expect(k.posted("POST /approvals/:id/deny")).toHaveLength(1));
    expect(k.posted("POST /approvals/:id/deny")[0]?.params).toEqual({ id: 7 });
    expect(k.posted("POST /approvals/:id/approve")).toHaveLength(0);
  });

  it("AC14 (18d): a pending kernel_agent_update renders as the charter card, not the generic approval card", async () => {
    const display = ['Update crew member pim ("Pim"), settings sha256 3f9a1c07b2e4, proposed by Wright', "job: Read a PR (added)", "  - Read one pull request.", "enforced: never: none; tools: Read; bash prefixes: none"].join("\n");
    const k = kit({ threads: { wright: thread([message(1)], { pending_approvals: [approval(9, { action: "kernel_agent_update", payload: { tool: "mcp__kernel__kernel_agent_update", input: { id: "pim" } }, display })] }) } });
    const view = await renderChat(k);
    const card = await screen.findByRole("region", { name: "Card 9 · Drafted crew member" });
    expect(within(card).getByTestId("charter-job").querySelector(".badge")?.textContent).toBe("Adds");
    expect(view.container.querySelector(".eventcard-approval")).toBeNull();
  });

  it("another agent's approval is not shown", async () => {
    const k = kit({
      threads: {
        wright: thread([message(1)], {
          pending_approvals: [approval(8, { requesting_agent: "pim" }), approval(9, { requesting_agent: "pim", action: "kernel_agent_create", display: "charter for someone" })],
        }),
      },
    });
    await renderChat(k);
    await screen.findByText("answer 1");
    expect(screen.queryByText("Post a comment (approval 8)")).toBeNull();
    expect(screen.queryByText("charter for someone")).toBeNull();
    expect(screen.queryByTestId("chat-pending-approval")).toBeNull();
  });

  it("a card no playbook asked for has no Always; ⇧A says why and calls no route", async () => {
    const k = kit({ threads: { wright: thread([], { pending_approvals: [approval(7, { playbook: null })] }) } });
    await renderChat(k);
    await screen.findByText("Post a comment (approval 7)");
    expect(screen.queryByRole("button", { name: /^Always/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: /^Allow once/ }), { key: "A", shiftKey: true });
    expect((await screen.findByRole("alert")).textContent).toBe(ALWAYS_INELIGIBLE);
    expect(k.posted("POST /approvals/:id/approve")).toHaveLength(0);
  });

  it("409 always_not_supported shows the kernel's message", async () => {
    const k = kit({ threads: { wright: thread([], { pending_approvals: [approval(7, { playbook: { id: 3, slug: "pr-review", version: 1 } })] }) } });
    k.state.posts["POST /approvals/:id/approve"] = () => ({ ok: false, status: 409, body: { error: "always_not_supported", message: "This action can only be approved once." } });
    await renderChat(k);
    expect(await screen.findByText("Requested by playbook pr-review v1")).toBeTruthy();
    await click(/^Always/);
    expect((await screen.findByRole("alert")).textContent).toContain("This action can only be approved once.");
    expect(k.posted("POST /approvals/:id/approve")[0]?.body).toEqual({ decision: "always" });
    // The card stays.
    expect(screen.getByText("Post a comment (approval 7)")).toBeTruthy();
  });

  it("a merge approval from a playbook session offers no Always, and Shift+A sends nothing; a non-merge one keeps Always", async () => {
    const pb = { id: 3, slug: "pr-review", version: 1 };
    const merge = approval(7, {
      action: MERGE_APPROVAL_ACTION,
      playbook: pb,
      display: "Merge PR 12 (approval 7)",
      payload: { repo: "owner/repo", pr: 12, head_sha: "0123456789abcdef0123456789abcdef01234567" },
    });
    const k = kit({ threads: { wright: thread([], { pending_approvals: [merge, approval(8, { playbook: pb })] }) } });
    const view = await renderChat(k);
    await screen.findByText("Merge PR 12 (approval 7)");
    const mergeCard = view.container.querySelector('[data-approval="7"]') as HTMLElement;
    const otherCard = view.container.querySelector('[data-approval="8"]') as HTMLElement;
    expect(within(mergeCard).queryByRole("button", { name: /^Always/ })).toBeNull();
    expect(within(mergeCard).getByRole("button", { name: /^Allow once/ })).toBeTruthy();
    expect(within(mergeCard).getByRole("button", { name: /^Deny/ })).toBeTruthy();
    // The playbook is set, so only the merge guard stops ⇧A: nothing is sent, and the card says why.
    await act(async () => {
      fireEvent.keyDown(within(mergeCard).getByRole("group"), { key: "A", shiftKey: true });
    });
    expect(within(mergeCard).getByRole("alert").textContent).toBe(MERGE_ALWAYS_REFUSED);
    expect(k.posted("POST /approvals/:id/approve")).toHaveLength(0);
    // A non-merge approval from the same playbook keeps Always, and it sends.
    await act(async () => {
      fireEvent.click(within(otherCard).getByRole("button", { name: /^Always/ }));
    });
    await waitFor(() => expect(k.posted("POST /approvals/:id/approve")).toHaveLength(1));
    expect(k.posted("POST /approvals/:id/approve")[0]).toMatchObject({ params: { id: 8 }, body: { decision: "always" } });
  });

  it("a memory proposal from a playbook session offers no Always, and Shift+A sends nothing (wa-f)", async () => {
    const memory = approval(7, {
      action: MEMORY_PROPOSAL_ACTION,
      playbook: { id: 3, slug: "pr-review", version: 1 },
      display: "Add an entry to memory/wright/lessons.md (approval 7)",
      payload: { tool: `mcp__kernel__${MEMORY_PROPOSAL_ACTION}`, input: { file: "lessons", entry: "Run the tests first.", evidence: "seen twice", idempotency_key: "k1" } },
    });
    const k = kit({ threads: { wright: thread([], { pending_approvals: [memory] }) } });
    const view = await renderChat(k);
    await screen.findByText("Add an entry to memory/wright/lessons.md (approval 7)");
    const card = view.container.querySelector('[data-approval="7"]') as HTMLElement;
    expect(within(card).queryByRole("button", { name: /^Always/ })).toBeNull();
    expect(within(card).getByRole("button", { name: /^Allow once/ })).toBeTruthy();
    expect(within(card).getByRole("button", { name: /^Deny/ })).toBeTruthy();
    // The playbook is set, so only the memory guard stops ⇧A: nothing is sent, and the card says why.
    await act(async () => {
      fireEvent.keyDown(within(card).getByRole("group"), { key: "A", shiftKey: true });
    });
    expect(within(card).getByRole("alert").textContent).toBe(MEMORY_ALWAYS_REFUSED);
    expect(k.posted("POST /approvals/:id/approve")).toHaveLength(0);
  });

  it("a skill proposal from a playbook session offers no Always, and Shift+A sends nothing (D52)", async () => {
    const skill = approval(7, {
      action: SKILL_PROPOSAL_ACTION,
      playbook: { id: 3, slug: "pr-review", version: 1 },
      display: "Save the skill review-a-pr for wright (approval 7)",
      payload: { tool: `mcp__kernel__${SKILL_PROPOSAL_ACTION}`, input: { name: "review-a-pr", body: "# Review a PR\n", evidence: "seen twice", idempotency_key: "k1" } },
    });
    const k = kit({ threads: { wright: thread([], { pending_approvals: [skill] }) } });
    const view = await renderChat(k);
    await screen.findByText("Save the skill review-a-pr for wright (approval 7)");
    const card = view.container.querySelector('[data-approval="7"]') as HTMLElement;
    expect(within(card).queryByRole("button", { name: /^Always/ })).toBeNull();
    expect(within(card).getByRole("button", { name: /^Allow once/ })).toBeTruthy();
    expect(within(card).getByRole("button", { name: /^Deny/ })).toBeTruthy();
    // The playbook is set, so only the skill guard stops ⇧A: nothing is sent, and the card says why.
    await act(async () => {
      fireEvent.keyDown(within(card).getByRole("group"), { key: "A", shiftKey: true });
    });
    expect(within(card).getByRole("alert").textContent).toBe(SKILL_ALWAYS_REFUSED);
    expect(k.posted("POST /approvals/:id/approve")).toHaveLength(0);
  });

  it("HTML and javascript: links render inert", async () => {
    const k = kit({
      threads: {
        wright: thread([message(1, { text: XSS_LINK, reply_text: `${XSS_IMG} ${XSS_LINK}` }), eventItem(2, "playbook_created", `${XSS_IMG} ${XSS_LINK}`, {})], {
          pending_approvals: [
            approval(7, { display: `${XSS_IMG} ${XSS_LINK}` }),
            approval(9, {
              action: "kernel_agent_create",
              payload: { tool: "mcp__kernel__kernel_agent_create", input: { charter: { id: "x" } } },
              display: [`Create crew member x ("${XSS_IMG}", crab crew-teal), proposed by Wright`, `job: ${XSS_LINK}`, `  - ${XSS_IMG}`, "enforced: never: none; tools: Read; bash prefixes: none"].join("\n"),
            }),
          ],
        }),
      },
    });
    const view = await renderChat(k);
    await screen.findAllByText(new RegExp("onerror=alert"));
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(view.container.querySelectorAll("a")).toHaveLength(0);
    // Each surface shows the literal text.
    expect(view.container.textContent).toContain(XSS_IMG);
    expect(screen.getByRole("status", { name: "" }).textContent).toContain(XSS_IMG);
    // The charter card's parts (phase 8 item 18d): the head and the jobs, each as text.
    const charter = screen.getByRole("region", { name: "Card 9 · Drafted crew member" });
    expect(within(charter).getByTestId("charter-head").textContent).toBe(`Create crew member x ("${XSS_IMG}", crab crew-teal), proposed by Wright`);
    expect(within(charter).getByTestId("charter-job").textContent).toBe(`${XSS_LINK}Used for:${XSS_IMG}`);
  });

  it("a reply that never came, or was cut short, reads in plain words, without the kernel's code (D266)", async () => {
    const k = kit({
      threads: {
        wright: thread([
          message(1, { status: "failed", detail: "session_completed_without_reply: the session ended without saying anything", reply_text: null }),
          message(2, { status: "failed", detail: "session_cut_short: the answer was cut off at the model's length limit; what it wrote is in session #7", reply_text: null }),
        ]),
      },
    });
    const view = await renderChat(k);
    expect(await screen.findByText("the session ended without saying anything")).toBeTruthy();
    expect(view.container.querySelector('[data-message="1"] .chat-state')?.textContent).toBe("Failed: the session ended without saying anything");
    expect(view.container.querySelector('[data-message="2"] .chat-state')?.textContent).toBe("Failed: the answer was cut off at the model's length limit; what it wrote is in session #7");
  });

  it("failed shows the kernel's reason; parked row shows retry time", async () => {
    const k = kit({
      threads: {
        wright: thread([
          message(1, { status: "failed", detail: "session_failed: tool crashed", reply_text: null }),
          message(2, { status: "parked", detail: "admission_refused: cap; retry at 2026-10-22T09:00:00.000Z", reply_text: null }),
          message(3, { status: "parked", detail: "admission_refused: cap; retry time unknown", reply_text: null }),
          message(4, { status: "parked", detail: "project_busy: Waits for a Loomwright run (session 7) to finish.; retry at 2026-10-22T09:00:00.000Z", reply_text: null }),
        ]),
      },
    });
    const view = await renderChat(k);
    expect(await screen.findByText("session_failed: tool crashed")).toBeTruthy();
    const parked = view.container.querySelector('[data-message="2"] .chat-state');
    expect(parked?.textContent).toMatch(/^Paused: retries at /);
    expect(parked?.querySelector("time")?.getAttribute("dateTime")).toBe("2026-10-22T09:00:00.000Z");
    expect(view.container.querySelector('[data-message="3"] .chat-state')?.textContent).toBe("Paused: retry time unknown");
    expect(view.container.querySelector('[data-message="4"] .chat-state')?.textContent).toBe("Waits for a Loomwright run (session 7) to finish.");
  });

  it("Load earlier sends before and prepends", async () => {
    const k = kit({
      threads: { wright: thread([message(5, { text: "newer" })], { next_before: "cursor-1" }) },
      pages: { "wright cursor-1": thread([message(2, { text: "older" })], { next_before: null }) },
    });
    const view = await renderChat(k);
    await screen.findByText("newer");
    await click(/^Load earlier/);
    await screen.findByText("older");
    const page = k.fake.requestsTo("GET /threads/:agent").find((r) => r.req.query?.before !== undefined);
    expect(page?.req.params).toEqual({ agent: "wright" });
    expect(page?.req.query).toEqual({ before: "cursor-1" });
    const items = [...view.container.querySelectorAll("[data-item]")].map((el) => el.getAttribute("data-item"));
    expect(items).toEqual(["message:2", "message:5"]);
    // The older page was the last: the button goes.
    expect(screen.queryByRole("button", { name: /^Load earlier/ })).toBeNull();
  });

  it("after Load earlier, an item that slides off the live first page stays in view", async () => {
    const k = kit({
      threads: { wright: thread([message(2, { text: "two" }), message(3, { text: "three" })], { next_before: "c1" }) },
      pages: { "wright c1": thread([message(1, { text: "one" })], { next_before: null }) },
    });
    const view = await renderChat(k);
    await screen.findByText("three");
    await click(/^Load earlier/);
    await screen.findByText("one");
    expect(shown(view.container)).toEqual(["message:1", "message:2", "message:3"]);
    // One new item: the live page (two items) now starts at 3, so 2 is in neither page.
    k.state.threads.wright = thread([message(3, { text: "three" }), message(4, { text: "four" })], { next_before: "c2" });
    await done(k);
    await screen.findByText("four");
    expect(shown(view.container)).toEqual(["message:1", "message:2", "message:3", "message:4"]);
  });

  it("an item that slides off the live page while the first Load earlier is in flight stays in view", async () => {
    const k = kit({ threads: { wright: thread([message(2, { text: "two" }), message(3, { text: "three" })], { next_before: "c1" }) } });
    let release: () => void = () => undefined;
    const held = new Promise<void>((go) => {
      release = go;
    });
    k.fake.route("GET /threads/:agent", async (req) => {
      if (req.query?.before === undefined) return ok(k.state.threads.wright);
      await held;
      return ok(thread([message(1, { text: "one" })], { next_before: null }));
    });
    const view = await renderChat(k);
    await screen.findByText("three");
    await click(/^Load earlier/);
    // The live page moves on while the page is held: 2 leaves it before any older page is loaded.
    k.state.threads.wright = thread([message(3, { text: "three" }), message(4, { text: "four" })], { next_before: "c2" });
    await done(k);
    await screen.findByText("four");
    await act(async () => release());
    await screen.findByText("one");
    expect(shown(view.container)).toEqual(["message:1", "message:2", "message:3", "message:4"]);
    // The page was the last: nothing else reaches 2, so it must be kept, and kept once.
    expect(screen.queryByRole("button", { name: /^Load earlier/ })).toBeNull();
    await done(k);
    expect(shown(view.container)).toEqual(["message:1", "message:2", "message:3", "message:4"]);
  });

  it("a card keeps its refusal and its in-flight guard across Load earlier", async () => {
    const k = kit({
      threads: { wright: thread([eventItem(10, "playbook_created", "Playbook pb-3 created", { playbook_id: 3 })], { next_before: "c1" }) },
      pages: { "wright c1": thread([message(1, { text: "older" })], { next_before: null }) },
      playbooks: [playbook(3)],
    });
    k.state.posts["POST /playbooks/:id/off"] = () => ({ ok: false, status: 409, body: { error: "not_enabled", message: "pb-3 is disabled" } });
    let release: () => void = () => undefined;
    k.fake.route("POST /playbooks/:id/run", async () => {
      await new Promise<void>((go) => {
        release = go;
      });
      return { ok: true, status: 200, body: {} };
    });
    await renderChat(k);
    const card = await screen.findByRole("region", { name: "Playbook pb-3" });
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: /^Turn off/ }));
    });
    expect((await within(card).findByRole("alert")).textContent).toBe("pb-3 is disabled. Nothing was changed.");
    // A Run now in flight when the older page lands.
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: /^Run now/ }));
    });
    expect(k.posted("POST /playbooks/:id/run")).toHaveLength(1);
    await click(/^Load earlier/);
    await screen.findByText("older");
    // The same card, not a remount: its refusal is still there and its guard still holds.
    expect(screen.getByRole("region", { name: "Playbook pb-3" })).toBe(card);
    expect(within(card).getByRole("alert").textContent).toBe("pb-3 is disabled. Nothing was changed.");
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: /^Run now/ }));
    });
    expect(k.posted("POST /playbooks/:id/run")).toHaveLength(1);
    await act(async () => release());
  });

  it("the last Load earlier moves focus to the thread, not <body>", async () => {
    const k = kit({
      threads: { wright: thread([message(5, { text: "newer" })], { next_before: "cursor-1" }) },
      pages: { "wright cursor-1": thread([message(2, { text: "older" })], { next_before: null }) },
    });
    const view = await renderChat(k);
    await screen.findByText("newer");
    await focusAndClick(screen.getByRole("button", { name: /^Load earlier/ }));
    await screen.findByText("older");
    expect(screen.queryByRole("button", { name: /^Load earlier/ })).toBeNull();
    expect(document.activeElement).toBe(view.container.querySelector("ol.chat-items"));
  });

  it("two Load earlier clicks in one tick send the cursor once", async () => {
    const k = kit({
      threads: { wright: thread([message(5, { text: "newer" })], { next_before: "cursor-1" }) },
      pages: { "wright cursor-1": thread([message(2, { text: "older" })], { next_before: null }) },
    });
    await renderChat(k);
    await screen.findByText("newer");
    const button = screen.getByRole("button", { name: /^Load earlier/ });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await screen.findByText("older");
    expect(k.fake.requestsTo("GET /threads/:agent").filter((r) => r.req.query?.before !== undefined)).toHaveLength(1);
  });

  it("a decided approval's card hands focus to the next pending card, then to the composer", async () => {
    const k = kit({ threads: { wright: thread([message(1)], { pending_approvals: [approval(7), approval(8)] }) } });
    k.state.posts["POST /approvals/:id/approve"] = (req) => {
      const left = (k.state.threads.wright?.pending_approvals ?? []).filter((a) => a.id !== req.params?.id);
      k.state.threads.wright = thread([message(1)], { pending_approvals: left });
      return { ok: true, status: 200, body: {} };
    };
    const view = await renderChat(k);
    await screen.findByText("Post a comment (approval 8)");
    const card = (id: number) => view.container.querySelector(`[data-approval="${id}"]`) as HTMLElement;
    await focusAndClick(within(card(7)).getByRole("button", { name: /^Allow once/ }));
    await waitFor(() => expect(screen.queryByText("Post a comment (approval 7)")).toBeNull());
    expect(document.activeElement).toBe(within(card(8)).getByRole("button", { name: /^Allow once/ }));
    await focusAndClick(within(card(8)).getByRole("button", { name: /^Allow once/ }));
    await waitFor(() => expect(screen.queryByTestId("chat-pending-approval")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message Wright" }));
  });

  it("a Set's playbook_updated moves the playbook card after it, the same card, with Set still focused", async () => {
    const created = eventItem(10, "playbook_created", "Playbook pb-3 created", { playbook_id: 3 });
    const later = message(11, { text: "later" });
    const k = kit({ threads: { wright: thread([created, later]) }, playbooks: [playbook(3)] });
    // As the kernel does: every Set writes playbook_updated, so the card moves after the new event.
    k.state.posts["POST /playbooks/:id/set"] = () => {
      k.state.playbooks = [playbook(3, { priority: "high", priority_set_by: "owner" })];
      k.state.threads.wright = thread([created, later, eventItem(12, "playbook_updated", "Playbook pb-3 updated", { playbook_id: 3 })]);
      return ok({});
    };
    const view = await renderChat(k);
    const card = await screen.findByRole("region", { name: "Playbook pb-3" });
    // The row path from the keyboard: Edit priority, high, Set priority.
    await focusAndClick(within(card).getByRole("button", { name: "Edit priority" }));
    await act(async () => {
      fireEvent.change(within(card).getByRole("combobox", { name: "New priority" }), { target: { value: "high" } });
    });
    await focusAndClick(within(card).getByRole("button", { name: "Set priority" }));
    await waitFor(() => expect(k.posted("POST /playbooks/:id/set").map((r) => r.body)).toEqual([{ field: "priority", value: "high" }]));
    await done(k);
    await screen.findByText("Playbook pb-3 updated");
    // Moved, not remounted: a remount would drop the focused button and send focus to the composer.
    expect(view.container.querySelector('[data-item="event:12"] + li')?.contains(card)).toBe(true);
    expect(screen.getByRole("region", { name: "Playbook pb-3" })).toBe(card);
    expect(document.activeElement).toBe(within(card).getByRole("button", { name: "Edit priority" }));
  });

  it("Turn off keeps the card: disabled, no Run now or Turn off, the Turn on gap, every row's Edit, and its trigger card", async () => {
    const k = kit({
      threads: { wright: thread([eventItem(10, "playbook_created", "Playbook pb-3 created", { playbook_id: 3 })]) },
      playbooks: [playbook(3, { trigger_id: 5 })],
      triggers: [trigger(5)],
    });
    // As the kernel does: off turns the playbook disabled, and `GET /playbooks?all=1` still lists it.
    k.state.posts["POST /playbooks/:id/off"] = () => {
      k.state.playbooks = [playbook(3, { trigger_id: 5, status: "disabled" })];
      return ok({});
    };
    await renderChat(k);
    const card = await screen.findByRole("region", { name: "Playbook pb-3" });
    expect(card.textContent).not.toContain("Turn on: not available from the kernel");
    await focusAndClick(within(card).getByRole("button", { name: /^Turn off/ }));
    await waitFor(() => expect(card.querySelector(".chat-card-head")?.textContent).toContain("disabled"));
    // The focused Turn off unmounted: focus stays on the card (its first row's Edit), not the composer.
    expect(document.activeElement).toBe(within(card).getByRole("button", { name: "Edit dedupe key" }));
    expect(k.posted("POST /playbooks/:id/off").map((r) => r.params)).toEqual([{ id: 3 }]);
    expect(screen.getByRole("region", { name: "Playbook pb-3" })).toBe(card);
    expect(within(card).queryByRole("button", { name: /^Run now/ })).toBeNull();
    expect(within(card).queryByRole("button", { name: /^Turn off/ })).toBeNull();
    expect(card.textContent).toContain("Turn on: not available from the kernel");
    expect(within(card).queryByRole("button", { name: /^Turn on/ })).toBeNull();
    for (const row of ["dedupe key", "priority", "model", "token limit per day"]) expect(within(card).getByRole("button", { name: `Edit ${row}` })).toBeTruthy();
    const nested = within(card).getByRole("region", { name: "Trigger 5" });
    expect(within(nested).getAllByRole("button").map((b) => b.textContent)).toEqual(["On", "Off"]);
    for (const read of k.fake.requestsTo("GET /playbooks")) expect(read.req.query).toEqual({ all: "1" });
  });

  it("Turn off with the dedupe key editor open leaves focus in the card, on that editor's field, not the composer", async () => {
    const k = kit({
      threads: { wright: thread([eventItem(10, "playbook_created", "Playbook pb-3 created", { playbook_id: 3 })]) },
      playbooks: [playbook(3, { trigger_id: 5 })],
      triggers: [trigger(5)],
    });
    k.state.posts["POST /playbooks/:id/off"] = () => {
      k.state.playbooks = [playbook(3, { trigger_id: 5, status: "disabled" })];
      return ok({});
    };
    await renderChat(k);
    const card = await screen.findByRole("region", { name: "Playbook pb-3" });
    await focusAndClick(within(card).getByRole("button", { name: "Edit dedupe key" }));
    await focusAndClick(within(card).getByRole("button", { name: /^Turn off/ }));
    await waitFor(() => expect(card.querySelector(".chat-card-head")?.textContent).toContain("disabled"));
    expect(document.activeElement).toBe(within(card).getByRole("textbox", { name: "New dedupe key" }));
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Message Wright" }));
  });

  /**
   * Turn off whose answer is held: the kernel has already disabled the playbook, and the feed's
   * playbook_disabled refetches the list, which lands before the POST answers.
   */
  async function offAnsweredAfterTheList(withEditor: boolean): Promise<{ readonly k: Kit; readonly card: HTMLElement; readonly release: () => Promise<void> }> {
    const k = kit({
      threads: { wright: thread([eventItem(10, "playbook_created", "Playbook pb-3 created", { playbook_id: 3 })]) },
      playbooks: [playbook(3, { trigger_id: 5 })],
      triggers: [trigger(5)],
    });
    let answer: () => void = () => undefined;
    k.fake.route("POST /playbooks/:id/off", async () => {
      k.state.playbooks = [playbook(3, { trigger_id: 5, status: "disabled" })];
      await new Promise<void>((go) => {
        answer = go;
      });
      return ok({});
    });
    await renderChat(k);
    const card = await screen.findByRole("region", { name: "Playbook pb-3" });
    if (withEditor) await focusAndClick(within(card).getByRole("button", { name: "Edit dedupe key" }));
    await focusAndClick(within(card).getByRole("button", { name: /^Turn off/ }));
    await act(async () => {
      k.fake.emit({ type: "event", id: 2, at: new Date().toISOString(), kind: "playbook_disabled", session_id: null, task_id: null, payload: {} });
    });
    await waitFor(() => expect(card.querySelector(".chat-card-head")?.textContent).toContain("disabled"));
    // The list landed first: Turn off is gone while its write is still pending.
    expect(within(card).queryByRole("button", { name: /^Turn off/ })).toBeNull();
    return { k, card, release: async () => act(async () => answer()) };
  }

  it("Turn off whose refetched disabled list lands before the off answer still leaves focus on the card's first Edit", async () => {
    const { k, card, release } = await offAnsweredAfterTheList(false);
    const edit = within(card).getByRole("button", { name: "Edit dedupe key" });
    expect(document.activeElement).toBe(edit);
    await release();
    await waitFor(() => expect(k.posted("POST /playbooks/:id/off")).toHaveLength(1));
    expect(document.activeElement).toBe(within(card).getByRole("button", { name: "Edit dedupe key" }));
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Message Wright" }));
    expect(within(card).queryByRole("alert")).toBeNull();
  });

  it("Turn off whose refetched disabled list lands before the off answer, with the dedupe key editor open, leaves focus on its field", async () => {
    const { card, release } = await offAnsweredAfterTheList(true);
    expect(document.activeElement).toBe(within(card).getByRole("textbox", { name: "New dedupe key" }));
    await release();
    expect(document.activeElement).toBe(within(card).getByRole("textbox", { name: "New dedupe key" }));
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Message Wright" }));
  });

  it("a disabled playbook's row Set still posts (the kernel keeps it disabled)", async () => {
    const k = kit({ threads: { wright: thread([eventItem(10, "playbook_created", "created", { playbook_id: 3 })]) }, playbooks: [playbook(3, { status: "disabled" })] });
    await renderChat(k);
    const card = await screen.findByRole("region", { name: "Playbook pb-3" });
    await focusAndClick(within(card).getByRole("button", { name: "Edit priority" }));
    await focusAndClick(within(card).getByRole("button", { name: "Set priority" }));
    await waitFor(() => expect(k.posted("POST /playbooks/:id/set").map((r) => r.body)).toEqual([{ field: "priority", value: "normal" }]));
  });

  it("what came of a browser task is the kernel's card, with the report closed and as plain text, never the owner's bubble", async () => {
    const told = message(1, { source: "browser:7", text: `Browser task 7 is done, after 3 pages. Its report:\n\nPassports: valid.\n\n${XSS_IMG}`, reply_text: "Your passport is fine." });
    const cut = message(2, { source: "browser:8", text: "Browser task 8 is over, after 1 page. The owner stopped it.", reply_text: "You stopped me." });
    const k = kit({ threads: { wright: thread([told, cut]) } });
    const view = await renderChat(k);
    await screen.findByText("Your passport is fine.");
    const [done, stopped] = screen.getAllByRole("region", { name: "Browser task" });
    expect(done?.textContent).toContain("Browser task 7 is done, after 3 pages.");
    const report = done?.querySelector("details");
    expect(report?.open).toBe(false);
    expect(report?.querySelector("p")?.textContent).toBe(`Passports: valid.\n\n${XSS_IMG}`);
    expect(stopped?.querySelector("details")).toBeNull();
    expect(view.container.querySelector("img[src=x]")).toBeNull();
    expect(screen.queryByText("You")).toBeNull();
  });

  it("a page's address that the owner sent says that Wright reads it, with no empty answer and nothing to reply to (D296)", async () => {
    const k = kit({ threads: { wright: thread([message(1, { text: "When is it open?", detail: "page_sent: https://harbourbooks.example/", session_id: null, reply_text: null })], { threads: [{ thread_id: 1, agent: "wright", title: "When is it open?", renamed: false, messages: 1 }] as never }) } });
    let status = "running";
    k.fake.route("GET /browser/tasks", () => ok({ running: status === "running" ? 7 : null, tasks: [{ id: 7, agent: "wright", asked_message: 1, status }] }));
    const view = await renderChat(k);
    await screen.findByText("Wright is reading the page");
    const head = (): string => document.querySelector(".chat-titlerow")?.textContent ?? "";
    expect(head()).toContain("working");
    status = "failed";
    act(() => liveStoreFor(k.fake.bridge).refetch("browserTasks"));
    await screen.findByText("This address went to Wright, to open in its own page, signed out.");
    expect(head()).toContain("idle");
    expect(screen.getByText("You")).not.toBeNull();
    expect(view.container.textContent).toContain("https://harbourbooks.example/");
    expect(view.container.textContent).not.toContain("page_sent");
    expect(view.container.querySelectorAll('[data-message="1"] .chat-bubble').length).toBeLessThanOrEqual(1);
    expect(screen.queryByRole("button", { name: /^Reply/ })).toBeNull();
  });

  it("a page's text that the owner sent is told by its site and size, and what came of it says you (D299)", async () => {
    const k = kit({ threads: { wright: thread([message(1, { text: "When is it open?", detail: "page_read_cut: 10412 harbourbooks.example", session_id: null, reply_text: null }), message(2, { source: "browser:7", text: "Browser task 7 is done. It read the page the owner sent. Its report:\n\nFrom 9 to 2.", reply_text: "From 9 to 2." })]) } });
    k.fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [{ id: 7, agent: "wright", asked_message: 1, status: "done" }] }));
    const view = await renderChat(k);
    await screen.findByText("Wright was given the text of the page. Studio keeps only the site and the number of words. The page was very long, so only its beginning went.");
    expect(view.container.textContent).toContain("With the text of a page on harbourbooks.example, about 10,400 words");
    expect(view.container.textContent).toContain("Browser task 7 is done. It read the page you sent.");
    expect(view.container.textContent).not.toContain("page_read");
  });

  it("parts of a page that the owner sent are told by their number and the site (D302)", async () => {
    const k = kit({ threads: { wright: thread([message(1, { text: "When is it open?", detail: "page_parts: 2 1 harbourbooks.example", session_id: null, reply_text: null }), message(2, { source: "browser:7", text: "Browser task 7 is done. It read what the owner sent of a page. Its report:\n\nFrom 9 to 2.", reply_text: "From 9 to 2." })]) } });
    k.fake.route("GET /browser/tasks", () => ok({ running: null, tasks: [{ id: 7, agent: "wright", asked_message: 1, status: "done" }] }));
    const view = await renderChat(k);
    await screen.findByText("Wright was given what you picked. Studio keeps only how many there were and the site.");
    expect(view.container.textContent).toContain("With 2 parts and 1 distance of a page on harbourbooks.example");
    expect(view.container.textContent).toContain("Browser task 7 is done. It read what you sent of a page.");
    expect(view.container.textContent).not.toContain("page_parts");
  });

  it("a kernel approval decision (source approval:<id>) renders as the kernel's card, never the owner's bubble", async () => {
    const decision = message(1, { source: "approval:6", text: "approved approval 6: github_comment.", reply_text: "Posted the review." });
    const k = kit({ threads: { wright: thread([decision]) } });
    const view = await renderChat(k);
    const card = await screen.findByRole("region", { name: "Card 6 · Kernel decision" });
    expect(card.textContent).toContain("Kernel");
    expect(within(card).getByText("approved approval 6: github_comment.")).toBeTruthy();
    expect(view.container.querySelector('[data-message="1"] [data-from="user"]')).toBeNull();
    expect(within(view.container.querySelector('[data-message="1"]') as HTMLElement).queryByText("You")).toBeNull();
    // The agent's reply under it renders as today.
    expect(screen.getByText("Posted the review.")).toBeTruthy();
  });

  it("an ask stays the owner's bubble, even one whose text reads like a decision", async () => {
    const k = kit({ threads: { wright: thread([message(1, { source: "ask", text: "Summarise my day" }), message(2, { source: "ask", text: "approved approval 6: looks like the kernel" })]) } });
    const view = await renderChat(k);
    await screen.findByText("approved approval 6: looks like the kernel");
    expect(view.container.querySelectorAll('[data-message] [data-from="user"]')).toHaveLength(2);
    expect(screen.queryByRole("region", { name: /Kernel decision$/ })).toBeNull();
    expect(view.container.querySelector(".chat-kernel")).toBeNull();
  });

  it("a decision's text is inert: markup in it stays text", async () => {
    const k = kit({ threads: { wright: thread([message(1, { source: "approval:6", text: `denied approval 6: ${XSS_IMG}` })]) } });
    const view = await renderChat(k);
    const card = await screen.findByRole("region", { name: "Card 6 · Kernel decision" });
    expect(card.textContent).toContain(XSS_IMG);
    expect(view.container.querySelector("img")).toBeNull();
  });

  it("the triggers resource asks GET /triggers with all=1, so an off or spent trigger still has its card", async () => {
    const k = kit({ threads: { wright: thread([eventItem(1, "trigger_registered", "Trigger 5 registered", { trigger_id: 5 })]) }, triggers: [trigger(5, { kind: "once", enabled: false })] });
    await renderChat(k);
    await screen.findByRole("region", { name: "Trigger 5" });
    const reads = k.fake.requestsTo("GET /triggers");
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) expect(read.req.query).toEqual({ all: "1" });
  });

  it("a registered trigger that never fired has its card under the registered line: schedule, next fire, on, On and Off", async () => {
    const at = "2026-10-22T17:00:00.000Z";
    const k = kit({
      threads: { wright: thread([message(1, { text: "Remind me at 17:00" }), eventItem(2, "trigger_registered", "Trigger 5 registered", { trigger_id: 5 }), message(3, { text: "later" })]) },
      triggers: [trigger(5, { kind: "once", spec: { at }, next_fire_at: at })],
    });
    const view = await renderChat(k);
    const card = await screen.findByRole("region", { name: "Trigger 5" });
    expect(card.closest("li")?.previousElementSibling?.getAttribute("data-item")).toBe("event:2");
    // The registered line reads as a playbook line, as a fired one does.
    expect(view.container.querySelector('[data-item="event:2"] [data-kind]')?.getAttribute("data-kind")).toBe("playbook");
    expect(view.container.querySelector('[data-item="event:2"]')?.textContent).toContain("Trigger 5 registered");
    expect(card.getAttribute("data-state")).toBe("on");
    expect(card.querySelector('[data-field="Schedule"]')?.textContent).toMatch(/^once at /);
    expect(card.querySelector('[data-field="Next fire"] time')?.getAttribute("dateTime")).toBe(at);
    expect(within(card).getAllByRole("button").map((b) => b.textContent)).toEqual(["On", "Off"]);
  });

  it("a cron trigger registered once and fired three times has one card, directly after the third firing", async () => {
    const k = kit({
      threads: {
        wright: thread([
          eventItem(1, "trigger_registered", "Trigger 5 registered", { trigger_id: 5 }),
          eventItem(2, "trigger_fired", "Trigger 5 fired (wake)", { trigger_id: 5 }),
          message(3),
          eventItem(4, "trigger_fired", "Trigger 5 fired (wake)", { trigger_id: 5 }),
          eventItem(5, "trigger_fired", "Trigger 5 fired (wake)", { trigger_id: 5 }),
          message(6),
        ]),
      },
      triggers: [trigger(5)],
    });
    const view = await renderChat(k);
    const card = await screen.findByRole("region", { name: "Trigger 5" });
    expect(view.container.querySelectorAll('[data-trigger="5"]')).toHaveLength(1);
    expect(card.closest("li")?.previousElementSibling?.getAttribute("data-item")).toBe("event:5");
  });

  it("a row turning replied keeps the end in view when the owner was at the end", async () => {
    const row = message(1, { status: "queued", reply_text: null });
    const k = kit({ threads: { wright: thread([row]) } });
    const view = await renderChat(k);
    await screen.findByText("Wright is working on it");
    const scroller = view.container.querySelector(".chat-scroll") as HTMLElement;
    let height = 300;
    const pins: number[] = [];
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => 0, set: (v: number) => pins.push(v) });
    // Same item count: only the row's status (and its height) changes.
    height = 520;
    k.state.threads.wright = thread([{ ...row, status: "replied", reply_text: "A long reply." }]);
    await done(k);
    await screen.findByText("A long reply.");
    expect(pins).toContain(520);
  });

  // Live 2026-12-25 (card 374): a new card landed about 500px below the view. The composer's workspace line arrived just
  // after the thread opened, so the thread's box shrank by 18px before the scroll event of the app's own scroll to the
  // end fired; that event then read "18px from the end" as the owner scrolling away.
  describe("following the end while the composer below changes height", () => {
    /** The thread's box with a real geometry: `scrollTop` is clamped, as the browser clamps it. */
    async function opened() {
      let resized: () => void = () => undefined;
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            resized = callback;
          }
          observe(): void {}
          disconnect(): void {}
        },
      );
      const k = kit({ threads: { wright: thread([message(1)]) } });
      const view = await renderChat(k);
      await screen.findByText("answer 1");
      const el = view.container.querySelector(".chat-scroll") as HTMLElement;
      const box = { content: 1580, height: 520, top: 0 };
      Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => box.content });
      Object.defineProperty(el, "clientHeight", { configurable: true, get: () => box.height });
      Object.defineProperty(el, "scrollTop", { configurable: true, get: () => box.top, set: (v: number) => (box.top = Math.max(0, Math.min(v, box.content - box.height))) });
      const item = async (id: number): Promise<void> => {
        k.state.threads.wright = thread(Array.from({ length: id }, (_, i) => message(i + 1)));
        await act(async () => k.fake.emit({ type: "event", id, at: new Date().toISOString(), kind: "event_done", session_id: null, task_id: null, payload: {} }));
        await screen.findByText(`answer ${id}`);
      };
      await item(2);
      expect(box.top).toBe(1060);
      const card = async (): Promise<void> => {
        box.content += 530;
        k.state.threads.wright = thread([message(1), message(2)], { pending_approvals: [approval(9)] });
        await act(async () => k.fake.emit({ type: "event", id: 9, at: new Date().toISOString(), kind: "approval_requested", session_id: null, task_id: null, payload: {} }));
        await screen.findByTestId("chat-pending-approval");
      };
      return { box, el, card, resize: () => act(() => resized()) };
    }
    const gap = (box: { content: number; height: number; top: number }): number => box.content - box.top - box.height;
    afterEach(() => vi.unstubAllGlobals());

    for (const px of [18, 22, 60]) {
      it(`a box ${px}px shorter before the app's own scroll event still shows the next card`, async () => {
        const { box, el, card } = await opened();
        box.height -= px;
        fireEvent.scroll(el);
        await card();
        expect(gap(box)).toBe(0);
      });
    }

    it("the box's end stays in view when it gets shorter", async () => {
      const { box, resize } = await opened();
      box.height -= 22;
      await resize();
      expect(gap(box)).toBe(0);
    });

    it("an owner who scrolled up to read is never pulled down, by a new card or by the box's height", async () => {
      const { box, el, card, resize } = await opened();
      box.top = 700;
      fireEvent.scroll(el);
      box.height -= 22;
      await resize();
      await card();
      expect(box.top).toBe(700);
      // Back at the end, it follows again.
      box.top = box.content - box.height;
      fireEvent.scroll(el);
      box.height -= 22;
      await resize();
      expect(gap(box)).toBe(0);
    });

    it("a small scroll up counts as leaving the end, as before", async () => {
      const { box, el, card } = await opened();
      box.top -= 10;
      fireEvent.scroll(el);
      await card();
      expect(box.top).toBe(1050);
    });
  });

  it("no Load earlier when next_before is null", async () => {
    const k = kit({ threads: { wright: thread([message(1)]) } });
    await renderChat(k);
    await screen.findByText("answer 1");
    expect(screen.queryByRole("button", { name: /^Load earlier/ })).toBeNull();
  });

  it("#/chat/pim opens Pim's thread with an Open in Team button", async () => {
    const k = kit({ threads: { pim: thread([message(1, { agent: "pim", reply_text: "pim says hi" })]) } });
    await renderChat(k, "#/chat/pim");
    expect(await screen.findByText("pim says hi")).toBeTruthy();
    expect(screen.getByText("with Pim")).toBeTruthy();
    await click("Open in Team");
    expect(window.location.hash).toBe("#/team");
  });

  it("a thread with an agent whose name another shares shows its id in the header; a unique name shows none", async () => {
    const roster = [
      agent("wright"),
      agent("phase4-exit-mvg8wle4cf8f26", { display_name: "Comment-only Reviewer", status: "off" }),
      agent("phase5-exit-1024", { display_name: "Comment-only Reviewer" }),
      agent("pim"),
    ];
    const k = kit({ roster, threads: { "phase5-exit-1024": thread([]), pim: thread([]) } });
    await renderChat(k, "#/chat/phase5-exit-1024");
    const header = (await screen.findByText("with Comment-only Reviewer")).closest(".chat-titlerow") as HTMLElement;
    expect(within(header).getByTestId("thread-id").textContent).toBe("phase5-exit-1024");
    expect(within(header).getByText("with Comment-only Reviewer").getAttribute("title")).toBe("phase5-exit-1024");
    await go("#/chat/pim");
    const pimHeader = (await screen.findByText("with Pim")).closest(".chat-titlerow") as HTMLElement;
    expect(within(pimHeader).queryByTestId("thread-id")).toBeNull();
    expect(within(pimHeader).getByText("with Pim").getAttribute("title")).toBe("pim");
  });

  it("unknown #/chat/<id> falls back to Wright", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    await renderChat(k, "#/chat/nobody");
    expect(await screen.findByText(WRIGHT_EMPTY)).toBeTruthy();
    expect(screen.getByText("with Wright")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open in Team" })).toBeNull();
    expect(k.fake.requestsTo("GET /threads/:agent").map((r) => r.req.params?.agent)).not.toContain("nobody");
  });

  it("the designed states: loading, then empty; and an error", async () => {
    const k = kit({ threads: { wright: thread([]) } });
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => {
      release = done;
    });
    k.fake.route("GET /threads/:agent", async () => {
      await held;
      return { ok: true, status: 200, body: thread([]) };
    });
    await renderChat(k);
    expect(screen.getByTestId("chat-loading")).toBeTruthy();
    await act(async () => release());
    expect(await screen.findByTestId("chat-empty")).toBeTruthy();

    resetChat();
    const broken = kit();
    broken.fake.route("GET /threads/:agent", () => ({ ok: false, status: 500, body: { error: "internal", message: "database is locked" } }));
    await renderChat(broken);
    expect((await screen.findByTestId("chat-error")).textContent).toContain("Something failed inside the kernel.");
  });

  it("the title row shows the agent's state, and a pending approval reads waiting on you", async () => {
    const k = kit({ threads: { wright: thread([]) }, approvals: [approval(7)] });
    const view = await renderChat(k);
    await waitFor(() => expect(within(view.container.querySelector(".chat-titlerow") as HTMLElement).getByText(/waiting on you/)).toBeTruthy());
  });

  it("keeps the thread when the hash moves to another screen and back", async () => {
    const k = kit({ threads: { wright: thread([message(1)]) } });
    await renderChat(k);
    await screen.findByText("answer 1");
    await go("#/chat/pim");
    await go("#/chat");
    expect(await screen.findByText("answer 1")).toBeTruthy();
  });
});

describe("#/chat?playbook=<id>: scroll to the playbook's card", () => {
  const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  afterEach(() => {
    vi.restoreAllMocks();
    if (original === undefined) delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    else Object.defineProperty(Element.prototype, "scrollIntoView", original);
  });

  /** Stub `scrollIntoView` (jsdom has none), recording the element each call was made on. */
  function stubScroll(): { readonly calls: Element[]; readonly spy: ReturnType<typeof vi.fn> } {
    const calls: Element[] = [];
    const spy = vi.fn(function (this: Element) {
      calls.push(this);
    });
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, writable: true, value: spy });
    return { calls, spy };
  }

  function cardKit(): Kit {
    return kit({
      threads: { wright: thread([message(1), eventItem(2, "playbook_created", "Playbook pr-review created", { playbook_id: 3 }), message(4, { text: "later" })]) },
      playbooks: [playbook(3, { slug: "pr-review" })],
    });
  }

  it("playbookCardHash and playbookFromHash: a positive id only, nothing after it", () => {
    expect(playbookCardHash(3)).toBe("#/chat?playbook=3");
    expect(playbookFromHash("#/chat?playbook=3")).toBe(3);
    expect(playbookFromHash("#/chat?playbook=1024")).toBe(1024);
    for (const hash of ["#/chat?playbook=0", "#/chat?playbook=03", "#/chat?playbook=3x", "#/chat?playbook=-3", "#/chat?playbook=", "#/chat", "#/chat/pim?playbook=3", "#/approvals"]) {
      expect(playbookFromHash(hash), hash).toBeUndefined();
    }
  });

  it("scrolls Wright's thread to the card exactly once; a refetch (even with a new item) neither scrolls again nor pulls the view to the end", async () => {
    const { calls } = stubScroll();
    const k = cardKit();
    const view = await renderChat(k, "#/chat?playbook=3");
    expect(screen.getByText("with Wright")).toBeTruthy();
    await screen.findByRole("region", { name: "Playbook pr-review" });
    await waitFor(() => expect(calls).toHaveLength(1));
    const target = view.container.querySelector('[data-playbook="3"]');
    expect(calls[0]).toBe(target);
    expect(screen.queryByTestId("chat-card-missing")).toBeNull();
    // Nothing held focus (the link's screen unmounted): it starts in the card, on its first enabled control.
    expect(target?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.tagName).toBe("BUTTON");
    // Focus moved on purpose stays where it is: a refetch neither scrolls nor takes it back.
    const composer = screen.getByRole("textbox");
    composer.focus();

    const scroller = view.container.querySelector(".chat-scroll") as HTMLElement;
    const pins: number[] = [];
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 900 });
    Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => 0, set: (v: number) => pins.push(v) });
    k.state.threads.wright = thread([...(k.state.threads.wright?.items ?? []), message(5, { text: "newest" })]);
    await done(k);
    await screen.findByText("newest");
    expect(calls).toHaveLength(1);
    expect(pins).not.toContain(900);
    expect(document.activeElement).toBe(composer);
  });

  it("the same link followed again (the same hash, no hashchange of its own) scrolls again", async () => {
    const { calls } = stubScroll();
    const six = approval(6, { action: "kernel_playbook_enable", payload: { tool: "mcp__kernel__kernel_playbook_enable", input: { id: 3, idempotency_key: "k" }, cwd: "/" } });
    const k = cardKit();
    k.state.threads.wright = thread(k.state.threads.wright?.items ?? [], { pending_approvals: [six] });
    await renderChat(k, "#/chat?playbook=3");
    await waitFor(() => expect(calls).toHaveLength(1));
    const link = await screen.findByTestId("chat-approval-link");
    expect(link.getAttribute("href")).toBe("#/chat?playbook=3");
    link.focus();
    await act(async () => {
      fireEvent.click(link);
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(window.location.hash).toBe("#/chat?playbook=3");
    // The link that was followed hands focus to the card, so the next Tab reaches its controls, not the composer.
    expect(calls[1]?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.tagName).toBe("BUTTON");
  });

  it("the inline link followed from the thread's end moves focus into the card; a refetch then takes nothing", async () => {
    const { calls } = stubScroll();
    const six = approval(6, { action: "kernel_playbook_enable", payload: { tool: "mcp__kernel__kernel_playbook_enable", input: { id: 3, idempotency_key: "k" }, cwd: "/" } });
    const k = cardKit();
    k.state.threads.wright = thread(k.state.threads.wright?.items ?? [], { pending_approvals: [six] });
    const view = await renderChat(k, "#/chat");
    const link = await screen.findByTestId("chat-approval-link");
    // The link stays mounted (no focus lost), and its fragment names no element id: only the thread can move focus.
    link.focus();
    await act(async () => {
      fireEvent.click(link);
    });
    await go("#/chat?playbook=3");
    await waitFor(() => expect(calls).toHaveLength(1));
    const card = view.container.querySelector('[data-playbook="3"]');
    expect(card?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.tagName).toBe("BUTTON");
    // Focus moved on purpose (back to the link) stays there through a refetch.
    link.focus();
    await done(k);
    expect(calls).toHaveLength(1);
    expect(document.activeElement).toBe(link);
  });

  it("a focused control other than the link that set the hash keeps focus when the card is scrolled to", async () => {
    const { calls } = stubScroll();
    const k = cardKit();
    await renderChat(k, "#/chat");
    const composer = await screen.findByRole("textbox");
    composer.focus();
    await go("#/chat?playbook=3");
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(document.activeElement).toBe(composer);
  });

  it("leaving the route and coming back to the same card scrolls again", async () => {
    const { calls } = stubScroll();
    await renderChat(cardKit(), "#/chat?playbook=3");
    await waitFor(() => expect(calls).toHaveLength(1));
    await go("#/chat");
    expect(calls).toHaveLength(1);
    await go("#/chat?playbook=3");
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it("a card not in the loaded thread says so, with the playbook's id, and scrolls nothing", async () => {
    const { calls } = stubScroll();
    const k = cardKit();
    const view = await renderChat(k, "#/chat?playbook=99");
    const missing = await screen.findByTestId("chat-card-missing");
    expect(missing.getAttribute("role")).toBe("status");
    expect(missing.textContent).toBe("Playbook #99 isn't in the kernel's playbook list.");
    // Outside the scroll, which opens at the thread's end: the line is seen wherever the view is.
    expect(view.container.querySelector(".chat-scroll")?.contains(missing)).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("a missing card takes focus that fell to <body> once: onto the line, which says why; a refetch leaves moved focus alone", async () => {
    const { calls } = stubScroll();
    const k = cardKit();
    await renderChat(k, "#/chat?playbook=99");
    const missing = await screen.findByTestId("chat-card-missing");
    // Nothing held focus (the link's screen unmounted): it must not stay on <body>.
    await waitFor(() => expect(document.activeElement).toBe(missing));
    const composer = screen.getByRole("textbox");
    composer.focus();
    await done(k);
    expect(document.activeElement).toBe(composer);
    expect(calls).toHaveLength(0);
  });

  it("a missing card leaves focus held elsewhere where it is", async () => {
    stubScroll();
    await renderChat(cardKit(), "#/chat");
    const composer = await screen.findByRole("textbox");
    composer.focus();
    await go("#/chat?playbook=99");
    await screen.findByTestId("chat-card-missing");
    expect(document.activeElement).toBe(composer);
  });

  it("a card older than the loaded pages puts focus that fell to <body> on Load earlier; the page it brings takes nothing back", async () => {
    stubScroll();
    const k = kit({
      threads: { wright: thread([message(5, { text: "newer" })], { next_before: "c1" }) },
      pages: { "wright c1": thread([eventItem(2, "playbook_created", "Playbook pr-review created", { playbook_id: 3 })]) },
      playbooks: [playbook(3, { slug: "pr-review" })],
    });
    await renderChat(k, "#/chat?playbook=3");
    await screen.findByTestId("chat-card-missing");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Load earlier/ })));
    const composer = screen.getByRole("textbox");
    composer.focus();
    await click(/^Load earlier/);
    await screen.findByRole("region", { name: "Playbook pr-review" });
    expect(document.activeElement).toBe(composer);
  });

  it("a thread that did not load moves focus that fell to <body> to the composer", async () => {
    stubScroll();
    const k = cardKit();
    k.fake.route("GET /threads/:agent", () => ({ ok: false, status: 500, body: { error: "internal", message: "database is locked" } }));
    await renderChat(k, "#/chat?playbook=3");
    await screen.findByTestId("chat-error");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox")));
  });

  it("a listed playbook whose card is in no loaded page, with no cursor left, says it isn't in this thread", async () => {
    stubScroll();
    const k = cardKit();
    k.state.threads.wright = thread([message(1)]);
    await renderChat(k, "#/chat?playbook=3");
    expect((await screen.findByTestId("chat-card-missing")).textContent).toBe("Playbook pr-review's card isn't in this thread.");
  });

  it("an id the playbook list lacks never points at Load earlier, even with a cursor: no page can show its card", async () => {
    stubScroll();
    const k = kit({
      threads: { wright: thread([message(5, { text: "newer" })], { next_before: "c1" }) },
      pages: { "wright c1": thread([eventItem(2, "playbook_created", "Playbook pr-review created", { playbook_id: 3 })]) },
      playbooks: [playbook(3, { slug: "pr-review" })],
    });
    await renderChat(k, "#/chat?playbook=99");
    const missing = await screen.findByTestId("chat-card-missing");
    expect(missing.textContent).toBe("Playbook #99 isn't in the kernel's playbook list.");
    expect(missing.textContent).not.toContain("Load earlier");
  });

  it("a refused playbooks read is an answer too: the card can't be shown, and the line says why, by id", async () => {
    const { calls } = stubScroll();
    const k = cardKit();
    k.fake.route("GET /playbooks", () => ({ ok: false, status: 500, body: { error: "internal" } }));
    await renderChat(k, "#/chat?playbook=3");
    expect((await screen.findByTestId("chat-card-missing")).textContent).toBe("Playbook #3's card can't be shown: the kernel's playbook list didn't load.");
    expect(calls).toHaveLength(0);
  });

  it("a card older than the loaded pages names the playbook and points at Load earlier", async () => {
    stubScroll();
    const k = kit({
      threads: { wright: thread([message(5, { text: "newer" })], { next_before: "c1" }) },
      pages: { "wright c1": thread([eventItem(2, "playbook_created", "Playbook pr-review created", { playbook_id: 3 })]) },
      playbooks: [playbook(3, { slug: "pr-review" })],
    });
    await renderChat(k, "#/chat?playbook=3");
    expect((await screen.findByTestId("chat-card-missing")).textContent).toBe(
      "Playbook pr-review's card isn't in the part of this thread that's loaded. Load earlier to find it.",
    );
    await click(/^Load earlier/);
    await screen.findByRole("region", { name: "Playbook pr-review" });
    await waitFor(() => expect(screen.queryByTestId("chat-card-missing")).toBeNull());
  });

  /** Hold every animation frame until `run` (Load earlier restores the reading position in one). */
  function holdFrames(): { readonly run: () => void; readonly count: () => number } {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    return {
      run: () => {
        for (const cb of frames.splice(0)) cb(0);
      },
      count: () => frames.length,
    };
  }

  /** Make `.chat-scroll`'s height settable and record every `scrollTop` written. */
  function pinScroller(container: HTMLElement): { readonly pins: number[]; setHeight: (h: number) => void } {
    const scroller = container.querySelector(".chat-scroll") as HTMLElement;
    let height = 900;
    const pins: number[] = [];
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => 0, set: (v: number) => pins.push(v) });
    return { pins, setHeight: (h) => (height = h) };
  }

  it("Load earlier that brings the wanted card leaves the view on the card: its position restore stands aside", async () => {
    const { calls } = stubScroll();
    const frames = holdFrames();
    const k = kit({
      threads: { wright: thread([message(5, { text: "newer" })], { next_before: "c1" }) },
      pages: { "wright c1": thread([eventItem(2, "playbook_created", "Playbook pr-review created", { playbook_id: 3 })]) },
      playbooks: [playbook(3, { slug: "pr-review" })],
    });
    const view = await renderChat(k, "#/chat?playbook=3");
    await screen.findByTestId("chat-card-missing");
    const scroller = pinScroller(view.container);
    await click(/^Load earlier/);
    scroller.setHeight(1500);
    await screen.findByRole("region", { name: "Playbook pr-review" });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(frames.count()).toBe(1);
    frames.run();
    // The restore would write 1500 - 900: the card scroll ran after its measure, so it writes nothing.
    expect(scroller.pins).toEqual([]);
  });

  it("Load earlier after the card was scrolled to still keeps the reading position (no stale guard)", async () => {
    const { calls } = stubScroll();
    const frames = holdFrames();
    const k = kit({
      threads: { wright: thread([eventItem(2, "playbook_created", "Playbook pr-review created", { playbook_id: 3 }), message(5, { text: "newer" })], { next_before: "c1" }) },
      pages: { "wright c1": thread([message(1, { text: "older" })]) },
      playbooks: [playbook(3, { slug: "pr-review" })],
    });
    const view = await renderChat(k, "#/chat?playbook=3");
    await waitFor(() => expect(calls).toHaveLength(1));
    const scroller = pinScroller(view.container);
    await click(/^Load earlier/);
    scroller.setHeight(1500);
    await screen.findByText("older");
    frames.run();
    expect(calls).toHaveLength(1);
    expect(scroller.pins).toContain(600);
  });
});

describe("the title row: a running session reads working, pending approvals ride along as the meta", () => {
  /** The title row's StatusDot: its mark's state, its word, and its meta (the `· N` caption) when shown. */
  function titleChip(container: HTMLElement): { readonly state: string | null; readonly word: string | null; readonly meta: string | null } {
    const row = container.querySelector(".chat-titlerow") as HTMLElement;
    return {
      state: row.querySelector(".status-dot")?.getAttribute("data-state") ?? null,
      word: row.querySelector(".status-label")?.textContent ?? null,
      meta: row.querySelector(".status-meta")?.textContent ?? null,
    };
  }

  it("AC1: Wright with a session running and nothing pending reads working, with no meta", async () => {
    const k = kit({ roster: [agent("wright", { sessions_running: 1 }), agent("pim")], threads: { wright: thread([]) } });
    const view = await renderChat(k);
    await waitFor(() => expect(titleChip(view.container)).toEqual({ state: "working", word: "working", meta: null }));
  });

  it("AC2: Wright with a session running and one approval pending reads working · 1 waiting on you, never waiting on you alone", async () => {
    const k = kit({ roster: [agent("wright", { sessions_running: 1 }), agent("pim")], threads: { wright: thread([]) }, approvals: [approval(7)] });
    const view = await renderChat(k);
    await waitFor(() => expect(titleChip(view.container)).toEqual({ state: "working", word: "working", meta: "· 1 waiting on you" }));
  });

  it("AC3: no session running and two approvals pending reads waiting on you · 2", async () => {
    const k = kit({ threads: { wright: thread([]) }, approvals: [approval(7), approval(8)] });
    const view = await renderChat(k);
    await waitFor(() => expect(titleChip(view.container)).toEqual({ state: "waiting", word: "waiting on you", meta: "· 2" }));
  });

  it("AC9: a specialist's title row reads from its own entry and its own approvals", async () => {
    const k = kit({
      roster: [agent("wright"), agent("pim", { sessions_running: 1 })],
      threads: { wright: thread([]), pim: thread([]) },
      approvals: [approval(7, { requesting_agent: "pim" }), approval(8)],
    });
    const view = await renderChat(k, "#/chat/pim");
    await screen.findByText("with Pim");
    await waitFor(() => expect(titleChip(view.container)).toEqual({ state: "working", word: "working", meta: "· 1 waiting on you" }));
  });
});

describe("the charter card's Ask or change: Go to the reply, then Wright answered · View", () => {
  const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  afterEach(() => {
    vi.restoreAllMocks();
    if (original === undefined) delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    else Object.defineProperty(Element.prototype, "scrollIntoView", original);
  });

  /** Stub `scrollIntoView` (jsdom has none), recording the element each call was made on. */
  function stubScroll(): Element[] {
    const calls: Element[] = [];
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: vi.fn(function (this: Element) {
        calls.push(this);
      }),
    });
    return calls;
  }

  const SESSION = 31;
  const FIGURES = { id: 4, agent: "wright", title: "Mason's charter", renamed: false, messages: 1, latest_reply_tokens: null, summary_estimated_tokens: null };

  function charter(id: number, session = SESSION) {
    return approval(id, {
      action: "kernel_agent_create",
      payload: { tool: "mcp__kernel__kernel_agent_create", input: { charter: { id: "mason" } } },
      requesting_session: session,
      display: 'Create crew member mason ("Mason", crab crew-teal), proposed by Wright',
    });
  }

  const drafting = { ...message(4, { session_id: SESSION, text: "Draft me a crew member for acme/widgets.", reply_text: "Here's Mason's charter." }), thread_id: 4 };

  /** The Reply `POST /ask` made (the kit answers `message_id` 100), in the drafting thread, in `status`. */
  function reply(overrides: Parameters<typeof message>[1] = {}) {
    return { ...message(100, { text: askText(9, "add comment replies"), status: "queued", reply_text: null, ...overrides }), thread_id: 4 };
  }

  function charterKit(): Kit {
    const pending = [charter(9)];
    return kit({ threads: { wright: thread([drafting], { pending_approvals: pending, threads: [FIGURES] }) }, approvals: [...pending] });
  }

  async function send(k: Kit): Promise<HTMLElement> {
    const c = await screen.findByRole("region", { name: "Card 9 · Drafted crew member" });
    // The kernel's next read holds the Reply's row, queued.
    k.state.threads.wright = thread([drafting, reply()], { pending_approvals: [charter(9)], threads: [FIGURES] });
    await act(async () => {
      fireEvent.change(within(c).getByRole("textbox", { name: "Ask or change" }), { target: { value: "add comment replies" } });
    });
    await act(async () => {
      fireEvent.click(within(c).getByRole("button", { name: "Send" }));
    });
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    return c;
  }

  async function follow(link: HTMLElement): Promise<void> {
    await act(async () => {
      link.focus();
      fireEvent.click(link);
    });
  }

  it("AC5: after a send the line keeps its sentence and adds Go to the reply, which scrolls to the Reply row and lights it", async () => {
    const calls = stubScroll();
    const k = charterKit();
    const view = await renderChat(k);
    const c = await send(k);
    const outcome = within(c).getByTestId("charter-ask-outcome");
    await waitFor(() => expect(outcome.textContent).toContain("Wright is working on it"));
    expect(outcome.textContent).toContain("Sent to Wright in “Mason's charter”");
    const link = within(c).getByRole("link", { name: GO_TO_REPLY });
    expect(link.getAttribute("href")).toBe("#/chat?reply=100");
    expect(outcome.textContent).not.toContain(WRIGHT_ANSWERED);

    await follow(link);
    // The Reply row's own turn: the owner's bubble in the `data-message` row `POST /ask` named.
    const row = view.container.querySelector('[data-message="100"]');
    const turn = row?.querySelector(':scope > .chat-bubble[data-from="user"]');
    expect(turn).toBeTruthy();
    await waitFor(() => expect(calls).toEqual([turn]));
    expect(row?.getAttribute("data-highlight")).toBe("reply");
    expect(window.location.hash).toBe("#/chat?reply=100");

    // Followed again (the same hash, no hashchange of its own): it scrolls again.
    await follow(within(c).getByRole("link", { name: GO_TO_REPLY }));
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it("AC5: the link survives the card remounting, and a new version drafted in that Reply keeps it", async () => {
    const k = charterKit();
    await renderChat(k);
    await send(k);
    await screen.findByRole("link", { name: GO_TO_REPLY });

    // The thread switches away and back: the card remounts, its own state gone.
    await go("#/chat/pim");
    await go("#/chat");
    const again = await screen.findByRole("region", { name: "Card 9 · Drafted crew member" });
    expect((await within(again).findByRole("link", { name: GO_TO_REPLY })).getAttribute("href")).toBe("#/chat?reply=100");
    expect(within(again).getByTestId("charter-ask-outcome").textContent).toContain("Sent to Wright in “Mason's charter”");

    // Wright answers the Reply with v2 (approval 10), drafted in the Reply's own session: the new card keeps the line.
    const v2 = charter(10, 32);
    k.state.threads.wright = thread([drafting, reply({ session_id: 32 })], { pending_approvals: [v2], threads: [FIGURES] });
    k.state.approvals = [v2];
    await act(async () => {
      k.fake.emit({ type: "event", id: 2, at: new Date().toISOString(), kind: "event_done", session_id: null, task_id: null, payload: {} });
    });
    const replaced = await screen.findByRole("region", { name: "Card 10 · Drafted crew member" });
    expect((await within(replaced).findByRole("link", { name: GO_TO_REPLY })).getAttribute("href")).toBe("#/chat?reply=100");
  });

  it("AC6 + AC10: Wright answered · View appears only once the row is replied; failed and parked say so and keep the link", async () => {
    const calls = stubScroll();
    const k = charterKit();
    const view = await renderChat(k);
    const c = await send(k);
    const outcome = within(c).getByTestId("charter-ask-outcome");
    await waitFor(() => expect(outcome.textContent).toContain("Wright is working on it"));

    let frame = 10;
    const refetch = async (row: ReturnType<typeof reply>): Promise<void> => {
      k.state.threads.wright = thread([drafting, row], { pending_approvals: [charter(9)], threads: [FIGURES] });
      frame += 1;
      await act(async () => {
        k.fake.emit({ type: "event", id: frame, at: new Date().toISOString(), kind: "event_done", session_id: null, task_id: null, payload: {} });
      });
    };

    await refetch(reply({ status: "failed", detail: "the session crashed" }));
    await waitFor(() => expect(outcome.textContent).toContain("Failed: the session crashed"));
    expect(outcome.textContent).not.toContain(WRIGHT_ANSWERED);
    expect(within(c).getByRole("link", { name: GO_TO_REPLY })).toBeTruthy();

    await refetch(reply({ status: "parked", detail: "at cap" }));
    await waitFor(() => expect(outcome.textContent).toContain("Paused: retry time unknown"));
    expect(outcome.textContent).not.toContain(WRIGHT_ANSWERED);
    expect(within(c).getByRole("link", { name: GO_TO_REPLY })).toBeTruthy();

    await refetch(reply({ status: "running" }));
    await waitFor(() => expect(outcome.textContent).toContain("Wright is working on it"));
    expect(outcome.textContent).not.toContain(WRIGHT_ANSWERED);

    await refetch(reply({ status: "replied", reply_text: "Added comment replies as a new job." }));
    await waitFor(() => expect(within(c).getByTestId("charter-ask-reply").textContent).toBe(`${WRIGHT_ANSWERED} · View`));
    expect(outcome.textContent).not.toContain("Wright is working on it");
    const viewLink = within(c).getByRole("link", { name: "View" });
    expect(viewLink.getAttribute("href")).toBe("#/chat?answer=100");
    await follow(viewLink);
    // View scrolls to the answer: the agent's bubble in the Reply's row.
    const answer = view.container.querySelector('[data-message="100"] > .chat-bubble[data-from="wright"]');
    expect(answer).not.toBeNull();
    await waitFor(() => expect(calls).toEqual([answer]));
    expect(view.container.querySelector('[data-message="100"]')?.getAttribute("data-highlight")).toBe("answer");
  });

  /** A card whose Reply (message 100) was sent earlier and now sits two pages back. */
  function pagedKit(found: boolean): Kit {
    const pending = [charter(9)];
    const k = kit({
      threads: { wright: thread([message(300, { text: "newest" })], { next_before: "c1", pending_approvals: pending, threads: [FIGURES] }) },
      pages: {
        "wright c1": thread([message(250, { text: "middle" })], { next_before: "c2" }),
        "wright c2": thread(found ? [drafting, reply({ status: "replied" })] : [message(150, { text: "oldest" })], { next_before: null }),
      },
      approvals: [...pending],
    });
    rememberSentReply(k.fake.bridge, 9, { agent: "wright", message: 100, title: "Mason's charter" });
    return k;
  }

  it("AC8: a Reply older than the loaded pages: Go to the reply loads earlier page by page until the row is found, then scrolls", async () => {
    const calls = stubScroll();
    const k = pagedKit(true);
    const view = await renderChat(k);
    const c = await screen.findByRole("region", { name: "Card 9 · Drafted crew member" });
    await follow(await within(c).findByRole("link", { name: GO_TO_REPLY }));
    await screen.findByText("Draft me a crew member for acme/widgets.");
    const turn = view.container.querySelector('[data-message="100"] > .chat-bubble[data-from="user"]');
    expect(turn).toBeTruthy();
    await waitFor(() => expect(calls).toEqual([turn]));
    expect(k.fake.requestsTo("GET /threads/:agent").map((r) => r.req.query?.before).filter((b) => b !== undefined)).toEqual(["c1", "c2"]);
  });

  it("AC8: a Reply the cursor runs out before: the link becomes Wright answers in “<thread title>”", async () => {
    const calls = stubScroll();
    const k = pagedKit(false);
    await renderChat(k);
    const c = await screen.findByRole("region", { name: "Card 9 · Drafted crew member" });
    await follow(await within(c).findByRole("link", { name: GO_TO_REPLY }));
    await screen.findByText("oldest");
    await waitFor(() => expect(within(c).getByTestId("charter-ask-reply").textContent).toBe("Wright answers in “Mason's charter”."));
    expect(within(c).queryByRole("link", { name: GO_TO_REPLY })).toBeNull();
    expect(calls).toEqual([]);
  });
  it("AC8: a refused page stops the walk and shows its refusal; the link stays, and nothing is marked unfound", async () => {
    stubScroll();
    const k = pagedKit(true);
    k.fake.route("GET /threads/:agent", (req) =>
      req.query?.before === "c1" ? { ok: false, status: 500, body: { error: "db_locked", message: "database is locked" } } : { ok: true, status: 200, body: k.state.threads.wright },
    );
    await renderChat(k);
    const c = await screen.findByRole("region", { name: "Card 9 · Drafted crew member" });
    await follow(await within(c).findByRole("link", { name: GO_TO_REPLY }));
    expect((await screen.findByRole("alert")).textContent).toBe("The earlier messages couldn't be read. Something failed inside the kernel.");
    await act(async () => undefined);
    expect(k.fake.requestsTo("GET /threads/:agent").filter((r) => r.req.query?.before !== undefined)).toHaveLength(1);
    expect(within(c).getByRole("link", { name: GO_TO_REPLY })).toBeTruthy();
    expect(messageUnfound(k.fake.bridge, 100)).toBe(false);
  });

  it("AC8: a thread the kernel refuses (it is gone) marks the Reply unfound", async () => {
    const k = kit({ roster: [agent("wright"), agent("pim")] });
    k.fake.route("GET /threads/:agent", () => ({ ok: false, status: 404, body: { error: "no_such_agent" } }));
    await renderChat(k, "#/chat?reply=100");
    await waitFor(() => expect(messageUnfound(k.fake.bridge, 100)).toBe(true));
  });

  it("AC5: a send from the workspace question is the card's Reply too", async () => {
    const k = charterKit();
    k.fake.route("GET /workspaces", () => ({ ok: true, status: 200, body: { workspaces: [] } }));
    render(<WorkspaceQuestion api={k.fake.bridge} approval={charter(9)} member="mason" repos={["acme/widgets"]} onClose={() => undefined} />);
    await act(async () => undefined);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Clone it for me" }));
    });
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    await waitFor(() => expect(sentReplyFor(k.fake.bridge, 9, undefined)).toEqual({ agent: "wright", message: 100, title: "Mason's charter" }));
  });
  it("AC8: a Reply followed before its refetch lands is waited for, never marked unfound; the next read scrolls to it", async () => {
    const calls = stubScroll();
    const k = charterKit();
    rememberSentReply(k.fake.bridge, 9, { agent: "wright", message: 100, title: "Mason's charter" });
    const view = await renderChat(k);
    const c = await screen.findByRole("region", { name: "Card 9 · Drafted crew member" });
    // The thread's read does not hold row 100 yet, and has no cursor.
    await follow(await within(c).findByRole("link", { name: GO_TO_REPLY }));
    await act(async () => undefined);
    expect(messageUnfound(k.fake.bridge, 100)).toBe(false);
    expect(calls).toEqual([]);
    k.state.threads.wright = thread([drafting, reply()], { pending_approvals: [charter(9)], threads: [FIGURES] });
    await act(async () => {
      k.fake.emit({ type: "event", id: 40, at: new Date().toISOString(), kind: "event_done", session_id: null, task_id: null, payload: {} });
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toBe(view.container.querySelector('[data-message="100"] > .chat-bubble[data-from="user"]'));
    expect(within(c).getByRole("link", { name: GO_TO_REPLY })).toBeTruthy();
  });

  it("AC8: a newest page of only event rows still pages back to the Reply (a fresh read settles first), then scrolls", async () => {
    const calls = stubScroll();
    const pending = [charter(9)];
    const k = kit({
      threads: { wright: thread([eventItem(500, "session_status", "Session 9 started")], { next_before: "c1", pending_approvals: pending, threads: [FIGURES] }) },
      pages: { "wright c1": thread([drafting, reply({ status: "replied" })], { next_before: null }) },
      approvals: [...pending],
    });
    rememberSentReply(k.fake.bridge, 9, { agent: "wright", message: 100, title: "Mason's charter" });
    const view = await renderChat(k);
    const c = await screen.findByRole("region", { name: "Card 9 · Drafted crew member" });
    await follow(await within(c).findByRole("link", { name: GO_TO_REPLY }));
    await screen.findByText("Draft me a crew member for acme/widgets.");
    const turn = view.container.querySelector('[data-message="100"] > .chat-bubble[data-from="user"]');
    expect(turn).toBeTruthy();
    await waitFor(() => expect(calls).toEqual([turn]));
    expect(k.fake.requestsTo("GET /threads/:agent").map((r) => r.req.query?.before).filter((b) => b !== undefined)).toEqual(["c1"]);
    expect(messageUnfound(k.fake.bridge, 100)).toBe(false);
  });

  it("AC8: no cursor and no newer message: once a fresh read lacks the row, the link becomes words and focus stays on the line", async () => {
    const calls = stubScroll();
    const k = charterKit();
    rememberSentReply(k.fake.bridge, 9, { agent: "wright", message: 100, title: "Mason's charter" });
    await renderChat(k);
    const c = await screen.findByRole("region", { name: "Card 9 · Drafted crew member" });
    const before = k.fake.requestsTo("GET /threads/:agent").length;
    await follow(await within(c).findByRole("link", { name: GO_TO_REPLY }));
    await waitFor(() => expect(within(c).getByTestId("charter-ask-reply").textContent).toBe("Wright answers in “Mason's charter”."));
    // The reveal asked for one read of its own before giving up, and never paged (there is no cursor).
    expect(k.fake.requestsTo("GET /threads/:agent").length).toBeGreaterThan(before);
    expect(k.fake.requestsTo("GET /threads/:agent").filter((r) => r.req.query?.before !== undefined)).toHaveLength(0);
    expect(within(c).queryByRole("link", { name: GO_TO_REPLY })).toBeNull();
    expect(calls).toEqual([]);
    // The focused link was replaced by words: focus moved to the line, never left on <body>.
    expect(document.activeElement).toBe(within(c).getByTestId("charter-ask-outcome"));
  });

  it("AC5: a reply route arrived at with focus on <body> (the link's screen unmounted) starts the keyboard at the revealed bubble", async () => {
    stubScroll();
    const k = charterKit();
    k.state.threads.wright = thread([drafting, reply()], { pending_approvals: [charter(9)], threads: [FIGURES] });
    (document.activeElement as HTMLElement | null)?.blur();
    const view = await renderChat(k, "#/chat?reply=100");
    const turn = view.container.querySelector<HTMLElement>('[data-message="100"] > .chat-bubble[data-from="user"]');
    expect(turn).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(turn));
    expect(turn?.getAttribute("tabindex")).toBe("-1");
  });

  it("AC5: a reply route followed while the owner is typing elsewhere never takes focus", async () => {
    stubScroll();
    const k = charterKit();
    k.state.threads.wright = thread([drafting, reply()], { pending_approvals: [charter(9)], threads: [FIGURES] });
    const view = await renderChat(k);
    const box = screen.getByRole("textbox", { name: "Message Wright" });
    box.focus();
    await go("#/chat?reply=100");
    await waitFor(() => expect(view.container.querySelector('[data-message="100"]')?.getAttribute("data-highlight")).toBe("reply"));
    expect(document.activeElement).toBe(box);
  });

  it("AC8: a reply route into a thread the kernel refuses (404), arrived at with focus on <body>, starts the keyboard in the composer", async () => {
    const k = kit({ roster: [agent("wright"), agent("pim")] });
    k.fake.route("GET /threads/:agent", () => ({ ok: false, status: 404, body: { error: "no_such_agent" } }));
    (document.activeElement as HTMLElement | null)?.blur();
    await renderChat(k, "#/chat?reply=100");
    await waitFor(() => expect(messageUnfound(k.fake.bridge, 100)).toBe(true));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message Wright" })));
  });

  it("AC8: a thread read refused with anything but 404 is not a gone thread: the Reply is never marked unfound", async () => {
    const k = kit({ roster: [agent("wright"), agent("pim")] });
    k.fake.route("GET /threads/:agent", () => ({ ok: false, status: 500, body: { error: "internal", message: "database is locked" } }));
    await renderChat(k, "#/chat?reply=100");
    await screen.findByTestId("chat-error");
    await act(async () => undefined);
    expect(messageUnfound(k.fake.bridge, 100)).toBe(false);
  });

  it("AC8: a reply route the cursor cannot reach, arrived at with focus on <body>, starts the keyboard in the composer", async () => {
    const calls = stubScroll();
    const k = charterKit();
    (document.activeElement as HTMLElement | null)?.blur();
    await renderChat(k, "#/chat?reply=100");
    await waitFor(() => expect(messageUnfound(k.fake.bridge, 100)).toBe(true));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message Wright" })));
    expect(calls).toEqual([]);
  });

  it("AC6: the focused Go to the reply replaced by View (the row was answered) keeps focus on the line, on View", async () => {
    const k = charterKit();
    await renderChat(k);
    const c = await send(k);
    const link = await within(c).findByRole("link", { name: GO_TO_REPLY });
    await act(async () => {
      link.focus();
    });
    k.state.threads.wright = thread([drafting, reply({ status: "replied", reply_text: "Added comment replies." })], { pending_approvals: [charter(9)], threads: [FIGURES] });
    await done(k);
    const viewLink = await within(c).findByRole("link", { name: "View" });
    expect(document.activeElement).toBe(viewLink);
  });

  it("AC6: focus the owner moved from Go to the reply to the composer stays there when the row turns replied", async () => {
    const k = charterKit();
    await renderChat(k);
    const c = await send(k);
    const link = await within(c).findByRole("link", { name: GO_TO_REPLY });
    await act(async () => {
      link.focus();
    });
    const box = screen.getByRole("textbox", { name: "Message Wright" });
    await act(async () => {
      box.focus();
    });
    k.state.threads.wright = thread([drafting, reply({ status: "replied", reply_text: "Added comment replies." })], { pending_approvals: [charter(9)], threads: [FIGURES] });
    await done(k);
    await within(c).findByRole("link", { name: "View" });
    expect(document.activeElement).toBe(box);
  });

  it("AC5: a send the kernel answers without a usable message_id keeps the sentence and offers no Go to the reply", async () => {
    const k = charterKit();
    k.state.posts["POST /ask"] = () => ({ ok: true, status: 202, body: { message_id: "100", queue_id: 100 } });
    await renderChat(k);
    const c = await send(k);
    const outcome = within(c).getByTestId("charter-ask-outcome");
    await waitFor(() => expect(outcome.textContent).toContain("Sent to Wright in “Mason's charter”"));
    expect(within(c).queryByRole("link", { name: GO_TO_REPLY })).toBeNull();
    expect(sentReplyFor(k.fake.bridge, 9, undefined)).toBeUndefined();
  });

  it("AC5: leaving the reply route and following it again reveals the row again", async () => {
    const calls = stubScroll();
    const k = charterKit();
    k.state.threads.wright = thread([drafting, reply()], { pending_approvals: [charter(9)], threads: [FIGURES] });
    await renderChat(k, "#/chat?reply=100");
    await waitFor(() => expect(calls).toHaveLength(1));
    // A real navigation (jsdom's own hashchange, `oldURL !== newURL`), not `go`'s repeat-style dispatch: only leaving
    // the route may clear what it already revealed.
    const navigateTo = async (hash: string): Promise<void> => {
      await act(async () => {
        window.location.hash = hash;
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    await navigateTo("#/chat");
    await navigateTo("#/chat?reply=100");
    await waitFor(() => expect(calls).toHaveLength(2));
  });
});

describe("an answer as it is written (D216)", () => {
  const piece = (from: number, text: string) => ({ type: "reply_text", message_id: 1, agent: "wright", from, text, whole: false }) as const;

  it("grows in Wright's bubble under the message, then the finished reply takes its place", async () => {
    const row = message(1, { status: "running", text: "How many lanes?" });
    const k = kit({ threads: { wright: thread([row]) } });
    const view = await renderChat(k);
    await screen.findByText("How many lanes?");
    expect(view.container.querySelector('.chat-bubble[data-from="wright"]'), "nothing before the first words").toBeNull();
    await act(async () => k.fake.emit(piece(0, "Three ")));
    await act(async () => k.fake.emit(piece(6, `lanes. ${XSS_IMG}`)));
    const bubble = screen.getByRole("article", { name: "Wright, streaming" });
    expect(bubble.textContent).toContain(`Three lanes. ${XSS_IMG}`);
    expect(view.container.querySelector("img")).toBeNull();
    expect(within(bubble).getByTestId("chat-bubble-caret")).toBeTruthy();
    expect(screen.getByText("Wright is working on it")).toBeTruthy();

    k.state.threads.wright = thread([{ ...row, status: "replied", reply_text: "Three lanes." }]);
    await done(k);
    await waitFor(() => expect(screen.queryByText("Wright is working on it")).toBeNull());
    expect(view.container.querySelectorAll('.chat-bubble[data-from="wright"]')).toHaveLength(1);
    expect(screen.queryByTestId("chat-bubble-caret")).toBeNull();
  });

  it("a message that failed shows why, not the unfinished words", async () => {
    const row = message(1, { status: "running", text: "How many lanes?" });
    const k = kit({ threads: { wright: thread([row]) } });
    await renderChat(k);
    await screen.findByText("How many lanes?");
    await act(async () => k.fake.emit(piece(0, "Thr")));
    k.state.threads.wright = thread([{ ...row, status: "failed", detail: "session_stopped" }]);
    await done(k);
    expect(await screen.findByText("session_stopped")).toBeTruthy();
    expect(screen.queryByText("Thr")).toBeNull();
  });
});

describe("the owner's own message that waits, or was cut off (D322)", () => {
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox");
  const waiting = (over = {}) => message(2, { status: "parked", detail: "usage_limit: retry at 2026-10-14T12:00:00.000Z", text: "Move the first one", reply_text: null, ...over });

  it("Take back puts its words in front of what was typed since, with what it answered, and the message leaves the chat", async () => {
    const first = { ...message(1), thread_id: 1 };
    const k = kit({
      threads: { wright: thread([first, waiting({ thread_id: 1 })], { threads: [] }) },
      posts: { "POST /messages/:id/take-back": () => ok({ message_id: 2, text: "Move the first one", continues: 1, references: [] }) },
    });
    await renderChat(k);
    await screen.findByText("Move the first one");
    fireEvent.change(box(), { target: { value: "and the other" } });
    k.state.threads.wright = thread([first, waiting({ thread_id: 1, status: "failed", detail: "taken_back: you took this message back before its answer began" })], { threads: [] });
    await click("Take back");
    expect(k.posted("POST /messages/:id/take-back")).toMatchObject([{ params: { id: 2 } }]);
    expect(box().value).toBe("Move the first one\n\nand the other");
    expect(document.activeElement).toBe(box());
    expect(screen.getByRole("group", { name: "Reply" }).textContent).toContain("answer 1");
    await waitFor(() => expect(document.querySelector('[data-message="2"]')).toBeNull());
    expect(k.posted("POST /ask")).toEqual([]);
  });

  it("an answer that began in between is said, and nothing moves to the box", async () => {
    const k = kit({ threads: { wright: thread([waiting({ status: "queued", detail: null })]) }, posts: { "POST /messages/:id/take-back": () => ({ ok: false, status: 409, body: { error: "already_begun", message: "its answer has already begun" } }) } });
    await renderChat(k);
    await screen.findByText("Move the first one");
    k.state.threads.wright = thread([waiting({ status: "running", detail: null, session_id: 7 })]);
    await click("Take back");
    expect((await screen.findByRole("alert")).textContent).toContain("Its answer has begun, so it can't be taken back.");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Take back" })).toBeNull());
    expect(box().value).toBe("");
  });

  it("is offered on the owner's own waiting words only", async () => {
    const k = kit({
      threads: {
        wright: thread([
          waiting({ id: 1, status: "running", detail: null, session_id: 7 }),
          waiting({ id: 2, source: "trigger:3" }),
          waiting({ id: 3, written_by_studio: true }),
          waiting({ id: 4, source: "ask", from_agent: "pim" }),
        ]),
      },
    });
    await renderChat(k);
    await waitFor(() => expect(shown(document.body)).toHaveLength(4));
    expect(screen.queryByRole("button", { name: "Take back" })).toBeNull();
  });

  it("a message Studio's stop cut off says so and is sent again only by the owner's press, once", async () => {
    const cut = message(2, { status: "failed", session_id: 7, detail: "studio_stopped: Studio stopped before wright had answered; what it wrote is in session #7", text: "Plan my day", reply_text: null });
    const k = kit({ threads: { wright: thread([cut]) } });
    await renderChat(k);
    expect((await screen.findByText(/^Cut off:/)).textContent).toBe("Cut off: Studio stopped before Wright had answered. What it wrote is in session #7.");
    expect(k.posted("POST /ask")).toEqual([]);
    await click("Send again");
    expect(k.posted("POST /ask")).toMatchObject([{ body: { text: "Plan my day", agent: "wright", continues: 2 } }]);
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  });

  it("no Send again under one that was sent again already", async () => {
    const cut = message(2, { status: "failed", session_id: 7, detail: "studio_stopped: x #7", text: "Plan my day", reply_text: null });
    const k = kit({ threads: { wright: thread([cut, { ...message(3, { text: "Plan my day" }), continues: 2 }]) } });
    await renderChat(k);
    await screen.findByText(/^Cut off:/);
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  });

  it("the same words by chance, or other words in answer to it, are no resend: Send again stays", async () => {
    const cut = message(2, { status: "failed", session_id: 7, detail: "studio_stopped: x #7", text: "status?", reply_text: null });
    const k = kit({ threads: { wright: thread([cut, { ...message(3, { text: "status?" }), continues: null }, { ...message(4, { text: "never mind" }), continues: 2 }]) } });
    await renderChat(k);
    await screen.findByText(/^Cut off:/);
    expect(screen.getByRole("button", { name: "Send again" })).toBeTruthy();
  });
});
