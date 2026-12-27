// @vitest-environment jsdom
// D206: "Help me decide" on a question card, state by state, on the panel every surface draws. What matters most: nothing
// here answers but the owner's press, and what a press sends is the kernel's answer shape.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Approval, CardHelp } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { clock, tokensText, waitText } from "./HelpMeDecide";
import { HELP_CARD, HELP_OPTIONS, HELP_QUESTION, NONE_NOW, cardHelp, helpAdvice, helpCard, helpResult } from "./help-fixture";
import { LaneQuestionAnswer } from "./LaneQuestionAnswer";

afterEach(cleanup);

const recommend = (pick: ReturnType<typeof helpResult>["questions"][number]["recommended"]) => [{ ...helpResult().questions[0]!, recommended: pick }];

function show(help: CardHelp | null, card: Partial<Approval> = {}) {
  const fake = fakeBridge();
  const posted: { readonly path: string; readonly body: unknown }[] = [];
  let current = help;
  fake.route("GET /approvals/:id/help", () => ok({ help: current }));
  fake.route("GET /approvals", () => ok({ approvals: [] }));
  for (const path of ["/approvals/:id/approve", "/approvals/:id/hold", "/approvals/:id/release", "/approvals/:id/help", "/approvals/:id/help/stop"]) {
    fake.route(`POST ${path}`, (req) => {
      posted.push({ path, body: req.body });
      return ok({ help: current });
    });
  }
  const view = render(<LaneQuestionAnswer api={fake.bridge} approval={helpCard({ ...(help === null ? {} : { help: "ready" }), ...card })} />);
  return { fake, posted, view, set: (next: CardHelp) => (current = next) };
}
const body = (): string => document.body.textContent ?? "";

describe("before help is asked for", () => {
  it("offers the button beside the advice, says what it costs, and reads nothing", async () => {
    const { fake } = show(null);
    expect(screen.getByTestId("help-start").textContent).toBe("Help me decide");
    expect(screen.getByTestId("card-advice-use").dataset.variant).toBe("primary");
    expect(body()).toContain("advice, not checked");
    expect(body()).toContain("30k to 55k tokens");
    await Promise.resolve();
    expect(fake.requestsTo("GET /approvals/:id/help")).toHaveLength(0);
    expect(screen.queryByTestId("help-hold")).toBeNull();
  });

  it("offers it on a card with no advice too, with the form in place", () => {
    show(null, { advice: undefined });
    expect(screen.getByTestId("help-start")).toBeDefined();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.queryByTestId("card-advice-details")).toBeNull();
  });

  it("a press asks once and shows the check at once, before any list is read again", async () => {
    const { posted, set } = show(null);
    set(cardHelp(Date.now(), { status: "running", ended_at: null, result: null, compare: null, tokens: null, started_at: new Date(Date.now() - 11_000).toISOString() }, { steps: ["Read the run's state"] }));
    fireEvent.click(screen.getByTestId("help-start"));
    fireEvent.click(screen.getByTestId("help-start"));
    await screen.findByTestId("help-checking");
    expect(posted.filter((p) => p.path === "/approvals/:id/help")).toHaveLength(1);
    expect(screen.getByTestId("help-checking").textContent).toContain("Read the run's state");
    expect(screen.getByTestId("help-checking").textContent).toContain("10 s");
  });

  it("shows the kernel's reason when a check can't start, and leaves the card as it was", async () => {
    const { fake } = show(null);
    fake.route("POST /approvals/:id/help", () => ({ ok: false, status: 409, body: { error: "paused", message: "Studio is paused. Nothing was used." } }));
    fireEvent.click(screen.getByTestId("help-start"));
    expect((await screen.findByTestId("help-refused")).textContent).toBe("A check can't start right nowStudio is paused. Nothing was used.");
    expect(screen.getByTestId("help-start")).toBeDefined();
    expect(screen.getByTestId("card-advice-use").dataset.variant).toBe("primary");
  });
});

describe("while the check runs", () => {
  it("the card can still be answered, and Stop asks the kernel to stop", async () => {
    const { posted } = show(cardHelp(Date.now(), { status: "running", ended_at: null, result: null, compare: null, tokens: null }), { help: "checking" });
    await screen.findByTestId("help-checking");
    expect(screen.queryByTestId("help-start")).toBeNull();
    fireEvent.click(screen.getByTestId("help-stop"));
    await waitFor(() => expect(posted.map((p) => p.path)).toEqual(["/approvals/:id/help/stop"]));
    fireEvent.click(screen.getByTestId("card-advice-use"));
    await waitFor(() => expect(posted.at(-1)?.path).toBe("/approvals/:id/approve"));
  });
});

