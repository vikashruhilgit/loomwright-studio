// @vitest-environment jsdom
// A process that looks stuck (D227 part 4, D303), over a fake bridge: what the page is sure of and what it isn't, no way
// to stop it, a line for its group whatever else runs, and the owner's minutes in Settings.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { HealthGroup, HealthGroupsResponse, HealthStuckProcess } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { Groups, useGroups } from "./Groups";
import { StuckSection } from "./StuckSection";
import { LINES_MAX, linesOf } from "./groups-model";
import { HEALTH_TEST_IDS as IDS } from "./model";
import { minutesText, stuckFacts, stuckTitle } from "./stuck-model";

const AT = "2026-12-30T14:00:00.000Z";
const STUCK: HealthStuckProcess = { pid: 2210, started_at: "2026-12-30T13:20:00.000Z", name: "node vitest", test: "Vitest", under_another: false, busy_s: 2400, cpu_s: 2390, from_start: true, folder: "/Users/o/shop", group: "tests:ended" };
const group = (over: Partial<HealthGroup>): HealthGroup => ({ key: "g", kind: "program", name: "tool", runs: null, count: 1, cpu_pct: 1, memory_mb: 100, memory_from: "system", age_s: 2400, started_by: { kind: "unknown" }, folders: [], processes: [], ...over });
const ENDED = group({ key: "tests:ended", kind: "tests", name: "Vitest", runs: 1, cpu_pct: 99, started_by: { kind: "ended" } });
type StuckRead = NonNullable<HealthGroupsResponse["groups"]["stuck"]>;
const reading = (stuck: StuckRead | undefined, groups: readonly HealthGroup[] = [ENDED]): HealthGroupsResponse => ({
  groups: { schema_version: 1, at: AT, groups, rest: { count: 5, cpu_pct: 1, memory_mb: 10 }, ...(stuck === undefined ? {} : { stuck }), note: null },
  freshness: { age_s: 0, refreshing: false, note: null },
});
const stuckOf = (processes: readonly HealthStuckProcess[], over: Partial<StuckRead> = {}): StuckRead => ({ after_min: 10, can_tell: true, count: processes.length, processes, ...over });

/** The list as the page has it: with its own read. */
function List({ refreshed, ...props }: Omit<Parameters<typeof Groups>[0], "list"> & { readonly refreshed: number }) {
  return <Groups {...props} list={useGroups(props.api, props.reading, refreshed)} />;
}

afterEach(cleanup);

async function show(body: HealthGroupsResponse): Promise<HTMLElement> {
  const fake = fakeBridge();
  fake.route("GET /health/groups", () => ok(body));
  render(<List api={fake.bridge} reading={{ processes: [], processes_note: null, at: AT } as never} home="/Users/o" onAsked={() => undefined} refreshed={0} />);
  await act(async () => undefined);
  return screen.findByTestId(IDS.processes);
}

