// @vitest-environment jsdom
// D70: the one Studio-wide "Watch this machine" switch, naming one watcher. Off by default; naming a watcher shows its
// charter change (the one added tool) and asks the owner before anything is sent; the kernel's state reads in words,
// with the approval link while a charter change waits; the help says each wake costs a session of the watcher (tokens
// and sessions, never dollars).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MachineWatchResponse, RosterEntry } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { MachineWatch, WATCH_HELP, holderLines, ruleLine, ruleShort, watchLine } from "./MachineWatch";
import { IDLE_POLL_MS } from "./cockpit-api";

afterEach(cleanup);

const TOOL = "mcp__kernel__kernel_health_propose";

const view = (over: Partial<MachineWatchResponse> = {}): MachineWatchResponse => ({
  enabled: false,
  watcher: null,
  set_at: null,
  state: "off",
  granted: false,
  tool: TOOL,
  pending_approval: null,
  holders: [],
  rule: null,
  crossing: null,
  ...over,
});

const crew = (id: string, display_name: string): RosterEntry => ({ id, display_name, avatar: { shape: "fish", hue: "crew-teal" }, status: "active", created_by: null, approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null }) as unknown as RosterEntry;
const ROSTER = { agents: [crew("wright", "Wright"), crew("lw-manager", "LW Manager"), crew("ops", "Ops")] };

describe("watchLine, holderLines and ruleLine", () => {
  it("says each state in words, linking the waiting charter change", () => {
    // D139: the picker beside the line reads "Off: nobody watches", so off adds nothing; on names who is woken, and when.
    expect(watchLine(view()).text).toBe("");
    expect(watchLine(view({ state: "watching", enabled: true, watcher: "lw-manager", granted: true })).text).toBe("lw-manager is woken once per crossing of your hold rule.");
    const waiting = watchLine(view({ state: "awaiting_approval", enabled: true, watcher: "lw-manager", pending_approval: 77 }));
    expect(waiting.text).toMatch(/waits for your approval/);
    expect(waiting.link).toEqual({ href: "#/approvals/77", label: "Review the charter change in Approvals (#77)" });
    expect(watchLine(view({ state: "awaiting_approval", enabled: true, watcher: "lw-manager" })).text).toBe("On, but not watching yet: Wright has been asked to draft lw-manager's charter change; it appears in Approvals for you to approve.");
    const holders = holderLines(
      view({ holders: [{ agent: "old", holds: true, pending_approval: 78 }, { agent: "older", holds: true, pending_approval: null }, { agent: "stale", holds: false, pending_approval: 90 }] }),
    );
    expect(holders[0]?.link?.href).toBe("#/approvals/78");
    expect(holders[1]?.text).toMatch(/^older still holds kernel_health_propose; Wright has been asked/);
    expect(holders[2]).toEqual({ text: "A request to add kernel_health_propose to stale's charter is pending, but stale is not the watcher: deny it in Approvals.", link: { href: "#/approvals/90", label: "Review the request in Approvals (#90)" } });
  });

  it("D139: says the rule in a few words on the status line", () => {
    expect(ruleShort(view())).toBe("No hold rule is set.");
    expect(ruleShort(view({ rule: "over when load per CPU ≥ 3 for 300 s", crossing: { at: "2026-12-10T10:00:00.000Z", latched: true } }))).toMatch(/^Hold rule: over when load per CPU ≥ 3 for 300 s\. Crossed at .*; not back below it yet\.$/);
    expect(ruleShort(view({ rule: "r", crossing: { at: "2026-12-10T10:00:00.000Z", latched: false } }))).toMatch(/^Hold rule: r\. Last crossed at .*\.$/);
  });

  it("says that no rule means no wakes, and names a latched crossing", () => {
    expect(ruleLine(view())).toMatch(/No hold rule is set for this machine, so the watcher is never woken/);
    expect(ruleLine(view({ rule: "over when load per CPU ≥ 3 for 300 s", crossing: { at: "2026-12-10T10:00:00.000Z", latched: true } }))).toMatch(/^Your hold rule: over when load per CPU ≥ 3 for 300 s\. The machine crossed it at .* not back below it yet\.$/);
  });

  it("says one watcher for the machine, and that a wake costs a session in tokens and sessions, never dollars", () => {
    expect(WATCH_HELP).toMatch(/Off unless you switch it on\. One watcher for this machine, whatever the number of projects/);
    expect(WATCH_HELP).toMatch(/Each wake costs a session of the watcher: it counts against its tokens per day and sessions at once/);
    expect(WATCH_HELP).not.toMatch(/\$|dollar/i);
  });
});

