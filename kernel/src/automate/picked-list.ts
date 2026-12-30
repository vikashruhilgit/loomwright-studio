// D194: the plan doc behind a run the owner starts by ticking requirements. Loomwright's `/automate` takes a plan doc
// (`--backlog`), so a run of picked items needs one naming exactly those items. The kernel writes it only when such a run
// is really queued: never for a card that may be declined, nor for items a running run takes (they go to that run's own
// Queue). It is taken away again when the queued run leaves the queue without starting, so no list is left behind that
// nothing runs.
import { randomBytes } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** Where the picked lists live, apart from the owner's own folders. */
export const PICKED_DIR = ".supervisor/requirements/studio-picked";

/** The most items one start may name: what the Runs tab reads of one plan doc (`parsePlanDoc`). */
export const MAX_PICKED = 200;

/** A picked list's own name: written by `writePickedList` alone, so removing one never touches a file the owner wrote. */
const PICKED_NAME = /^_BACKLOG-\d{4}-\d{2}-\d{2}-\d{6}-picked-[0-9a-f]{8}\.md$/;

/** "1 requirement" / "3 requirements". */
export const requirementsWords = (n: number): string => `${n} ${n === 1 ? "requirement" : "requirements"}`;

/**
 * The list's text, in the shape `/automate --backlog` reads: an index document whose checklist comes last. `plan`
 * (D293): the plan doc these items are the rest of; absent for items the owner ticked. Pure.
 */
export function pickedListText(items: readonly string[], at: Date, plan?: string): string {
  return [
    `# ${requirementsWords(items.length)} ${plan === undefined ? "picked in Studio" : "left to start from a plan"}, ${at.toISOString().slice(0, 16).replace("T", " ")} UTC`,
    "",
    "## Status: done (index document: nothing to implement)",
    "",
    "## Why now",
    plan === undefined
      ? "The owner ticked these on the Requirements tab and started a run of exactly them."
      : `A start from ${plan}, without the items that are done or in another run.`,
    "",
    "## Checklist",
    ...items.map((i) => `- [ ] ${i}`),
    "",
  ].join("\n");
}

/** `checkout/PICKED_DIR`, made when missing. Throws when a level is not a real folder (a symlink could lead anywhere). */
function pickedDir(checkout: string): string {
  let dir = realpathSync(checkout);
  for (const part of PICKED_DIR.split("/")) {
    dir = join(dir, part);
    try {
      mkdirSync(dir);
    } catch (err) {
      if ((err as { code?: unknown }).code !== "EEXIST") throw err;
    }
    if (!lstatSync(dir).isDirectory()) throw new Error(`${part} is not a folder`);
  }
  return dir;
}

/** Write the list of `items` in `checkout` and answer its path as the queue carries it. Never overwrites a file. Throws when it can't. */
export function writePickedList(checkout: string, items: readonly string[], at: Date, plan?: string): string {
  const dir = pickedDir(checkout);
  const stamp = at.toISOString().slice(0, 19).replace("T", "-").replace(/:/g, "");
  const name = `_BACKLOG-${stamp}-picked-${randomBytes(4).toString("hex")}.md`;
  const tmp = join(dir, `${name}.tmp`);
  writeFileSync(tmp, pickedListText(items, at, plan), { flag: "wx", mode: 0o600 });
  try {
    // A hard link from a finished file: a crash never leaves half a list under the real name.
    linkSync(tmp, join(dir, name));
  } finally {
    unlinkSync(tmp);
  }
  return resolve(checkout, PICKED_DIR, name);
}

/** Take away the list at `path` when it is one `writePickedList` wrote in `checkout`; any other path is left alone. Never throws. */
export function removePickedList(checkout: string, path: string | null): void {
  if (path === null) return;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (!PICKED_NAME.test(name) || path !== resolve(checkout, PICKED_DIR, name)) return;
  try {
    if (lstatSync(path).isFile()) unlinkSync(path);
  } catch {
    // Already gone, or not removable: it then shows as a plan the owner can start again.
  }
}
