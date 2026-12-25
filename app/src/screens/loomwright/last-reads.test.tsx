// @vitest-environment jsdom
// D192: going back to a Loomwright tab shows its last reading at once and says it is the earlier one, until the new
// read lands; a failed read keeps it; a key never read, a reading too old, or a screen without the store loads afresh.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Reply } from "../schedules/model";
import { usePolledRead } from "./cockpit-api";
import { EarlierReading, KEEP_MS, LastReadsProvider } from "./last-reads";

type Answer = (reply: Reply<string>) => void;
const ok = (body: string): Reply<string> => ({ kind: "ok", status: 200, body });
let asked: Answer[] = [];

function Tab({ name }: { readonly name: string }) {
  const { read } = usePolledRead<string>(name, () => new Promise((answer) => asked.push(answer)), () => false, 60_000, 60_000);
  return <p data-testid="tab">{read.lastOk ?? (read.latest === undefined ? "loading" : "failed")}</p>;
}
const page = (tab: string | null) => (
  <LastReadsProvider>
    <EarlierReading />
    {tab === null ? null : <Tab key={tab} name={tab} />}
  </LastReadsProvider>
);
const text = (): string | null => screen.getByTestId("tab").textContent;
const note = (): string | undefined => screen.queryByTestId("loomwright-earlier-reading")?.textContent ?? undefined;
const answer = (reply: Reply<string>): Promise<void> => act(async () => asked.pop()?.(reply));

beforeEach(() => {
  asked = [];
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 18, 4) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the last reading of a Loomwright tab", () => {
  it("shows at once on the way back, says so, and gives way to the new one", async () => {
    const { rerender } = render(page("runs"));
    expect(text()).toBe("loading");
    expect(note()).toBeUndefined();
    await answer(ok("first"));
    rerender(page("lanes"));
    expect(text()).toBe("loading");
    rerender(page("runs"));
    expect(text()).toBe("first");
    expect(note()).toMatch(/^Showing what was read at .*04.*\. Reading again…$/);
    await answer(ok("second"));
    expect(text()).toBe("second");
    expect(note()).toBeUndefined();
  });

  it("stays when the new read fails, and leaving the tab takes its note along", async () => {
    const { rerender } = render(page("runs"));
    await answer(ok("first"));
    rerender(page(null));
    rerender(page("runs"));
    rerender(page(null));
    expect(note()).toBeUndefined();
    rerender(page("runs"));
    await answer({ kind: "unreachable", message: "gone" } as Reply<string>);
    expect(text()).toBe("first");
    expect(note()).toMatch(/^Showing what was read at .*04.*\. The new read failed\.$/);
    expect(document.querySelector(".ld")).toBeNull();
    await act(async () => vi.advanceTimersByTime(60_000));
    await answer(ok("second"));
    expect(text()).toBe("second");
    expect(note()).toBeUndefined();
  });

  // D202: a page that was read and then could not be read again used to look current.
  it("says so when a read fails on a page already on show, until one comes back", async () => {
    const { rerender } = render(page("runs"));
    await answer(ok("first"));
    expect(note()).toBeUndefined();
    await act(async () => vi.advanceTimersByTime(60_000));
    await answer({ kind: "unreachable", message: "gone" } as Reply<string>);
    expect(text()).toBe("first");
    expect(note()).toMatch(/^Showing what was read at .*04.*\. The new read failed\.$/);
    rerender(page(null));
    expect(note()).toBeUndefined();
    rerender(page("runs"));
    await answer(ok("second"));
    expect(note()).toBeUndefined();
  });

  it("is dropped once it is too old", async () => {
    const { rerender } = render(page("runs"));
    await answer(ok("first"));
    rerender(page(null));
    vi.setSystemTime(Date.now() + KEEP_MS + 1);
    rerender(page("runs"));
    expect(text()).toBe("loading");
  });
});