describe("a list and a card read at different moments", () => {
  const running = (id: number): CardHelp => cardHelp(Date.now(), { id, status: "running", ended_at: null, result: null, compare: null, tokens: null });

  it("a second check shows at once, though the list never said that the first one ended", async () => {
    vi.useFakeTimers();
    try {
      const { fake, view, set } = show(running(1), { help: "checking" });
      const settle = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      const listed = () => view.rerender(<LaneQuestionAnswer api={fake.bridge} approval={helpCard({ help: "checking" })} />);
      const reads = () => fake.requestsTo("GET /approvals/:id/help").length;
      await settle(0);
      expect(screen.getByTestId("help-checking")).toBeDefined();
      // The card's own read sees the first check end. The list still says "checking".
      set(cardHelp(Date.now(), { id: 1 }));
      await settle(2_000);
      expect(screen.queryByTestId("help-checking")).toBeNull();
      expect(screen.getByTestId("help-facts")).toBeDefined();
      // A second check began before the list was read again, so its word never changed.
      set(running(2));
      listed();
      await settle(0);
      expect(screen.getByTestId("help-checking")).toBeDefined();
      // A list that agrees with the card asks for nothing more.
      const before = reads();
      listed();
      await settle(0);
      expect(reads()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an old answer that lands after the newer list is read again", async () => {
    vi.useFakeTimers();
    try {
      const { fake, view } = show(running(1), { help: "checking" });
      const settle = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      await settle(0);
      // The next read is answered when the first check has ended, but its answer is late.
      let land = (): void => undefined;
      const late = new Promise<void>((done) => (land = done));
      fake.route("GET /approvals/:id/help", () => late.then(() => ok({ help: cardHelp(Date.now(), { id: 1 }) })));
      await settle(2_000);
      // Meanwhile the list is read with the second check in it, and says the same word as before.
      fake.route("GET /approvals/:id/help", () => ok({ help: running(2) }));
      view.rerender(<LaneQuestionAnswer api={fake.bridge} approval={helpCard({ help: "checking" })} />);
      await settle(0);
      land();
      await settle(0);
      expect(screen.getByTestId("help-checking")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("when the help is there", () => {
  it("they agree: one main button, sent as the card's recommendation; the facts and what it cost below", async () => {
    const { posted } = show(cardHelp(Date.now()));
    await screen.findByText("LW Manager and the check agree");
    expect(document.querySelectorAll('.approvals-advice [data-variant="primary"]')).toHaveLength(1);
    const facts = screen.getByTestId("help-facts").textContent ?? "";
    for (const word of ["True", "Partly true", "Not true", "What would change this:", "guard-backstop.sh:88"]) expect(facts).toContain(word);
    expect(screen.getByTestId("help-cost").textContent).toMatch(/^Checked \d\d:\d\d · 38 s · 30k tokens\. It only read\. It didn't run any tests\.$/);
    fireEvent.click(screen.getByTestId("help-use"));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ path: "/approvals/:id/approve", body: { decision: "once", answers: { [HELP_QUESTION]: HELP_OPTIONS[2] }, findings: { [HELP_QUESTION]: [1, 2] }, recommended: true } });
  });

  it("they differ: two equal choices, no main button; the check's pick is sent as a plain answer", async () => {
    const { posted } = show(cardHelp(Date.now(), { result: helpResult({ questions: recommend(NONE_NOW) }), compare: { agree: false, differs: "Whether problem 1 can happen here." } }));
    const two = await screen.findByTestId("help-two");
    expect(document.querySelectorAll('.approvals-advice [data-variant="primary"]')).toHaveLength(0);
    expect(within(two).getAllByRole("button").map((b) => b.textContent)).toEqual([`Use ${HELP_OPTIONS[2]} (1, 2)`, `Use ${HELP_OPTIONS[0]}`]);
    expect(screen.getByTestId("help-differs").textContent).toBe("Where they differ: Whether problem 1 can happen here.");
    fireEvent.click(screen.getByTestId("help-use"));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]?.body).toEqual({ decision: "once", answers: { [HELP_QUESTION]: HELP_OPTIONS[0] } });
  });

  it("the same option for other findings is a difference, not agreement", async () => {
    show(cardHelp(Date.now(), { result: helpResult({ questions: recommend({ label: HELP_OPTIONS[2], findings: [1] }) }), compare: { agree: false, differs: null } }));
    await screen.findByTestId("help-two");
  });

  it("a check with no earlier advice is the one recommendation, sent as a plain answer", async () => {
    const { posted } = show(cardHelp(Date.now(), { compare: null }), { advice: undefined });
    const use = await screen.findByTestId("help-use");
    expect(use.dataset.variant).toBe("primary");
    fireEvent.click(use);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]?.body).not.toHaveProperty("recommended");
  });

  it("a pick the kernel won't take in one click has no button, on either side", async () => {
    const no = { ok: false, why: "that option needs a ruling in words" } as const;
    show(cardHelp(Date.now(), { result: helpResult({ one_click: no }) }));
    await screen.findByTestId("help-no-click");
    expect(screen.queryByTestId("help-use")).toBeNull();
    cleanup();
    show(cardHelp(Date.now()), { advice: { ...helpAdvice, one_click: no } });
    await screen.findByText("LW Manager and the check agree");
    expect(screen.queryByTestId("help-use")).toBeNull();
  });

  it("no solid ground: it recommends nothing, and the Manager's advice loses the main button", async () => {
    show(cardHelp(Date.now(), { result: helpResult({ questions: recommend(null), checked: [], not_confirmed: [{ what: "Whether the tests pass", why: "Nothing here records a test run." }] }), compare: null }));
    await screen.findByTestId("help-no-pick");
    expect(screen.queryByTestId("help-use")).toBeNull();
    expect(screen.getByTestId("card-advice-use").dataset.variant).toBe("secondary");
    expect(screen.getByTestId("help-facts").textContent).toContain("Not confirmed");
  });

  it("a thing it couldn't confirm is counted above and marked in the list", async () => {
    show(cardHelp(Date.now(), { result: helpResult({ not_confirmed: [{ what: "Whether the tests pass", why: "No run is recorded." }] }) }));
    expect((await screen.findByTestId("help-unconfirmed")).textContent).toContain("One thing couldn't be confirmed");
  });

  it("model text is never markup", async () => {
    show(cardHelp(Date.now(), { result: helpResult({ why: "<img src=x onerror=alert(1)>" }) }));
    await screen.findByTestId("help-use");
    expect(document.querySelector("img")).toBeNull();
    expect(body()).toContain("<img src=x");
  });
});

describe("help that can't be used", () => {
  it("failed: why, what it used, and a way to try again; the advice stands", async () => {
    show(cardHelp(Date.now(), { status: "failed", outcome: "took_too_long", result: null, compare: null, tokens: 12_100 }), { help: "failed" });
    const band = await screen.findByTestId("help-failed");
    expect(band.textContent).toContain("It was stopped after 3 minutes without an answer. It used 12k tokens. LW Manager's advice above is still not checked.");
    expect(within(band).getByTestId("help-start").textContent).toBe("Check again");
    expect(screen.getByTestId("card-advice-use")).toBeDefined();
  });

  it("out of date: says so first, takes its own button away, and folds the old help", async () => {
    show(cardHelp(Date.now(), { out_of_date: "pull_request_moved" }), { help: "out_of_date" });
    expect((await screen.findByTestId("help-outdated")).textContent).toContain("The pull request changed after the check");
    expect(screen.queryByTestId("help-use")).toBeNull();
    expect(screen.getByTestId("card-advice-use").dataset.variant).toBe("secondary");
    expect((screen.getByTestId("help-old") as HTMLDetailsElement).open).toBe(false);
  });

  it("the question is no longer waiting: no button at all, and no hold line", async () => {
    show(cardHelp(Date.now(), { out_of_date: "card_gone" }, { pending: false, hold: null }), { help: "over" });
    await screen.findByTestId("help-gone");
    for (const id of ["help-use", "help-start", "card-advice-use", "help-hold"]) expect(screen.queryByTestId(id)).toBeNull();
  });
});

describe("who may answer, and until when", () => {
  it("held for a time: the end time, the lane's wait, and both ways to end it", async () => {
    const help = cardHelp(Date.now());
    const { posted } = show(help);
    const line = await screen.findByTestId("help-hold");
    expect(line.textContent).toContain(`LW Manager won't answer while you read this. After ${clock(help.hold!.until)} it may again. Lane L7 has waited 4 min.`);
    fireEvent.click(screen.getByTestId("help-keep"));
    await waitFor(() => expect(posted.at(-1)?.path).toBe("/approvals/:id/hold"));
    await waitFor(() => expect(screen.getByTestId("help-release").hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByTestId("help-release"));
    await waitFor(() => expect(posted.at(-1)?.path).toBe("/approvals/:id/release"));
  });

  it.each([
    ["kept", { hold: null, kept: true }, "Held for you It stays yours until you answer.", ["Let LW Manager answer"]],
    ["ended", { hold: null }, "LW Manager may answer this again.", ["Keep it for me"]],
    ["yours", { manager_may_answer: false }, "LW Manager left this one to you, so nobody else will answer it.", []],
  ] as const)("%s", async (mode, over, words, buttons) => {
    show(cardHelp(Date.now(), {}, over));
    const line = await screen.findByTestId("help-hold");
    expect(line.dataset.hold).toBe(mode);
    expect(line.textContent).toContain(words);
    expect(within(line).queryAllByRole("button").map((b) => b.textContent)).toEqual(buttons);
  });
});

it("the words for a wait and for tokens", () => {
  expect([0, 59_000, 60_000, 3_600_000, 4_020_000].map(waitText)).toEqual(["less than a minute", "less than a minute", "1 min", "1 h", "1 h 7 min"]);
  expect([null, 0, 999, 30_412].map(tokensText)).toEqual(["tokens not measured", "0 tokens", "999 tokens", "30k tokens"]);
  expect(HELP_CARD).toBe(276);
});
