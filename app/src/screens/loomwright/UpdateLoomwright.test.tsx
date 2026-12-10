// @vitest-environment jsdom
// D62: Update Loomwright on the Loomwright page: the versions as the kernel reads them, the POST only from the confirm
// step that names both commands, the refusal while Loomwright is in use, and after an update the plain no-pin warning
// and the version note's link.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginUpdateResponse, PluginUpdateRun } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { UPDATE_CLICK_SLOW_TEXT, UpdateLoomwright, notePathText, runResultText, updateSummary, waitingText } from "./UpdateLoomwright";

afterEach(cleanup);

const COMMANDS = ["claude plugin marketplace update atelier", "claude plugin update loomwright@atelier"];

const view = (extra: Partial<PluginUpdateResponse> = {}): PluginUpdateResponse => ({
  plugin: "loomwright@atelier",
  marketplace_name: "atelier",
  installed: { version: "18.11.0", reason: null },
  marketplace: { version: "18.11.0", reason: null },
  installed_pinned: true,
  binary: "/Users/me/.local/bin/claude",
  commands: COMMANDS,
  blockers: [],
  waiting: [],
  configured_dir: null,
  run: null,
  unattended: { enabled: false, set_at: null },
  ...extra,
});

const updated = (extra: Partial<PluginUpdateRun> = {}): PluginUpdateRun => ({
  state: "updated",
  by: "owner",
  started_at: "2026-12-08T10:00:00.000Z",
  finished_at: "2026-12-08T10:00:20.000Z",
  step: null,
  before: "18.11.0",
  marketplace: "18.12.0",
  after: "18.12.0",
  steps: [
    { step: "marketplace", command: COMMANDS[0] as string, exit: 0, timed_out: false, output: "✔ Updated marketplace atelier" },
    { step: "plugin", command: COMMANDS[1] as string, exit: 0, timed_out: false, output: "✔ Updated loomwright to 18.12.0" },
  ],
  message: "Loomwright 18.11.0 → 18.12.0",
  note: { path: "/Users/me/Library/Application Support/Loomwright Studio/memory/shared/loomwright-updates/18.11.0-to-18.12.0.md", notification_id: 41 },
  pinned: false,
  ...extra,
});

describe("the panel's text", () => {
  it("summarises the versions, and an ended run", () => {
    expect(updateSummary(view())).toBe("Loomwright 18.11.0 is installed.");
    expect(updateSummary(view({ marketplace: { version: "18.12.0", reason: null } }))).toBe("Loomwright 18.11.0 is installed; the marketplace last offered 18.12.0.");
    expect(updateSummary(view({ installed: { version: null, reason: "loomwright@atelier is not installed" } }))).toBe("Loomwright's installed version can't be read: loomwright@atelier is not installed.");
    expect(runResultText(updated())).toContain("Updated (2026-12-08 10:00 UTC): Loomwright 18.11.0 → 18.12.0.");
    expect(runResultText(updated({ state: "up_to_date", after: "18.11.0", marketplace: "18.11.0" }))).toContain("The plugin update did not run.");
    expect(runResultText(updated({ state: "running", step: "plugin" }))).toBe("Updating loomwright@atelier…");
    expect(notePathText("/a/b/memory/shared/loomwright-updates/x.md")).toBe("memory/shared/loomwright-updates/x.md");
  });
});

