// @vitest-environment jsdom
// lq5, D203: two sections of Settings. Merging and lanes: the order of its groups and which reads it makes. Manager and
// questions: the picker (any crew member but Wright; the kernel's refusal in words), who answers a run's questions as two
// choices, the kinds from the active catalog in Loomwright's own words (the ones only the owner answers folded, never
// tickable; none ticked answers nothing), and the count of the Manager's answers. The run limit is not here (it is the
// overview's, `RunLimit.test.tsx`), and the answers themselves are in Insights (`ManagerAnswers.test.tsx`).
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ManagerAnswersResponse, ProjectQuestionSettingsResponse, RosterEntry, RunQueueResponse } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { navigation } from "../../shell/navigation";
import { MANAGER_ABOUT, ManagerQuestionsTab, ProjectSettingsTab, kindRows, useOwnerDraft, wholeOrEmpty } from "./ProjectSettings";
import { refused, workspace } from "./test-fixtures";

afterEach(cleanup);

const CATALOG = {
  version: "18.10.0",
  codes: [
    { code: "AUT-SUMMARY", policy: "auto", labels: ["Keep summary", "Drop summary"], purpose: "keep or drop a summary draft" },
    { code: "LP-CLARIFY", policy: "human-only", labels: ["Answer", "Skip"], purpose: "Launch Pad clarification" },
    { code: "LP-SAVE-NOTE", policy: "auto", labels: ["Save"] },
  ],
};

const settings = (over: Partial<ProjectQuestionSettingsResponse> = {}): ProjectQuestionSettingsResponse => ({
  workspace_id: 5,
  allowed_kinds: [],
  set_at: null,
  answers_nothing: true,
  selectable: ["run_stop_question", "AUT-SUMMARY"],
  catalog: CATALOG,
  ...over,
});

const crew = (id: string, display_name: string): RosterEntry => ({ id, display_name, avatar: { shape: "fish", hue: "crew-teal" }, status: "active", created_by: null, approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null }) as unknown as RosterEntry;

const limitQueue = (runs_at_once: number | null): RunQueueResponse => ({ limit: { state: runs_at_once === null ? "unset" : "set", runs_at_once, effective: runs_at_once ?? 1 }, running: [], queued: [], checkouts: [] });

function kernel(): FakeBridge & { state: { manager: string | null; settings: ProjectQuestionSettingsResponse; limit: number | null; answers: Omit<ManagerAnswersResponse, "workspace_id"> } } {
  const fake = fakeBridge() as FakeBridge & { state: { manager: string | null; settings: ProjectQuestionSettingsResponse; limit: number | null; answers: Omit<ManagerAnswersResponse, "workspace_id"> } };
  fake.state = { manager: null, settings: settings(), limit: null, answers: { answers: [], total: 0, first_at: null, handed: 0 } };
  fake.route("GET /loomwright/workspaces/:id/manager", () => ok({ workspace_id: 5, manager: fake.state.manager, set_at: null }));
  fake.route("GET /agents", () => ok({ agents: [crew("wright", "Wright"), crew("lw-manager", "LW Manager"), crew("quiet", "Quiet")] }));
  fake.route("GET /loomwright/workspaces/:id/manager/questions", () => ok(fake.state.settings));
  fake.route("GET /automate/run-queue", () => ok(limitQueue(fake.state.limit)));
  fake.route("GET /loomwright/workspaces/:id/manager/answers", () => ok({ workspace_id: 5, ...fake.state.answers }));
  fake.route("GET /loomwright/workspaces/:id/merge-mode", () => ok({ workspace_id: 5, merge: { state: "available", value: "ask", source: "default", repo: "acme/widgets", advisory: null, plugin_version: "18.24.2" } }));
  fake.route("GET /loomwright/workspaces/:id/cleanup-mode", () => ok({ workspace_id: 5, cleanup: { state: "available", value: "ask", source: "default", repo: "acme/widgets", advisory: null, plugin_version: "18.24.2" } }));
  fake.route("GET /loomwright/workspaces/:id/risk-paths", () => ok({ workspace_id: 5, risk_paths: { state: "available", value: [], source: "default", repo: "acme/widgets", advisory: null, plugin_version: "19.0.0" } }));
  fake.route("GET /loomwright/workspaces/:id/append-files", () => ok({ workspace_id: 5, append_files: { state: "available", value: [], source: "default", repo: "acme/widgets", advisory: null, plugin_version: "19.0.0" } }));
  return fake;
}

