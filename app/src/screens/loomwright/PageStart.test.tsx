// @vitest-environment jsdom
// The Start note above a plan list: what Start does in the `automate` action's mode, and, in Manual, "Ask before each
// Start" as a button that writes the same `PUT …/modes` the Actions card does, and nothing else.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoomwrightActionMode } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { MODE_WORDS, StartNote } from "./PageStart";
import type { StartContext } from "./PageStart";

afterEach(cleanup);

function kernel(answer: LoomwrightActionMode = "ask") {
  const fake = fakeBridge();
  fake.route("GET /loomwright/workspaces/:id/ready-check", () => ok({ workspace_id: 1, base_branch: "main", base_source: "default", rows: [], remote: null, remote_running: false, attention: 0 }));
  fake.route("PUT /loomwright/workspaces/:id/modes", (req) => {
    const body = req.body as { action: string };
    return ok({ workspace_id: 1, modes: [{ action: body.action, mode: answer, stored: true, set_at: "2026-12-11T09:00:00Z", forced_manual: null }] });
  });
  return fake;
}

const ctx = (fake: ReturnType<typeof fakeBridge>, mode: LoomwrightActionMode | null): StartContext => ({ api: fake.bridge, workspace: 1, blocked: null, mode });

describe("StartNote", () => {
  it("Manual: Ask before each Start sets the automate action to Ask and shows Ask's words at once", async () => {
    const fake = kernel();
    render(<StartNote ctx={ctx(fake, "manual")} />);
    expect(screen.getByTestId("loomwright-start-mode").textContent).toContain(MODE_WORDS.manual);
    await act(async () => {
      fireEvent.click(screen.getByTestId("loomwright-start-to-ask"));
    });
    await waitFor(() => expect(screen.getByTestId("loomwright-start-mode").getAttribute("data-mode")).toBe("ask"));
    expect(screen.getByTestId("loomwright-start-mode").textContent).toContain(MODE_WORDS.ask);
    expect(screen.queryByTestId("loomwright-start-to-ask")).toBeNull();
    const writes = fake.requests.filter((r) => r.req.method !== "GET");
    expect(writes.map((r) => [r.req.path, r.req.body])).toEqual([["/loomwright/workspaces/:id/modes", { action: "automate", mode: "ask" }]]);
  });

  it("Ask and Auto offer no such button", () => {
    const fake = kernel();
    for (const mode of ["ask", "auto"] as const) {
      const { unmount } = render(<StartNote ctx={ctx(fake, mode)} />);
      expect(screen.queryByTestId("loomwright-start-to-ask")).toBeNull();
      unmount();
    }
  });

  it("says why when the mode can't be set", async () => {
    const fake = kernel();
    fake.route("PUT /loomwright/workspaces/:id/modes", () => ({ ok: false as const, status: 409, body: { error: "forced_manual", message: "automate is always Manual here" } }));
    render(<StartNote ctx={ctx(fake, "manual")} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("loomwright-start-to-ask"));
    });
    expect((await screen.findByTestId("loomwright-start-mode-problem")).textContent).toMatch(/ Nothing was changed\.$/);
    expect(screen.getByTestId("loomwright-start-mode").getAttribute("data-mode")).toBe("manual");
  });
});
