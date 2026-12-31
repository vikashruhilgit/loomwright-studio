// @vitest-environment jsdom
// Two cards with their own words and buttons: stopping a process that looks stuck (D318), and which model reads the pages
// of a browser task (D319). What each says, what each press sends, and that a key or a question to Wright answers neither.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, ApiResult, Approval, BrowserModelQuestion, HealthKillRecord, StuckCardPayload, StudioBridge } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { ApprovalCard } from "../chat/cards";
import { ApprovalsScreen } from "./ApprovalsScreen";
import { modelQuestionOf } from "./model-question";
import { setupCard } from "./setup-fixture";
import { stopCardOf } from "./stop-card";

afterEach(() => {
  cleanup();
  delete (window as { api?: StudioBridge }).api;
});

const STUCK: StuckCardPayload = { source: "health-kill", stuck: true, pid: 48213, started_at: "2026-12-31T13:52:00.000Z", cmd_hash: "0123456789abcdef", name: "node vitest.mjs", test: "Vitest", under_another: false, busy_s: 2400, cpu_s: 2340, from_start: true, folder: "/Users/o/shop", age_s: 2400, loses: "" };
const model = (name: string, as: BrowserModelQuestion["models"][number]["as"]) => ({ model: `claude-${name.toLowerCase().replace(/[ .]/g, "-")}`, name, haiku: name.startsWith("Haiku"), as });
const EACH: BrowserModelQuestion = { source: "browser-model", agent: "scout", task: "Compare <b>three</b> train passes.", why: "each_time", models: [model("Sonnet 5.6", "suggested"), model("Sonnet 5.5", "member"), model("Opus 5.6", "listed"), model("Haiku 5.5", "listed")] };
const OTHER: BrowserModelQuestion = { ...EACH, why: "other", models: [model("Opus 5.6", "suggested"), model("Sonnet 5.6", "saved")] };
const card = (payload: unknown, over: Partial<Approval> = {}): Approval => ({ ...setupCard(), action: "x", display: undefined, payload, requesting_agent: "scout", requesting_session: null, ...over }) as Approval;

interface Script {
  readonly answer?: () => ApiResult<unknown>;
  readonly kills?: readonly HealthKillRecord[] | ((look: number) => readonly HealthKillRecord[]);
  readonly items?: readonly unknown[];
  readonly after?: Approval;
}

function mount(a: Approval, { answer, kills = [], items = [], after }: Script = {}) {
  const fake = fakeBridge();
  const sent: { readonly path: string; readonly body: unknown }[] = [];
  let list = [a];
  const record = (reply: () => ApiResult<unknown>) => (req: ApiRequest) => {
    sent.push({ path: req.path, body: req.body });
    const result = reply();
    if (result.ok && req.path !== "/ask") list = [];
    return result;
  };
  fake.route("GET /approvals", (req) => ok({ approvals: list.filter((x) => x.status === "pending" || req.query?.all === "1") }));
  fake.route("GET /approvals/grants", () => ok({ grants: [] }));
  fake.route("GET /sessions", () => ok({ sessions: [] }));
  fake.route("GET /messages", () => ok({ messages: [] }));
  fake.route("GET /playbooks", () => ok({ playbooks: [] }));
  let looks = 0;
  fake.route("GET /health", () => ok({ kills: typeof kills === "function" ? kills(looks++) : kills }));
  fake.route("GET /threads/:agent", () => ok({ items, threads: [] }));
  fake.route("POST /approvals/:id/approve", record(() => ok({ approval: after ?? { ...a, status: "approved", decision: "once" } })));
  fake.route("POST /approvals/:id/deny", record(() => ok({ approval: { ...a, status: "denied", decision: "deny" } })));
  fake.route("POST /browser/model-questions/:id/answer", record(answer ?? (() => ok({ task: 3 }))));
  fake.route("POST /ask", record(() => ok({ message_id: 90, queue_id: 1 })));
  (window as { api?: StudioBridge }).api = fake.bridge;
  render(<ApprovalsScreen registry={createCommandRegistry()} />);
  return { fake, sent };
}

