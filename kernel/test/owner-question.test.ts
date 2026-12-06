// 28o: a run's question to the owner. The pure parts (the question's shape, the owner's answer checked against it,
// the answered tool input) and the kernel's withdraw of a question card nobody can answer any more. The session
// path (canUseTool holding and waiting) is in automate-launch.test.ts's AC12.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withdrawOwnerQuestions } from "../src/approvals/replace.js";
import { approvalView, getApproval, requestApproval } from "../src/approvals/store.js";
import {
  answeredInput,
  checkOwnerAnswers,
  ownerQuestionsEnabled,
  ownerQuestionsOf,
  parseOwnerQuestions,
  questionAction,
  questionPayload,
} from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/store.js";

const ONE: OwnerQuestion = { question: "Process the queue?", header: "AUT-QUEUE", multiSelect: false, options: [{ label: "Process", description: "Go on" }, { label: "Stop", description: "" }] };
const MANY: OwnerQuestion = {
  question: "Which checks?",
  header: "Checks",
  multiSelect: true,
  options: [
    { label: "lint", description: "" },
    { label: "test", description: "" },
    { label: "build", description: "" },
  ],
};

describe("parseOwnerQuestions", () => {
  it("keeps the questions, their headers and options, and drops what the card never shows", () => {
    const read = parseOwnerQuestions({
      questions: [{ question: ONE.question, header: ONE.header, options: [{ label: "Process", description: "Go on", preview: "<b>x</b>" }, { label: "Stop" }] }],
      answers: { forged: "yes" },
    });
    expect(read).toEqual({ questions: [ONE] });
  });

  it.each([
    [{}, "the call has no questions list"],
    [{ questions: [] }, "a call asks 1-4 questions"],
    [{ questions: [ONE, ONE] }, "two questions have the same text"],
    [{ questions: [{ ...ONE, header: "" }] }, "a question's header must be 1-60 characters"],
    [{ questions: [{ ...ONE, options: [ONE.options[0]] }] }, "a question offers 2-4 options"],
    [{ questions: [{ ...ONE, options: [ONE.options[0], ONE.options[0]] }] }, "two options of one question have the same label"],
    [{ questions: [{ ...ONE, question: "a\u0000b" }] }, "a question's text must be 1-2000 characters"],
    [{ questions: [{ ...ONE, multiSelect: "yes" }] }, "multiSelect must be true or false"],
  ])("refuses %j", (input, error) => {
    expect(parseOwnerQuestions(input)).toEqual({ error });
  });

  it("names the card by its first header, and reads back only its own payload", () => {
    expect(questionAction([ONE])).toBe("Question: AUT-QUEUE");
    expect(questionAction([ONE, MANY])).toBe("Question: AUT-QUEUE (+1 more)");
    expect(ownerQuestionsOf(questionPayload([ONE]))).toEqual([ONE]);
    expect(ownerQuestionsOf({ tool: "AskUserQuestion", input: { questions: [ONE] } })).toBeUndefined();
    expect(ownerQuestionsEnabled(["Read", "AskUserQuestion"])).toBe(true);
    expect(ownerQuestionsEnabled(["Read"])).toBe(false);
  });
});

describe("checkOwnerAnswers", () => {
  it("takes one label for a single-select question and one or more for a multi-select one, comma-joined", () => {
    expect(checkOwnerAnswers([ONE, MANY], { [ONE.question]: "Process", [MANY.question]: ["lint", "build"] }, undefined)).toEqual({
      answers: { [ONE.question]: "Process", [MANY.question]: "lint, build" },
    });
    expect(checkOwnerAnswers([MANY], { [MANY.question]: "test" }, undefined)).toEqual({ answers: { [MANY.question]: "test" } });
  });

  it("keeps a non-empty note and drops an empty one", () => {
    expect(checkOwnerAnswers([ONE], { [ONE.question]: "Stop" }, { [ONE.question]: "not today" })).toEqual({ answers: { [ONE.question]: "Stop" }, notes: { [ONE.question]: "not today" } });
    expect(checkOwnerAnswers([ONE], { [ONE.question]: "Stop" }, { [ONE.question]: "  " })).toEqual({ answers: { [ONE.question]: "Stop" } });
  });

  it.each([
    [[ONE], "Process", undefined, "answers must be an object of question text to the chosen option"],
    [[ONE], {}, undefined, 'no answer for "AUT-QUEUE"'],
    [[ONE], { [ONE.question]: "Process", other: "x" }, undefined, "answers name a question this card does not ask"],
    [[ONE], { [ONE.question]: "Maybe" }, undefined, 'the answer for "AUT-QUEUE" is not one of its options'],
    [[ONE], { [ONE.question]: ["Process", "Stop"] }, undefined, '"AUT-QUEUE" takes exactly one option'],
    [[ONE], { [ONE.question]: [] }, undefined, 'the answer for "AUT-QUEUE" must name an option'],
    [[MANY], { [MANY.question]: ["lint", "lint"] }, undefined, 'the answer for "Checks" names an option twice'],
    [[ONE], { [ONE.question]: "Stop" }, { other: "x" }, "notes name a question this card does not ask"],
    [[ONE], { [ONE.question]: "Stop" }, { [ONE.question]: 3 }, "a note must be at most 2000 characters"],
  ])("refuses %j / %j / %j", (questions, answers, notes, error) => {
    expect(checkOwnerAnswers(questions as OwnerQuestion[], answers, notes)).toEqual({ error });
  });

  it("gives the answers back the way the SDK's own dialog does, notes as annotations", () => {
    const input = { questions: [{ question: ONE.question }] };
    expect(answeredInput(input, { answers: { [ONE.question]: "Process" } })).toEqual({ ...input, answers: { [ONE.question]: "Process" } });
    expect(answeredInput(input, { answers: { [ONE.question]: "Stop" }, notes: { [ONE.question]: "why" } })).toEqual({
      ...input,
      answers: { [ONE.question]: "Stop" },
      annotations: { [ONE.question]: { notes: "why" } },
    });
  });
});

describe("withdrawOwnerQuestions", () => {
  let tmp: string;
  let store: Store;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-owner-question-"));
    store = new Store({ dataDir: join(tmp, "data") });
  });
  afterEach(() => {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("withdraws a session's pending question cards (or every one at a kernel start), and nothing else", () => {
    const now = new Date("2026-12-06T09:00:00.000Z");
    const question = (sessionId: number | null) =>
      requestApproval(store, { agent: "wright", sessionId, action: questionAction([ONE]), payload: questionPayload([ONE]), source: "rail" }, now).id;
    const other = requestApproval(store, { agent: "wright", sessionId: null, action: "Bash git push", payload: { tool: "Bash", input: { command: "git push" } }, source: "rail" }, now).id;
    const a = question(null);
    const b = question(null);
    expect(withdrawOwnerQuestions(store, 999, "session_ended", now.toISOString())).toEqual([]);
    expect(withdrawOwnerQuestions(store, null, "kernel_start", now.toISOString())).toEqual([a, b]);
    expect(getApproval(store, other)?.status).toBe("pending");
    const view = approvalView(store, getApproval(store, a) as NonNullable<ReturnType<typeof getApproval>>);
    expect(view).toMatchObject({ status: "denied", decision: "deny", decided_by: "kernel", withdrawn_question: "kernel_start" });
    expect(store.prepare("SELECT COUNT(*) FROM event_queue").pluck().get()).toBe(0);
  });
});
