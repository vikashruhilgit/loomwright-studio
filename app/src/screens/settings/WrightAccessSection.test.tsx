// @vitest-environment jsdom
// Settings → Kernel, "What Wright may do" (D217): the owner's switch over `/wright/access`, against a scripted bridge.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiResult, WrightAccessState } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { WRIGHT_ACCESS_TEST_IDS as IDS, WrightAccessSection } from "./WrightAccessSection";

afterEach(cleanup);

const state = (over: Partial<WrightAccessState> = {}): WrightAccessState => ({ access: "live_work", given: false, changed_at: null, waiting_approval: null, refused: false, ...over });
const answer = (s: WrightAccessState): ApiResult<unknown> => ok({ access: [s] });

function mount(first: ApiResult<unknown>, offline = false) {
  const fake = fakeBridge();
  fake.route("GET /wright/access", () => first);
  render(<WrightAccessSection api={fake.bridge} offline={offline} />);
  return fake;
}

describe("WrightAccessSection", () => {
  it("shows the kernel's answer, and the switch shows what the kernel then says", async () => {
    const fake = mount(answer(state()));
    const toggle = await screen.findByTestId(IDS.toggle);
    expect(toggle.getAttribute("aria-label")).toBe("Live work is off");
    expect(screen.getByTestId(IDS.note).textContent).toBe("Wright will ask you once, the first time it needs this.");
    const sent: unknown[] = [];
    fake.route("PUT /wright/access", (req) => {
      sent.push(req.body);
      return answer(state({ given: (req.body as { given: boolean }).given, refused: !(req.body as { given: boolean }).given }));
    });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-label")).toBe("Live work is on"));
    expect(screen.queryByTestId(IDS.note)).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-label")).toBe("Live work is off"));
    expect(screen.getByTestId(IDS.note).textContent).toContain("won't ask for this again");
    expect(sent).toEqual([{ access: "live_work", given: true }, { access: "live_work", given: false }]);
  });

  it("has its own switch for opening screens (D219), and one never moves the other", async () => {
    const screens = state({ access: "open_screens" });
    const fake = mount(ok({ access: [state({ given: true }), screens] }));
    const toggle = await screen.findByTestId(IDS.toggleScreens);
    expect(toggle.getAttribute("aria-label")).toBe("Open screens is off");
    const sent: unknown[] = [];
    fake.route("PUT /wright/access", (req) => {
      sent.push(req.body);
      return ok({ access: [state({ given: true }), { ...screens, given: true }] });
    });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-label")).toBe("Open screens is on"));
    expect(screen.getByTestId(IDS.toggle).getAttribute("aria-label")).toBe("Live work is on");
    expect(sent).toEqual([{ access: "open_screens", given: true }]);
  });

  it("says a card waits", async () => {
    mount(answer(state({ waiting_approval: 12 })));
    expect((await screen.findByTestId(IDS.note)).textContent).toBe("Wright has asked for this: the card is in Approvals.");
  });

  it("a write that fails inside the kernel never claims nothing was changed, and leaves the switch where the kernel had it", async () => {
    const fake = mount(answer(state()));
    fake.route("PUT /wright/access", () => ({ ok: false, status: 503, error: { error: "store_busy" } }) as unknown as ApiResult<unknown>);
    fireEvent.click(await screen.findByTestId(IDS.toggle));
    expect((await screen.findByTestId(IDS.error)).textContent).toBe("Something failed inside the kernel, so Studio can't tell if that worked. Leave this page and come back to see the switch as it is.");
    expect(screen.getByTestId(IDS.toggle).getAttribute("aria-checked")).toBe("false");
  });

  it("an answer without it is an error, never a guessed switch", async () => {
    mount(ok({ access: [{ access: "live_work", given: "yes" }] }));
    expect((await screen.findByTestId(IDS.error)).textContent).toMatch(/^Couldn't read it: /);
    expect(screen.queryByTestId(IDS.toggle)).toBeNull();
  });

  it("reads nothing while the kernel is unreachable", () => {
    const fake = mount(answer(state()), true);
    expect(fake.requests).toHaveLength(0);
    expect(screen.queryByTestId(IDS.loading)).toBeNull();
  });
});