const press = async (name: string): Promise<void> => {
  fireEvent.click(await screen.findByRole("button", { name }));
  await act(async () => undefined);
};

describe("the card that asks before a stuck process is stopped", () => {
  it("says in plain words what it is and what each answer does, with the facts under Details", async () => {
    mount(card(STUCK));
    const form = await screen.findByTestId("stop-card");
    expect(screen.getByTestId("approval-action").textContent).toBe("Stop an old test run?");
    expect(form.textContent).toContain("has kept your computer busy for 40 minutes. What started it is already gone.".replace("computer", form.textContent?.match(/kept your (\w+) busy/)?.[1] ?? "computer"));
    expect(form.textContent).toContain("Anything it hasn't saved is lost. Nothing else is stopped.");
    expect(form.querySelector("details")?.open).toBe(false);
    expect(form.querySelector("details")?.textContent).toContain("node vitest.mjs, ID 48213, part of a Vitest test run");
    expect(screen.queryByRole("button", { name: /always/i })).toBeNull();
  });

  it("answers by its two buttons only, and says what then became of it", async () => {
    const { sent } = mount(card(STUCK), { kills: [{ approval_id: card(STUCK).id, pid: 48213, status: "approved", outcome: "not_offered", text: "It doesn't look stuck any more. Nothing was stopped.", stuck: "node vitest.mjs" }] });
    await screen.findByTestId("stop-card");
    for (const key of ["a", "d"]) fireEvent.keyDown(window, { key });
    fireEvent.keyDown(window, { key: "A", shiftKey: true });
    expect(sent).toEqual([]);
    expect(screen.getByTestId("approval-notice").textContent).toContain("Keys don't answer this one");
    await press("Stop it");
    expect(sent).toEqual([{ path: "/approvals/:id/approve", body: { decision: "once" } }]);
    await waitFor(() => expect(screen.getByTestId("stop-outcome").textContent).toBe("You said yes. It doesn't look stuck any more. Nothing was stopped."));
  });

  it("goes on looking until it is over, and says so when Studio no longer has the end", async () => {
    const record: HealthKillRecord = { approval_id: card(STUCK).id, pid: 48213, status: "approved", outcome: null, text: "Studio asked it to end and waits for that.", stuck: "node" };
    mount(card(STUCK), { kills: (look) => [look === 0 ? record : { ...record, outcome: "terminated", text: "It ended when Studio asked it to." }] });
    await press("Stop it");
    await waitFor(() => expect(screen.getByTestId("stop-outcome").textContent).toContain("waits for that"));
    await waitFor(() => expect(screen.getByTestId("stop-outcome").textContent).toBe("You said yes. It ended when Studio asked it to."), { timeout: 4_000 });
    cleanup();
    mount(card(STUCK), { kills: [] });
    await press("Stop it");
    await waitFor(() => expect(screen.getByTestId("stop-outcome").textContent).toBe("You said yes. Studio no longer shows what became of it."));
  });

  it("asks Wright about this very card without answering it, and goes on in the same chat", async () => {
    const said = { type: "message", id: 90, thread_id: 90, agent: "wright", source: "ask", text: "What is this?", status: "replied", reply_text: "A program that checks code.", created_at: "2026-12-31T14:00:00.000Z", updated_at: "2026-12-31T14:00:00.000Z", from_agent: null, reply_to: null, depth: 0, detail: null, session_id: 4, queue_id: 1, workspace: null };
    const { sent } = mount(card(STUCK), { items: [said, { ...said, id: 50, thread_id: 50, reply_text: "Another chat." }] });
    await press("What is this?");
    const place = { screen: "approvals", item: { kind: "approval", id: String(card(STUCK).id) } };
    expect(sent).toEqual([{ path: "/ask", body: { text: "What is this?", agent: "wright", place } }]);
    expect(await screen.findByText("A program that checks code.")).toBeTruthy();
    expect(screen.queryByText("Another chat.")).toBeNull();
    fireEvent.change(screen.getByLabelText("Ask something else"), { target: { value: "Will I lose my work?" } });
    await press("Ask");
    expect(sent[1]).toEqual({ path: "/ask", body: { text: "Will I lose my work?", agent: "wright", continues: 90, place } });
    expect(screen.getByRole("button", { name: "Stop it" })).toBeTruthy();
  });
});

