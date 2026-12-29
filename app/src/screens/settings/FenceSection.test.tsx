// @vitest-environment jsdom
// Settings → Kernel, "Saved keys" (D235): the owner's switch over `/fence`, against a scripted bridge.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiResult } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { FENCE_TEST_IDS as IDS, FenceSection } from "./FenceSection";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(first: ApiResult<unknown>, offline = false) {
  const fake = fakeBridge();
  const sent: unknown[] = [];
  fake.route("GET /fence", () => first);
  fake.route("PUT /fence", (req) => {
    sent.push(req.body);
    return ok(req.body);
  });
  render(<FenceSection api={fake.bridge} offline={offline} />);
  return { fake, sent };
}
const label = (): string | null => screen.getByTestId(IDS.toggle).getAttribute("aria-label");

describe("FenceSection", () => {
  it("asks before it goes off, sends nothing on Cancel, and turns on again without asking", async () => {
    const { sent } = mount(ok({ sessions: "on" }));
    fireEvent.click(await screen.findByTestId(IDS.toggle));
    expect(screen.getByRole("alertdialog").textContent).toContain("could then read your saved API key");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent).toEqual([]);
    expect(label()).toBe("Protect saved keys is on");

    fireEvent.click(screen.getByTestId(IDS.toggle));
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(label()).toBe("Protect saved keys is off"));
    expect(screen.getByTestId(IDS.help).dataset.tone).toBe("attention");
    fireEvent.click(screen.getByTestId(IDS.toggle));
    await waitFor(() => expect(label()).toBe("Protect saved keys is on"));
    expect(sent).toEqual([{ sessions: "off" }, { sessions: "on" }]);
  });

  it("on a PC it says what a box does, and what a session without one can still reach", async () => {
    vi.stubGlobal("api", { platform: "windows" });
    mount(ok({ sessions: "on" }));
    expect((await screen.findByTestId(IDS.help)).textContent).toMatch(/closed box.*Loomwright runs.*have none.*other sessions' projects.*GitHub token/);
    fireEvent.click(screen.getByTestId(IDS.toggle));
    expect(screen.getByRole("alertdialog").textContent).toMatch(/GitHub token.*Studio's own folder stays closed/);
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(screen.getByTestId(IDS.help).textContent).toMatch(/^Sessions that run commands can reach each other's projects/));
  });

  it("a write that fails leaves the switch where the kernel had it, and says so", async () => {
    const { fake } = mount(ok({ sessions: "off" }));
    fake.route("PUT /fence", () => ({ ok: false, status: 503, error: { error: "store_busy" } }) as unknown as ApiResult<unknown>);
    fireEvent.click(await screen.findByTestId(IDS.toggle));
    expect((await screen.findByTestId(IDS.error)).textContent).toMatch(/^Something failed inside the kernel, so Studio can't tell if that worked\./);
    expect(label()).toBe("Protect saved keys is off");
  });

  it("an answer it can't read is an error, never a guessed switch; offline reads nothing", async () => {
    mount(ok({ sessions: "maybe" }));
    expect((await screen.findByTestId(IDS.error)).textContent).toMatch(/^Couldn't read it: /);
    expect(screen.queryByTestId(IDS.toggle)).toBeNull();
    cleanup();
    expect(mount(ok({ sessions: "on" }), true).fake.requests).toHaveLength(0);
  });
});
