// @vitest-environment jsdom
// The composer's Workspace picker is read again, as Team reads a member's detail, on a roster event in the feed and on
// a reconnect, and a read that did not reach the kernel is a retrying state, never a final "not reachable".
// The live case (2026-12-17 ~15:26Z, `studio.db` event 133457): the owner added ~/studio-work/loomwright to
// lw-manager's charter through Add in Team (`agent_settings_set` by owner), while the LW Manager composer, whose first
// read had failed, kept "No workspace" and "The kernel is not reachable." with the kernel up.
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, EventFrame } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { liveStoreFor } from "../../store/react";
import { REFETCH_THROTTLE_MS, SETTLE_MS } from "../../store/store";
import { WORKSPACES_RETRYING, WORKSPACES_RETRY_CAP_MS, WORKSPACES_RETRY_MS } from "./ChatComposer";
import { agent, go, kit, renderChat, resetChat, thread } from "./testkit";
import type { Kit } from "./testkit";

const SANDBOX = "/Users/o/studio-work/studio-sandbox";
const LOOMWRIGHT = "/Users/o/studio-work/loomwright";
const UNREACHED: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } };
const REFUSED: ApiResult<unknown> = { ok: false, status: 503, body: { error: "busy", message: "the kernel is busy" } };

let nextEventId = 1;
function feedEvent(kind: string): EventFrame {
  const id = nextEventId++;
  return { type: "event", id, at: new Date(id * 1000).toISOString(), kind, session_id: null, task_id: null, payload: {} };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function options(): string[] {
  const picker = screen.getByLabelText("Workspace") as HTMLSelectElement;
  return [...picker.options].map((o) => o.textContent ?? "");
}

/** The picker's hint: its `aria-describedby` text. */
function hint(): string {
  const ids = (screen.getByLabelText("Workspace").getAttribute("aria-describedby") ?? "").split(" ").filter((id) => id !== "");
  return ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
}

interface ManagerKit {
  readonly k: Kit;
  /** How many `GET /agents/:id` reads were sent. */
  reads(): number;
  /** What every read answers until it is set back to `undefined` (then the kit's charter). */
  failing: ApiResult<unknown> | undefined;
}

/** LW Manager's thread, its `GET /agents/:id` answering `failing` while set, else the kit's charter. */
function managerKit(failing: ApiResult<unknown> | undefined): ManagerKit {
  const k = kit({
    roster: [agent("wright"), agent("lw-manager", { display_name: "LW Manager" })],
    threads: { "lw-manager": thread([]) },
    workspaces: { "lw-manager": [SANDBOX] },
  });
  const m: ManagerKit = { k, reads: () => k.fake.requestsTo("GET /agents/:id").length, failing };
  k.fake.route("GET /status", () => ok({ pid: 27833 }));
  k.fake.route("GET /agents/:id", (req) => {
    if (m.failing !== undefined) return m.failing;
    const id = String(req.params?.id);
    const entry = k.state.roster.find((a) => a.id === id);
    if (entry === undefined) return { ok: false, status: 404, body: { error: "not_found" } };
    return ok({ agent: entry, settings: { file: "", content: {}, error: null }, never: null, workspaces: k.state.workspaces[id] ?? null, memory: { dir: "", files: [] }, charter: {} });
  });
  return m;
}

/** Render, then let the store go live (a heartbeat proves the feed) and its first reads settle. */
async function open(k: Kit): Promise<void> {
  await renderChat(k, "#/chat/lw-manager");
  await advance(10);
  act(() => k.fake.emit({ type: "heartbeat", latest_id: 0 }));
  await advance(10);
  expect(liveStoreFor(k.fake.bridge).getSnapshot().connection.state).toBe("live");
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});

afterEach(() => {
  resetChat();
  vi.useRealTimers();
});