describe("MachineWatch", () => {
  it("offers every crew member but Wright, shows the charter change and sends nothing until the owner confirms", async () => {
    const fake = fakeBridge();
    let current = view();
    fake.route("GET /agents", () => ok(ROSTER));
    fake.route("GET /loomwright/machine-watch", () => ok(current));
    fake.route("PUT /loomwright/machine-watch", (req) => {
      current = view({ enabled: true, watcher: (req.body as { watcher: string }).watcher, state: "awaiting_approval", pending_approval: 81 });
      return ok(current);
    });
    render(<MachineWatch api={fake.bridge} pollMs={10_000} />);
    const pick = (await screen.findByTestId("loomwright-watch-pick")) as HTMLSelectElement;
    // D139: one picker, "Off" first, then every crew member but Wright; the action shows only once the pick differs.
    await waitFor(() => expect([...pick.options].map((o) => o.value)).toEqual(["", "lw-manager", "ops"]));
    expect(pick.value).toBe("");
    expect(pick.options[0]?.textContent).toBe("Off: nobody watches");
    expect(screen.getByTestId("loomwright-watch-line").textContent).toBe("No hold rule is set.");
    expect(screen.getByTestId("loomwright-watch-off").closest("[data-shown]")?.getAttribute("data-shown")).toBe("false");
    fireEvent.change(pick, { target: { value: "ops" } });
    expect(screen.getByTestId("loomwright-watch-name").closest("[data-shown]")?.getAttribute("data-shown")).toBe("true");
    expect(screen.getByTestId("loomwright-watch-name").textContent).toBe("Turn on");
    fireEvent.click(screen.getByTestId("loomwright-watch-name"));
    expect(screen.getByTestId("loomwright-watch-change").textContent).toBe(
      "Naming Ops the watcher changes its charter: it adds the tool kernel_health_propose (the job \"Watch this machine\") and nothing else. Studio asks Wright to draft that change, and it is granted only when you approve it in Approvals. Until then Ops is not woken for the machine.",
    );
    expect(fake.requestsTo("PUT /loomwright/machine-watch")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("loomwright-watch-confirm-cancel"));
    expect(screen.queryByTestId("loomwright-watch-confirm")).toBeNull();
    expect(fake.requestsTo("PUT /loomwright/machine-watch")).toHaveLength(0);
    // Cancel puts the picker back to what is stored.
    expect(pick.value).toBe("");

    fireEvent.change(pick, { target: { value: "ops" } });
    fireEvent.click(screen.getByTestId("loomwright-watch-name"));
    fireEvent.click(screen.getByTestId("loomwright-watch-confirm-go"));
    await waitFor(() => expect(fake.requestsTo("PUT /loomwright/machine-watch")).toHaveLength(1));
    expect(fake.requestsTo("PUT /loomwright/machine-watch")[0]?.req.body).toEqual({ watcher: "ops" });
    const link = await screen.findByTestId("loomwright-watch-line-link");
    expect(link.getAttribute("href")).toBe("#/approvals/81");
  });

  it("reads the watch again at the idle interval: an approval granted elsewhere shows without a remount", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeBridge();
      let current = view({ enabled: true, watcher: "lw-manager", state: "awaiting_approval", pending_approval: 81 });
      fake.route("GET /agents", () => ok(ROSTER));
      fake.route("GET /loomwright/machine-watch", () => ok(current));
      render(<MachineWatch api={fake.bridge} pollMs={10} />);
      expect((await screen.findByTestId("loomwright-watch")).getAttribute("data-state")).toBe("awaiting_approval");
      current = view({ enabled: true, watcher: "lw-manager", state: "watching", granted: true });
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
      await waitFor(() => expect(screen.getByTestId("loomwright-watch").getAttribute("data-state")).toBe("watching"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("turning off says the removal goes the same visible way, and sends null", async () => {
    const fake = fakeBridge();
    fake.route("GET /agents", () => ok(ROSTER));
    fake.route("GET /loomwright/machine-watch", () => ok(view({ enabled: true, watcher: "lw-manager", granted: true, state: "watching" })));
    fake.route("PUT /loomwright/machine-watch", () => ok(view()));
    render(<MachineWatch api={fake.bridge} pollMs={10_000} />);
    const pick = (await screen.findByTestId("loomwright-watch-pick")) as HTMLSelectElement;
    await waitFor(() => expect(pick.value).toBe("lw-manager"));
    fireEvent.change(pick, { target: { value: "ops" } });
    expect(screen.getByTestId("loomwright-watch-name").textContent).toBe("Change");
    fireEvent.change(pick, { target: { value: "" } });
    fireEvent.click(screen.getByTestId("loomwright-watch-off"));
    expect(screen.getByTestId("loomwright-watch-change").textContent).toMatch(/stops the wakes now.*removes kernel_health_propose from LW Manager's charter, which you approve in Approvals/);
    fireEvent.click(screen.getByTestId("loomwright-watch-confirm-go"));
    await waitFor(() => expect(fake.requestsTo("PUT /loomwright/machine-watch")[0]?.req.body).toEqual({ watcher: null }));
  });

  it("shows a refusal in words", async () => {
    const fake = fakeBridge();
    fake.route("GET /agents", () => ok(ROSTER));
    fake.route("GET /loomwright/machine-watch", () => ok(view()));
    fake.route("PUT /loomwright/machine-watch", () => ({ ok: false, status: 404, body: { error: "agent_unknown", message: "no crew member lw-manager" } }));
    render(<MachineWatch api={fake.bridge} pollMs={10_000} />);
    const pick = (await screen.findByTestId("loomwright-watch-pick")) as HTMLSelectElement;
    await waitFor(() => expect(pick.options.length).toBe(3));
    fireEvent.change(pick, { target: { value: "lw-manager" } });
    await waitFor(() => expect((screen.getByTestId("loomwright-watch-name") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("loomwright-watch-name"));
    fireEvent.click(screen.getByTestId("loomwright-watch-confirm-go"));
    expect((await screen.findByTestId("loomwright-watch-problem")).textContent).toBe("no crew member lw-manager. Nothing was changed.");
  });
});
