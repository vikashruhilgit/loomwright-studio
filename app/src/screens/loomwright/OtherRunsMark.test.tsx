// @vitest-environment jsdom
// D295: the mark on an item that is in another run too: which runs count, what the details say, and that the pointer,
// the keyboard and a screen reader each get all of it. Then the mark in its two places, a requirement's row and an item
// of a run's own list, beside what the row already says.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ok, fakeBridge } from "../../store/fake-bridge";
import { CONTACTS_RUN, LIVE_RUN, liveLanes, requirementsOf, runsRoutes, sharedScene } from "../../../e2e/fixtures/runs";
import { OtherRunsMark, placeDetails } from "./OtherRunsMark";
import type { OtherRun } from "./other-runs";
import { otherRunsOf, otherRunsWords } from "./other-runs";
import type { PlanRunReads } from "./planRun";
import { RequirementsTab } from "./RequirementsTab";
import { RunsTab } from "./RunsTab";

const REQ = ".supervisor/requirements";
const scene = sharedScene();
const reads: PlanRunReads = { paused: scene.paused, lanes: [liveLanes], running: null, known: true };
const of = otherRunsOf(1, requirementsOf(scene), reads);
const facts = (runs: readonly OtherRun[]) => runs.map((r) => [r.name, r.badge.words, r.here, r.pr?.number ?? null]);

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("which other runs count", () => {
  it("names every unfinished and queued run but the row's own, with where the item stands in each", () => {
    const path = `${REQ}/import-csv.md`;
    expect(facts(of({ path, run: LIVE_RUN, open: true }))).toEqual([
      ["contacts and search", "Parked", "waiting, 3rd of 4", null],
      ["Contacts, second part", "Queued", "waiting for the run to start", null],
    ]);
    expect(facts(of({ path, run: CONTACTS_RUN, open: true }))[0]?.slice(1)).toEqual(["Running", "being built", null]);
    expect(facts(of({ path: `${REQ}/search-ranking.md`, run: CONTACTS_RUN, open: true }))[0]?.[2]).toBe("being built, and it asks you a question");
    // The row that says "Waiting to start" already names the first queued run.
    expect(of({ path, run: null, queued: true, open: true }).map((r) => r.name)).not.toContain("Contacts, second part");
  });

  it("names a finished run only while the item is still open here", () => {
    const path = `${REQ}/docs/errors.md`;
    expect(facts(of({ path, run: null, open: true }))).toEqual([["docs, first pass", "Done", "done", 398]]);
    expect(of({ path, run: null, open: false })).toEqual([]);
  });

  it("reads well beside Loomwright's own skip: the run that built the item is not named again", () => {
    const path = `${REQ}/audit-log-filter.md`;
    expect(facts(of({ path, run: LIVE_RUN, open: false }))).toEqual([["contacts and search", "Parked", `skipped: done in ${LIVE_RUN}, PR 404`, null]]);
  });

  it("names nothing for an item in one run, and nothing at all with an older kernel", () => {
    expect(of({ path: `${REQ}/rate-limits.md`, run: LIVE_RUN, open: true })).toEqual([]);
    const { holding_runs: _none, ...older } = requirementsOf(scene);
    expect(otherRunsOf(1, older, reads)({ path: `${REQ}/import-csv.md`, run: LIVE_RUN, open: true })).toEqual([]);
  });

  it("says no more than the run file does before the run's state is read", () => {
    const early = otherRunsOf(1, requirementsOf(scene), { paused: [], lanes: [], running: null, known: false });
    expect(facts(early({ path: `${REQ}/import-csv.md`, run: LIVE_RUN, open: true }))[0]?.slice(1)).toEqual(["Paused", "waiting, 3rd of 4", null]);
  });
});

const ONE: OtherRun = { key: "r1", name: "Checkout fixes", href: "#/loomwright/1/runs?run=r1", badge: { tone: "attention", words: "Parked" }, here: "waiting, 3rd of 6", pr: null };
const TWO: OtherRun = { key: "r2", name: "Search", href: "#/loomwright/1/runs?run=r2", badge: { tone: "accent", words: "Running" }, here: "being built", pr: { url: "https://github.com/acme/widgets/pull/412", number: 412 } };

function mark(runs: readonly OtherRun[]) {
  const openExternal = vi.fn(async () => true);
  render(<OtherRunsMark api={{ ...fakeBridge().bridge, openExternal }} runs={runs} />);
  return { openExternal };
}
// jsdom never opens a popover, so what is inside one counts as hidden to it.
const details = () => screen.queryByTestId("lw-also-details");

