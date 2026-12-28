// @vitest-environment jsdom
// GitHub's pane (D205): who can use it and at what level, saved straight away through the same call as Team's row
// (`POST /agents/:id/set`). Pinned here: the level is the kernel's `connector_grants`, an unreadable one is unknown and
// never None, nobody has a level until the owner chooses it, saves go in the order made, a refused one goes back to what
// the kernel last took, and nothing can be changed while the connection needs the owner or the kernel is away.
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiResult, RosterEntry } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { INTEGRATIONS_TEST_IDS as IDS } from "./model";
import { MASON, PIM, UNREACHABLE, WRIGHT, agent, appConnector, connector, createKernel, deferred, emit, mountScreen, refused, requests, sleep } from "./test-support";
import type { Kernel } from "./test-support";

afterEach(() => cleanup());

const SET = "POST /agents/:id/set";

async function start(roster: RosterEntry[], row = appConnector("connected")): Promise<Kernel> {
  const kernel = createKernel({ roster, connectors: () => ok({ connectors: [row], mcp_connections: [] }) });
  kernel.fake.route("GET /repos/policy", () => ok({ repos: [], unreached: [] }));
  kernel.fake.route(SET, () => ok({ agent: MASON }));
  await mountScreen(kernel);
  await waitFor(() => expect(screen.getByTestId(IDS.levels)).toBeTruthy());
  return kernel;
}

const radio = (name: string, level: string) => within(screen.getByRole("radiogroup", { name: `GitHub level for ${name}` })).getByRole("radio", { name: level }) as HTMLInputElement;
const shown = (name: string) => ["None", "Read", "Write"].filter((level) => radio(name, level).checked);
const say = () => screen.getByTestId(IDS.say).textContent ?? "";
const bodies = (kernel: Kernel) => requests(kernel, SET).map((r) => [r.params?.["id"], r.body]);

describe("who can use GitHub", () => {
  it("shows each agent's level, Wright first; one that can't be read is unknown, not None, and can't be changed here", async () => {
    await start([MASON, { ...PIM, status: "disabled" } as RosterEntry, WRIGHT, agent("ada", "Ada", null), agent("bo", "Bo", ["github"], { github: "write" })]);
    expect(screen.getAllByTestId(IDS.levelRow).map((row) => [row.getAttribute("data-agent-id"), row.getAttribute("data-level")])[0]).toEqual(["wright", "none"]);
    expect(shown("Wright")).toEqual(["None"]);
    expect(shown("Mason")).toEqual(["Read"]);
    expect(shown("Bo")).toEqual(["Write"]);
    expect(shown("Ada")).toEqual([]);
    expect(radio("Ada", "Read").disabled).toBe(true);
    expect(screen.getByTestId(IDS.levels).textContent).toContain("Couldn't read their level");
    expect(say()).toContain("Connected. Mason and Bo can use it");
  });

  it("the list's row counts the same levels as the pane, even where the older `connectors` field lags", async () => {
    await start([{ ...WRIGHT, connectors: [], connector_grants: { github: "write" } }, MASON, PIM]);
    expect(say()).toContain("Wright and Mason can use it");
    expect(screen.getByTestId(IDS.listRow).textContent).toContain("2 of 3 can use it");
  });

  it("with nobody chosen it says so, and mounting grants nothing", async () => {
    const kernel = await start([WRIGHT, PIM]);
    expect(say()).toBe("Connected, but nobody can use it yetChoose a level for each of them below. Nobody gets one until you choose it.");
    expect(kernel.fake.requests.filter((r) => r.req.method !== "GET")).toEqual([]);
  });

  it("saves a choice straight away, Wright's too, and the words follow it before the roster is read again", async () => {
    const kernel = await start([WRIGHT, PIM]);
    fireEvent.click(radio("Wright", "Read"));
    expect(shown("Wright")).toEqual(["Read"]);
    await waitFor(() => expect(bodies(kernel)).toEqual([["wright", { field: "connectors", value: "github" }]]));
    await waitFor(() => expect(screen.getByText("Wright can read GitHub the next time it starts work.")).toBeTruthy());
    expect(say()).toContain("Connected. Wright can use it");
  });

  it("two quick choices for one agent go one at a time, in order, and the last one stands", async () => {
    const kernel = await start([WRIGHT, PIM]);
    const first = deferred<ApiResult<unknown>>();
    let calls = 0;
    kernel.fake.route(SET, () => (++calls === 1 ? first.promise : ok({ agent: PIM })) as ApiResult<unknown>);
    fireEvent.click(radio("Pim", "Write"));
    fireEvent.click(radio("Pim", "None"));
    await sleep(20);
    expect(requests(kernel, SET)).toHaveLength(1);
    first.resolve(ok({ agent: PIM }));
    await waitFor(() => expect(requests(kernel, SET)).toHaveLength(2));
    expect(shown("Pim")).toEqual(["None"]);
  });

  it("a refused choice goes back to the level that was there, says why, and Try again sends it once more", async () => {
    const kernel = await start([WRIGHT, MASON]);
    kernel.fake.route(SET, () => refused(409, { error: "settings_unreadable", message: "the settings file can't be read" }));
    fireEvent.click(radio("Mason", "Write"));
    const failed = await screen.findByTestId(IDS.levelFailed);
    expect(failed.textContent).toContain("Mason's level wasn't saved. The settings file can't be read. Nothing was changed.");
    expect(shown("Mason")).toEqual(["Read"]);
    kernel.fake.route(SET, () => ok({ agent: MASON }));
    fireEvent.click(screen.getByTestId(IDS.levelRetry));
    await waitFor(() => expect(requests(kernel, SET)).toHaveLength(2));
    expect(shown("Mason")).toEqual(["Write"]);
    await waitFor(() => expect(screen.queryByTestId(IDS.levelFailed)).toBeNull());
  });

  it.each([
    ["a revoked App", appConnector("rejected")],
    ["an expired token", connector("expired")],
  ])("%s keeps the levels and locks them", async (_name, row) => {
    const kernel = await start([WRIGHT, MASON], row);
    expect(say()).toContain("Not working until you reconnect");
    expect(shown("Mason")).toEqual(["Read"]);
    expect(radio("Mason", "None").disabled).toBe(true);
    expect(requests(kernel, SET)).toEqual([]);
  });

  it("locks them while the kernel is away, and says they are the last ones read", async () => {
    const kernel = await start([WRIGHT, MASON]);
    kernel.connectors = () => UNREACHABLE;
    emit(kernel, "connector_status");
    await waitFor(() => expect(say()).toBe("Studio can't check GitHub right nowThese are the last levels Studio read. You can change them once the kernel answers."));
    expect(radio("Mason", "Write").disabled).toBe(true);
  });

  it("says Write gives no more than Read on a token, which can only read; an App says nothing of the kind", async () => {
    await start([WRIGHT], connector("connected"));
    expect(screen.getByTestId(IDS.levelKey).textContent).toContain("Write gives no more than Read");
    cleanup();
    await start([WRIGHT]);
    expect(screen.getByTestId(IDS.levelKey).textContent).not.toContain("no more than Read");
    expect(document.body.textContent).not.toMatch(/claude code/i);
  });
});