describe("composer: the Workspace picker follows the charter", () => {
  it("a roster event in the feed (agent_settings_set) reads the member's workspaces again", async () => {
    const { k, reads } = managerKit(undefined);
    await open(k);
    expect(options()).toEqual(["No workspace", SANDBOX]);
    await advance(WORKSPACES_RETRY_MS * 4);
    // A cold start (the store's first connect) is the pick's one read.
    expect(reads()).toBe(1);
    const before = reads();

    k.state.workspaces["lw-manager"] = [SANDBOX, LOOMWRIGHT];
    act(() => k.fake.emit(feedEvent("agent_settings_set")));
    await advance(REFETCH_THROTTLE_MS + 10);
    expect(reads()).toBe(before + 1);
    expect(options()).toEqual(["No workspace", SANDBOX, LOOMWRIGHT]);
  });

  it("a refused read is read again on the feed's reconnect", async () => {
    const m = managerKit(REFUSED);
    const { k, reads } = m;
    await open(k);
    expect(hint()).toContain("Its workspaces couldn't be read: something failed inside the kernel.");
    expect(options()).toEqual(["No workspace"]);
    // A refusal is the kernel's answer: no timer reads it again.
    const before = reads();
    await advance(WORKSPACES_RETRY_CAP_MS * 2);
    expect(reads()).toBe(before);
    expect(options()).toEqual(["No workspace"]);

    m.failing = undefined;
    act(() => k.fake.emit({ type: "closed", code: 1006, reason: "" }));
    expect(liveStoreFor(k.fake.bridge).getSnapshot().connection.state).toBe("reconnecting");
    await advance(500 + SETTLE_MS + 10);
    expect(liveStoreFor(k.fake.bridge).getSnapshot().connection.state).toBe("live");
    expect(reads()).toBe(before + 1);
    expect(options()).toEqual(["No workspace", SANDBOX]);
    expect(hint()).not.toContain("busy");
  });

  it("a read that did not reach the kernel says it is retrying, never a final \"not reachable\", and retries", async () => {
    const m = managerKit(UNREACHED);
    const { k, reads } = m;
    await open(k);
    expect(hint()).toContain(WORKSPACES_RETRYING);
    expect(document.body.textContent).not.toContain("The kernel is not reachable.");
    expect(options()).toEqual(["No workspace"]);
    // Still unreached: each retry waits twice as long as the last.
    const before = reads();
    await advance(WORKSPACES_RETRY_MS * 2 + 10);
    expect(reads()).toBeGreaterThan(before);
    expect(hint()).toContain(WORKSPACES_RETRYING);

    m.failing = undefined;
    await advance(WORKSPACES_RETRY_CAP_MS + 10);
    expect(options()).toEqual(["No workspace", SANDBOX]);
    expect(hint()).not.toContain(WORKSPACES_RETRYING);
  });

  it("the live case: a failed first read, then the owner adds loomwright; the picker lists it without switching members", async () => {
    // Every read fails until the charter change, as the composer saw it from mount to 15:26Z.
    const m = managerKit(UNREACHED);
    const { k } = m;
    await open(k);
    expect(options()).toEqual(["No workspace"]);
    expect(document.body.textContent).not.toContain("The kernel is not reachable.");
    expect(hint()).toContain(WORKSPACES_RETRYING);

    // Add in Team: the kernel writes the charter and records `agent_settings_set` (event 133457).
    m.failing = undefined;
    k.state.workspaces["lw-manager"] = [SANDBOX, LOOMWRIGHT];
    act(() => k.fake.emit(feedEvent("agent_settings_set")));
    await advance(REFETCH_THROTTLE_MS + 10);
    expect(window.location.hash).toBe("#/chat/lw-manager");
    expect(options()).toEqual(["No workspace", SANDBOX, LOOMWRIGHT]);
    expect(hint()).not.toContain(WORKSPACES_RETRYING);
    // Nothing was remembered for it, and two are listed: "No workspace" stays shown, never a preselected one.
    expect((screen.getByLabelText("Workspace") as HTMLSelectElement).value).toBe("");
  });

  it("a remembered workspace the re-read drops goes to an explicit \"No workspace\", never the sole remaining one", async () => {
    const { k } = managerKit(undefined);
    k.state.workspaces["lw-manager"] = [SANDBOX, LOOMWRIGHT];
    await open(k);
    await act(async () => {
      const picker = screen.getByLabelText("Workspace") as HTMLSelectElement;
      picker.value = LOOMWRIGHT;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect((screen.getByLabelText("Workspace") as HTMLSelectElement).value).toBe(LOOMWRIGHT);

    k.state.workspaces["lw-manager"] = [SANDBOX];
    act(() => k.fake.emit(feedEvent("agent_settings_set")));
    await advance(REFETCH_THROTTLE_MS + 10);
    expect(options()).toEqual(["No workspace", SANDBOX]);
    expect((screen.getByLabelText("Workspace") as HTMLSelectElement).value).toBe("");
  });

  it("picking a member after a roster event reads its workspaces once, never again for that old event", async () => {
    const { k, reads } = managerKit(undefined);
    k.state.roster.push(agent("pim"));
    k.state.threads.pim = thread([]);
    k.state.workspaces.pim = ["~/work/a"];
    await open(k);
    act(() => k.fake.emit(feedEvent("agent_settings_set")));
    await advance(REFETCH_THROTTLE_MS + 10);
    const forPim = () => k.fake.requestsTo("GET /agents/:id").filter((r) => r.req.params?.id === "pim").length;
    const before = reads();

    await go("#/chat/pim");
    await advance(REFETCH_THROTTLE_MS * 4);
    expect(options()).toEqual(["No workspace", "~/work/a"]);
    expect(forPim()).toBe(1);
    expect(reads()).toBe(before + 1);
  });
});
