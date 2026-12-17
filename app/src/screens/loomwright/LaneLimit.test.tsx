// @vitest-environment jsdom
// D119's lane limit, on the Loomwright overview beside the run limit: one machine setting. Unset is no limit (nothing
// ships set); it takes 1 to the kernel's max or empty, writes exactly `PUT /automate/lane-limit`, shows a refusal in
// words, and lists each lane the kernel holds for a slot with its run and Loomwright's recorded reason.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LaneLimitResponse, SlotHeldLane } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { LaneLimit, laneLimitLine } from "./LaneLimit";
import { refused } from "./test-fixtures";

afterEach(cleanup);

const REASON = "lane slots full: 3 of 3 lanes at once across all runs (Studio)";
const held = (lane: string): SlotHeldLane => ({ lane_run: 7, parent_run_id: "automate-20261217-a", checkout: "/w/acme", lane, since: "2026-12-17T08:00:00Z", reason: REASON });
const view = (n: number | null, seen: LaneLimitResponse["seen"] = null): LaneLimitResponse => ({ limit: n === null ? { state: "unset", lanes_at_once: null } : { state: "set", lanes_at_once: n }, max: 32, seen });

function kernel(first: LaneLimitResponse): FakeBridge & { state: { view: LaneLimitResponse; sent: unknown[] } } {
  const fake = fakeBridge() as FakeBridge & { state: { view: LaneLimitResponse; sent: unknown[] } };
  fake.state = { view: first, sent: [] };
  fake.route("GET /automate/lane-limit", () => ok(fake.state.view));
  return fake;
}

const mount = (fake: FakeBridge) => render(<LaneLimit api={fake.bridge} pollMs={10_000} />);

describe("words", () => {
  it("says unset is no limit, a set limit applies across all runs, and what is running now", () => {
    expect(laneLimitLine(view(null))).toBe("Not set: no limit on lanes across runs; each run keeps its own --parallel.");
    expect(laneLimitLine(view(3, { at: "t", in_flight: 3, held: [], unread: [] }))).toBe("3 lanes at once, across all runs. 3 lanes are running now.");
    expect(laneLimitLine(view(1, { at: "t", in_flight: null, held: [], unread: [] }))).toBe("1 lane at once, across all runs. The lanes running now can't be read.");
    expect(laneLimitLine({ limit: { state: "invalid", lanes_at_once: null, reason: "bad" }, max: 32, seen: null })).toMatch(/can't be read, so no lane is held/);
  });
});

describe("the lane limit control", () => {
  it("lists each held lane with its run and Loomwright's reason", async () => {
    mount(kernel(view(3, { at: "t", in_flight: 3, held: [held("L4"), held("L5")], unread: [] })));
    const rows = await screen.findAllByTestId("loomwright-lane-limit-held-lane");
    expect(rows.map((r) => r.textContent)).toEqual([
      `L4 of automate-20261217-a waits for a lane slot: ${REASON} (since 2026-12-17T08:00:00Z). It starts when a lane finishes.`,
      `L5 of automate-20261217-a waits for a lane slot: ${REASON} (since 2026-12-17T08:00:00Z). It starts when a lane finishes.`,
    ]);
  });

  it("saves only on Save through the one route; empty clears it; out of range can't be saved", async () => {
    const fake = kernel(view(null));
    fake.route("PUT /automate/lane-limit", (req) => {
      fake.state.sent.push(req.body);
      const n = (req.body as { lanes_at_once: number | null }).lanes_at_once;
      fake.state.view = view(n);
      return ok(fake.state.view);
    });
    mount(fake);
    const box = (await screen.findByTestId("loomwright-lane-limit-input")) as HTMLInputElement;
    const save = screen.getByTestId("loomwright-lane-limit-save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "33" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "4" } });
    expect(fake.state.sent).toEqual([]);
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByTestId("loomwright-lane-limit-now").textContent).toBe("4 lanes at once, across all runs."));
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.click(save);
    await waitFor(() => expect(fake.state.sent).toEqual([{ lanes_at_once: 4 }, { lanes_at_once: null }]));
  });

  it("shows the kernel's refusal in words", async () => {
    const fake = kernel(view(null));
    fake.route("PUT /automate/lane-limit", () => refused(400, "invalid_body", "lanes_at_once must be a whole number from 1 to 32, or null"));
    mount(fake);
    fireEvent.change(await screen.findByTestId("loomwright-lane-limit-input"), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("loomwright-lane-limit-save"));
    expect((await screen.findByTestId("loomwright-lane-limit-problem")).textContent).toMatch(/whole number from 1 to 32/);
  });
});
