// Measures how far a question card's blocks sit inside its frame (D190), for the specs of every surface that draws one.
import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";

/** `--space-4`, the inset of the card's title and gate box. */
export const CARD_INSET = 16;

interface Inset {
  readonly block: string;
  readonly left: number;
  readonly right: number;
}

/**
 * How far each block of a card's form sits inside the card's border: its leftmost and rightmost ink (text, a control or a
 * box), whatever padding or nesting put it there. The title and the gate box are measured the same way.
 */
async function insets(card: Locator): Promise<Inset[]> {
  return card.evaluate((el) => {
    const frame = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const inner = { left: frame.left + parseFloat(style.borderLeftWidth), right: frame.right - parseFloat(style.borderRightWidth) };
    const ink = (block: Element): { left: number; right: number } | undefined => {
      let left = Infinity;
      let right = -Infinity;
      const add = (l: number, r: number): void => {
        left = Math.min(left, l);
        right = Math.max(right, r);
      };
      // A ghost button's box is invisible: its words are its ink.
      const controls = 'input, .field, button:not([data-variant="ghost"]), .approvals-merge-gate';
      for (const c of [...(block.matches(controls) ? [block] : []), ...block.querySelectorAll(controls)]) {
        const r = c.getBoundingClientRect();
        // A native radio's own margin is the browser's, not the card's.
        if (r.width > 0) add(r.left - (c.matches("input") ? parseFloat(getComputedStyle(c).marginLeft) : 0), r.right);
      }
      const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) {
        if (n.textContent?.trim() === "" || n.parentElement?.closest(controls) != null) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) if (r.width > 0) add(r.left, r.right);
      }
      return left === Infinity ? undefined : { left, right };
    };
    const blocks: Element[] = [];
    const collect = (parent: Element): void => {
      for (const c of parent.children) if (c.matches(".approvals-question, [role=presentation], [data-testid=question-findings]")) collect(c);
        else blocks.push(c);
    };
    collect(el);
    return blocks.flatMap((b) => {
      const at = ink(b);
      const round = (n: number): number => Math.round(n * 10) / 10;
      return at === undefined ? [] : [{ block: `${b.getAttribute("data-testid") ?? b.className} ${(b.textContent ?? "").trim().slice(0, 32)}`, left: round(at.left - inner.left), right: round(inner.right - at.right) }];
    });
  });
}

/** Every block of `card` starts `inset` inside its border and ends no closer to the other side. */
export async function expectInset(card: Locator, inset: number, atLeast: number): Promise<void> {
  await expect(card).toBeVisible();
  const at = await insets(card);
  if (process.env.LANECARD_PRINT !== undefined) console.log(JSON.stringify(at, null, 1));
  expect(at.length, "blocks measured").toBeGreaterThanOrEqual(atLeast);
  expect(at.filter((b) => Math.abs(b.left - inset) > 0.5 || b.right < inset - 0.5), `blocks not ${inset}px inside the card`).toEqual([]);
}
