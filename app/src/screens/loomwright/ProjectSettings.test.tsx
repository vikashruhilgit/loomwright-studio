// @vitest-environment jsdom
// lq5: the Run settings tab. The Manager picker (any crew member but Wright; the kernel's refusal in words), the
// question kinds from the active catalog (human-only and policy-exempt codes listed but not selectable; unset answers
// nothing), the answer cap, the run limit (unset reads one at a time), the merge placeholder, and the Manager's answers
// with their citations. Each write is exactly its owner route.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ManagerAnswer, ProjectQuestionSettingsResponse, RosterEntry, RunQueueResponse } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { MERGE_PLACEHOLDER, ProjectSettingsTab, kindRows, wholeOrEmpty } from "./ProjectSettings";
import { refused, workspace } from "./test-fixtures";

afterEach(cleanup);

const CATALOG = {
  version: "18.10.0",
  codes: [
    { code: "AUT-SUMMARY", policy: "auto", labels: ["Keep summary", "Drop summary"] },
    { code: "LP-CLARIFY", policy: "human-only", labels: ["Answer", "Skip"] },
    { code: "LP-SAVE-NOTE", policy: "auto", labels: ["Save"] },
  ],
};

const settings = (over: Partial<ProjectQuestionSettingsResponse> = {}): ProjectQuestionSettingsResponse => ({
  workspace_id: 5,
  allowed_kinds: [],
  answer_cap: null,
  set_at: null,
  answers_nothing: true,
  selectable: ["run_stop_question", "AUT-SUMMARY"],
  catalog: CATALOG,
  ...over,
});

const crew = (id: string, display_name: string): RosterEntry => ({ id, display_name, avatar: { shape: "fish", hue: "crew-teal" }, status: "active", created_by: null, approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null }) as unknown as RosterEntry;

const answer = (id: number, run_id: string): ManagerAnswer => ({ id, at: "2026-12-06T10:00:00.000Z", by: "lw-manager", kind: "AUT-SUMMARY", workspace_id: 5, run_id, session: 40, question: "Keep the summary?", answer: "Keep summary", citations: [{ file: ".supervisor/jobs/brief.md", quote: "keep the summary" }] });

const limitQueue = (runs_at_once: number | null): RunQueueResponse => ({ limit: { state: runs_at_once === null ? "unset" : "set", runs_at_once, effective: runs_at_once ?? 1 }, running: [], queued: [], checkouts: [] });

function kernel(): FakeBridge & { state: { manager: string | null; settings: ProjectQuestionSettingsResponse; limit: number | null; answers: ManagerAnswer[] } } {
  const fake = fakeBridge() as FakeBridge & { state: { manager: string | null; settings: ProjectQuestionSettingsResponse; limit: number | null; answers: ManagerAnswer[] } };
  fake.state = { manager: null, settings: settings(), limit: null, answers: [] };
  fake.route("GET /loomwright/workspaces/:id/manager", () => ok({ workspace_id: 5, manager: fake.state.manager, set_at: null }));
  fake.route("GET /agents", () => ok({ agents: [crew("wright", "Wright"), crew("lw-manager", "LW Manager"), crew("quiet", "Quiet")] }));
  fake.route("GET /loomwright/workspaces/:id/manager/questions", () => ok(fake.state.settings));
  fake.route("GET /automate/run-queue", () => ok(limitQueue(fake.state.limit)));
  fake.route("GET /loomwright/workspaces/:id/manager/answers", () => ok({ workspace_id: 5, answers: fake.state.answers }));
  return fake;
}

