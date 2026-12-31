// @vitest-environment jsdom
// hk-1 on the Playbooks screen: each row's usage state, "Show archived" (reads
// `GET /playbooks?all=1&archived=1`), Archive and Restore on a playbook's card
// with the kernel's refusal shown in place, and an archived playbook's switch,
// which reveals nothing (it is restored before anything turns it on).
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, ApiResult, PlaybookListing, StudioBridge } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { playbook } from "../chat/testkit";
import { PlaybooksScreen } from "./PlaybooksScreen";
import { PLAYBOOKS_TEST_IDS as IDS } from "./model";

const LIVE = playbook(21, { slug: "ticket-runner", name: "Ticket runner", status: "enabled", archived_at: null, usage: { state: "in_use", last_used_at: "2026-12-03T09:00:00.000Z" } });
const OLD = playbook(3, { slug: "old-test", name: "Old test", status: "disabled", archived_at: "2026-12-04T10:00:00.000Z", usage: { state: "archived", last_used_at: null } });

interface Kernel {
  readonly fake: FakeBridge;
  playbooks: PlaybookListing[];
}

function refused(status: number, body: { readonly error: string } & Record<string, unknown>): ApiResult<unknown> {
  return { ok: false, status, body };
}

async function start(playbooks: PlaybookListing[] = [LIVE, OLD]): Promise<Kernel> {
  const fake = fakeBridge();
  const kernel: Kernel = { fake, playbooks };
  (window as unknown as { api?: StudioBridge }).api = fake.bridge as StudioBridge;
  fake.route("GET /status", () => ok({ kernel: { version: "0", uptime_s: 1, pid: 1 } }));
  fake.route("GET /playbooks", (req) => {
    const archived = req.query?.archived === "1";
    return ok({ playbooks: kernel.playbooks.filter((p) => archived || typeof p.archived_at !== "string"), usage_window: { days: 30, set_by: "owner" } });
  });
  fake.route("GET /triggers", () => ok({ triggers: [] }));
  fake.route("GET /approvals", () => ok({ approvals: [] }));
  fake.route("GET /agents", () => ok({ agents: [] }));
  fake.route("GET /playbooks/:id/runs", () => ok({ runs: [], next_before: null }));
  fake.route("GET /playbooks/:id/versions", () => ok({ versions: [] }));
  fake.route("GET /budget/usage", () => ok({ rows: [], limits: [], cap_state: [] }));
  render(<PlaybooksScreen api={fake.bridge as StudioBridge} registry={createCommandRegistry()} />);
  await waitFor(() => expect(screen.getByTestId(IDS.screen).dataset.state).not.toBe("loading"));
  return kernel;
}

function rowNames(): string[] {
  return screen.queryAllByTestId(IDS.row).map((r) => r.querySelector("b")?.textContent ?? "");
}

function row(name: string): HTMLElement {
  const found = screen.getAllByTestId(IDS.row).find((r) => r.querySelector("b")?.textContent === name);
  if (found === undefined) throw new Error(`no row ${name}`);
  return found;
}

function posts(kernel: Kernel, key: string): ApiRequest[] {
  return kernel.fake.requestsTo(key).map((r) => r.req);
}

afterEach(cleanup);

