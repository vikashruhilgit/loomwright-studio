// @vitest-environment jsdom
// The budget icons fold into one button when not everything in the bar fits (D310). jsdom lays nothing out, so sizes are given.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DockBudget, TALK_NEEDS } from "./DockBudget";
import type { BudgetItem } from "./DockBudget";

const ICONS = 88;
const OTHERS = 200;
let bar = 0;
let measured: (() => void)[] = [];
beforeEach(() => {
  measured = [];
  vi.stubGlobal("ResizeObserver", class { constructor(on: () => void) { measured.push(on); } observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("dock") ? bar : 0; });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("dock-budget-icons") ? ICONS : 0; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { return { width: this.classList.contains("others") ? OTHERS : 0 } as DOMRect; });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const went: string[] = [];
const items = (open?: number): readonly BudgetItem[] => [
  ...["Tokens today", "Weekly limit", "Spend at API rates"].map((label) => ({ tip: `${label} · 1`, label, onClick: () => void went.push(label), icon: null })),
  { tip: "Unusual use", label: open === undefined ? "Unusual use" : `Unusual use, ${open} open`, onClick: () => void went.push("Unusual use"), icon: null, badge: open, badgeTone: "danger" },
];
const show = (width: number, talk?: string, open?: number) => {
  bar = width;
  const page = (words?: string) => <footer className="dock"><div className="others" /><DockBudget items={items(open)} />{words === undefined ? null : <section className="talk-bar">{words}</section>}</footer>;
  const view = render(page(talk));
  return { says: (words?: string) => view.rerender(page(words)) };
};
const folded = () => screen.queryByRole("button", { name: /^Budget/ }) !== null;
const resize = (width: number) => act(() => { bar = width; for (const on of measured) on(); });

it("folds by the room that is measured, and comes back", () => {
  show(OTHERS + ICONS);
  expect(folded()).toBe(false);
  resize(OTHERS + ICONS - 1);
  expect(folded()).toBe(true);
  resize(OTHERS + ICONS);
  expect(folded()).toBe(false);
});

it("a talk counts with the least it needs, whatever is said in it", async () => {
  const t = show(OTHERS + ICONS + TALK_NEEDS - 1);
  expect(folded()).toBe(false);
  t.says("Hello");
  await vi.waitFor(() => expect(folded()).toBe(true));
  resize(OTHERS + ICONS + TALK_NEEDS);
  expect(folded()).toBe(false);
  t.says("A very long line that would need far more room than there is in the bar");
  resize(bar);
  expect(folded()).toBe(false);
});

it("the menu has the four by name and the open warning stays in sight", () => {
  show(10, undefined, 2);
  const more = screen.getByRole("button", { name: "Budget. Unusual use, 2 open" });
  expect([more.querySelector(".dock-badge")?.textContent, more.querySelector<HTMLElement>(".dock-badge")?.dataset.tone]).toEqual(["2", "danger"]);
  fireEvent.click(more);
  const menu = () => screen.queryByRole("menu");
  const rows = within(menu() as HTMLElement).getAllByRole("menuitem");
  expect(rows.map((r) => r.textContent)).toEqual(["Tokens today · 1", "Weekly limit · 1", "Spend at API rates · 1", "Unusual use2"]);
  expect(document.activeElement).toBe(rows[0]);
  fireEvent.keyDown(rows[0] as HTMLElement, { key: "ArrowUp" });
  expect(document.activeElement).toBe(rows[3]);
  fireEvent.keyDown(rows[3] as HTMLElement, { key: "Escape" });
  expect([menu(), document.activeElement]).toEqual([null, more]);
  fireEvent.click(more);
  fireEvent.click(screen.getByRole("menuitem", { name: "Weekly limit · 1" }));
  expect([menu(), went]).toEqual([null, ["Weekly limit"]]);
});