function mount(fake: FakeBridge) {
  return render(<ProjectSettingsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
}

describe("words", () => {
  it("lists Studio's kind first, then each catalog code, with human-only and policy-exempt codes not selectable", () => {
    const rows = kindRows(settings({ allowed_kinds: [{ kind: "OLD-CODE", state: "unknown" }] }));
    expect(rows.map((r) => [r.kind, r.selectable])).toEqual([
      ["run_stop_question", true],
      ["AUT-SUMMARY", true],
      ["LP-CLARIFY", false],
      ["LP-SAVE-NOTE", false],
      ["OLD-CODE", false],
    ]);
    expect(rows[2]?.why).toMatch(/human-only/);
    expect(rows[3]?.why).toMatch(/never lets a policy answer/);
    expect(rows[1]?.detail).toBe("Options: Keep summary / Drop summary");
  });

  it("reads a whole number in bounds, empty as unset, anything else as invalid", () => {
    expect(wholeOrEmpty("", 1, 32)).toBeNull();
    expect(wholeOrEmpty(" 4 ", 1, 32)).toBe(4);
    expect(wholeOrEmpty("0", 1, 32)).toBeUndefined();
    expect(wholeOrEmpty("33", 1, 32)).toBeUndefined();
    expect(wholeOrEmpty("2.5", 1, 32)).toBeUndefined();
  });
});

describe("Run settings", () => {
  it("shows the merge placeholder and, with nothing set, says the Manager answers nothing and runs start one at a time", async () => {
    const fake = kernel();
    mount(fake);
    expect(screen.getByTestId("loomwright-settings-merge").textContent).toBe(MERGE_PLACEHOLDER);
    expect((await screen.findByTestId("loomwright-settings-questions-summary")).textContent).toMatch(/answers nothing/);
    expect((await screen.findByTestId("loomwright-settings-limit-now")).textContent).toBe("Not set: one run at a time, across every project.");
    expect((await screen.findByTestId("loomwright-settings-answers-none")).textContent).toMatch(/answered no question/);
  });

  it("puts a picked crew member (never Wright) in the slot, and shows the kernel's refusal in words", async () => {
    const fake = kernel();
    const sent: unknown[] = [];
    fake.route("PUT /loomwright/workspaces/:id/manager", (req) => {
      sent.push(req.body);
      if ((req.body as { agent: string }).agent === "quiet") return refused(409, "manager_scope_too_broad", "Quiet's charter grants what a Manager may not: Skill");
      fake.state.manager = "lw-manager";
      return ok({ workspace_id: 5, manager: "lw-manager", set_at: "t" });
    });
    mount(fake);
    const pick = (await screen.findByTestId("loomwright-settings-manager-pick")) as HTMLSelectElement;
    await waitFor(() => expect(Array.from(pick.options).map((o) => o.value)).toEqual(["lw-manager", "quiet"]));
    fireEvent.change(pick, { target: { value: "quiet" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-manager-set"));
    expect((await screen.findByTestId("loomwright-settings-manager-problem")).textContent).toMatch(/grants what a Manager may not: Skill/);
    fireEvent.change(pick, { target: { value: "lw-manager" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-manager-set"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-manager").getAttribute("data-manager")).toBe("lw-manager"));
    fireEvent.click(screen.getByTestId("loomwright-settings-manager-clear"));
    await waitFor(() => expect(sent).toEqual([{ agent: "quiet" }, { agent: "lw-manager" }, { agent: null }]));
  });

  it("saves only selectable kinds and the cap through the owner's route; a human-only code can't be ticked", async () => {
    const fake = kernel();
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", (req) => {
      expect(req.body).toEqual({ allowed_kinds: ["AUT-SUMMARY"], answer_cap: 2 });
      fake.state.settings = settings({ allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answer_cap: 2, answers_nothing: false });
      return ok(fake.state.settings);
    });
    mount(fake);
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    const box = (kind: string): HTMLInputElement => within(kinds.find((k) => k.getAttribute("data-kind") === kind) as HTMLElement).getByRole("checkbox");
    expect(box("LP-CLARIFY").disabled).toBe(true);
    expect(box("LP-SAVE-NOTE").disabled).toBe(true);
    fireEvent.click(box("AUT-SUMMARY"));
    const cap = within(screen.getByTestId("loomwright-settings-questions")).getByLabelText("Most answers per run");
    for (const bad of ["x", "0", "51"]) {
      fireEvent.change(cap, { target: { value: bad } });
      expect((screen.getByTestId("loomwright-settings-questions-save") as HTMLButtonElement).disabled, bad).toBe(true);
    }
    expect(screen.getByText("A whole number from 1 to 50, or empty.")).toBeTruthy();
    expect((screen.getByTestId("loomwright-settings-questions-save") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(cap, { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions-summary").textContent).toMatch(/may answer 1 kind, at most 2 per run/));
  });

  // #436's CI flake: the form was copied from each read in an effect, so a read landing after the owner's tick (the first
  // read's effect, or any re-read) wiped it and the save sent nothing ticked. A refused save re-reads; the edit stays.
  it("never lets a read overwrite the owner's unsaved edit, in the question settings or the run limit", async () => {
    const fake = kernel();
    // Each re-read is told apart on screen (the catalog version; the stored limit, as another writer would change it).
    let gets = 0;
    fake.route("GET /loomwright/workspaces/:id/manager/questions", () => {
      gets += 1;
      return ok(settings({ catalog: { ...CATALOG, version: `18.10.${gets}` } }));
    });
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", () => refused(409, "busy", "Try again"));
    let limitGets = 0;
    fake.route("GET /automate/run-queue", () => {
      limitGets += 1;
      return ok(limitQueue(limitGets === 1 ? null : 3));
    });
    fake.route("PUT /automate/run-queue/limit", () => refused(409, "busy", "Try again"));
    mount(fake);
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    const tick = within(kinds.find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    fireEvent.click(tick);
    fireEvent.change(within(screen.getByTestId("loomwright-settings-questions")).getByLabelText("Most answers per run"), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    expect((await screen.findByTestId("loomwright-settings-questions-problem")).textContent).toBe("Try again");
    await screen.findByText("From Loomwright 18.10.2's question catalog.");
    await act(async () => undefined); // let any effect of that read run before looking (the gap the flake lived in)
    expect(tick.checked).toBe(true);
    expect((within(screen.getByTestId("loomwright-settings-questions")).getByLabelText("Most answers per run") as HTMLInputElement).value).toBe("2");
    expect(screen.getByTestId("loomwright-settings-questions-unsaved")).toBeTruthy();
    const input = (await screen.findByTestId("loomwright-settings-limit-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "4" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-limit-save"));
    await screen.findByText("Try again", { selector: "[data-testid='loomwright-settings-limit'] [role='alert']" });
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-limit-now").textContent).toBe("3 runs at once, across every project."));
    await act(async () => undefined);
    expect((screen.getByTestId("loomwright-settings-limit-input") as HTMLInputElement).value).toBe("4");
  });

  // An accepted save gives way to the read that follows, unless the owner edits again before that read lands: the new
  // edit is not saved yet, so the read must not discard it.
  it("an accepted save shows what the kernel stored, and an edit made before the post-save read lands survives it", async () => {
    const fake = kernel();
    let putDone = false;
    let land: (() => void) | null = null;
    fake.route("GET /loomwright/workspaces/:id/manager/questions", () => {
      if (!putDone) return ok(fake.state.settings);
      // The post-save read: held until the test lets it land.
      return new Promise((resolve) => {
        land = () => resolve(ok(fake.state.settings));
      });
    });
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", (req) => {
      expect(req.body).toEqual({ allowed_kinds: ["AUT-SUMMARY"], answer_cap: 2 });
      fake.state.settings = settings({ allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answer_cap: 2, answers_nothing: false });
      putDone = true;
      return ok(fake.state.settings);
    });
    mount(fake);
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    const tick = within(kinds.find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    const cap = (): HTMLInputElement => within(screen.getByTestId("loomwright-settings-questions")).getByLabelText("Most answers per run");
    fireEvent.click(tick);
    fireEvent.change(cap(), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    await screen.findByText("Saved.");
    await waitFor(() => expect(land).not.toBeNull());
    // The save was accepted and its read is in flight: nothing is unsaved, so Save is off.
    expect((screen.getByTestId("loomwright-settings-questions-save") as HTMLButtonElement).disabled).toBe(true);
    // Still the pre-save read on screen; the owner edits the cap again.
    expect(screen.getByTestId("loomwright-settings-questions-summary").textContent).toMatch(/answers nothing/);
    fireEvent.change(cap(), { target: { value: "3" } });
    act(() => (land as unknown as () => void)());
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions-summary").textContent).toMatch(/may answer 1 kind, at most 2 per run/));
    await act(async () => undefined);
    expect(cap().value).toBe("3");
    expect(screen.getByTestId("loomwright-settings-questions-unsaved")).toBeTruthy();
  });

  // D87: the lane watchdog's period and action are the owner's (invariant 1); unset shows the default that runs.
  it("stuck lanes: shows the default that runs while unset, saves the owner's minutes and action, and goes back to the default", async () => {
    const fake = kernel();
    const DEFAULT = { after_minutes: 20, action: "wake_or_card" as const };
    let stored: { after_minutes: number; action: "wake_or_card" | "card" | "off" } | null = null;
    const view = () => ({ state: stored === null ? ("unset" as const) : ("set" as const), after_minutes: stored?.after_minutes ?? null, action: stored?.action ?? null, effective: stored ?? DEFAULT, default: DEFAULT });
    const puts: unknown[] = [];
    fake.route("GET /automate/lane-watchdog", () => ok({ setting: view(), waits: [] }));
    fake.route("PUT /automate/lane-watchdog", (req) => {
      puts.push(req.body);
      const b = req.body as { after_minutes?: number; action?: "card"; setting?: null };
      stored = b.setting === null ? null : { after_minutes: b.after_minutes as number, action: b.action as "card" };
      return ok({ setting: view() });
    });
    mount(fake);
    expect((await screen.findByTestId("loomwright-settings-watchdog-now")).textContent).toBe("Not set, so the default runs: after 20 min. Wake the run's coordinator; if it can't be woken, or the wake didn't help, ask in Approvals.");
    expect((screen.getByTestId("loomwright-settings-watchdog-save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("loomwright-settings-watchdog-default")).toBeNull();
    fireEvent.change(screen.getByTestId("loomwright-settings-watchdog-minutes"), { target: { value: "45" } });
    fireEvent.change(screen.getByTestId("loomwright-settings-watchdog-action"), { target: { value: "card" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-watchdog-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-watchdog-now").textContent).toBe("Set: after 45 min. Ask in Approvals only (never wake by itself)."));
    fireEvent.click(screen.getByTestId("loomwright-settings-watchdog-default"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-watchdog").getAttribute("data-state")).toBe("unset"));
    expect(puts).toEqual([{ after_minutes: 45, action: "card" }, { setting: null }]);
  });

  it("run limit: Save is off while an accepted save's read is in flight, and an edit made before that read lands survives it", async () => {
    const fake = kernel();
    let putDone = false;
    let land: (() => void) | null = null;
    fake.route("GET /automate/run-queue", () => {
      if (!putDone) return ok(limitQueue(fake.state.limit));
      // The post-save read: held until the test lets it land.
      return new Promise((resolve) => {
        land = () => resolve(ok(limitQueue(fake.state.limit)));
      });
    });
    fake.route("PUT /automate/run-queue/limit", (req) => {
      fake.state.limit = (req.body as { runs_at_once: number | null }).runs_at_once;
      putDone = true;
      return ok({ limit: limitQueue(fake.state.limit).limit });
    });
    mount(fake);
    const input = (): HTMLInputElement => screen.getByTestId("loomwright-settings-limit-input");
    const saveButton = (): HTMLButtonElement => screen.getByTestId("loomwright-settings-limit-save");
    await screen.findByTestId("loomwright-settings-limit-input");
    fireEvent.change(input(), { target: { value: "3" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(land).not.toBeNull());
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "5" } });
    act(() => (land as unknown as () => void)());
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-limit-now").textContent).toBe("3 runs at once, across every project."));
    await act(async () => undefined);
    expect(input().value).toBe("5");
    expect(saveButton().disabled).toBe(false);
  });

  // r3-3: a read started before the save (here the re-read after a refused save) that answers after the save was accepted
  // but before the post-save read lands carries the pre-save values. It must not clear the draft: only a read started
  // after the save shows what the kernel stored. No timers: every GET past the first and the accepted PUT are held by hand.
  it("a read started before an accepted save never clears the draft; only a read started after it does", async () => {
    const fake = kernel();
    let gets = 0;
    const held: ((body: ProjectQuestionSettingsResponse) => void)[] = [];
    fake.route("GET /loomwright/workspaces/:id/manager/questions", () => {
      gets += 1;
      if (gets === 1) return ok(settings({ catalog: { ...CATALOG, version: "18.10.1" } }));
      return new Promise((resolve) => {
        held.push((body) => resolve(ok(body)));
      });
    });
    let puts = 0;
    let acceptPut: (() => void) | null = null;
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", () => {
      puts += 1;
      if (puts === 1) return refused(409, "busy", "Try again");
      return new Promise((resolve) => {
        acceptPut = () => {
          fake.state.settings = settings({ allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answer_cap: 2, answers_nothing: false });
          resolve(ok(fake.state.settings));
        };
      });
    });
    mount(fake);
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    const tick = within(kinds.find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    const cap = (): HTMLInputElement => within(screen.getByTestId("loomwright-settings-questions")).getByLabelText("Most answers per run");
    const saveButton = (): HTMLButtonElement => screen.getByTestId("loomwright-settings-questions-save");
    fireEvent.click(tick);
    fireEvent.change(cap(), { target: { value: "2" } });
    // A refused save re-reads: that read (GET 2) is in flight, held, when the owner saves again.
    fireEvent.click(saveButton());
    expect((await screen.findByTestId("loomwright-settings-questions-problem")).textContent).toBe("Try again");
    await waitFor(() => expect(held.length).toBe(1));
    fireEvent.click(saveButton());
    await waitFor(() => expect(acceptPut).not.toBeNull());
    // The PUT is accepted and GET 2 answers with the pre-save values in the same turn, before React renders: GET 2 is
    // still live (the reload's tick has not committed), so its answer lands after saved().
    (acceptPut as unknown as () => void)();
    (held[0] as (body: ProjectQuestionSettingsResponse) => void)(settings({ catalog: { ...CATALOG, version: "18.10.2-pre-save" } }));
    // The post-save read (GET 3) is in flight and GET 2's answer is on screen; the form still shows the saved edit.
    await waitFor(() => expect(held.length).toBe(2));
    await screen.findByText("From Loomwright 18.10.2-pre-save's question catalog.");
    await act(async () => undefined);
    expect(screen.getByTestId("loomwright-settings-questions-summary").textContent).toMatch(/answers nothing/);
    expect(cap().value).toBe("2");
    expect(tick.checked).toBe(true);
    expect(saveButton().disabled).toBe(true);
    expect(screen.queryByTestId("loomwright-settings-questions-unsaved")).toBeNull();
    // GET 3 lands: the form gives way to what the kernel stored.
    act(() => (held[1] as (body: ProjectQuestionSettingsResponse) => void)(fake.state.settings));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions-summary").textContent).toMatch(/may answer 1 kind, at most 2 per run/));
    await act(async () => undefined);
    expect(cap().value).toBe("2");
    expect(tick.checked).toBe(true);
    expect(saveButton().disabled).toBe(true);
    expect(screen.queryByTestId("loomwright-settings-questions-unsaved")).toBeNull();
  });

  it("an accepted save with no later edit shows the stored values once the post-save read lands", async () => {
    const fake = kernel();
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", () => {
      fake.state.settings = settings({ allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answer_cap: 2, answers_nothing: false });
      return ok(fake.state.settings);
    });
    mount(fake);
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    const tick = within(kinds.find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    const cap = (): HTMLInputElement => within(screen.getByTestId("loomwright-settings-questions")).getByLabelText("Most answers per run");
    fireEvent.click(tick);
    fireEvent.change(cap(), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions-summary").textContent).toMatch(/may answer 1 kind, at most 2 per run/));
    await act(async () => undefined);
    expect(cap().value).toBe("2");
    expect(tick.checked).toBe(true);
    expect(screen.queryByTestId("loomwright-settings-questions-unsaved")).toBeNull();
  });

  // r4-4: switching the project keeps the tab mounted with a new `workspace`. A project's unsaved form (its question
  // settings, its Manager pick) belongs to that project and must not show, or be saved, against the next one. The run
  // limit is global, so its unsaved edit survives the switch.
  it("switching the project starts its question settings and Manager pick fresh; the global run-limit edit survives", async () => {
    const fake = kernel();
    const puts: { id: unknown; body: unknown }[] = [];
    fake.route("GET /loomwright/workspaces/:id/manager/questions", (req) => ok(settings({ workspace_id: Number(req.params?.id), catalog: { ...CATALOG, version: `18.10.0-ws${String(req.params?.id)}` } })));
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", (req) => {
      puts.push({ id: req.params?.id, body: req.body });
      return ok(fake.state.settings);
    });
    const props = { api: fake.bridge, reload: () => undefined, action: null, args: {}, pollMs: 10_000 };
    const { rerender } = render(<ProjectSettingsTab {...props} workspace={5} data={workspace(5)} />);
    await screen.findByText("From Loomwright 18.10.0-ws5's question catalog.");
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    fireEvent.click(within(kinds.find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox"));
    const cap = (): HTMLInputElement => within(screen.getByTestId("loomwright-settings-questions")).getByLabelText("Most answers per run");
    fireEvent.change(cap(), { target: { value: "2" } });
    expect(screen.getByTestId("loomwright-settings-questions-unsaved")).toBeTruthy();
    const pick = (): HTMLSelectElement => screen.getByTestId("loomwright-settings-manager-pick");
    await screen.findByTestId("loomwright-settings-manager-pick");
    await waitFor(() => expect(Array.from(pick().options).map((o) => o.value)).toEqual(["lw-manager", "quiet"]));
    fireEvent.change(pick(), { target: { value: "quiet" } });
    expect(pick().value).toBe("quiet");
    fireEvent.change(await screen.findByTestId("loomwright-settings-limit-input"), { target: { value: "4" } });
    rerender(<ProjectSettingsTab {...props} workspace={7} data={workspace(7)} />);
    await screen.findByText("From Loomwright 18.10.0-ws7's question catalog.");
    await act(async () => undefined);
    const tick = within(screen.getAllByTestId("loomwright-settings-kind").find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    expect(tick.checked).toBe(false);
    expect(cap().value).toBe("");
    expect(screen.queryByTestId("loomwright-settings-questions-unsaved")).toBeNull();
    expect((screen.getByTestId("loomwright-settings-questions-save") as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(Array.from(pick().options).map((o) => o.value)).toEqual(["lw-manager", "quiet"]));
    expect(pick().value).toBe("lw-manager");
    expect((screen.getByTestId("loomwright-settings-limit-input") as HTMLInputElement).value).toBe("4");
    expect(puts).toEqual([]);
  });

  it("D64: an empty cap is no limit, never answers nothing", async () => {
    const fake = kernel();
    fake.state.settings = settings({ allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answer_cap: null, answers_nothing: false });
    mount(fake);
    const summary = await screen.findByTestId("loomwright-settings-questions-summary");
    await waitFor(() => expect(summary.textContent).toMatch(/may answer 1 kind, with no limit per run/));
    expect(summary.textContent).not.toMatch(/answers nothing/);
    expect(screen.getByText(/Empty: no limit\./)).toBeTruthy();
  });

  // Live, 2026-12-09 (event 99438): a Manager approved before the answer tools existed could neither answer nor escalate.
  it("says in plain words when the Manager's charter can't answer yet, and only while some kind is allowed", async () => {
    const fake = kernel();
    fake.state.settings = settings({ allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answers_nothing: false, manager_grant_missing: ["mcp__kernel__kernel_run_question_escalate"] });
    mount(fake);
    const note = await screen.findByTestId("loomwright-settings-grant-missing");
    expect(note.textContent).toContain('the job "Answer run questions"');
    expect(note.textContent).toContain("approve it in Approvals");
    expect(note.textContent).not.toMatch(/mcp__|kernel_/);
    cleanup();
    const none = kernel();
    none.state.settings = settings({ manager_grant_missing: ["mcp__kernel__kernel_run_question_escalate"] });
    mount(none);
    await screen.findByTestId("loomwright-settings-questions-summary");
    expect(screen.queryByTestId("loomwright-settings-grant-missing")).toBeNull();
  });

  it("shows a refused save in words, and a catalog that can't be read", async () => {
    const fake = kernel();
    fake.state.settings = settings({ catalog: { error: "lane-policy.sh missing" }, selectable: ["run_stop_question"] });
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", () => refused(400, "human_only_code", "LP-CLARIFY is human-only"));
    mount(fake);
    expect((await screen.findByTestId("loomwright-settings-catalog-error")).textContent).toMatch(/lane-policy.sh missing/);
    fireEvent.click(within(screen.getAllByTestId("loomwright-settings-kind")[0] as HTMLElement).getByRole("checkbox"));
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    expect((await screen.findByTestId("loomwright-settings-questions-problem")).textContent).toBe("LP-CLARIFY is human-only");
  });

  it("sets and clears the run limit", async () => {
    const fake = kernel();
    const sent: unknown[] = [];
    fake.route("PUT /automate/run-queue/limit", (req) => {
      sent.push(req.body);
      fake.state.limit = (req.body as { runs_at_once: number | null }).runs_at_once;
      return ok({ limit: limitQueue(fake.state.limit).limit });
    });
    mount(fake);
    const input = await screen.findByTestId("loomwright-settings-limit-input");
    fireEvent.change(input, { target: { value: "40" } });
    expect((screen.getByTestId("loomwright-settings-limit-save") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-limit-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-limit-now").textContent).toBe("3 runs at once, across every project."));
    fireEvent.change(screen.getByTestId("loomwright-settings-limit-input"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-limit-save"));
    await waitFor(() => expect(sent).toEqual([{ runs_at_once: 3 }, { runs_at_once: null }]));
  });

  it("lists the Manager's answers with question, answer, citations, run and who", async () => {
    const fake = kernel();
    fake.state.answers = [answer(2, "20261206-1")];
    mount(fake);
    const item = await screen.findByTestId("loomwright-answer");
    expect(item.textContent).toMatch(/lw-manager answered AUT-SUMMARY in 20261206-1/);
    expect(item.textContent).toMatch(/Q: Keep the summary\?/);
    expect(within(item).getByTestId("loomwright-answer-citation").textContent).toBe('.supervisor/jobs/brief.md: "keep the summary"');
  });
});

describe("Run settings, select all", () => {
  it("Select all ticks every kind the Manager may answer (never a locked one), Clear all unticks them, and Save is off until something changed", async () => {
    const fake = kernel();
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", (req) => ok({ ...fake.state.settings, ...(req.body as object) }));
    mount(fake);
    const save = (await screen.findByTestId("loomwright-settings-questions-save")) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByTestId("loomwright-settings-kinds-all"));
    expect(screen.getByTestId("loomwright-settings-kinds-count").textContent).toBe("2 of 2 ticked");
    const ticked = screen.getAllByTestId("loomwright-settings-kind").filter((k) => (within(k).getByRole("checkbox") as HTMLInputElement).checked);
    expect(ticked.map((k) => k.getAttribute("data-kind"))).toEqual(["run_stop_question", "AUT-SUMMARY"]);
    expect(screen.getByRole("group", { name: "Only you answer these (2)" })).toBeTruthy();
    expect(save.disabled).toBe(false);
    expect(screen.getByTestId("loomwright-settings-questions-unsaved")).toBeTruthy();
    fireEvent.click(screen.getByTestId("loomwright-settings-kinds-none"));
    expect(screen.getByTestId("loomwright-settings-kinds-count").textContent).toBe("0 of 2 ticked");
    expect(save.disabled).toBe(true);
  });
});

describe("Run settings, auto mode (D65)", () => {
  it("is hidden for a kernel that doesn't report it, and the save body then keeps its two keys", async () => {
    const fake = kernel();
    mount(fake);
    await screen.findByTestId("loomwright-settings-questions-save");
    expect(screen.queryByTestId("loomwright-settings-auto")).toBeNull();
  });

  it("is off by default, says it answers human-only questions and that approval cards stay the owner's, and saves auto_mode on", async () => {
    const fake = kernel();
    fake.state.settings = settings({ auto_mode: false });
    const sent: unknown[] = [];
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", (req) => {
      sent.push(req.body);
      fake.state.settings = settings({ auto_mode: true, answers_nothing: false });
      return ok(fake.state.settings);
    });
    mount(fake);
    const toggle = (await screen.findByTestId("loomwright-settings-auto-toggle")) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    const words = screen.getByTestId("loomwright-settings-auto-words").textContent ?? "";
    expect(words).toMatch(/human-only/);
    expect(words).toMatch(/risky or a diversion/);
    expect(words).toMatch(/Approval cards .* always stay yours/);
    const save = screen.getByTestId("loomwright-settings-questions-save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(save.disabled).toBe(false);
    expect(screen.getByTestId("loomwright-settings-kinds-auto")).toBeTruthy();
    fireEvent.click(save);
    await waitFor(() => expect(sent).toEqual([{ allowed_kinds: [], answer_cap: null, auto_mode: true }]));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions-summary").getAttribute("data-auto")).toBe("true"));
    expect(screen.getByTestId("loomwright-settings-questions-summary").textContent).toMatch(/Auto mode is on: the Manager answers every run question, human-only ones included/);
  });

  it("an auto-mode answer shows its mode, reason and post-merge check", async () => {
    const fake = kernel();
    fake.state.answers = [{ ...answer(9, "r1"), kind: "AUT-WAIVE", answer: "Waive this step", mode: "auto", reason: "The e2e needs the deployed app.", post_merge_validation: "Run the app e2e on main", follow_up_task: 12 }];
    mount(fake);
    const item = await screen.findByTestId("loomwright-answer");
    expect(item.textContent).toMatch(/answered AUT-WAIVE.*\(auto mode\)/);
    expect(within(item).getByTestId("loomwright-answer-reason").textContent).toBe("Why: The e2e needs the deployed app.");
    expect(within(item).getByTestId("loomwright-answer-follow-up").textContent).toBe("Check after the merge: Run the app e2e on main (task 12)");
  });
});
