// D186 (2026-12-24, owner; amends D170): the kernel's part of "a run's finished check-off beats a saved board that still
// says open". The app joins each plan item to the saved board, so the kernel must hand it the right check-off, on the
// Automate runs page and on the Requirements tab, and count a Start's items the same way:
// - `run_check` is the run's own row, never a leftover run file of a lane that was put off (`…-L9`, unchecked) whose
//   parent run has since finished the item in another lane;
// - the Requirements tab's plan items carry the same facts as the Automate runs page's;
// - a page start counts and adds only items that are not already finished.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAutomateHistory } from "../src/automate/run-history.js";
import { openItemCount, startItemPaths } from "../src/automate/run-flags.js";
import { requirementsView } from "../src/loomwright/requirements.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-202218";
const DIR = ".supervisor/requirements/archive-gaps-2026-12-21";
const PLAN = `${DIR}/_BACKLOG-2026-12-21-231606-archive-gaps-market-p1s.md`;
const P = [`${DIR}/2026-12-21-231601-risk.md`, `${DIR}/2026-12-21-231602-pins.md`, `${DIR}/2026-12-21-231603-diff.md`] as const;

let tmp: string;
let ws: string;

function write(rel: string, text: string): void {
  mkdirSync(join(ws, rel, ".."), { recursive: true });
  writeFileSync(join(ws, rel), text);
}
const runFile = (id: string, queue: readonly string[], status = "running"): void =>
  write(`.supervisor/automate/${id}.md`, `# Automate Run: x\n## Status: ${status}\n## Run Config\n- parallel: 5\n## Queue\n${queue.join("\n")}\n## Current\n## Progress\n`);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "d186-"));
  ws = makeCheckout(tmp, "loomwright", "https://github.com/o/r.git");
  write(PLAN, `# Archive gaps\n\n## Status: pending\n\n## Checklist\n${P.map((p) => `- [ ] ${p}`).join("\n")}\n`);
  write(P[0], "# a\n\n## Status: done\n");
  for (const p of P.slice(1)) write(p, "# b\n\n## Status: pending\n");
  runFile(RUN, [`- [x] ${P[0]}`, `- [ ] ${P[1]}`, `- [ ] ${P[2]}`]);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const FACTS = [
  { path: P[0], checked: false, run_check: "done", run_checked_in: RUN, status: "done", queued_in: null },
  { path: P[1], checked: false, run_check: "open", run_checked_in: RUN, status: "open", queued_in: RUN },
  { path: P[2], checked: false, run_check: "open", run_checked_in: RUN, status: "open", queued_in: RUN },
];

function planItems(): unknown {
  const h = readAutomateHistory(ws, 0, 50);
  if (!h.ok) throw new Error("unreadable");
  return h.plans.find((p) => p.path === PLAN)?.items;
}

describe("a plan item's check-off (`run_check`)", () => {
  it("the live case", () => expect(planItems()).toEqual(FACTS));

  it("a put-off lane's leftover run file never hides that its parent run finished the item", () => {
    runFile(`${RUN}-L9`, [`- [ ] ${P[0]}`], "paused");
    expect(planItems()).toEqual(FACTS);
  });

  it("a lane whose parent run file is gone still counts", () => {
    rmSync(join(ws, `.supervisor/automate/${RUN}.md`));
    runFile(`${RUN}-L28`, [`- [x] ${P[0]}`], "done");
    expect(planItems()).toMatchObject([{ run_check: "done" }, { run_check: null }, { run_check: null }]);
  });
});

it("the Requirements tab's plan items carry the same facts", () => {
  const store = new Store({ dataDir: join(tmp, "data") });
  try {
    const v = requirementsView(store, { id: 3, path: ws, repo: null });
    expect(v.plans.find((p) => p.path === PLAN)?.plan_items).toEqual(FACTS);
  } finally {
    store.close();
  }
});

describe("a page start's items", () => {
  it("leaves out an unticked item whose own file is stamped done or abandoned", () => {
    const items = [{ path: "a", checked: false, status: "done" as const }, { path: "b", checked: false, status: "open" as const }, { path: "c", checked: true, status: "open" as const }, { path: "d", checked: false, status: "abandoned" as const }, { path: "e", checked: false }];
    expect(startItemPaths(items)).toEqual(["b", "e"]);
    expect(openItemCount(items)).toBe(2);
  });

  it("a plan with every unticked item finished still names them, so its start reads `already`, never a second run", () => {
    expect(startItemPaths([{ path: "a", checked: false, status: "done" }, { path: "b", checked: true, status: "done" }])).toEqual(["a"]);
  });
});
