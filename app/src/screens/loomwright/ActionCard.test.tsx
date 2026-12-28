// @vitest-environment jsdom
// The Actions area and its cards (lc-3, AC4–AC8) against a scripted bridge answering lc-2's routes: what a card
// shows (description or refuses, the effect badge, the change text, last run, why it is unavailable), the mode control
// (its only write is `PUT …/modes`; Auto on an outward action asks first and Cancel writes nothing), Run in each
// mode (Manual: the step and one field per input, no second start; a secret input has no field; Ask: a link to its
// approval card; Auto: the run's status read until it ends), a forced-Manual card, and a contract-only action.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoomwrightActionMode, LoomwrightCatalogueEntry } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { ActionCard, runOutcomeWords } from "./ActionCard";
import { ActionsArea } from "./ActionsArea";
import { JANITOR_ACT, entry, refused, run, workspace } from "./test-fixtures";

afterEach(() => {
  cleanup();
});

function kernel(): FakeBridge {
  const fake = fakeBridge();
  fake.route("PUT /loomwright/workspaces/:id/modes", (req) => {
    const body = req.body as { action: string; mode: LoomwrightActionMode };
    return ok({ workspace_id: 1, modes: [{ action: body.action, mode: body.mode, stored: true, set_at: "2026-12-03T12:00:00Z", forced_manual: null }] });
  });
  return fake;
}

function card(fake: FakeBridge, e: LoomwrightCatalogueEntry, changed: () => void = () => undefined): HTMLElement {
  render(<ActionCard api={fake.bridge} workspace={1} entry={e} pollMs={10} onChanged={changed} />);
  return screen.getByTestId("loomwright-card");
}

