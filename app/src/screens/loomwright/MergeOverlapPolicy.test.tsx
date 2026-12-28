// @vitest-environment jsdom
// D80: the project's "If a merge clashes with a running lane" setting on the Merging and lanes section: Loomwright's policy for the
// project's repo shown as read, tell / hold / don't check and the three limits of a small clash, saved only on the owner's
// Save through `PUT …/merge-overlap/policy` (Loomwright's one writer), and no form on an install without the check.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MergeOverlapPolicyResponse, ProjectQuestionSettingsResponse, RunQueueResponse } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { ProjectSettingsTab } from "./ProjectSettings";
import { refused, workspace } from "./test-fixtures";

afterEach(cleanup);

const questions: ProjectQuestionSettingsResponse = { workspace_id: 5, allowed_kinds: [], set_at: null, answers_nothing: true, selectable: [], catalog: { version: "18.18.0", codes: [] } };
const queue: RunQueueResponse = { limit: { state: "unset", runs_at_once: null, effective: 1 }, running: [], queued: [], checkouts: [] };

const policy = (over: Partial<MergeOverlapPolicyResponse> = {}): MergeOverlapPolicyResponse => ({
  workspace_id: 5,
  repo: "o/r",
  supported: true,
  why: null,
  policy: { mode: "warn", source: "default", note: null, simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } },
  ...over,
});

function kernel(read: MergeOverlapPolicyResponse): FakeBridge & { saved: unknown[] } {
  const fake = fakeBridge() as FakeBridge & { saved: unknown[] };
  fake.saved = [];
  let current = read;
  fake.route("GET /loomwright/workspaces/:id/manager", () => ok({ workspace_id: 5, manager: null, set_at: null }));
  fake.route("GET /agents", () => ok({ agents: [] }));
  fake.route("GET /loomwright/workspaces/:id/manager/questions", () => ok(questions));
  fake.route("GET /automate/run-queue", () => ok(queue));
  fake.route("GET /loomwright/workspaces/:id/manager/answers", () => ok({ workspace_id: 5, answers: [] }));
  fake.route("GET /loomwright/workspaces/:id/merge-overlap/policy", () => ok(current));
  fake.route("PUT /loomwright/workspaces/:id/merge-overlap/policy", (req) => {
    fake.saved.push(req.body);
    const b = req.body as { mode: "warn" | "refuse" | "off"; simple: { max_files: number; max_hunks: number; max_hunk_lines: number } };
    current = policy({ policy: { mode: b.mode, source: "config", note: null, simple: b.simple } });
    return ok({ ok: true, line: `merge-overlap-policy: o/r set to ${b.mode}` });
  });
  return fake;
}

const openLimits = () => fireEvent.click(screen.getByRole("button", { name: "What counts as a small clash" }));
const mount = (fake: FakeBridge) => render(<ProjectSettingsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);

describe("the merge-overlap setting", () => {
  it("shows Loomwright's default (Warn, 2 files / 3 hunks / 20 lines) with nothing to save until the owner changes it", async () => {
    mount(kernel(policy()));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-overlap").getAttribute("data-mode")).toBe("warn"));
    expect(screen.getByTestId("loomwright-settings-overlap-now").textContent).toBe("You are told, and the merge goes on. The lane sorts it out when it catches up. Loomwright's default.");
    expect(screen.getByTestId("loomwright-settings-overlap").querySelector("[data-testid='loomwright-settings-repo']")?.textContent).toBe("Loomwright keeps this for o/r, so every checkout of it reads the same value.");
    expect((screen.getByTestId("loomwright-settings-overlap-mode") as HTMLSelectElement).value).toBe("warn");
    expect(screen.getByTestId("loomwright-settings-overlap-save").closest("[data-shown]")?.getAttribute("data-shown")).toBe("false");
    expect(Array.from((screen.getByRole("combobox", { name: "If a merge clashes with a running lane" }) as HTMLSelectElement).options).map((o) => o.textContent)).toEqual(["Tell me and merge (default)", "Hold a large clash", "Don't check"]);
    // The three limits are folded until asked for.
    expect(screen.queryByTestId("loomwright-settings-overlap-files")).toBeNull();
    openLimits();
    expect((screen.getByTestId("loomwright-settings-overlap-files") as HTMLInputElement).value).toBe("2");
    expect((screen.getByTestId("loomwright-settings-overlap-hunks") as HTMLInputElement).value).toBe("3");
    expect((screen.getByTestId("loomwright-settings-overlap-lines") as HTMLInputElement).value).toBe("20");
    expect((screen.getByTestId("loomwright-settings-overlap-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("saves Refuse and the owner's limits through the one route, only on Save", async () => {
    const fake = kernel(policy());
    mount(fake);
    await screen.findByTestId("loomwright-settings-overlap");
    fireEvent.change(screen.getByTestId("loomwright-settings-overlap-mode"), { target: { value: "refuse" } });
    openLimits();
    fireEvent.change(screen.getByTestId("loomwright-settings-overlap-files"), { target: { value: "1" } });
    expect(fake.saved).toEqual([]);
    expect(screen.getByTestId("loomwright-settings-overlap-unsaved").textContent).toBe("Not saved yet. It counts from the next merge.");
    expect(screen.getByTestId("loomwright-settings-overlap-save").closest("[data-shown]")?.getAttribute("data-shown")).toBe("true");
    fireEvent.click(screen.getByTestId("loomwright-settings-overlap-save"));
    await waitFor(() => expect(fake.saved).toEqual([{ mode: "refuse", simple: { max_files: 1, max_hunks: 3, max_hunk_lines: 20 } }]));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-overlap").getAttribute("data-mode")).toBe("refuse"));
    expect(screen.getByTestId("loomwright-settings-overlap-saved").textContent).toBe("Saved. It counts from the next merge. Loomwright: merge-overlap-policy: o/r set to refuse");
  });

  it("won't save a limit that isn't a whole number", async () => {
    mount(kernel(policy()));
    await screen.findByTestId("loomwright-settings-overlap");
    openLimits();
    fireEvent.change(screen.getByTestId("loomwright-settings-overlap-lines"), { target: { value: "2.5" } });
    // A limit being changed keeps the fold open: the reason Save is off is never out of sight.
    openLimits();
    expect((screen.getByTestId("loomwright-settings-overlap-save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("A whole number from 0 to 9999.")).toBeTruthy();
  });

  it("shows Loomwright's refusal in its own words and keeps the edit", async () => {
    const fake = kernel(policy());
    fake.route("PUT /loomwright/workspaces/:id/merge-overlap/policy", () => refused(409, "refused", "merge-overlap-policy: BLOCKED — no owner-invoked command — need the owner. Nothing was changed."));
    mount(fake);
    await screen.findByTestId("loomwright-settings-overlap");
    fireEvent.change(screen.getByTestId("loomwright-settings-overlap-mode"), { target: { value: "off" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-overlap-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-overlap-problem").textContent).toBe("merge-overlap-policy: BLOCKED — no owner-invoked command — need the owner. Nothing was changed."));
    expect((screen.getByTestId("loomwright-settings-overlap-mode") as HTMLSelectElement).value).toBe("off");
  });

  it("on an install without the check says so, with no form", async () => {
    mount(kernel(policy({ supported: false, why: "This Loomwright doesn't check merges against lanes; update Loomwright.", policy: null })));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-overlap-unsupported").textContent).toBe("This Loomwright doesn't check merges against lanes; update Loomwright."));
    expect(screen.queryByTestId("loomwright-settings-overlap-save")).toBeNull();
  });
});
