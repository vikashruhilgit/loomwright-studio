import { describe, expect, it, vi } from "vitest";
import { createQuitQuestion } from "./quit-question";

function setUp(on = true) {
  const parts = { busy: vi.fn(() => on), ask: vi.fn(), close: vi.fn(), quit: vi.fn() };
  return { ...parts, question: createQuitQuestion(parts) };
}

describe("the question on quit", () => {
  it("is not asked when no task works", () => {
    const { question, ask } = setUp(false);
    expect(question.hold()).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });
  it("holds the quit until the owner answers, and Quit anyway goes through without a second question", () => {
    const { question, ask, quit } = setUp();
    expect(question.waits()).toBe(false);
    expect(question.hold()).toBe(true);
    expect(question.waits()).toBe(true);
    question.answer("quit");
    expect(question.waits()).toBe(false);
    expect(quit).toHaveBeenCalledOnce();
    expect(question.hold()).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
  });
  it("closes only the window, or nothing, and asks again the next time", () => {
    const { question, ask, close, quit } = setUp();
    for (const answer of ["close", "cancel", "x", undefined]) {
      expect(question.hold()).toBe(true);
      question.answer(answer);
    }
    expect([close.mock.calls.length, quit.mock.calls.length, ask.mock.calls.length]).toEqual([1, 0, 4]);
  });
  it("lets a second quit through, so a window that never answers can't hold Studio open", () => {
    const { question } = setUp();
    expect(question.hold()).toBe(true);
    expect(question.hold()).toBe(false);
  });
  it("never stops the computer from shutting down", () => {
    const { question, ask } = setUp();
    question.pass();
    expect(question.hold()).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });
  it("takes no answer when nothing was asked, or after the window went away", () => {
    const { question, quit } = setUp();
    question.answer("quit");
    question.hold();
    question.forget();
    question.answer("quit");
    expect(quit).not.toHaveBeenCalled();
    expect(question.hold()).toBe(true);
  });
});