describe("the mark", () => {
  it("is nothing without another run", () => {
    mark([]);
    expect(screen.queryByTestId("lw-also-mark")).toBeNull();
  });

  it("with one other run is a link to it that says everything aloud", () => {
    mark([ONE]);
    const link = screen.getByRole("link", { name: "Also in another run. Checkout fixes, parked. This item: waiting, 3rd of 6." });
    expect(link.getAttribute("href")).toBe(ONE.href);
    expect(details()).toBeNull();
  });

  it("opens under the pointer after a moment, stays while the pointer is in the details, and closes after it leaves", async () => {
    mark([ONE]);
    const wrap = screen.getByTestId("lw-also-mark").parentElement as HTMLElement;
    fireEvent.pointerEnter(wrap, { pointerType: "mouse" });
    expect(details()).toBeNull();
    await waitFor(() => expect(details()?.textContent).toBe("Also in another runCheckout fixesParkedThis item: waiting, 3rd of 6Click the mark to open the run."));
    fireEvent.pointerLeave(wrap, { pointerType: "mouse" });
    fireEvent.pointerEnter(wrap, { pointerType: "mouse" });
    await new Promise((r) => setTimeout(r, 260));
    expect(details()).not.toBeNull();
    fireEvent.pointerLeave(wrap, { pointerType: "mouse" });
    await waitFor(() => expect(details()).toBeNull());
  });

  it("closes on Esc, also when only the pointer opened it", async () => {
    mark([ONE]);
    fireEvent.pointerEnter(screen.getByTestId("lw-also-mark").parentElement as HTMLElement, { pointerType: "mouse" });
    await waitFor(() => expect(details()).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(details()).toBeNull();
  });

  it("with several is a button that keeps the details open, each run a link and a PR opened through the bridge", async () => {
    const { openExternal } = mark([ONE, TWO]);
    const button = screen.getByRole("button", { name: otherRunsWords([ONE, TWO]) });
    expect([button.textContent, button.getAttribute("aria-expanded")]).toEqual(["2", "false"]);
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const box = details() as HTMLElement;
    expect(within(box).getAllByRole("link", { hidden: true }).map((a) => a.getAttribute("href"))).toEqual([ONE.href, TWO.href]);
    expect(box.textContent).toContain("Choose a run to open it.");
    fireEvent.pointerLeave(button.parentElement as HTMLElement, { pointerType: "mouse" });
    await new Promise((r) => setTimeout(r, 260));
    expect(details()).not.toBeNull();
    fireEvent.click(within(box).getByRole("button", { name: "PR 412", hidden: true }));
    expect(openExternal).toHaveBeenCalledWith("https://github.com/acme/widgets/pull/412");
    fireEvent.click(button);
    expect(details()).toBeNull();
  });

  it("closes when the keyboard moves on, and Esc inside gives the focus back to the mark", () => {
    mark([ONE, TWO]);
    const button = screen.getByTestId("lw-also-mark");
    fireEvent.click(button);
    // Shown by hand: jsdom gives nothing inside a closed popover the focus.
    (details() as HTMLElement).style.display = "block";
    const [first] = within(details() as HTMLElement).getAllByRole("link", { hidden: true });
    act(() => first?.focus());
    expect(details()).not.toBeNull();
    fireEvent.keyDown(first as HTMLElement, { key: "Escape" });
    expect([details(), document.activeElement]).toEqual([null, button]);
    fireEvent.click(button);
    fireEvent.blur(button, { relatedTarget: document.body });
    expect(details()).toBeNull();
  });

  it("stands inside the window: under the mark, over it at the bottom, from its left near the left edge", () => {
    const size = { width: 336, height: 120 };
    const view = { left: 0, width: 900, height: 700 };
    const at = (left: number, top: number) => ({ left, right: left + 28, top, bottom: top + 28 });
    expect(placeDetails(at(800, 100), size, view)).toEqual({ left: 492, top: 134 });
    expect(placeDetails(at(800, 660), size, view)).toEqual({ left: 492, top: 534 });
    expect(placeDetails(at(40, 100), size, view)).toEqual({ left: 40, top: 134 });
    expect(placeDetails(at(300, 100), size, { left: 0, width: 340, height: 700 })).toEqual({ left: 8, top: 134 });
    // Never over the sidebar while the page has room.
    expect(placeDetails(at(400, 100), size, { ...view, left: 240 })).toEqual({ left: 400, top: 134 });
  });
});

function bridgeOf() {
  const fake = fakeBridge();
  const routes = runsRoutes(scene);
  for (const [key, route] of Object.entries(routes)) {
    fake.route(key, (req) => ok((typeof route === "function" ? route({ method: "GET", path: "", params: (req.params ?? {}) as Record<string, string>, query: (req.query ?? {}) as Record<string, string>, body: undefined }) : route).body));
  }
  const workspace = routes["GET /loomwright/workspaces/:id"] as unknown as () => { body: Parameters<typeof RunsTab>[0]["data"] };
  return { api: fake.bridge, data: workspace().body };
}
const rowsWithMark = (testId: string) => screen.getAllByTestId(testId).filter((r) => within(r).queryByTestId("lw-also-mark") !== null);

describe("where it shows", () => {
  it("marks a requirement's row on Requirements", async () => {
    const { api, data } = bridgeOf();
    render(<RequirementsTab api={api} workspace={1} data={data} reload={() => undefined} action={null} args={{}} pollMs={1000} />);
    await waitFor(() => expect(screen.getAllByTestId("lw-also-mark").length).toBeGreaterThan(0));
    const names = screen.getAllByTestId("lw-also-mark").map((m) => m.getAttribute("aria-label"));
    expect(names).toContain("Also in another run. docs, first pass, done. This item: done, PR 398.");
    expect(names.some((n) => n?.startsWith("Also in 2 other runs."))).toBe(true);
  });

  it("marks an item in each run's own list, and only the items that are elsewhere", async () => {
    const { api, data } = bridgeOf();
    render(<RunsTab api={api} workspace={1} data={data} reload={() => undefined} action={null} args={{ run: LIVE_RUN }} pollMs={1000} />);
    await waitFor(() => expect(rowsWithMark("loomwright-automate-item").length).toBeGreaterThan(0));
    const marked = rowsWithMark("loomwright-automate-item").map((r) => /requirements\/(\S+?)\.md/.exec(r.textContent ?? "")?.[1]);
    expect(marked).toEqual(["audit-log-filter", "import-csv", "search-ranking"]);
  });
});
