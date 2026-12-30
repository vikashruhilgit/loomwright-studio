// The bottom bar's budget icons (D143). When not everything in the bar fits (a zoomed-in window, or a task in the browser with its
// words in the bar), they are one button with a menu of their names (D310). What is measured decides, never the window's width.
// Everything else in the bar stays, and the talk's words give way first: only the least room a talk needs counts here, the same
// whatever is said, so nothing jumps while words come in.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { Glyph } from "../components/Glyph";
import { DockButton } from "./DockButton";

export interface BudgetItem {
  readonly tip: string;
  readonly label: string;
  readonly onClick: () => void;
  readonly icon: ReactNode;
  readonly badge?: number | undefined;
  readonly badgeTone?: "attention" | "danger" | undefined;
}

/** What a talk in the bar needs at least: its longest state ("Muted" while Wright works), the chat's link, microphone and end. */
export const TALK_NEEDS = 184;

const px = (length: string): number => parseFloat(length) || 0;

/** Whether everything in the bar has room with the four icons shown. They stay in the page, unseen, so it can be measured again. */
function roomFor(bar: Element, budget: Element, icons: HTMLElement): boolean {
  const style = getComputedStyle(bar);
  let [needs, parts] = [px(style.paddingLeft) + px(style.paddingRight), 0];
  for (const part of bar.children) {
    const its = getComputedStyle(part);
    if (its.position === "absolute" || its.position === "fixed" || its.display === "none") continue;
    parts += 1;
    if (part.classList.contains("talk-bar")) needs += TALK_NEEDS;
    else {
      const sides = px(its.paddingLeft) + px(its.borderLeftWidth);
      // The words of the browser's sign can be cut short. They count whole.
      const cut = [...part.querySelectorAll("span")].reduce((most, span) => Math.max(most, span.scrollWidth - span.clientWidth), 0);
      needs += part === budget ? icons.offsetWidth + sides : part.getBoundingClientRect().width + (part.classList.contains("dock-browser") ? cut : 0);
      // The last group's margin is whatever is left over.
      if (!part.classList.contains("dock-end")) needs += px(its.marginLeft);
    }
  }
  return needs + (parts - 1) * px(style.columnGap) <= bar.clientWidth + 0.5;
}

export function DockBudget({ items }: { readonly items: readonly BudgetItem[] }) {
  const box = useRef<HTMLDivElement>(null);
  const icons = useRef<HTMLSpanElement>(null);
  const [folded, setFolded] = useState(false);
  useLayoutEffect(() => {
    const [budget, all] = [box.current, icons.current];
    const bar = budget?.parentElement ?? null;
    if (budget === null || all === null || bar === null || typeof ResizeObserver === "undefined") return undefined;
    const measure = (): void => setFolded(!roomFor(bar, budget, all));
    const sizes = new ResizeObserver(measure);
    const watch = (): void => {
      sizes.disconnect();
      for (const el of [bar, all, ...bar.children]) sizes.observe(el);
      measure();
    };
    // A talk or a task in the browser begins or ends.
    const parts = new MutationObserver(watch);
    parts.observe(bar, { childList: true });
    watch();
    return () => {
      sizes.disconnect();
      parts.disconnect();
    };
  }, []);
  return (
    <div ref={box} className="dock-group dock-budget" role="group" aria-label="Budget" data-folded={folded ? "" : undefined}>
      <span ref={icons} className="dock-budget-icons">
        {items.map(({ label, ...item }, i) => (
          <DockButton key={i} label={label} {...item} />
        ))}
      </span>
      {folded ? <More items={items} /> : null}
    </div>
  );
}

/** "…": the four by name. What is open on one of them shows on it, too. */
export function More({ items }: { readonly items: readonly BudgetItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const warns = items.find((item) => item.badge !== undefined);
  const words = warns === undefined ? "Budget" : `Budget. ${warns.label}`;
  useEffect(() => {
    if (!open) return undefined;
    menu.current?.querySelector<HTMLElement>("button")?.focus();
    const outside = (e: PointerEvent): void => {
      if (e.target instanceof Node && box.current?.contains(e.target) !== true) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!open || e.metaKey || e.ctrlKey || e.altKey) return;
    // A plain key pressed in the menu is the menu's, never a page's shortcut or the talk's.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      button.current?.focus();
      return;
    }
    const all = [...(menu.current?.querySelectorAll("button") ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === "ArrowDown" ? (at + 1) % all.length : e.key === "ArrowUp" ? (at <= 0 ? all.length : at) - 1 : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    all[to]?.focus();
  };
  return (
    <span
      className="dock-more"
      ref={box}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        if (open && e.relatedTarget !== null && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button ref={button} type="button" className={warns === undefined ? "dock-btn" : "dock-btn dock-btn-badge"} aria-haspopup="menu" aria-expanded={open} aria-label={words} data-tip={words} onClick={() => setOpen(!open)}>
        <Glyph className="dock-glyph">
          <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />
        </Glyph>
        {warns === undefined ? null : (
          <span className="dock-badge" data-tone={warns.badgeTone}>
            {warns.badge}
          </span>
        )}
      </button>
      {open ? (
        <div ref={menu} role="menu" aria-label="Budget" className="dock-menu">
          {items.map((item, i) => (
            <button
              key={i}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
            >
              <Glyph className="dock-glyph">{item.icon}</Glyph>
              <span>{item.tip}</span>
              {item.badge === undefined ? null : (
                <span className="dock-badge" data-tone={item.badgeTone}>
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
}
