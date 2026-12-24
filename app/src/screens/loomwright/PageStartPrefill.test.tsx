// @vitest-environment jsdom
// D175: a Start's Parallel prefilled from Loomwright's own `parallel-resolve` (the project's lanes-at-once default,
// Merging and lanes). A Parallel left at that default sends no flag (Loomwright resolves the same count, so the run is the
// same); "One item at a time" sends `--parallel 0`; an install without the reader offers no such box, and a prefill
// Studio can't read is said in words.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoomwrightBacklogPlan, ParallelPrefill } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { NO_FLAGS, StartButton, parallelHint, startFlagArgs, startRefusalText } from "./PageStart";
import type { StartContext } from "./PageStart";
import { run } from "./test-fixtures";

afterEach(cleanup);

const START = "POST /loomwright/workspaces/:id/actions/:action/start";
const plan: Pick<LoomwrightBacklogPlan, "kind" | "origin" | "path" | "title" | "items"> = { kind: "plan", origin: "checkout", path: "p/_BACKLOG.md", title: "P", items: [{ path: "a", checked: false }, { path: "b", checked: false }] };

function kernel(prefill: ParallelPrefill): FakeBridge & { sent: unknown[] } {
  const fake = fakeBridge() as FakeBridge & { sent: unknown[] };
  fake.sent = [];
  fake.route("GET /loomwright/workspaces/:id/parallel-resolve", () => ok({ workspace_id: 5, prefill }));
  fake.route(START, (req) => {
    fake.sent.push(req.body);
    return ok({ mode: "auto", run: run(7, { action: "automate", status: "done", outcome: "started" }), step: null, deduped: false });
  });
  return fake;
}

function mount(fake: FakeBridge) {
  const ctx: StartContext = { api: fake.bridge, workspace: 5, blocked: null, mode: "auto", queue: undefined };
  render(<StartButton ctx={ctx} plan={plan} />);
  fireEvent.click(screen.getByTestId("loomwright-plan-start-options"));
}
const field = () => screen.getByTestId("loomwright-start-parallel") as HTMLInputElement;

describe("a Start's Parallel from the project's default (D175)", () => {
  it("flags: a Parallel equal to the default sends nothing; one item at a time sends --parallel 0", () => {
    expect(startFlagArgs({ ...NO_FLAGS, parallel: "4" }, 4)).toEqual({ args: [] });
    expect(startFlagArgs({ ...NO_FLAGS, parallel: "3" }, 4)).toEqual({ args: ["--parallel", "3"] });
    expect(startFlagArgs({ ...NO_FLAGS, parallel: "12", sequential: true })).toEqual({ args: ["--parallel", "0"] });
    expect(parallelHint({ state: "profile", value: 4 })).toMatch(/Filled from this project's default \(4, in Settings\)/);
    expect(parallelHint({ state: "unreadable", why: "x" })).toMatch(/couldn't read this project's default/);
    expect(startRefusalText("parallel_zero_unsupported", "x")).toMatch(/older than One item at a time.*Leave Parallel empty/);
  });

  it("prefills Parallel with the default, and a Start left at it sends no --parallel", async () => {
    const fake = kernel({ state: "profile", value: 4 });
    mount(fake);
    // Until the read says the install has the reader, no box: an older install never defined --parallel 0.
    expect(screen.queryByTestId("loomwright-start-sequential")).toBeNull();
    await waitFor(() => expect(field().value).toBe("4"));
    expect(field().getAttribute("data-prefill")).toBe("4");
    expect(screen.getByTestId("loomwright-start-sequential")).toBeTruthy();
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    await waitFor(() => expect(fake.sent).toHaveLength(1));
    expect(fake.sent[0]).toEqual({ args: ["--backlog", "p/_BACKLOG.md"] });
  });

  it("an owner's own count goes as --parallel N", async () => {
    const fake = kernel({ state: "profile", value: 4 });
    mount(fake);
    await waitFor(() => expect(field().value).toBe("4"));
    fireEvent.change(field(), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    await waitFor(() => expect(fake.sent).toEqual([{ args: ["--backlog", "p/_BACKLOG.md", "--parallel", "2"] }]));
  });

  it("One item at a time turns Parallel off and sends --parallel 0", async () => {
    const fake = kernel({ state: "profile", value: 4 });
    mount(fake);
    await waitFor(() => expect(field().value).toBe("4"));
    fireEvent.click(screen.getByTestId("loomwright-start-sequential"));
    expect(field().disabled).toBe(true);
    expect(field().value).toBe("");
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    await waitFor(() => expect(fake.sent).toEqual([{ args: ["--backlog", "p/_BACKLOG.md", "--parallel", "0"] }]));
  });

  it("no default set: Parallel stays empty and still offers one item at a time", async () => {
    const fake = kernel({ state: "none", why: "the profile sets no lanes-at-once default" });
    mount(fake);
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/parallel-resolve")).toHaveLength(1));
    expect(field().value).toBe("");
    expect(field().getAttribute("data-prefill")).toBeNull();
    expect(screen.getByTestId("loomwright-start-sequential")).toBeTruthy();
  });

  it("an install without the reader: no box, and nothing extra is sent", async () => {
    const fake = kernel({ state: "unsupported" });
    mount(fake);
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/parallel-resolve")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("loomwright-start-sequential")).toBeNull());
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    await waitFor(() => expect(fake.sent).toEqual([{ args: ["--backlog", "p/_BACKLOG.md"] }]));
  });
});