describe("what a card shows", () => {
  it("its name, description, effect badge, change text, mode and last run with a session link", () => {
    const fake = kernel();
    const el = card(fake, entry("backlog", { effect: "outward", last_run: run(9, { status: "done", outcome: "done: 3 items", session_id: 41 }) }));
    const c = within(el);
    expect(c.getByRole("heading", { level: 3 }).textContent).toBe("backlog");
    expect(c.getByTestId("loomwright-description").textContent).toBe("backlog does its thing");
    expect(c.getByTestId("loomwright-effect").textContent).toBe("Pushes or opens PRs");
    expect(c.getByTestId("loomwright-changes").textContent).toBe("It only reads repo-1; it changes nothing.");
    expect((c.getByRole("radio", { name: "Manual" }) as HTMLInputElement).checked).toBe(true);
    expect(c.getByTestId("loomwright-last-run").textContent).toMatch(/^Last run \d\d:\d\d, 3 Dec: Run 9: Done · done: 3 items · Session 41 \(Sessions\)$/);
    expect(c.getByTestId("loomwright-session-link").getAttribute("href")).toBe("#/sessions");
  });

  it("each effect reads as exactly one of the three words, and no effect reads as outward", () => {
    const fake = kernel();
    const words: string[] = [];
    for (const effect of ["read", "local-write", "outward", null] as const) {
      const { unmount } = render(<ActionCard api={fake.bridge} workspace={1} entry={entry("x", { effect })} pollMs={10} onChanged={() => undefined} />);
      words.push(screen.getByTestId("loomwright-effect").textContent ?? "");
      unmount();
    }
    expect(words).toEqual(["Reads only", "Changes this checkout", "Pushes or opens PRs", "Pushes or opens PRs"]);
  });

  it("a guarded action with no description shows its refuses line; the command's args change the change text", () => {
    const fake = kernel();
    render(
      <>
        <ActionCard api={fake.bridge} workspace={1} entry={JANITOR_ACT()} pollMs={10} onChanged={() => undefined} />
        <ActionCard api={fake.bridge} workspace={1} entry={entry("backlog")} initial={{ words: ["--state", "follow_up"], input: {} }} pollMs={10} onChanged={() => undefined} />
      </>,
    );
    const [act0, cmd] = screen.getAllByTestId("loomwright-card") as [HTMLElement, HTMLElement];
    expect(within(act0).getByTestId("loomwright-description").textContent).toBe("Loomwright says it acts only on the picked row ids; never merges or pushes.");
    expect(within(cmd).getByTestId("loomwright-changes").textContent).toBe("It only reads repo-1; it changes nothing. With args: --state follow_up.");
    fireEvent.change(within(cmd).getByLabelText("Args"), { target: { value: "--unknown" } });
    expect(within(cmd).getByTestId("loomwright-changes").textContent).toBe("It only reads repo-1; it changes nothing. With args: --unknown.");
  });

  it("a fixed-exception card (forced Manual) says why in words, and its mode control is disabled", () => {
    const fake = kernel();
    const el = card(fake, JANITOR_ACT({ mode: "auto" }));
    const c = within(el);
    expect(c.getByTestId("loomwright-forced").textContent).toBe("Only you start it: Run starts it now. Wright and signals never do, and it has no Ask or Auto.");
    expect((c.getByRole("radio", { name: "Manual" }) as HTMLInputElement).checked).toBe(true);
    for (const radio of c.getAllByRole("radio")) expect((radio as HTMLInputElement).disabled).toBe(true);
  });

  it("a command Studio cannot run whose work a guarded action does says so and opens that report's tab instead of Run", () => {
    const fake = kernel();
    const el = card(fake, entry("janitor", { effect: "local-write", forced_manual: "policy_blocked", handled_by: "janitor-act" }));
    const c = within(el);
    expect(c.getByTestId("loomwright-forced").textContent).toBe(
      "Studio runs janitor's report itself and clears the rows you pick under Cleanup in Settings, through Loomwright's janitor-act action. Its own session would need scripts the safety kernel never admits.",
    );
    expect(c.queryByTestId("loomwright-run")).toBeNull();
    fireEvent.click(c.getByTestId("loomwright-open-tab"));
    expect(window.location.hash).toBe("#/loomwright/1/cleanup");
  });

  it("a blocked command with no guarded action keeps its Run and the plain reason", () => {
    const fake = kernel();
    const el = card(fake, entry("setup", { effect: "local-write", forced_manual: "policy_blocked" }));
    expect(within(el).getByTestId("loomwright-forced").textContent).toBe("Always Manual: it needs a Loomwright script Studio's safety kernel never admits (one that runs eval, breaks the run lock or starts its own claude process).");
    expect(within(el).getByTestId("loomwright-run")).toBeTruthy();
  });

  it("an exclusive action single drain refuses names the live run, and Run is disabled outside Manual", () => {
    const fake = kernel();
    const el = card(fake, entry("automate", { mode: "auto", exclusive: true, unavailable: { error: "run_live", message: "Loomwright run automate-2026-12-03-1 is live" } }));
    expect(within(el).getByTestId("loomwright-unavailable").textContent).toBe("Unavailable while a Loomwright run is live: Loomwright run automate-2026-12-03-1 is live");
    expect((within(el).getByTestId("loomwright-run") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the mode control", () => {
  it("a change is one PUT …/modes {action, mode} and nothing else", async () => {
    const fake = kernel();
    let changed = 0;
    const el = card(fake, entry("insights", { effect: "local-write" }), () => (changed += 1));
    await act(async () => {
      fireEvent.click(within(el).getByRole("radio", { name: "Auto" }));
    });
    await waitFor(() => expect(changed).toBe(1));
    expect(fake.requests.map((r) => `${r.req.method} ${r.req.path}`)).toEqual(["PUT /loomwright/workspaces/:id/modes"]);
    expect(fake.requests[0]?.req.body).toEqual({ action: "insights", mode: "auto" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((within(el).getByRole("radio", { name: "Auto" }) as HTMLInputElement).checked).toBe(true);
  });

  it("Auto on an outward action asks once first: Cancel writes nothing, and the confirm writes the PUT", async () => {
    const fake = kernel();
    const el = card(fake, entry("review-pr", { effect: "outward" }));
    fireEvent.click(within(el).getByRole("radio", { name: "Auto" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading").textContent).toBe("Let review-pr run on its own?");
    fireEvent.click(within(dialog).getByRole("button", { name: /Cancel/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fake.requests).toHaveLength(0);
    expect((within(el).getByRole("radio", { name: "Manual" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(el).getByRole("radio", { name: "Auto" }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Set to Auto" }));
    });
    await waitFor(() => expect(fake.requestsTo("PUT /loomwright/workspaces/:id/modes").map((r) => r.req.body)).toEqual([{ action: "review-pr", mode: "auto" }]));
  });

  it("keeps keyboard focus on the radio while its PUT is in flight: aria-disabled, never natively disabled, and a second change sends nothing", async () => {
    const fake = kernel();
    let answer: (() => void) | undefined;
    fake.route("PUT /loomwright/workspaces/:id/modes", (req) => {
      const body = req.body as { action: string; mode: LoomwrightActionMode };
      return new Promise((resolve) => {
        answer = () => resolve(ok({ workspace_id: 1, modes: [{ action: body.action, mode: body.mode, stored: true, set_at: "2026-12-03T12:00:00Z", forced_manual: null }] }));
      });
    });
    const el = card(fake, entry("insights", { effect: "local-write" }));
    const ask = within(el).getByRole("radio", { name: "Ask" }) as HTMLInputElement;
    ask.focus();
    await act(async () => {
      fireEvent.click(ask);
    });
    await waitFor(() => expect(answer).toBeDefined());
    expect(document.activeElement).toBe(ask);
    for (const radio of within(el).getAllByRole("radio")) {
      expect((radio as HTMLInputElement).disabled).toBe(false);
      expect(radio.getAttribute("aria-disabled")).toBe("true");
    }
    expect((el.querySelector("fieldset") as HTMLFieldSetElement).disabled).toBe(false);
    fireEvent.click(within(el).getByRole("radio", { name: "Auto" }));
    expect(fake.requestsTo("PUT /loomwright/workspaces/:id/modes")).toHaveLength(1);
    ask.focus();
    await act(async () => {
      answer?.();
    });
    await waitFor(() => expect(ask.checked).toBe(true));
    expect(document.activeElement).toBe(ask);
    expect(ask.getAttribute("aria-disabled")).toBeNull();
  });

  it("an action with no declared effect is treated as outward: Auto asks first", () => {
    const fake = kernel();
    const el = card(fake, entry("mystery", { effect: null }));
    fireEvent.click(within(el).getByRole("radio", { name: "Auto" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(fake.requests).toHaveLength(0);
  });
});

describe("Run in each mode", () => {
  it("Manual: the kernel's step shows with one field per non-secret input, and no second start is sent", async () => {
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () =>
      ok({ mode: "manual", run: null, step: "Studio does not run Loomwright's janitor-act action in repo-1 because Loomwright marks it as one only you run.", inputs: ["base"], forced_manual: "manual_only" }),
    );
    const el = card(fake, JANITOR_ACT());
    await act(async () => {
      fireEvent.click(within(el).getByTestId("loomwright-run"));
    });
    expect((await within(el).findByTestId("loomwright-step")).textContent).toBe(
      "Studio does not run Loomwright's janitor-act action in repo-1 because Loomwright marks it as one only you run.",
    );
    expect(within(el).getAllByTestId("loomwright-input").map((i) => i.getAttribute("data-field"))).toEqual(["ids", "base"]);
    await new Promise((r) => setTimeout(r, 40));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")).toHaveLength(1);
    expect(fake.requestsTo("GET /loomwright/action-runs/:id")).toHaveLength(0);
    expect(within(el).queryByTestId("loomwright-approval-link")).toBeNull();
  });

  it("Manual, an action that names no report (18.18.0's automate-hold, report: null): no row-ids field, only its named inputs", async () => {
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () =>
      ok({ mode: "manual", run: null, step: "Studio does not run Loomwright's automate-hold action in repo-1 because Loomwright marks it as one only you run.", inputs: [], forced_manual: "manual_only" }),
    );
    const hold = JANITOR_ACT({
      name: "automate-hold",
      effect: "outward",
      report: null,
      refuses: "refuses an empty owner command",
      needs_input: ["runfile", "reason", "owner_command"],
    });
    const el = card(fake, hold);
    await act(async () => {
      fireEvent.click(within(el).getByTestId("loomwright-run"));
    });
    await within(el).findByTestId("loomwright-step");
    expect(within(el).getAllByTestId("loomwright-input").map((i) => i.getAttribute("data-field"))).toEqual(["runfile", "reason", "owner_command"]);
  });

  it("a secret input says where to set it and offers no text field, before and after Run", async () => {
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () =>
      ok({ mode: "manual", run: null, step: "Studio does not run Loomwright's setup-providers action because it needs a secret only you can enter.", inputs: [], forced_manual: "secret_input" }),
    );
    const el = card(fake, entry("setup-providers", { kind: "action", needs_input: ["api_key"], secret_input: true, forced_manual: "secret_input", report: null }));
    expect(within(el).getByTestId("loomwright-secret-note").textContent).toContain("Set it yourself in a terminal in this project");
    expect(within(el).queryAllByRole("textbox")).toHaveLength(0);
    await act(async () => {
      fireEvent.click(within(el).getByTestId("loomwright-run"));
    });
    await within(el).findByTestId("loomwright-step");
    expect(within(el).getByTestId("loomwright-secret").textContent).toContain("Studio never asks for it");
    expect(within(el).queryAllByRole("textbox")).toHaveLength(0);
    expect(el.querySelectorAll("input:not([type=radio])")).toHaveLength(0);
  });

  it("Ask: the card links to its approval card and reads the run until it ends", async () => {
    const fake = kernel();
    let status = "awaiting_approval";
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => ok({ mode: "ask", run: run(5, { mode_at_start: "ask", status: "awaiting_approval", approval_id: 77 }), step: null, deduped: false }));
    fake.route("GET /loomwright/action-runs/:id", () => ok({ run: run(5, { mode_at_start: "ask", status: status as "running", approval_id: 77, outcome: status === "done" ? "done" : null }) }));
    let changed = 0;
    const el = card(fake, entry("backlog", { mode: "ask" }), () => (changed += 1));
    await act(async () => {
      fireEvent.click(within(el).getByTestId("loomwright-run"));
    });
    const link = await within(el).findByTestId("loomwright-approval-link");
    expect(link.getAttribute("href")).toBe("#/approvals/77");
    expect(within(el).getByTestId("loomwright-run-status").textContent).toBe("Run 5: Waiting for your approval");
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/action-runs/:id").length).toBeGreaterThan(0));
    status = "done";
    await waitFor(() => expect(within(el).getByTestId("loomwright-run-status").textContent).toBe("Run 5: Done"));
    expect(changed).toBe(1);
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")).toHaveLength(1);
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")[0]?.req.body).toEqual({ args: [] });
  });

  it("Auto: the run starts at once and its progress and outcome show on the card", async () => {
    const fake = kernel();
    let reads = 0;
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => ok({ mode: "auto", run: run(6, { status: "running" }), step: null, deduped: false }));
    fake.route("GET /loomwright/action-runs/:id", () => {
      reads += 1;
      return ok({ run: run(6, reads < 2 ? { status: "running" } : { status: "done", outcome: "done", session_id: 12 }) });
    });
    const el = card(fake, entry("backlog", { mode: "auto" }));
    await act(async () => {
      fireEvent.click(within(el).getByTestId("loomwright-run"));
    });
    expect((await within(el).findByTestId("loomwright-run-status")).textContent).toBe("Run 6: Running");
    expect(within(el).queryByTestId("loomwright-approval-link")).toBeNull();
    await waitFor(() => expect(within(el).getByTestId("loomwright-outcome").textContent).toBe("Run 6: Done · done · Session 12 (Sessions)"));
    const settled = fake.requestsTo("GET /loomwright/action-runs/:id").length;
    await new Promise((r) => setTimeout(r, 40));
    expect(fake.requestsTo("GET /loomwright/action-runs/:id")).toHaveLength(settled);
  });

  it("a double press while a start is in flight sends one start, never two", async () => {
    const fake = kernel();
    let answer: (() => void) | undefined;
    fake.route(
      "POST /loomwright/workspaces/:id/actions/:action/start",
      () => new Promise((resolve) => (answer = () => resolve(ok({ mode: "auto", run: run(3, { status: "done", outcome: "done" }), step: null, deduped: false })))),
    );
    const el = card(fake, entry("backlog", { mode: "auto" }));
    const button = within(el).getByTestId("loomwright-run");
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(answer).toBeDefined());
    await act(async () => answer?.());
    expect((await within(el).findByTestId("loomwright-run-status")).textContent).toBe("Run 3: Done");
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")).toHaveLength(1);
  });

  it("a refused start shows the kernel's reason on the card", async () => {
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => refused(409, "merge_refused", "a cockpit action never merges", { refused: run(8, { status: "refused", outcome: "merge_refused" }) }));
    const el = card(fake, entry("automate", { mode: "auto" }));
    await act(async () => {
      fireEvent.click(within(el).getByTestId("loomwright-run"));
    });
    expect((await within(el).findByTestId("loomwright-outcome")).textContent).toBe("Refused: a cockpit action never merges (merge_refused)");
  });
});

describe("the Actions area", () => {
  it("renders one card per entry of the read's actions alone: an action only the contract names is a card, in Manual", () => {
    const fake = kernel();
    const data = workspace(1, { actions: [entry("backlog"), entry("brand-new-thing", { description: "A command no Studio build has seen" }), JANITOR_ACT()] });
    render(<ActionsArea api={fake.bridge} workspace={1} data={data} action={null} args={{}} pollMs={10} reload={() => undefined} />);
    const cards = screen.getAllByTestId("loomwright-card");
    expect(cards.map((c) => c.getAttribute("data-action"))).toEqual(["backlog", "brand-new-thing", "janitor-act"]);
    const fresh = cards[1] as HTMLElement;
    expect(within(fresh).getByTestId("loomwright-description").textContent).toBe("A command no Studio build has seen");
    expect((within(fresh).getByRole("radio", { name: "Manual" }) as HTMLInputElement).checked).toBe(true);
  });

  it("a deep link marks its card and fills its args; an unknown action says so in one line", () => {
    const fake = kernel();
    const data = workspace(1);
    const { unmount } = render(<ActionsArea api={fake.bridge} workspace={1} data={data} action="backlog" args={{ args: "--state follow_up" }} pollMs={10} reload={() => undefined} />);
    const marked = screen.getAllByTestId("loomwright-card").find((c) => c.getAttribute("data-selected") === "true") as HTMLElement;
    expect(marked.getAttribute("data-action")).toBe("backlog");
    expect((within(marked).getByLabelText("Args") as HTMLInputElement).value).toBe("--state follow_up");
    expect(document.activeElement).toBe(marked);
    unmount();
    render(<ActionsArea api={fake.bridge} workspace={1} data={data} action="gone" args={{}} pollMs={10} reload={() => undefined} />);
    expect(screen.getByTestId("loomwright-actions-unknown").textContent).toBe('This Loomwright lists no action named "gone".');
  });

  it("a second link to the same card re-seeds its args and takes focus again; a re-read with the same link keeps what the owner typed", () => {
    const fake = kernel();
    const data = workspace(1);
    const view = (args: Record<string, string>, action: string | null = "janitor-act") => (
      <ActionsArea api={fake.bridge} workspace={1} data={data} action={action} args={args} pollMs={10} reload={() => undefined} />
    );
    const { rerender } = render(view({ ids: "r1" }));
    const marked = () => screen.getAllByTestId("loomwright-card").find((c) => c.getAttribute("data-action") === "janitor-act") as HTMLElement;
    const ids = () => within(marked()).getByLabelText("Row ids") as HTMLInputElement;
    expect(ids().value).toBe("r1");
    rerender(view({ ids: "r2" }));
    expect(ids().value).toBe("r2");
    expect(document.activeElement).toBe(marked());
    // The owner edits the field; a re-read of the workspace with the same link leaves the edit alone.
    fireEvent.change(ids(), { target: { value: "r2 r3" } });
    rerender(view({ ids: "r2" }));
    expect(ids().value).toBe("r2 r3");
    // A link to another card leaves this one as it is; following the first link again re-seeds and re-focuses it.
    rerender(view({ args: "--state follow_up" }, "backlog"));
    expect(ids().value).toBe("r2 r3");
    (document.body as HTMLElement).focus();
    rerender(view({ ids: "r2" }));
    expect(ids().value).toBe("r2");
    expect(document.activeElement).toBe(marked());
  });

  it("a workspace with no resolved contract has no cards and says why", () => {
    const fake = kernel();
    render(<ActionsArea api={fake.bridge} workspace={1} data={workspace(1, { actions: [] })} action={null} args={{}} pollMs={10} reload={() => undefined} />);
    expect(screen.getByTestId("loomwright-actions-none").textContent).toBe("No Loomwright contract resolves for this workspace, so it has no actions.");
  });
});

describe("setup's module picker", () => {
  const SETUP = () =>
    entry("setup", {
      effect: "outward",
      changes: "It may push branches and open or update pull requests for repo-1 on GitHub; it never merges.",
      modules: [
        { name: "base-branch", effect: "local-write", changes: "It may change files in repo-1 on this Mac; it pushes nothing." },
        { name: "providers", aliases: ["providers-routing"], effect: "local-write", changes: "It may change files in repo-1 on this Mac; it pushes nothing." },
        { name: "statusline", effect: "local-write", changes: "It may change files in repo-1 on this Mac; it pushes nothing." },
      ],
    });

  it("a module is picked from a list and its value typed apart: Run sends [module, value], never a value where the module goes", async () => {
    // Pin: a free-text Args box sent ["main"], which the kernel read as the whole dashboard.
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => ok({ mode: "ask", run: run(3, { status: "awaiting_approval", approval_id: 8 }), step: null, inputs: [], forced_manual: null }));
    const el = card(fake, SETUP());
    const c = within(el);
    const select = c.getByTestId("loomwright-module") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["", "base-branch", "providers", "statusline"]);
    expect(c.getByTestId("loomwright-effect").textContent).toBe("Pushes or opens PRs");
    fireEvent.change(select, { target: { value: "base-branch" } });
    // The picked module's own effect and change sentence replace the command's.
    expect(c.getByTestId("loomwright-effect").textContent).toBe("Changes this checkout");
    expect(c.getByTestId("loomwright-changes").textContent).toBe("It may change files in repo-1 on this Mac; it pushes nothing. With args: base-branch.");
    fireEvent.change(c.getByTestId("loomwright-args"), { target: { value: "main" } });
    await act(async () => {
      fireEvent.click(c.getByTestId("loomwright-run"));
    });
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start").map((r) => r.req.body)).toEqual([{ args: ["base-branch", "main"] }]);
  });

  it("a deep link's words seed the picker (an alias read as its module) and the value", () => {
    const fake = kernel();
    render(<ActionCard api={fake.bridge} workspace={1} entry={SETUP()} initial={{ words: ["providers-routing", "x"], input: {} }} selected pollMs={10} onChanged={() => undefined} />);
    expect((screen.getByTestId("loomwright-module") as HTMLSelectElement).value).toBe("providers");
    expect((screen.getByTestId("loomwright-args") as HTMLInputElement).value).toBe("x");
  });

  it("a command without modules keeps its plain Args box", () => {
    const fake = kernel();
    const el = card(fake, entry("backlog"));
    expect(within(el).queryByTestId("loomwright-module")).toBeNull();
    expect(within(el).getByLabelText("Args")).toBeTruthy();
  });
});


describe("D136: a settled page start's outcome", () => {
  it("reads a start the kernel settled in words, never its code", () => {
    expect(runOutcomeWords("started: run session 735 created its run file")).toBe("The run started (session 735).");
    expect(runOutcomeWords("start_failed: no_run_file: The run's coordinator stopped before it created the run.")).toBe(
      "It did not start: The run's coordinator stopped before it created the run. The notification says what to do next.",
    );
    expect(runOutcomeWords("queued: run queue 15636, lw-manager's run")).toBe("queued: run queue 15636, lw-manager's run");
    // D266: a command that ended without words, or was cut short.
    for (const words of ["the session ended without saying what it did", "the answer was cut off at the model's length limit", "the model declined to go on, so the answer stopped early"]) expect(runOutcomeWords(words)).toBe(words);
  });
});
