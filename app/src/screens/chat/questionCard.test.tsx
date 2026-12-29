// @vitest-environment jsdom
// Item 12 (live 2026-12-10, card 117 "Lane L6 asks: SUP-OVERLAP"): Chat drew every pending approval with EventCard's
// Allow once / Always / Deny, so a question could not be answered there. Allow once posted no answers (the kernel:
// "a question needs the owner's answer: approve it with answers"), Always said "Always needs an approval from a playbook
// session". A question now shows its own options and a Submit, with the Approvals card's component and the same answer
// request; it never offers Always.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval } from "../../api/contract";
import { approval, kit, renderChat, resetChat, thread } from "./testkit";
import { QUESTION_INCOMPLETE } from "../approvals/QuestionCard";
import { gmailAsks } from "../approvals/email-fixture";
import { WAIVE, waiverCard } from "../approvals/waiver-fixture";

afterEach(resetChat);

const TEXT = "Open PRs #1111 and #1112 touch files this lane plans to change. How should L6 proceed?";

/** Card 117 as the kernel holds it: a lane question (`source: "lane-question"`), no session. */
function card117(over: Partial<Approval> = {}): Approval {
  return approval(117, {
    action: "Lane L6 asks: SUP-OVERLAP",
    display: undefined,
    payload: {
      kind: "owner_question",
      tool: "AskUserQuestion",
      questions: [
        {
          question: TEXT,
          header: "SUP-OVERLAP",
          multiSelect: false,
          options: ["proceed-anyway", "revise-scope", "abort"].map((label) => ({ label, description: "" })),
        },
      ],
      source: "lane-question",
      lane_run: 3,
      parent_run_id: "automate-2026-12-09-005520",
      lane: "L6",
      tool_use_id: "toolu_01SUPOVERLAP",
    },
    ...over,
  });
}

async function renderCard(a: Approval) {
  const k = kit({ threads: { wright: thread([], { pending_approvals: [a] }) } });
  k.fake.route("POST /approvals/:id/approve", async () => ({ ok: true, status: 200, body: { approval: { ...a, status: "approved", decision: "once" } } }));
  const view = await renderChat(k);
  const card = view.container.querySelector(`[data-approval="${a.id}"]`) as HTMLElement;
  return { k, card };
}

describe("a card in Chat names its number in Approvals", () => {
  const header = (card: HTMLElement) => card.querySelector(".eventcard-approval-header")?.textContent;
  it("on a question", async () => {
    const { card } = await renderCard(card117());
    expect(header(card)).toBe("Card 117 · Lane L6 asks: SUP-OVERLAPWaiting on you");
    expect(within(card).getByRole("group", { name: "Card 117 · Question: Lane L6 asks: SUP-OVERLAP" })).toBeTruthy();
  });
  it("on an email", async () => {
    const { card } = await renderCard(gmailAsks(394));
    expect(header(card)).toBe("Card 394 · Gmail asks you tooWaiting on you");
    expect(within(card).getByRole("group", { name: "Card 394 · Gmail asks you too" })).toBeTruthy();
  });
  it("on any other card", async () => {
    const { card } = await renderCard(approval(5, { action: "git push" }));
    expect(header(card)).toBe("Card 5 · git pushWaiting on you");
  });
});

describe("a question in Chat is answered with its own options (item 12)", () => {
  it("shows the question's options and a Submit, never Allow once or Always", async () => {
    const { card } = await renderCard(card117());
    expect(within(card).getByTestId("question-text").textContent).toBe(TEXT);
    expect(within(card).getAllByRole("radio").map((r) => (r as HTMLInputElement).value)).toEqual(["proceed-anyway", "revise-scope", "abort"]);
    expect(within(card).getByRole("button", { name: "Submit" })).toBeTruthy();
    expect(within(card).queryByRole("button", { name: /^Allow once/ })).toBeNull();
    expect(within(card).queryByRole("button", { name: /^Always/ })).toBeNull();
    expect(within(card).getByRole("button", { name: /^Decline/ })).toBeTruthy();
  });

  it("D215: a waiver keeps Submit off until its note has words", async () => {
    const { card } = await renderCard(waiverCard({ requesting_agent: "wright" }));
    const submit = within(card).getByRole("button", { name: "Submit" }) as HTMLButtonElement;
    await act(async () => void fireEvent.click(within(card).getByRole("radio", { name: WAIVE })));
    expect(submit.disabled).toBe(true);
    await act(async () => void fireEvent.change(within(card).getByTestId("question-note"), { target: { value: "I will check it after the merge." } }));
    expect(submit.disabled).toBe(false);
  });

  it("Submit sends the picked option and the note as the Approvals card does (once, answers, notes)", async () => {
    const { k, card } = await renderCard(card117());
    await act(async () => {
      fireEvent.click(within(card).getByRole("radio", { name: "proceed-anyway" }));
      fireEvent.change(within(card).getByTestId("question-note"), { target: { value: "stale 2026-12-05 experiment pair" } });
    });
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Submit" }));
    });
    expect(k.posted("POST /approvals/:id/approve")).toEqual([
      expect.objectContaining({ params: { id: 117 }, body: { decision: "once", answers: { [TEXT]: "proceed-anyway" }, notes: { [TEXT]: "stale 2026-12-05 experiment pair" } } }),
    ]);
  });

  it("Submit with no pick sends nothing and says what is missing", async () => {
    const { k, card } = await renderCard(card117());
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Submit" }));
    });
    expect(k.posted("POST /approvals/:id/approve")).toHaveLength(0);
    expect(within(card).getByRole("alert").textContent).toBe(QUESTION_INCOMPLETE);
  });

  it("⇧A on a question sends nothing: there is no standing answer", async () => {
    const { k, card } = await renderCard(card117());
    await act(async () => {
      fireEvent.keyDown(within(card).getByRole("button", { name: "Submit" }), { key: "A", shiftKey: true });
    });
    expect(k.posted("POST /approvals/:id/approve")).toHaveLength(0);
  });

  it("Decline denies it, as on the Approvals screen", async () => {
    const { k, card } = await renderCard(card117());
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: /^Decline/ }));
    });
    expect(k.posted("POST /approvals/:id/deny")).toEqual([expect.objectContaining({ params: { id: 117 } })]);
  });

  it("a playbook's approval keeps Allow once / Always / Deny", async () => {
    await renderCard(approval(7, { playbook: { id: 3, slug: "pr-review", version: 1 } }));
    const card = (await screen.findByRole("group", { name: /^Card \d+ · Approval:/ })) as HTMLElement;
    expect(within(card).getByRole("button", { name: /^Allow once/ })).toBeTruthy();
    expect(within(card).getByRole("button", { name: /^Always/ })).toBeTruthy();
  });
});
