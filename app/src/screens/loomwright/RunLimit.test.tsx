// @vitest-environment jsdom
// D55's run limit, on the Loomwright overview (2026-12-13): one machine setting with one control. It says it applies to
// every project, reads unset as one at a time, takes 1 to 32 or empty, writes exactly `PUT /automate/run-queue/limit`,
// shows a refusal in words, and never lets a read overwrite the owner's unsaved edit (#402, #436).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { RunQueueResponse } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { RUN_LIMIT_LINK, RunLimit, runLimitLine } from "./RunLimit";
import { refused } from "./test-fixtures";

afterEach(cleanup);

const limitQueue = (runs_at_once: number | null): RunQueueResponse => ({ limit: { state: runs_at_once === null ? "unset" : "set", runs_at_once, effective: runs_at_once ?? 1 }, running: [], queued: [], checkouts: [] });

function kernel(): FakeBridge & { state: { limit: number | null } } {
  const fake = fakeBridge() as FakeBridge & { state: { limit: number | null } };
  fake.state = { limit: null };
  fake.route("GET /automate/run-queue", () => ok(limitQueue(fake.state.limit)));
  return fake;
}

const mount = (fake: FakeBridge) => render(<RunLimit api={fake.bridge} pollMs={10_000} />);
const input = (): HTMLInputElement => screen.getByTestId("loomwright-run-limit-input");
const saveButton = (): HTMLButtonElement => screen.getByTestId("loomwright-run-limit-save");
const now = (): string | null => screen.getByTestId("loomwright-run-limit-now").textContent;

describe("words", () => {
  it("says every state applies across every project, and an unreadable file is one at a time", () => {
    expect(runLimitLine(limitQueue(null).limit)).toBe("Not set: one run at a time, across every project.");
    expect(runLimitLine(limitQueue(1).limit)).toBe("1 run at once, across every project.");
    expect(runLimitLine(limitQueue(3).limit)).toBe("3 runs at once, across every project.");
    expect(runLimitLine({ state: "invalid", runs_at_once: null, effective: 1 })).toBe("The run limit file can't be read, so runs start one at a time, across every project.");
    expect(RUN_LIMIT_LINK).toBe("#/loomwright");
  });
});

describe("the overview's run limit", () => {
  it("is a machine section that says it applies to every project, and reads unset as one at a time", async () => {
    mount(kernel());
    const section = screen.getByRole("region", { name: "Runs at once" });
    // D130: the row's title is "Runs at once"; its state line and its explanation (behind About) say it is machine-wide.
    expect(section.querySelector("h3")?.textContent).toBe("Runs at once");
    expect(section.querySelector("details.loomwright-about")?.contains(screen.getByTestId("loomwright-run-limit-help"))).toBe(true);
    expect(screen.getByTestId("loomwright-run-limit-help").textContent).toMatch(/It applies to every project; no project has its own\./);
    expect(screen.getByTestId("loomwright-run-limit-help").textContent).toMatch(/not Loomwright's --limit/);
    await waitFor(() => expect(now()).toBe("Not set: one run at a time, across every project."));
    expect(input().value).toBe("");
    expect(saveButton().disabled).toBe(true);
  });

  it("sets and clears the limit through the owner route, refusing anything outside 1 to 32", async () => {
    const fake = kernel();
    const sent: unknown[] = [];
    fake.route("PUT /automate/run-queue/limit", (req) => {
      sent.push(req.body);
      fake.state.limit = (req.body as { runs_at_once: number | null }).runs_at_once;
      return ok({ limit: limitQueue(fake.state.limit).limit });
    });
    mount(fake);
    await screen.findByTestId("loomwright-run-limit-input");
    for (const bad of ["0", "33", "2.5", "x"]) {
      fireEvent.change(input(), { target: { value: bad } });
      expect(saveButton().disabled, bad).toBe(true);
    }
    expect(screen.getByText("A whole number from 1 to 32, or empty.")).toBeTruthy();
    fireEvent.change(input(), { target: { value: "32" } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.change(input(), { target: { value: "3" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(now()).toBe("3 runs at once, across every project."));
    fireEvent.change(input(), { target: { value: "" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(sent).toEqual([{ runs_at_once: 3 }, { runs_at_once: null }]));
    await waitFor(() => expect(now()).toBe("Not set: one run at a time, across every project."));
  });

  it("shows a refused save in words and keeps the owner's edit over a re-read that changed the stored value", async () => {
    const fake = kernel();
    let gets = 0;
    fake.route("GET /automate/run-queue", () => {
      gets += 1;
      return ok(limitQueue(gets === 1 ? null : 3));
    });
    fake.route("PUT /automate/run-queue/limit", () => refused(409, "busy", "Try again"));
    mount(fake);
    await screen.findByTestId("loomwright-run-limit-input");
    fireEvent.change(input(), { target: { value: "4" } });
    fireEvent.click(saveButton());
    expect((await screen.findByTestId("loomwright-run-limit-problem")).textContent).toBe("Try again");
    await waitFor(() => expect(now()).toBe("3 runs at once, across every project."));
    await act(async () => undefined);
    expect(input().value).toBe("4");
  });

  it("keeps Save off while an accepted save's read is in flight, and an edit made before that read lands survives it", async () => {
    const fake = kernel();
    let putDone = false;
    let land: (() => void) | null = null;
    fake.route("GET /automate/run-queue", () => {
      if (!putDone) return ok(limitQueue(fake.state.limit));
      return new Promise((resolve) => {
        land = () => resolve(ok(limitQueue(fake.state.limit)));
      });
    });
    fake.route("PUT /automate/run-queue/limit", (req) => {
      fake.state.limit = (req.body as { runs_at_once: number | null }).runs_at_once;
      putDone = true;
      return ok({ limit: limitQueue(fake.state.limit).limit });
    });
    mount(fake);
    await screen.findByTestId("loomwright-run-limit-input");
    fireEvent.change(input(), { target: { value: "3" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(land).not.toBeNull());
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "5" } });
    act(() => (land as unknown as () => void)());
    await waitFor(() => expect(now()).toBe("3 runs at once, across every project."));
    await act(async () => undefined);
    expect(input().value).toBe("5");
    expect(saveButton().disabled).toBe(false);
  });

  it("says when the limit can't be read", async () => {
    const fake = kernel();
    fake.route("GET /automate/run-queue", () => refused(500, "boom", "boom"));
    mount(fake);
    // The same testid carries "Reading the run limit…" from the first render until the read lands, so wait for the
    // refusal's text, not for the element: `findByTestId` resolves on the loading note whenever the read is still in
    // flight, and that raced the refused read (green or red by scheduling alone).
    const state = (): string | null => screen.getByTestId("loomwright-run-limit-state").textContent;
    expect(state()).toBe("Reading the run limit…");
    await waitFor(() => expect(state()).toMatch(/The run limit can't be read/));
    expect(screen.queryByTestId("loomwright-run-limit-input")).toBeNull();
  });
});
