// @vitest-environment jsdom
// D215: "Waive this step" needs a note on every surface. Live (2026-12-25, run automate-2026-12-17-202218, lane L34): the
// owner pressed it on card 373 with no note, Studio sent it, and Loomwright asked again as card 374.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, CardHelp } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { LaneQuestionAnswer } from "./LaneQuestionAnswer";
import { QUESTION_INCOMPLETE, incompleteText, ownerQuestionsOf, questionComplete } from "./QuestionCard";
import { hasWords, isWaiver } from "./waiver";
import { KEEP, SUGGESTED, WAIVE, WAIVE_QUESTION, waivePick, waiverAdvice, waiverCard, waiverHelp } from "./waiver-fixture";

afterEach(cleanup);

function show(card: Partial<Approval> = {}, help: CardHelp | null = null) {
  const fake = fakeBridge();
  const posted: unknown[] = [];
  fake.route("GET /approvals/:id/help", () => ok({ help }));
  fake.route("GET /approvals", () => ok({ approvals: [] }));
  fake.route("POST /approvals/:id/approve", (req) => {
    posted.push(req.body);
    return ok({});
  });
  render(<LaneQuestionAnswer api={fake.bridge} approval={waiverCard({ ...(help === null ? {} : { help: "ready" }), ...card })} />);
  return posted;
}
const send = (): HTMLButtonElement => screen.getByTestId("lane-question-answer-send") as HTMLButtonElement;
const note = (): HTMLTextAreaElement => screen.getByTestId("question-note") as HTMLTextAreaElement;
const write = (text: string): boolean => fireEvent.change(note(), { target: { value: text } });
const pick = (name: string): boolean => fireEvent.click(screen.getByRole("radio", { name }));
const waived = (text: string) => ({ decision: "once", answers: { [WAIVE_QUESTION]: WAIVE }, notes: { [WAIVE_QUESTION]: text } });

describe("the form", () => {
  it("asks for the note, says why, and keeps Answer off until it has words", async () => {
    const posted = show();
    expect(screen.queryByTestId("question-note-why")).toBeNull();
    pick(WAIVE);
    expect(screen.getByText("Why you are waiving it (required)")).toBeDefined();
    expect(screen.getByTestId("question-note-why").textContent).toBe("Loomwright records your note as the reason for the waiver, and asks again without one.");
    expect(note().required).toBe(true);
    expect(send().disabled).toBe(true);
    write("  1, 2. ");
    expect(send().disabled).toBe(true);
    write("I will run it after the merge.");
    expect(send().disabled).toBe(false);
    fireEvent.click(send());
    await waitFor(() => expect(posted).toEqual([waived("I will run it after the merge.")]));
  });

  it("Keep parked keeps its optional note and is sent without one", async () => {
    const posted = show();
    pick(WAIVE);
    pick(KEEP);
    expect(screen.queryByTestId("question-note-why")).toBeNull();
    expect(note().required).toBe(false);
    fireEvent.click(send());
    await waitFor(() => expect(posted).toEqual([{ decision: "once", answers: { [WAIVE_QUESTION]: KEEP } }]));
  });

  it("says which part is missing", () => {
    const questions = ownerQuestionsOf(waiverCard())!;
    const draft = { picks: { [WAIVE_QUESTION]: [WAIVE] }, notes: {} };
    expect(questionComplete(questions, draft)).toBe(false);
    expect(incompleteText(questions, draft)).toBe("Write why you are waiving it first. Nothing was sent.");
    expect(incompleteText(questions, { picks: {}, notes: {} })).toBe(QUESTION_INCOMPLETE);
    // A typed answer is the owner's own words already.
    expect(questionComplete(questions, { picks: {}, notes: {}, other: { [WAIVE_QUESTION]: "Waive it, I will check later" } })).toBe(true);
  });

  it("is only about AUT-WAIVE", () => {
    expect(isWaiver("AUT-WAIVE", `${WAIVE} (Recommended)`)).toBe(true);
    expect(isWaiver("AUT-WAIVE", KEEP)).toBe(false);
    expect(isWaiver("SUP-PUBLISH", WAIVE)).toBe(false);
    expect(hasWords("१२ ...")).toBe(false);
    expect(hasWords("नंतर")).toBe(true);
  });
});

describe("the card's advice", () => {
  it("card 373's press: the quick button opens the form for the note and sends nothing", async () => {
    const posted = show({ advice: waiverAdvice({ label: KEEP }) });
    fireEvent.click(screen.getByRole("button", { name: `${WAIVE}…` }));
    expect((screen.getByTestId("card-advice-details") as HTMLDetailsElement).open).toBe(true);
    expect((screen.getByRole("radio", { name: WAIVE }) as HTMLInputElement).checked).toBe(true);
    expect(note().value).toBe("");
    expect(send().disabled).toBe(true);
    await Promise.resolve();
    expect(posted).toEqual([]);
  });

  it("a recommended waiver fills in its suggested note to edit; only Answer sends it", async () => {
    const posted = show({ advice: waiverAdvice() });
    expect(screen.queryByTestId("card-advice-use")).toBeNull();
    expect(screen.getByTestId("advice-waiver").textContent).toContain(SUGGESTED);
    fireEvent.click(screen.getByTestId("advice-waiver-edit"));
    expect(note().value).toBe(SUGGESTED);
    expect(document.activeElement).toBe(note());
    expect(posted).toEqual([]);
    write(`${SUGGESTED} Today.`);
    fireEvent.click(send());
    await waitFor(() => expect(posted).toEqual([waived(`${SUGGESTED} Today.`)]));
  });

  it("never replaces a note the owner already wrote", () => {
    show({ advice: waiverAdvice() });
    write("My own reason.");
    fireEvent.click(screen.getByTestId("advice-waiver-edit"));
    expect(note().value).toBe("My own reason.");
  });

  it("older advice with no note opens an empty one", () => {
    show({ advice: waiverAdvice({ label: WAIVE }) });
    fireEvent.click(screen.getByRole("button", { name: `${WAIVE}…` }));
    expect(note().value).toBe("");
    expect(send().disabled).toBe(true);
  });
});

describe("Help me decide", () => {
  for (const [name, advice] of [["alone", undefined], ["agreeing with LW Manager", waiverAdvice()], ["against LW Manager", waiverAdvice({ label: KEEP })]] as const) {
    it(`${name}: its suggested note is editable and never sent by itself`, async () => {
      const posted = show({ ...(advice === undefined ? {} : { advice }) }, waiverHelp(Date.now(), waivePick));
      await screen.findByTestId("help-facts");
      fireEvent.click(screen.getByTestId("advice-waiver-edit"));
      expect(note().value).toBe(SUGGESTED);
      expect(posted).toEqual([]);
      expect(screen.queryByTestId("help-use")).toBeNull();
      fireEvent.click(send());
      await waitFor(() => expect(posted).toEqual([waived(SUGGESTED)]));
    });
  }
});