describe("a process that looks stuck", () => {
  it("stands above the list with what is sure and what isn't, and nothing to stop it", async () => {
    const page = await show(reading(stuckOf([STUCK])));
    const card = await screen.findByTestId(IDS.stuck);
    expect(card.textContent).toBe("Looks stuckA test run has kept one core busy for 40 minutes, and what started it has ended.SureIt used 39 minutes of CPU time in the 40 minutes since it started.Not sureWhether it is still doing something useful.Processnode vitest, ID 2210Folder~/shop");
    expect(card.compareDocumentPosition(within(page).getByRole("table")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(page).queryAllByRole("button", { name: /kill|stop/i })).toHaveLength(0);
    expect(within(page).getByTestId(IDS.processesAbout).textContent).toContain("for 10 minutes or more");
  });

  it("asks for a card for the one process, and says why where it won't", async () => {
    const fake = fakeBridge();
    const sent: unknown[] = [];
    fake.route("GET /health/groups", () => ok(reading(stuckOf([{ ...STUCK, cmd_hash: "0123456789abcdef", kill: { offered: true, why: "" } }, { ...STUCK, pid: 2211, cmd_hash: "0123456789abcdef", kill: { offered: false, why: "A terminal window that is open holds it." } }]))));
    fake.route("POST /health/kill", (req) => (sent.push(req.body), ok({ approval_id: 7, deduped: false })));
    render(<List api={fake.bridge} reading={{ processes: [], processes_note: null, at: AT } as never} home="/Users/o" onAsked={() => undefined} refreshed={0} />);
    const [first, second] = await screen.findAllByTestId(IDS.stuck);
    expect(within(second as HTMLElement).queryByRole("button")).toBeNull();
    expect(second?.textContent).toContain("No Stop buttonA terminal window that is open holds it.");
    fireEvent.click(within(first as HTMLElement).getByRole("button", { name: "Stop process 2210…" }));
    await act(async () => undefined);
    expect(sent).toEqual([{ pid: 2210, started_at: STUCK.started_at, cmd_hash: "0123456789abcdef", stuck: true }]);
    expect(first?.textContent).toContain("Nothing is stopped until you say yes there.");
  });

  it("claims no more than was measured", () => {
    expect(stuckTitle({ ...STUCK, test: null, name: "node server.js", busy_s: 659, cpu_s: 340 })).toBe("node server.js has kept at least half a core busy for 10 minutes, and what started it has ended.");
    expect(stuckTitle({ ...STUCK, busy_s: 7500, cpu_s: 30_000, under_another: true })).toBe("A test run has kept about 4 cores busy for 2 h 5 min, and what started the program above it has ended.");
    expect(stuckFacts({ ...STUCK, from_start: false, folder: null }, undefined)).toEqual([
      ["Sure", "It used 39 minutes of CPU time in the last 40 minutes."],
      ["Not sure", "Whether it is still doing something useful."],
      ["Process", "node vitest, ID 2210"],
      ["Folder", "Not known"],
    ]);
    expect([minutesText(119), minutesText(7200)]).toEqual(["1 minute", "2 h"]);
  });

  it("says nothing when none does, and says so when this computer can't tell", async () => {
    await show(reading(stuckOf([])));
    expect(screen.queryByTestId(IDS.stuck)).toBeNull();
    expect(screen.queryByTestId(IDS.stuckUnknown)).toBeNull();
    cleanup();
    await show(reading(stuckOf([], { can_tell: false })));
    expect((await screen.findByTestId(IDS.stuckUnknown)).textContent).toContain("can't tell right now");
    cleanup();
    // A kernel from before: the list alone.
    const page = await show(reading(undefined));
    expect(await within(page).findByRole("table")).toBeTruthy();
    expect(screen.queryByTestId(IDS.stuckUnknown)).toBeNull();
    expect(within(page).getByTestId(IDS.processesAbout).textContent).not.toContain("looks stuck when");
  });

  it("shows three, then the others, and counts those the kernel left out", async () => {
    await show(reading(stuckOf(Array.from({ length: 10 }, (_, i) => ({ ...STUCK, pid: 3000 + i })), { count: 12 })));
    expect(await screen.findAllByTestId(IDS.stuck)).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Show 7 more that look stuck" }));
    expect(screen.getAllByTestId(IDS.stuck)).toHaveLength(10);
    expect(screen.getByText("And 2 more that look stuck.")).toBeTruthy();
  });

  it("always has a line in the list for its group", () => {
    const heavy = Array.from({ length: LINES_MAX + 4 }, (_, i) => group({ key: `h${i}`, cpu_pct: 200, memory_mb: 9000 }));
    const light = group({ key: "ended:tool", cpu_pct: 60, started_by: { kind: "ended" } });
    const lines = (stuck: StuckRead) => linesOf(reading(stuck, [...heavy, light]).groups, []).lines.map((l) => l.group.key);
    expect(lines(stuckOf([]))).not.toContain("ended:tool");
    expect(lines(stuckOf([{ ...STUCK, group: "ended:tool" }]))).toContain("ended:tool");
  });
});

describe("the owner's minutes, in Settings", () => {
  const settings = (put: (body: unknown) => ReturnType<typeof ok>) => {
    const fake = fakeBridge();
    const puts: unknown[] = [];
    fake.route("GET /health/stuck", () => ok({ stuck: { after_min: 10, state: "unset" } }));
    fake.route("PUT /health/stuck", (request) => {
      puts.push(request.body);
      return put(request.body);
    });
    render(<StuckSection api={fake.bridge} offline={false} active />);
    return puts;
  };

  it("saves a whole number from 5 to 240 when the field is left, once", async () => {
    const puts = settings((body) => ok({ stuck: { ...(body as { after_min: number }), state: "set" } }));
    const field = await screen.findByTestId<HTMLInputElement>("settings-stuck-minutes");
    expect(field.value).toBe("10");
    for (const bad of ["4", "241", "abc", ""]) {
      fireEvent.change(field, { target: { value: bad } });
      fireEvent.blur(field);
      expect(screen.getByText("5 to 240")).toBeTruthy();
    }
    expect(puts).toEqual([]);
    fireEvent.change(field, { target: { value: "30" } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    fireEvent.blur(field);
    await waitFor(() => expect(field.disabled).toBe(false));
    expect(puts).toEqual([{ after_min: 30 }]);
    expect(field.value).toBe("30");
  });

  it("says when it was not saved, and shows nothing on a kernel without the setting", async () => {
    settings(() => ({ ok: false, status: 500, body: { error: "internal" } }) as never);
    const field = await screen.findByTestId<HTMLInputElement>("settings-stuck-minutes");
    fireEvent.change(field, { target: { value: "30" } });
    fireEvent.blur(field);
    expect(await screen.findByRole("alert")).toBeTruthy();
    cleanup();
    const old = fakeBridge();
    render(<StuckSection api={old.bridge} offline={false} active />);
    await act(async () => undefined);
    expect(screen.queryByTestId("settings-stuck")).toBeNull();
  });
});