describe("S7: a past check is never shown as the marketplace's version now", () => {
  // 2026-12-09: an earlier click ended up_to_date on 18.11.9. Hours later the kernel kept that record and the fresh read
  // of marketplace.json said 18.11.10, yet the panel read "the marketplace offers 18.11.9, which is installed".
  const stale = updated({ state: "up_to_date", before: "18.11.9", marketplace: "18.11.9", after: "18.11.9", finished_at: "2026-12-09T13:40:00.000Z", note: null, pinned: null });
  const now = view({ installed: { version: "18.11.9", reason: null }, marketplace: { version: "18.11.10", reason: null }, run: stale });

  it("dates an ended run, and says what the marketplace offers since", () => {
    const text = runResultText(stale, now);
    expect(text).not.toContain("the marketplace offers 18.11.9");
    expect(text).toContain("2026-12-09 13:40 UTC");
    expect(text).toContain("the marketplace offered 18.11.9");
    expect(text).toContain("Since then the marketplace offers 18.11.10");
    expect(runResultText(stale, view({ installed: { version: "18.11.9", reason: null }, marketplace: { version: "18.11.9", reason: null } }))).not.toContain("Since then");
  });

  it("renders the dated text and opens the panel when a newer version is offered since", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/plugin-update", () => ok(now));
    render(<UpdateLoomwright api={fake.bridge} pollMs={10_000} />);
    expect((await screen.findByTestId("loomwright-update-result-text")).textContent).toContain("Since then the marketplace offers 18.11.10");
    expect(screen.getByTestId("loomwright-update").hasAttribute("open")).toBe(true);
  });
});

describe("D66: the unattended switch and S6's waiting lanes", () => {
  it("names a lane awaiting the owner's input as waiting, not running", () => {
    expect(waitingText({ workspace_id: 3, path: "/w", stranded: [], paused: [], lanes_awaiting_input: ["automate-2026-12-09-005520 L3"] })).toBe(
      "/w: lanes awaiting your answer (they relaunch on the version installed then): automate-2026-12-09-005520 L3.",
    );
  });

  it("the owner turns unattended updates on and off with one PUT each; while blocked it says the update waits for a safe point", async () => {
    const fake = fakeBridge();
    let current = view({ blockers: [{ workspace_id: 3, text: "/w: Loomwright run r has lanes running (L1 running)" }] });
    fake.route("GET /loomwright/plugin-update", () => ok(current));
    fake.route("PUT /loomwright/plugin-update/unattended", (req) => {
      const enabled = (req.body as { enabled: boolean }).enabled;
      current = view({ ...current, unattended: enabled ? { enabled: true, set_at: "2026-12-09T15:00:00.000Z" } : { enabled: false, set_at: null } });
      return ok(current);
    });
    render(<UpdateLoomwright api={fake.bridge} pollMs={10_000} />);
    const box = (await screen.findByTestId("loomwright-update-unattended")) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.queryByTestId("loomwright-update-unattended-waits")).toBeNull();
    fireEvent.click(box);
    await waitFor(() => expect(fake.requestsTo("PUT /loomwright/plugin-update/unattended")).toHaveLength(1));
    expect(fake.requestsTo("PUT /loomwright/plugin-update/unattended")[0]?.req.body).toEqual({ enabled: true });
    await waitFor(() => expect((screen.getByTestId("loomwright-update-unattended") as HTMLInputElement).checked).toBe(true));
    expect(screen.getByTestId("loomwright-update-unattended-waits").textContent).toContain("installs on its own once nothing is running");
    fireEvent.click(screen.getByTestId("loomwright-update-unattended"));
    await waitFor(() => expect(fake.requestsTo("PUT /loomwright/plugin-update/unattended")).toHaveLength(2));
    expect(fake.requestsTo("PUT /loomwright/plugin-update/unattended")[1]?.req.body).toEqual({ enabled: false });
  });

  it("says when an update was the unattended one", () => {
    expect(runResultText(updated({ by: "unattended" }))).toContain("Updated on its own (2026-12-08 10:00 UTC)");
  });
});