function mount(fake: FakeBridge) {
  const props = { api: fake.bridge, workspace: 5, data: workspace(5), reload: () => undefined, action: null, args: {}, pollMs: 10_000 } as const;
  // Both of Settings\' sections that this file holds (D202 shows one at a time).
  return render(
    <>
      <ProjectSettingsTab {...props} />
      <ManagerQuestionsTab {...props} />
    </>,
  );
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
    expect(rows.map((r) => r.lock)).toEqual([null, null, "yours", "never", "lost"]);
    // Loomwright's own words first, with the code beside them; a code with no words stands for itself.
    expect(rows.map((r) => [r.label, r.code])).toEqual([
      ["A run stops on a question", null],
      ["keep or drop a summary draft", "AUT-SUMMARY"],
      ["Launch Pad clarification", "LP-CLARIFY"],
      ["LP-SAVE-NOTE", null],
      ["OLD-CODE", null],
    ]);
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

describe("Settings", () => {
  it("Merging and lanes: who merges first, then after a merge, lanes and the item list, with one read each", async () => {
    const fake = kernel();
    fake.route("GET /loomwright/workspaces/:id/wave-mode", () => ok({ workspace_id: 5, wave: { state: "available", value: "off", source: "profile", repo: "acme/widgets", advisory: null, plugin_version: "19.1.0" } }));
    mount(fake);
    await screen.findByRole("radiogroup", { name: "Who merges a PR" });
    const section = screen.getByTestId("loomwright-run-settings");
    expect(within(section).getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["After and around a merge", "Lanes", "This project's list of items"]);
    expect(within(section).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Who merges a PR",
      "Paths you always merge yourself",
      "Leftovers after a merge",
      "If a merge clashes with a running lane",
      "PRs from lanes",
      "Lanes at once in a new run",
      "Files many items may add to at once",
      "Keep item states fresh",
    ]);
    // The merge card says what this project's own lanes and paths mean, from the same reads as their rows.
    fireEvent.click(screen.getByTestId("loomwright-settings-merge-value-auto"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-merge-itself").textContent).toContain("Each lane's own PR"));
    for (const path of ["merge-mode", "wave-mode", "risk-paths", "append-files", "cleanup-mode", "lane-default", "merge-overlap/policy", "item-refresh"]) expect(fake.requestsTo(`GET /loomwright/workspaces/:id/${path}` as never), path).toHaveLength(1);
  });

  it("with nothing ticked, says every question comes to the owner", async () => {
    mount(kernel());
    expect((await screen.findByTestId("loomwright-settings-kinds-count")).textContent).toBe("Nothing ticked, so every question comes to you");
    expect(screen.queryByTestId("loomwright-answer")).toBeNull();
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
    // D139: one picker, "No Manager" first, then every crew member but Wright; the action shows once the pick differs.
    await waitFor(() => expect(Array.from(pick.options).map((o) => o.value)).toEqual(["", "lw-manager", "quiet"]));
    expect(pick.value).toBe("");
    // D139: the Manager row has its About like every row: what the slot is and what the kernel checks.
    const about = screen.getByTestId("loomwright-settings-manager-about");
    const body = document.getElementById(about.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(body.hidden).toBe(true);
    expect(body.textContent).toBe(MANAGER_ABOUT);
    fireEvent.click(about);
    expect(body.hidden).toBe(false);
    expect(screen.getByTestId("loomwright-settings-manager-clear").closest("[data-shown]")?.getAttribute("data-shown")).toBe("false");
    fireEvent.change(pick, { target: { value: "quiet" } });
    expect(screen.getByTestId("loomwright-settings-manager-set").closest("[data-shown]")?.getAttribute("data-shown")).toBe("true");
    fireEvent.click(screen.getByTestId("loomwright-settings-manager-set"));
    expect((await screen.findByTestId("loomwright-settings-manager-problem")).textContent).toMatch(/grants what a Manager may not: Skill/);
    fireEvent.change(pick, { target: { value: "lw-manager" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-manager-set"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-manager").getAttribute("data-manager")).toBe("lw-manager"));
    expect(pick.value).toBe("lw-manager");
    fireEvent.change(pick, { target: { value: "" } });
    expect(screen.getByTestId("loomwright-settings-manager-clear").textContent).toBe("Remove");
    fireEvent.click(screen.getByTestId("loomwright-settings-manager-clear"));
    await waitFor(() => expect(sent).toEqual([{ agent: "quiet" }, { agent: "lw-manager" }, { agent: null }]));
  });

  it("saves only selectable kinds through the owner's route, with no cap (D100); a human-only code can't be ticked", async () => {
    const fake = kernel();
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", (req) => {
      expect(req.body).toEqual({ allowed_kinds: ["AUT-SUMMARY"] });
      fake.state.settings = settings({ allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answers_nothing: false });
      return ok(fake.state.settings);
    });
    mount(fake);
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    const box = (kind: string): HTMLInputElement => within(kinds.find((k) => k.getAttribute("data-kind") === kind) as HTMLElement).getByRole("checkbox");
    // Only what can be ticked has a box; the rest are listed in one fold.
    expect(kinds.map((k) => k.getAttribute("data-kind"))).toEqual(["run_stop_question", "AUT-SUMMARY"]);
    const locked = screen.getByTestId("loomwright-settings-kinds-locked");
    expect(locked.querySelector("summary")?.textContent).toBe("2 other kinds always come to you Loomwright doesn't let them be ticked");
    expect(within(locked).queryByRole("checkbox")).toBeNull();
    expect(locked.textContent).toContain("Launch Pad clarification LP-CLARIFY");
    fireEvent.click(box("AUT-SUMMARY"));
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions").getAttribute("data-allowed")).toBe("1"));
  });

  it("D206: how long the Manager waits after help is saved as it is picked, and shows a refusal", async () => {
    const fake = kernel();
    fake.state.settings = settings({ help_hold_minutes: 15 });
    const sent: unknown[] = [];
    fake.route("PUT /loomwright/workspaces/:id/manager/help-hold", (req) => {
      sent.push(req.body);
      if (sent.length > 1) return refused(409, "busy", "Try again");
      fake.state.settings = settings({ help_hold_minutes: 30 });
      return ok(fake.state.settings);
    });
    mount(fake);
    const pick = (await screen.findByTestId("loomwright-settings-help-hold-minutes")) as HTMLSelectElement;
    expect(pick.value).toBe("15");
    fireEvent.change(pick, { target: { value: "30" } });
    await waitFor(() => expect((screen.getByTestId("loomwright-settings-help-hold-minutes") as HTMLSelectElement).value).toBe("30"));
    await waitFor(() => expect(pick.disabled).toBe(false));
    fireEvent.change(pick, { target: { value: "60" } });
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-help-hold").textContent).toContain("Try again"));
    expect(sent).toEqual([{ minutes: 30 }, { minutes: 60 }]);
  });

  // #436's CI flake: the form was copied from each read in an effect, so a read landing after the owner's tick (the first
  // read's effect, or any re-read) wiped it and the save sent nothing ticked. A refused save re-reads; the edit stays.
  it("never lets a read overwrite the owner's unsaved edit in the question settings", async () => {
    const fake = kernel();
    // Each re-read is told apart on screen (the catalog version).
    let gets = 0;
    fake.route("GET /loomwright/workspaces/:id/manager/questions", () => {
      gets += 1;
      return ok(settings({ catalog: { ...CATALOG, version: `18.10.${gets}` } }));
    });
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", () => refused(409, "busy", "Try again"));
    mount(fake);
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    const tick = within(kinds.find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    fireEvent.click(tick);
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    expect((await screen.findByTestId("loomwright-settings-questions-problem")).textContent).toBe("Try again. Nothing was changed.");
    await screen.findByText("From Loomwright 18.10.2's list of questions.");
    await act(async () => undefined); // let any effect of that read run before looking (the gap the flake lived in)
    expect(tick.checked).toBe(true);
    expect(screen.getByTestId("loomwright-settings-questions-unsaved")).toBeTruthy();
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
      expect(req.body).toEqual({ allowed_kinds: ["AUT-SUMMARY"] });
      fake.state.settings = settings({ allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answers_nothing: false });
      putDone = true;
      return ok(fake.state.settings);
    });
    mount(fake);
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    const tick = within(kinds.find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    const stop = within(kinds.find((k) => k.getAttribute("data-kind") === "run_stop_question") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    fireEvent.click(tick);
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    await screen.findByText("Saved.");
    await waitFor(() => expect(land).not.toBeNull());
    // The save was accepted and its read is in flight: nothing is unsaved, so there is nothing to save.
    expect(screen.queryByTestId("loomwright-settings-questions-save")).toBeNull();
    // Still the pre-save read on screen; the owner edits again.
    expect(screen.getByTestId("loomwright-settings-questions").getAttribute("data-allowed")).toBe("0");
    fireEvent.click(stop);
    act(() => (land as unknown as () => void)());
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions").getAttribute("data-allowed")).toBe("1"));
    await act(async () => undefined);
    expect(stop.checked).toBe(true);
    expect(screen.getByTestId("loomwright-settings-questions-unsaved")).toBeTruthy();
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
          fake.state.settings = settings({ allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answers_nothing: false });
          resolve(ok(fake.state.settings));
        };
      });
    });
    mount(fake);
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    const tick = within(kinds.find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    const saveButton = (): HTMLButtonElement => screen.getByTestId("loomwright-settings-questions-save");
    fireEvent.click(tick);
    // A refused save re-reads: that read (GET 2) is in flight, held, when the owner saves again.
    fireEvent.click(saveButton());
    expect((await screen.findByTestId("loomwright-settings-questions-problem")).textContent).toBe("Try again. Nothing was changed.");
    await waitFor(() => expect(held.length).toBe(1));
    fireEvent.click(saveButton());
    await waitFor(() => expect(acceptPut).not.toBeNull());
    // The PUT is accepted and GET 2 answers with the pre-save values in the same turn, before React renders: GET 2 is
    // still live (the reload's tick has not committed), so its answer lands after saved().
    (acceptPut as unknown as () => void)();
    (held[0] as (body: ProjectQuestionSettingsResponse) => void)(settings({ catalog: { ...CATALOG, version: "18.10.2-pre-save" } }));
    // The post-save read (GET 3) is in flight and GET 2's answer is on screen; the form still shows the saved edit.
    await waitFor(() => expect(held.length).toBe(2));
    await screen.findByText("From Loomwright 18.10.2-pre-save's list of questions.");
    await act(async () => undefined);
    expect(screen.getByTestId("loomwright-settings-questions").getAttribute("data-allowed")).toBe("0");
    expect(tick.checked).toBe(true);
    expect(screen.queryByTestId("loomwright-settings-questions-save")).toBeNull();
    expect(screen.queryByTestId("loomwright-settings-questions-unsaved")).toBeNull();
    // GET 3 lands: the form gives way to what the kernel stored.
    act(() => (held[1] as (body: ProjectQuestionSettingsResponse) => void)(fake.state.settings));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions").getAttribute("data-allowed")).toBe("1"));
    await act(async () => undefined);
    expect(tick.checked).toBe(true);
    expect(screen.queryByTestId("loomwright-settings-questions-save")).toBeNull();
    expect(screen.queryByTestId("loomwright-settings-questions-unsaved")).toBeNull();
  });

  it("an accepted save with no later edit shows the stored values once the post-save read lands", async () => {
    const fake = kernel();
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", () => {
      fake.state.settings = settings({ allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answers_nothing: false });
      return ok(fake.state.settings);
    });
    mount(fake);
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    const tick = within(kinds.find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    fireEvent.click(tick);
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions").getAttribute("data-allowed")).toBe("1"));
    await act(async () => undefined);
    expect(tick.checked).toBe(true);
    expect(screen.queryByTestId("loomwright-settings-questions-unsaved")).toBeNull();
  });

  // r4-4: switching the project keeps the tab mounted with a new `workspace`. A project's unsaved form (its question
  // settings, its Manager pick) belongs to that project and must not show, or be saved, against the next one.
  it("switching the project starts its question settings and Manager pick fresh", async () => {
    const fake = kernel();
    const puts: { id: unknown; body: unknown }[] = [];
    fake.route("GET /loomwright/workspaces/:id/manager/questions", (req) => ok(settings({ workspace_id: Number(req.params?.id), catalog: { ...CATALOG, version: `18.10.0-ws${String(req.params?.id)}` } })));
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", (req) => {
      puts.push({ id: req.params?.id, body: req.body });
      return ok(fake.state.settings);
    });
    const props = { api: fake.bridge, reload: () => undefined, action: null, args: {}, pollMs: 10_000 };
    const { rerender } = render(<ManagerQuestionsTab {...props} workspace={5} data={workspace(5)} />);
    await screen.findByText("From Loomwright 18.10.0-ws5's list of questions.");
    const kinds = await screen.findAllByTestId("loomwright-settings-kind");
    fireEvent.click(within(kinds.find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox"));
    expect(screen.getByTestId("loomwright-settings-questions-unsaved")).toBeTruthy();
    const pick = (): HTMLSelectElement => screen.getByTestId("loomwright-settings-manager-pick");
    await screen.findByTestId("loomwright-settings-manager-pick");
    await waitFor(() => expect(Array.from(pick().options).map((o) => o.value)).toEqual(["", "lw-manager", "quiet"]));
    fireEvent.change(pick(), { target: { value: "quiet" } });
    expect(pick().value).toBe("quiet");
    rerender(<ManagerQuestionsTab {...props} workspace={7} data={workspace(7)} />);
    await screen.findByText("From Loomwright 18.10.0-ws7's list of questions.");
    await act(async () => undefined);
    const tick = within(screen.getAllByTestId("loomwright-settings-kind").find((k) => k.getAttribute("data-kind") === "AUT-SUMMARY") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
    expect(tick.checked).toBe(false);
    expect(screen.queryByTestId("loomwright-settings-questions-unsaved")).toBeNull();
    expect(screen.queryByTestId("loomwright-settings-questions-save")).toBeNull();
    await waitFor(() => expect(Array.from(pick().options).map((o) => o.value)).toEqual(["", "lw-manager", "quiet"]));
    // The new project's picker starts at what it stores (no Manager), never at the other project's pick.
    expect(pick().value).toBe("");
    expect(puts).toEqual([]);
  });

  // D100 (owner, 2026-12-15: "we need to get rid of this cap"): no cap field, and the section says there is no limit.
  it("D100: has no answer cap field and says the Manager's answers have no limit", async () => {
    mount(kernel());
    await screen.findByTestId("loomwright-settings-questions");
    expect(screen.queryByTestId("loomwright-settings-cap")).toBeNull();
    expect(screen.queryByLabelText("Most answers per run")).toBeNull();
    expect(screen.getByTestId("loomwright-settings-questions").textContent).not.toMatch(/ cap/);
    expect(screen.getByTestId("loomwright-settings-questions").textContent).toContain("There is no limit on how many it answers in a run.");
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
    await screen.findByTestId("loomwright-settings-questions");
    expect(screen.queryByTestId("loomwright-settings-grant-missing")).toBeNull();
  });

  it("shows a refused save in words; when Loomwright's list can't be read, says what a save would drop", async () => {
    const fake = kernel();
    fake.state.settings = settings({ catalog: { error: "lane-policy.sh missing" }, selectable: ["run_stop_question"], allowed_kinds: [{ kind: "AUT-SUMMARY", state: "catalog_unreadable" }], answers_nothing: false });
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", () => refused(400, "human_only_code", "LP-CLARIFY is human-only"));
    mount(fake);
    expect((await screen.findByTestId("loomwright-settings-catalog-error")).textContent).toBe("Can't read Loomwright's list of questions (lane-policy.sh missing). Your saved ticks are kept as long as you don't save here.");
    expect(screen.getByTestId("loomwright-settings-kinds-lost").textContent).toBe("1 kind you ticked before can't be checked now, so saving here drops it: AUT-SUMMARY.");
    fireEvent.click(within(screen.getAllByTestId("loomwright-settings-kind")[0] as HTMLElement).getByRole("checkbox"));
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    expect((await screen.findByTestId("loomwright-settings-questions-problem")).textContent).toBe("LP-CLARIFY is human-only. Nothing was changed.");
  });

  // 2026-12-13: the run limit is one machine setting; its one control is the Loomwright overview's (RunLimit.test.tsx).
  it("neither shows nor edits the run limit, and never writes it", async () => {
    const fake = kernel();
    const limitWrites: unknown[] = [];
    fake.route("PUT /automate/run-queue/limit", (req) => {
      limitWrites.push(req.body);
      return ok({ limit: limitQueue(3).limit });
    });
    mount(fake);
    await screen.findByTestId("loomwright-settings-questions");
    expect(screen.queryByTestId("loomwright-run-limit")).toBeNull();
    expect(screen.queryByLabelText("Runs at once")).toBeNull();
    expect(screen.queryByText(/run limit/i)).toBeNull();
    expect(screen.queryByRole("region", { name: "Run limit" })).toBeNull();
    expect(limitWrites).toEqual([]);
  });

  it("not read: neither names a Manager nor says who answers", async () => {
    const fake = kernel();
    fake.route("GET /loomwright/workspaces/:id/manager", () => refused(500, "boom", "no"));
    fake.route("GET /loomwright/workspaces/:id/manager/questions", () => refused(500, "boom", "no"));
    mount(fake);
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-manager-state").textContent).toContain("Can't read who the Manager is. This does not mean there is none."));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions-state").textContent).toContain("Can't read who answers, so auto mode may be on or off."));
    expect(screen.queryByTestId("loomwright-settings-kind")).toBeNull();
    expect(screen.queryByTestId("loomwright-settings-questions-save")).toBeNull();
  });
});

