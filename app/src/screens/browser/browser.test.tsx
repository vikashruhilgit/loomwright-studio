// @vitest-environment jsdom
// The Browser screen's frame: no sidebar entry until a part has something to show, and then the parts in their order.
import { cleanup, render, screen as page, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SCREENS, screenForHash } from "../../App";
import { NAV_GLYPHS, Sidebar } from "../../shell/Sidebar";
import { placeName } from "../../shell/place-name";
import { fakeBridge } from "../../store/fake-bridge";
import type { ScreenDefinition } from "../types";
import { BrowserScreen, browserNav, screen, shownParts } from "./index";
import type { BrowserPart } from "./part";

afterEach(cleanup);

const { bridge: api } = fakeBridge();
const part = (words: string, shows = true): BrowserPart => ({ shows: () => shows, Component: () => <p>{words}</p> });

describe("the Browser screen's frame", () => {
  it("today no part has anything to show: no sidebar entry, and its address says so", () => {
    expect(shownParts(api)).toEqual([]);
    expect(screen.nav).toBeUndefined();
    expect(screenForHash("#/browser")).toBe(screen);
    render(<BrowserScreen api={api} shown={[]} />);
    expect(page.getByTestId("screen-browser").textContent).toBe("There is nothing here yet.");
  });

  it("shows only the parts that have something, in their order", () => {
    const shown = shownParts(api, [part("task"), part("hidden", false), part("signed in")]);
    render(<BrowserScreen api={api} shown={shown} />);
    expect([...page.getByTestId("screen-browser").children].map((child) => child.textContent)).toEqual(["task", "signed in"]);
  });

  it("with a part to show, the entry is second, after Chat, with the globe", () => {
    const shown: ScreenDefinition = { ...screen, ...browserNav([part("task")]) };
    const inOrder = [...SCREENS.filter((s) => s.id !== "browser" && s.nav !== undefined), shown].sort((a, b) => (a.nav?.order ?? 0) - (b.nav?.order ?? 0));
    render(<Sidebar screens={inOrder} currentId="browser" onGo={() => undefined} />);
    const entries = within(page.getByRole("navigation", { name: "Screens" })).getAllByRole("button");
    expect(entries.slice(0, 3).map((b) => b.querySelector(".nav-text")?.textContent)).toEqual(["Chat", "Browser", "Team"]);
    expect(entries[1]?.getAttribute("aria-current")).toBe("page");
    expect(entries[1]?.querySelector("svg")).not.toBeNull();
    expect(NAV_GLYPHS["browser"]).toBeDefined();
    expect(placeName("#/browser")).toBe("Browser");
  });
});
