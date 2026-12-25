// @vitest-environment jsdom
// D80: the project's "When a merge overlaps a live lane" setting on the Merging and lanes section: Loomwright's policy for the
// project's repo shown as read, Warn / Refuse / Off and the three simple-conflict limits, saved only on the owner's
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

const mount = (fake: FakeBridge) => render(<ProjectSettingsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);

describe("the merge-overlap setting", () => {
  it("shows Loomwright's default (Warn, 2 files / 3 hunks / 20 lines) with nothing to save until the owner changes it", async () => {
    mount(kernel(policy()));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-overlap").getAttribute("data-mode")).toBe("warn"));
    // D139: the picker shows "Warn (default)"; the status says what it does and where it comes from; About names the repo.
    expect(screen.getByTestId("loomwright-settings-overlap-now").textContent).toBe("Loomwright shows the overlap and the merge goes on. Loomwright's default.");
    expect(screen.getByTestId("loomwright-settings-overlap").querySelector("[data-testid='loomwright-settings-repo']")?.textContent).toBe("Loomwright keeps this for o/r, so every checkout of it reads the same value.");
    expect((screen.getByTestId("loomwright-settings-overlap-mode") as HTMLSelectElement).value).toBe("warn");
    expect(screen.getByTestId("loomwright-settings-overlap-save").closest("[data-shown]")?.getAttribute("data-shown")).toBe("false");
    expect((screen.getByTestId("loomwright-settings-overlap-files") as HTMLInputElement).value).toBe("2");
    expect((screen.getByTestId("loomwright-settings-overlap-hunks") as HTMLInputElement).value).toBe("3");
    expect((screen.getByTestId("loomwright-settings-overlap-lines") as HTMLInputElement).value).toBe("20");
    expect((screen.getByTestId("loomwright-settings-overlap-save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Warn (default)")).toBeTruthy();
  });

  it("saves Refuse and the owner's limits through the one route, only on Save", async () => {
    const fake = kernel(policy());
    mount(fake);
    await screen.findByTestId("loomwright-settings-overlap");
    fireEvent.change(screen.getByTestId("loomwright-settings-overlap-mode"), { target: { value: "refuse" } });
    fireEvent.change(screen.getByTestId("loomwright-settings-overlap-files"), { target: { value: "1" } });
    expect(fake.saved).toEqual([]);
    expect(screen.getByTestId("loomwright-settings-overlap-unsaved").textContent).toBe("Not saved yet.");
    expect(screen.getByTestId("loomwright-settings-overlap-save").closest("[data-shown]")?.getAttribute("data-shown")).toBe("true");
    fireEvent.click(screen.getByTestId("loomwright-settings-overlap-save"));
    await waitFor(() => expect(fake.saved).toEqual([{ mode: "refuse", simple: { max_files: 1, max_hunks: 3, max_hunk_lines: 20 } }]));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-overlap").getAttribute("data-mode")).toBe("refuse"));
    expect(screen.getByTestId("loomwright-settings-overlap-saved").textContent).toBe("Saved. Loomwright: merge-overlap-policy: o/r set to refuse");
  });

  it("won't save a limit that isn't a whole number", async () => {
    mount(kernel(policy()));
    await screen.findByTestId("loomwright-settings-overlap");
    fireEvent.change(screen.getByTestId("loomwright-settings-overlap-lines"), { target: { value: "2.5" } });
    expect((screen.getByTestId("loomwright-settings-overlap-save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("A whole number from 0 to 9999.")).toBeTruthy();
  });

  it("shows Loomwright's refusal in its own words and keeps the edit", async () => {
    const fake = kernel(policy());
    fake.route("PUT /loomwright/workspaces/:id/merge-overlap/policy", () => refused(409, "refused", "merge-overlap-policy: BLOCKED — no owner-invoked command — need the owner"));
    mount(fake);
    await screen.findByTestId("loomwright-settings-overlap");
    fireEvent.change(screen.getByTestId("loomwright-settings-overlap-mode"), { target: { value: "off" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-overlap-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-overlap-problem").textContent).toBe("merge-overlap-policy: BLOCKED — no owner-invoked command — need the owner"));
    expect((screen.getByTestId("loomwright-settings-overlap-mode") as HTMLSelectElement).value).toBe("off");
  });

  it("on an install without the check says so, with no form", async () => {
    mount(kernel(policy({ supported: false, why: "This Loomwright doesn't check merges against lanes; update Loomwright.", policy: null })));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-overlap-unsupported").textContent).toBe("This Loomwright doesn't check merges against lanes; update Loomwright."));
    expect(screen.queryByTestId("loomwright-settings-overlap-save")).toBeNull();
  });
});