describe("UpdateLoomwright", () => {
  it("sends the POST only from the confirm step, which names both commands; Cancel sends nothing", async () => {
    const fake = fakeBridge();
    let current = view();
    fake.route("GET /loomwright/plugin-update", () => ok(current));
    fake.route("POST /loomwright/plugin-update", () => {
      current = view({ run: { ...updated(), state: "running", step: "marketplace", finished_at: null, steps: [], after: null, note: null, pinned: null } });
      return ok(current);
    });
    render(<UpdateLoomwright api={fake.bridge} pollMs={10_000} />);
    fireEvent.click(await screen.findByTestId("loomwright-update-start"));
    const confirm = screen.getByTestId("loomwright-update-confirm");
    expect(confirm.querySelectorAll("code")).toHaveLength(2);
    expect([...confirm.querySelectorAll("code")].map((c) => c.textContent)).toEqual(COMMANDS);
    // Invariant 7: nothing in Studio's own UI says "Claude Code" (the commands name the `claude` CLI, which is not branding).
    expect(screen.getByTestId("loomwright-update").textContent).not.toMatch(/claude code/i);
    fireEvent.click(screen.getByTestId("loomwright-update-cancel"));
    expect(fake.requestsTo("POST /loomwright/plugin-update")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("loomwright-update-start"));
    fireEvent.click(screen.getByTestId("loomwright-update-confirm-run"));
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/plugin-update")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("loomwright-update-result-text").textContent).toBe("Updating the atelier marketplace…"));
  });

  it("lists paused and stranded runs with a Queue link only in the confirm step, and still lets the owner start", async () => {
    const fake = fakeBridge();
    const w = { workspace_id: 3, path: "/w", stranded: ["automate-2026-10-20-112616-L2"], paused: ["automate-2026-11-02"], lanes_awaiting_input: [] };
    fake.route("GET /loomwright/plugin-update", () => ok(view({ waiting: [w], run: updated({ state: "up_to_date", after: "18.11.0", marketplace: "18.11.0" }) })));
    render(<UpdateLoomwright api={fake.bridge} pollMs={10_000} />);
    const start = await screen.findByTestId("loomwright-update-start");
    expect((start as HTMLButtonElement).disabled).toBe(false);
    // Up to date, not confirming: no warning about runs a new version would reach (the owner's 2026-12-08 report).
    expect(screen.queryByTestId("loomwright-update-waiting")).toBeNull();
    fireEvent.click(start);
    expect(waitingText(w)).toBe("/w: stranded (no run holds the lock): automate-2026-10-20-112616-L2; paused: automate-2026-11-02.");
    expect(screen.getByTestId("loomwright-update-confirm").contains(screen.getByTestId("loomwright-update-waiting"))).toBe(true);
    expect(screen.getByTestId("loomwright-update-waiting").textContent).toContain(waitingText(w));
    expect(screen.getByTestId("loomwright-update-waiting-queue").getAttribute("href")).toBe("#/loomwright/3/queue");
  });

  it("can't start while Loomwright is in use, and says what is running", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/plugin-update", () => ok(view({ blockers: [{ workspace_id: 3, text: "/w: a Loomwright run is live (automate-1)" }] })));
    render(<UpdateLoomwright api={fake.bridge} pollMs={10_000} />);
    const start = await screen.findByTestId("loomwright-update-start");
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("loomwright-update-blockers").textContent).toContain("a Loomwright run is live (automate-1)");
  });

  it("shows the kernel's refusal of the POST as given", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/plugin-update", () => ok(view()));
    fake.route("POST /loomwright/plugin-update", () => ({ ok: false, status: 409, body: { error: "busy", message: "Loomwright is in use: /w: a Loomwright run is live" } }));
    render(<UpdateLoomwright api={fake.bridge} pollMs={10_000} />);
    fireEvent.click(await screen.findByTestId("loomwright-update-start"));
    fireEvent.click(screen.getByTestId("loomwright-update-confirm-run"));
    expect((await screen.findByTestId("loomwright-update-problem")).textContent).toBe("Loomwright is in use: /w: a Loomwright run is live");
  });

  it("after an update with no pin, says plainly that the page falls back to Catch up and treats commands as outward, and links the note", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/plugin-update", () => ok(view({ installed: { version: "18.12.0", reason: null }, installed_pinned: false, run: updated() })));
    render(<UpdateLoomwright api={fake.bridge} pollMs={10_000} />);
    const nopin = await screen.findByTestId("loomwright-update-nopin");
    expect(nopin.textContent).toContain("no cockpit pin for Loomwright 18.12.0");
    expect(nopin.textContent).toContain("Catch up");
    expect(nopin.textContent).toContain("outward");
    const link = screen.getByTestId("loomwright-update-note-link");
    expect(link.getAttribute("href")).toBe("#/memory");
    expect(link.textContent).toBe("memory/shared/loomwright-updates/18.11.0-to-18.12.0.md");
    expect(screen.getByTestId("loomwright-update-output").textContent).toContain("✔ Updated loomwright to 18.12.0");
    expect(screen.getByTestId("loomwright-update").textContent).not.toMatch(/claude code/i);
  });

  it("calls onUpdated once when the update it started ends", async () => {
    const fake = fakeBridge();
    let current = view();
    let reads = 0;
    fake.route("GET /loomwright/plugin-update", () => {
      reads += 1;
      return ok(current);
    });
    fake.route("POST /loomwright/plugin-update", () => {
      current = view({ run: { ...updated(), state: "running", step: "marketplace", finished_at: null } });
      return ok(current);
    });
    let calls = 0;
    render(<UpdateLoomwright api={fake.bridge} pollMs={20} onUpdated={() => (calls += 1)} />);
    fireEvent.click(await screen.findByTestId("loomwright-update-start"));
    fireEvent.click(screen.getByTestId("loomwright-update-confirm-run"));
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    current = view({ run: updated({ pinned: true }) });
    await waitFor(() => expect(calls).toBe(1));
    expect(screen.getByTestId("loomwright-update-pinned").textContent).toContain("has a cockpit pin");
  });
  it("a click whose answer timed out never says 'could not be reached': it watches the update's own record to its end (2026-12-09)", async () => {
    const fake = fakeBridge();
    // An earlier update's outcome is on show when the owner clicks: it must not be taken for this one's.
    let current = view({ run: updated({ started_at: "2026-12-08T10:00:00.000Z", before: "18.10.0", after: "18.11.0" }), marketplace: { version: "18.12.0", reason: null } });
    fake.route("GET /loomwright/plugin-update", () => ok(current));
    fake.route("POST /loomwright/plugin-update", () => {
      // The kernel started the update, then answered after the app's deadline.
      current = view({ run: { ...updated({ started_at: "2026-12-09T19:12:40.000Z" }), state: "running", step: "plugin", finished_at: null, after: null } });
      return { ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } };
    });
    let calls = 0;
    render(<UpdateLoomwright api={fake.bridge} pollMs={20} onUpdated={() => (calls += 1)} />);
    fireEvent.click(await screen.findByTestId("loomwright-update-start"));
    fireEvent.click(screen.getByTestId("loomwright-update-confirm-run"));
    await waitFor(() => expect(screen.getByTestId("loomwright-update").textContent).toContain(UPDATE_CLICK_SLOW_TEXT));
    expect(screen.getByTestId("loomwright-update").textContent).not.toMatch(/could not be reached/);
    expect(calls).toBe(0);
    current = view({ installed: { version: "18.12.0", reason: null }, marketplace: { version: "18.12.0", reason: null }, run: updated({ started_at: "2026-12-09T19:12:40.000Z", finished_at: "2026-12-09T19:13:20.000Z", before: "18.11.11" }) });
    await waitFor(() => expect(calls).toBe(1));
    expect(screen.getByTestId("loomwright-update-result-text").textContent).toMatch(/^Updated .*Loomwright 18\.11\.11 → 18\.12\.0/);
    expect(screen.getByTestId("loomwright-update").textContent).not.toContain(UPDATE_CLICK_SLOW_TEXT);
  });
});
