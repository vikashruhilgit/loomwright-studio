// @vitest-environment jsdom
// D338: Frame's page: the examples and their shapes, and Install Frame, which sends one press and says what came of it.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FrameInstallRun, FrameResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { KINDS } from "./examples";
import { FrameScreen } from "./FrameScreen";
import { screen as frame } from "./index";

const COMMANDS = ["claude plugin marketplace update atelier", "claude plugin install frame@atelier"];
const view = (extra: Partial<FrameResponse> = {}): FrameResponse => ({ install: { state: "missing", version: null, reason: null }, commands: COMMANDS, run: null, ...extra });
const run = (extra: Partial<FrameInstallRun> = {}): FrameInstallRun => ({ state: "running", started_at: "2027-01-01T10:00:00.000Z", finished_at: null, steps: [], message: null, ...extra });
const HERE = view({ install: { state: "installed", version: "0.4.0", reason: null } });

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "api");
});

function open(now: () => FrameResponse) {
  const fake = fakeBridge();
  fake.route("GET /frame", () => ok(now()));
  Object.defineProperty(window, "api", { value: fake.bridge, configurable: true });
  render(<FrameScreen pollMs={10} />);
  return fake;
}

describe("the page", () => {
  it("is in the menu between Loomwright and Automations, with no key", () => {
    expect(frame).toMatchObject({ id: "frame", nav: { label: "Frame", order: 6.7 } });
    expect(frame.nav?.shortcut).toBeUndefined();
  });

  it("shows one example of each of the five kinds, in its shape, and its words", async () => {
    open(() => HERE);
    const kinds = within(screen.getByRole("group", { name: "What Frame makes" }));
    expect(kinds.getAllByRole("button").map((b) => b.textContent)).toEqual(["Still", "Moving", "Reel", "Film", "Series"]);
    for (const k of KINDS) {
      fireEvent.click(kinds.getByRole("button", { name: k.name }));
      expect(kinds.getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent)).toEqual([k.name]);
      const picture = screen.getByTestId("frame-example");
      expect(picture.getAttribute("alt")).toBe(`Example: ${k.idea}`);
      expect((picture.closest(".frame-wood") as HTMLElement).style.getPropertyValue("--frame-ratio")).toBe(String(k.ratio));
      expect(picture.parentElement?.querySelector("source")?.getAttribute("media") ?? null).toBe(k.moves === undefined ? null : "(prefers-reduced-motion: no-preference)");
    }
    await screen.findByTestId("frame-ready");
  });

  it("offers nothing to type into or press that would do nothing", async () => {
    open(() => HERE);
    expect((await screen.findByTestId("frame-ready")).textContent).toContain("Frame 0.4.0 is installed. You can’t make things from this page yet");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(5);
  });

  it("says when Frame is switched off, and when nobody can tell, and offers no install for either", async () => {
    open(() => view({ install: { state: "off", version: "0.4.0", reason: null } }));
    await screen.findByTestId("frame-off");
    expect(screen.queryByTestId("frame-install")).toBeNull();
    cleanup();
    open(() => view({ install: { state: "unreadable", version: null, reason: "the list is not JSON" } }));
    expect((await screen.findByTestId("frame-unreadable")).textContent).toContain("the list is not JSON");
    expect(screen.queryByTestId("frame-install")).toBeNull();
  });
});

describe("Install Frame", () => {
  it("names both commands first, sends one press, and shows Frame once it is there", async () => {
    let now = view();
    const fake = open(() => now);
    fake.route("POST /frame/install", () => {
      now = view({ run: run() });
      return ok(now);
    });
    const missing = await screen.findByTestId("frame-missing");
    for (const c of COMMANDS) expect(missing.textContent).toContain(c);
    expect(fake.requestsTo("POST /frame/install")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("frame-install"));
    await waitFor(() => expect(screen.getByTestId("frame-install").textContent).toBe("Installing Frame"));
    fireEvent.click(screen.getByTestId("frame-install"));
    now = { ...HERE, run: run({ state: "installed" }) };
    await screen.findByTestId("frame-ready");
    expect(fake.requestsTo("POST /frame/install")).toHaveLength(1);
  });

  it("says why it didn't work, with what the command said, and can be pressed again", async () => {
    open(() => view({ run: run({ state: "failed", message: "claude plugin marketplace update atelier did not work", steps: [{ command: COMMANDS[0] as string, exit: 1, output: "no network" }] }) }));
    const failed = await screen.findByTestId("frame-install-failed");
    expect(failed.textContent).toContain("Frame wasn’t installed: claude plugin marketplace update atelier did not work.");
    expect(failed.textContent).toContain("no network");
    expect(screen.getByTestId("frame-install").getAttribute("aria-busy")).toBeNull();
  });

  it("says so when the kernel refuses the press", async () => {
    const fake = open(() => view());
    fake.route("POST /frame/install", () => ({ ok: false, status: 409, body: { error: "kill_switch_engaged", message: "everything is stopped" } }) as never);
    fireEvent.click(await screen.findByTestId("frame-install"));
    expect((await screen.findByTestId("frame-problem")).textContent).toContain("Nothing was installed");
  });
});