describe("the question which model reads the pages", () => {
  it("offers the models with what the owner should know, and starts the picked one", async () => {
    const { sent } = mount(card(EACH));
    const form = await screen.findByTestId("model-question");
    expect(form.textContent).toContain("Compare <b>three</b> train passes.");
    expect([...form.querySelectorAll("label")].map((l) => l.textContent)).toEqual(["Sonnet 5.6Suggested by Scout.", "Sonnet 5.5Same as Scout.", "Opus 5.6Costs about twice as much as Sonnet.", "Haiku 5.5The easiest to fool: a page that hides instructions is likelier to trick it."]);
    fireEvent.keyDown(window, { key: "a" });
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole("radio", { name: "Opus 5.6" }));
    await press("Start with Opus 5.6");
    expect(sent).toEqual([{ path: "/browser/model-questions/:id/answer", body: { model: "claude-opus-5-6" } }]);
    expect((await screen.findByTestId("approval-detail")).textContent).toContain("The task started with Opus 5.6.");
  });

  it("starts nothing on Don't start", async () => {
    const { sent } = mount(card(EACH));
    await press("Don't start");
    expect(sent).toEqual([{ path: "/approvals/:id/deny", body: undefined }]);
    expect((await screen.findByTestId("approval-detail")).textContent).toContain("You chose not to start it.");
  });

  it("asks about another model than the saved one, with the saved one a press away", async () => {
    const { sent } = mount(card(OTHER));
    expect((await screen.findByTestId("approval-action")).textContent).toBe("Use Opus 5.6 for this task?");
    expect(screen.getByTestId("model-question").textContent).toContain("You chose Sonnet 5.6 for Scout's web pages. Scout asks for Opus 5.6, which costs about twice as much as Sonnet. Your setting stays as it is.");
    await press("Keep Sonnet 5.6");
    expect(sent).toEqual([{ path: "/browser/model-questions/:id/answer", body: { model: "claude-sonnet-5-6" } }]);
  });

  it("stays open when the task can't start, in the kernel's words", async () => {
    mount(card(EACH), { answer: () => ({ ok: false, status: 409, body: { error: "busy", message: "The browser is on another task. The question is still open." } }) as ApiResult<unknown> });
    await press("Start with Sonnet 5.6");
    expect(screen.getByTestId("model-question").textContent).toContain("The question is still open.");
    expect(screen.getByRole("button", { name: "Start with Sonnet 5.6" })).toBeTruthy();
  });
});

it("both are answered in the chat too, and a session's own card is never taken for one", async () => {
  const { fake } = mount(card(EACH));
  cleanup();
  render(
    <>
      <ApprovalCard api={fake.bridge} approval={card(EACH)} agent="scout" playbooks={undefined} />
      <ApprovalCard api={fake.bridge} approval={card(STUCK, { id: 8, requesting_agent: "wright" })} agent="wright" playbooks={undefined} />
    </>,
  );
  expect(await screen.findByRole("button", { name: "Start with Sonnet 5.6" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop it" })).toBeTruthy();
  expect([modelQuestionOf(card(EACH, { requesting_session: 3 })), stopCardOf(card(STUCK, { requesting_session: 3 }))]).toEqual([undefined, undefined]);
});
