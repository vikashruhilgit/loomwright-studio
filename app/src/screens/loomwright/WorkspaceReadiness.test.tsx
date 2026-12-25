// @vitest-environment jsdom
// The readiness cell Settings → Workspaces places on each row (lc-3, AC9): "N of M ready" as a link to that
// workspace's Setup checks section, nothing without a result or a cockpit, one overview read shared by every cell, and no read
// while the kernel is unreachable.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { row } from "./test-fixtures";
import { WorkspaceReadiness } from "./WorkspaceReadiness";

afterEach(() => {
  cleanup();
});

describe("WorkspaceReadiness", () => {
  it("shows '5 of 8 ready' as a link to the workspace's Setup checks section", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/overview", () => ok({ workspaces: [row(3)] }));
    render(<WorkspaceReadiness api={fake.bridge} workspace={3} offline={false} />);
    const link = await screen.findByRole("link", { name: /5 of 8 ready/ });
    expect(link.textContent).toBe("5 of 8 ready");
    expect(link.getAttribute("href")).toBe("#/loomwright/3/setup");
  });

  it("every cell on the page shares one overview read", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/overview", () => ok({ workspaces: [row(1), row(2, { readiness: { running: false, result: { workspace_id: 2, path: "/p", started_at: "x", finished_at: "x", checks: [] } } })] }));
    render(
      <>
        <WorkspaceReadiness api={fake.bridge} workspace={1} offline={false} />
        <WorkspaceReadiness api={fake.bridge} workspace={2} offline={false} />
      </>,
    );
    await waitFor(() => expect(screen.getAllByTestId("workspace-readiness").map((a) => a.textContent)).toEqual(["5 of 8 ready", "0 of 0 ready"]));
    expect(fake.requestsTo("GET /loomwright/overview")).toHaveLength(1);
  });

  it("shows nothing with no readiness result, no row, or no cockpit; and reads nothing while offline", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/overview", () => ok({ workspaces: [row(1, { readiness: { running: true, result: null } })] }));
    const { container } = render(
      <>
        <WorkspaceReadiness api={fake.bridge} workspace={1} offline={false} />
        <WorkspaceReadiness api={fake.bridge} workspace={9} offline={false} />
      </>,
    );
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/overview")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(container.textContent).toBe("");
    cleanup();
    const none = fakeBridge();
    none.route("GET /loomwright/overview", () => ({ ok: false, status: 503, body: { error: "cockpit_unavailable", message: "no engine" } }));
    const second = render(<WorkspaceReadiness api={none.bridge} workspace={1} offline={false} />);
    await waitFor(() => expect(none.requestsTo("GET /loomwright/overview")).toHaveLength(1));
    expect(second.container.textContent).toBe("");
    cleanup();
    const offline = fakeBridge();
    render(<WorkspaceReadiness api={offline.bridge} workspace={1} offline />);
    await new Promise((r) => setTimeout(r, 10));
    expect(offline.requests).toHaveLength(0);
  });
});