describe("Playbooks: usage state and archive (hk-1)", () => {
  it("each row shows its usage state; archived playbooks appear only with Show archived", async () => {
    const kernel = await start();
    expect(rowNames()).toEqual(["Ticket runner"]);
    const usage = within(row("Ticket runner")).getByTestId("pb-row-usage");
    expect(usage.dataset.state).toBe("in_use");
    expect(usage.getAttribute("title")).toBe("Recent means the last 30 days. Change it in Settings, This Mac.");
    fireEvent.click(screen.getByTestId("pb-show-archived"));
    await waitFor(() => expect(rowNames()).toEqual(["Ticket runner", "Old test"]));
    expect(kernel.fake.requestsTo("GET /playbooks").some((r) => r.req.query?.archived === "1" && r.req.query.all === "1")).toBe(true);
    expect(within(row("Old test")).getByTestId("pb-row-usage").textContent).toBe("Archived · never used");
    // An archived playbook's switch is off and reveals nothing.
    const sw = within(row("Old test")).getByTestId(IDS.switch) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
  });

  it("the Show archived toggle stays when every playbook is archived (the list is empty)", async () => {
    await start([OLD]);
    expect(rowNames()).toEqual([]);
    fireEvent.click(screen.getByTestId("pb-show-archived"));
    await waitFor(() => expect(rowNames()).toEqual(["Old test"]));
  });

  it("Archive on the card: a refusal stays on the card with the kernel's reason", async () => {
    const kernel = await start();
    kernel.fake.route("POST /playbooks/:id/archive", () => refused(409, { error: "live_run", message: "playbook 21 has a live run (run 88): stop it or let it end first" }));
    fireEvent.click(within(row("Ticket runner")).getByTestId(IDS.open));
    await screen.findByTestId(IDS.detail);
    expect(screen.getByTestId("pb-detail-usage").dataset.state).toBe("in_use");
    fireEvent.click(screen.getByTestId("pb-archive"));
    await waitFor(() => expect(screen.getByTestId("pb-archive-notice").textContent).toBe("Archive: playbook 21 has a live run (run 88): stop it or let it end first. Nothing was changed."));
    expect(posts(kernel, "POST /playbooks/:id/archive")[0]).toMatchObject({ params: { id: 21 } });
    expect(screen.getByTestId(IDS.detail)).toBeTruthy();
  });

  it("a done archive goes back to the list and says so; Restore on an archived playbook posts /restore", async () => {
    const kernel = await start([LIVE]);
    kernel.fake.route("POST /playbooks/:id/archive", () => {
      kernel.playbooks = kernel.playbooks.map((p) => (p.id === 21 ? { ...p, status: "disabled", archived_at: "2026-12-04T11:00:00.000Z" } : p));
      return ok({ playbook: kernel.playbooks[0], changed: true });
    });
    kernel.fake.route("POST /playbooks/:id/restore", () => ok({ playbook: kernel.playbooks[0], changed: true }));
    fireEvent.click(within(row("Ticket runner")).getByTestId(IDS.open));
    await screen.findByTestId(IDS.detail);
    fireEvent.click(screen.getByTestId("pb-archive"));
    await waitFor(() => expect(screen.getByTestId("pb-archive-notice").textContent).toBe("Ticket runner was archived: turned off, its versions and runs kept."));
    await waitFor(() => expect(screen.queryByTestId(IDS.detail)).toBeNull());
    await waitFor(() => expect(rowNames()).toEqual([]));

    fireEvent.click(screen.getByTestId("pb-show-archived"));
    await waitFor(() => expect(rowNames()).toEqual(["Ticket runner"]));
    fireEvent.click(within(row("Ticket runner")).getByTestId(IDS.open));
    await screen.findByTestId(IDS.detail);
    fireEvent.click(screen.getByTestId("pb-restore"));
    await waitFor(() => expect(posts(kernel, "POST /playbooks/:id/restore")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("pb-archive-notice").textContent).toBe("Ticket runner was restored. It is still off."));
  });
});

it("Try again reads the list on show: the one with archived playbooks when they are shown (D312)", async () => {
  const kernel = await start();
  kernel.fake.route("GET /playbooks", (req) => (req.query?.archived === "1" ? refused(500, { error: "store_error" }) : ok({ playbooks: [LIVE] })));
  fireEvent.click(screen.getByTestId("pb-show-archived"));
  const again = await screen.findByTestId(IDS.retry);
  kernel.fake.route("GET /playbooks", () => ok({ playbooks: [LIVE, OLD] }));
  fireEvent.click(again);
  await waitFor(() => expect(rowNames()).toContain("Old test"));
});