describe("Settings, tick all", () => {
  it("Tick all ticks every kind that can be ticked, Clear all unticks them, and there is nothing to save until something changed", async () => {
    const fake = kernel();
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", (req) => ok({ ...fake.state.settings, ...(req.body as object) }));
    mount(fake);
    await screen.findByTestId("loomwright-settings-questions");
    const save = () => screen.queryByTestId("loomwright-settings-questions-save");
    expect(save()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tick all" }));
    expect(screen.getByTestId("loomwright-settings-kinds-count").textContent).toBe("2 of 2 kinds ticked");
    const ticked = screen.getAllByTestId("loomwright-settings-kind").filter((k) => (within(k).getByRole("checkbox") as HTMLInputElement).checked);
    expect(ticked.map((k) => k.getAttribute("data-kind"))).toEqual(["run_stop_question", "AUT-SUMMARY"]);
    expect(save()).toBeTruthy();
    expect(screen.getByTestId("loomwright-settings-questions-unsaved").textContent).toBe("Not saved yet. This counts for this project only.");
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(screen.getByTestId("loomwright-settings-kinds-count").textContent).toMatch(/^Nothing ticked/);
    expect(save()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tick all" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByTestId("loomwright-settings-kinds-count").textContent).toMatch(/^Nothing ticked/);
    expect(save()).toBeNull();
  });
});

describe("Settings, who answers a run's questions (D65, D203)", () => {
  const pick = (v: "all" | "ticked") => screen.getByTestId(`loomwright-settings-auto-${v}`) as HTMLInputElement;

  it("a kernel that doesn't report auto mode shows no choice, only the kinds", async () => {
    mount(kernel());
    await screen.findByTestId("loomwright-settings-questions");
    expect(within(screen.getByTestId("loomwright-settings-questions")).queryByRole("radio")).toBeNull();
    expect(screen.getAllByTestId("loomwright-settings-kind")).toHaveLength(2);
  });

  it("is off by default; switching it on says what still comes to the owner, hides the ticks, and saves auto_mode with the ticks kept", async () => {
    const fake = kernel();
    fake.state.settings = settings({ auto_mode: false, allowed_kinds: [{ kind: "AUT-SUMMARY", state: "selectable" }], answers_nothing: false });
    const sent: unknown[] = [];
    fake.route("PUT /loomwright/workspaces/:id/manager/questions", (req) => {
      sent.push(req.body);
      fake.state.settings = { ...fake.state.settings, auto_mode: true };
      return ok(fake.state.settings);
    });
    mount(fake);
    const group = await screen.findByRole("radiogroup", { name: "Who answers a run's questions" });
    expect(within(group).getAllByRole("radio")).toHaveLength(2);
    expect(pick("ticked").checked).toBe(true);
    expect(screen.queryByTestId("loomwright-settings-still-yours")).toBeNull();
    expect(screen.queryByTestId("loomwright-settings-questions-save")).toBeNull();
    fireEvent.click(pick("all"));
    const yours = screen.getByTestId("loomwright-settings-still-yours").textContent ?? "";
    for (const words of ["Approvals: pushing, opening a PR", "Risky questions, and ones that leave the plan", "Choices that throw work away", "Any question about a lane you stopped", "“Leave for me”"]) expect(yours).toContain(words);
    expect(screen.queryByTestId("loomwright-settings-kind")).toBeNull();
    expect(screen.getByTestId("loomwright-settings-kinds-kept").textContent).toBe("Your 1 ticked kind is kept for when you switch this off.");
    fireEvent.click(screen.getByTestId("loomwright-settings-questions-save"));
    await waitFor(() => expect(sent).toEqual([{ allowed_kinds: ["AUT-SUMMARY"], auto_mode: true }]));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-questions").getAttribute("data-auto")).toBe("true"));
    // What auto mode reaches is said where the choice is explained.
    expect(screen.getByTestId("loomwright-settings-questions").textContent).toContain("it also answers the questions Loomwright marks for you alone");
  });

  it("while on, says how many it answered and handed back, with the way to read them; unread is never none", async () => {
    const fake = kernel();
    fake.state.settings = settings({ auto_mode: true, answers_nothing: false });
    fake.state.answers = { answers: [], total: 169, first_at: "2026-12-11T10:00:00.000Z", handed: 54 };
    mount(fake);
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-so-far").textContent).toContain("The Manager answered 169 questions since 11 December, and handed 54 to you."));
    expect(screen.getByRole("link", { name: "See the answers in Insights" }).getAttribute("href")).toBe("#/loomwright/5/insights");
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/manager/answers").map((r) => r.req.query)).toEqual([{ limit: "1" }]);
    cleanup();
    const failing = kernel();
    failing.state.settings = settings({ auto_mode: true, answers_nothing: false });
    failing.route("GET /loomwright/workspaces/:id/manager/answers", () => refused(500, "boom", "no"));
    mount(failing);
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-so-far").textContent).toContain("Can't read the Manager's answers, so the count is not known."));
  });

  it("reads the count only while auto mode is on show", async () => {
    const fake = kernel();
    fake.state.settings = settings({ auto_mode: false });
    mount(fake);
    await screen.findByRole("radiogroup", { name: "Who answers a run's questions" });
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/manager/answers")).toHaveLength(0);
  });
});

describe("useOwnerDraft, across visits (D191)", () => {
  const polled = (key: string, lastOkSeq = 1) => ({ key, lastOkSeq, readsStarted: () => 1 });
  const visit = (key: string) => renderHook(({ seq }: { seq: number }) => useOwnerDraft<string>(polled(key, seq)), { initialProps: { seq: 1 } });
  let stop: () => void = () => undefined;
  beforeEach(() => {
    stop = navigation.install();
  });
  afterEach(() => {
    cleanup();
    stop();
  });

  it("keeps an unsaved edit by its setting, and drops it when the read after the save lands", () => {
    const first = visit("a");
    act(() => first.result.current.edit("typed"));
    first.unmount();
    expect(visit("b").result.current.draft).toBeNull();
    const again = visit("a");
    expect(again.result.current.draft).toBe("typed");
    act(() => again.result.current.saved());
    expect(again.result.current).toMatchObject({ draft: "typed", settling: true });
    again.rerender({ seq: 2 });
    expect(again.result.current).toMatchObject({ draft: null, settling: false });
    again.unmount();
    expect(visit("a").result.current.draft).toBeNull();
  });

  it("forgets a saved edit when the screen is left before that read, or before the save is answered", () => {
    const first = visit("a");
    act(() => first.result.current.edit("one"));
    act(() => first.result.current.saved());
    first.unmount();
    const second = visit("a");
    expect(second.result.current.draft).toBeNull();
    act(() => second.result.current.edit("two"));
    const { saved } = second.result.current;
    second.unmount();
    act(() => saved());
    expect(visit("a").result.current.draft).toBeNull();
  });
});
