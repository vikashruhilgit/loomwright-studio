// @vitest-environment jsdom
// D70: the "Watch this machine" switch. Off by default; turning it on shows the Manager's charter change (the one added
// tool) and asks the owner before anything is sent; the kernel's state reads in words, with the approval link while the
// charter change waits; the help says each wake costs a Manager session (tokens and sessions, never dollars).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MachineWatchResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { MachineWatch, WATCH_HELP, ruleLine, watchLine } from "./MachineWatch";

afterEach(cleanup);

const TOOL = "mcp__kernel__kernel_health_propose";

const view = (over: Partial<MachineWatchResponse> = {}): MachineWatchResponse => ({
  workspace_id: 1,
  enabled: false,
  set_at: null,
  manager: "lw-manager",
  state: "off",
  granted: false,
  tool: TOOL,
  pending_approval: null,
  removal_pending: false,
  rule: null,
  crossing: null,
  ...over,
});

describe("watchLine and ruleLine", () => {
  it("says each state in words, linking the waiting charter change", () => {
    expect(watchLine(view()).text).toBe("Off: the Manager is never woken for the machine.");
    expect(watchLine(view({ state: "no_manager", manager: null })).text).toMatch(/no Manager/);
    expect(watchLine(view({ state: "watching", enabled: true, granted: true })).text).toMatch(/^On: lw-manager may propose with kernel_health_propose/);
    const waiting = watchLine(view({ state: "awaiting_approval", enabled: true, pending_approval: 77 }));
    expect(waiting.text).toMatch(/waits for your approval/);
    expect(waiting.link).toEqual({ href: "#/approvals/77", label: "Review the charter change in Approvals (#77)" });
    expect(watchLine(view({ state: "awaiting_approval", enabled: true })).text).toMatch(/Wright has been asked to draft that change/);
    expect(watchLine(view({ removal_pending: true, granted: true, pending_approval: 78 })).link?.href).toBe("#/approvals/78");
  });

  it("says that no rule means no wakes, and names a latched crossing", () => {
    expect(ruleLine(view())).toMatch(/No hold rule is set for this machine, so the Manager is never woken/);
    expect(ruleLine(view({ rule: "over when load per CPU ≥ 3 for 300 s", crossing: { at: "2026-12-10T10:00:00.000Z", latched: true } }))).toMatch(/^Your hold rule: over when load per CPU ≥ 3 for 300 s\. The machine crossed it at .* not back below it yet\.$/);
  });

  it("says a wake costs a Manager session in tokens and sessions, never dollars", () => {
    expect(WATCH_HELP).toMatch(/Off unless you switch it on/);
    expect(WATCH_HELP).toMatch(/Each wake costs a Manager session: it counts against the Manager's tokens per day and sessions at once/);
    expect(WATCH_HELP).not.toMatch(/\$|dollar/i);
  });
});

describe("MachineWatch", () => {
  it("shows the charter change and sends nothing until the owner confirms", async () => {
    const fake = fakeBridge();
    let current = view();
    fake.route("GET /loomwright/workspaces/:id/manager/watch", () => ok(current));
    fake.route("PUT /loomwright/workspaces/:id/manager/watch", (req) => {
      current = view({ enabled: (req.body as { enabled: boolean }).enabled, state: "awaiting_approval", pending_approval: 81 });
      return ok(current);
    });
    render(<MachineWatch api={fake.bridge} workspace={1} pollMs={10_000} />);
    const toggle = (await screen.findByTestId("loomwright-watch-toggle")) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    expect(screen.getByTestId("loomwright-watch-change").textContent).toBe(
      "Turning this on changes lw-manager's charter: it adds the tool kernel_health_propose (the job \"Watch this machine\") and nothing else. Studio asks Wright to draft that change, and it is granted only when you approve it in Approvals. Until then the Manager is not woken for the machine.",
    );
    expect(fake.requestsTo("PUT /loomwright/workspaces/:id/manager/watch")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("loomwright-watch-confirm-cancel"));
    expect(screen.queryByTestId("loomwright-watch-confirm")).toBeNull();
    expect(fake.requestsTo("PUT /loomwright/workspaces/:id/manager/watch")).toHaveLength(0);

    fireEvent.click(screen.getByTestId("loomwright-watch-toggle"));
    fireEvent.click(screen.getByTestId("loomwright-watch-confirm-go"));
    await waitFor(() => expect(fake.requestsTo("PUT /loomwright/workspaces/:id/manager/watch")).toHaveLength(1));
    expect(fake.requestsTo("PUT /loomwright/workspaces/:id/manager/watch")[0]?.req.body).toEqual({ enabled: true });
    const link = await screen.findByTestId("loomwright-watch-link");
    expect(link.getAttribute("href")).toBe("#/approvals/81");
  });

  it("turning off says the removal goes the same visible way", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/manager/watch", () => ok(view({ enabled: true, granted: true, state: "watching" })));
    render(<MachineWatch api={fake.bridge} workspace={1} pollMs={10_000} />);
    fireEvent.click(await screen.findByTestId("loomwright-watch-toggle"));
    expect(screen.getByTestId("loomwright-watch-change").textContent).toMatch(/stops the wakes now.*removes kernel_health_propose from its charter, which you approve in Approvals/);
    expect(screen.getByTestId("loomwright-watch-confirm-go").textContent).toBe("Turn off");
  });

  it("is disabled without a Manager, and shows a refusal in words", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/manager/watch", () => ok(view({ state: "no_manager", manager: null })));
    render(<MachineWatch api={fake.bridge} workspace={1} pollMs={10_000} />);
    const toggle = (await screen.findByTestId("loomwright-watch-toggle")) as HTMLInputElement;
    expect(toggle.closest("fieldset")?.disabled).toBe(true);
    cleanup();

    const refusing = fakeBridge();
    refusing.route("GET /loomwright/workspaces/:id/manager/watch", () => ok(view()));
    refusing.route("PUT /loomwright/workspaces/:id/manager/watch", () => ({ ok: false, status: 409, body: { error: "no_manager", message: "the project has no Manager; choose one first" } }));
    render(<MachineWatch api={refusing.bridge} workspace={1} pollMs={10_000} />);
    fireEvent.click(await screen.findByTestId("loomwright-watch-toggle"));
    fireEvent.click(screen.getByTestId("loomwright-watch-confirm-go"));
    expect((await screen.findByTestId("loomwright-watch-problem")).textContent).toBe("the project has no Manager; choose one first");
  });
});
