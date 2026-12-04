// Studio's item-status reader (`ownItemStatus` / the lc-9 folder backlogs in `src/automate/run-history.ts`) against
// Loomwright's one status reader, `automate-helpers.sh item-state`. Studio reads the meta branch, which Loomwright's
// reader never does, so Studio keeps its own copy of the stamp rules; this test is what stops that copy drifting.
//   - Pinned (always runs, CI too): `fixtures/loomwright/item-status-18.7.1.json` is item-state's real answer for every
//     file in `item-status-files.json` that Loomwright counts as an item, captured from 18.7.1 by `capture-item-status.sh`.
//     Studio's answer must hold the same items, so the skip list (`00-*`, `_*`, `README*`, `operator-run/`) is pinned too.
//   - Live (runs where a Loomwright install is found): the same capture against the newest install (or
//     `LOOMWRIGHT_INSTALL`), so a Loomwright that reads a rule differently fails here before the board shows it.
//     Recapture the pinned file when Loomwright changes a rule; an install older than the pinned version fails too
//     (18.3.0 still read fenced first status lines), which says that install needs updating.
// Studio has no PR, run or lane evidence for a single file, so two answers are compared after one mapping each:
// item-state's `unknown` from `merged-PR lookup unverified` on a pending/ready line is Studio's `open` (the capture's
// repo has no remote, so GitHub always reads unverified there), and its `no status line` is Studio's null.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readAutomateHistory } from "../src/automate/run-history.js";

const FIXTURES = join(__dirname, "fixtures", "loomwright");
const FILES = JSON.parse(readFileSync(join(FIXTURES, "item-status-files.json"), "utf8")) as Record<string, string>;
const PINNED = JSON.parse(readFileSync(join(FIXTURES, "item-status-18.7.1.json"), "utf8")) as {
  plugin_version: string;
  items: Record<string, { state: string; evidence: string }>;
};

/** item-state's answer as Studio would give it for the same file (see the header). */
function asStudio(answer: { state: string; evidence: string }): string | null {
  if (answer.state === "unknown" && answer.evidence.startsWith("no status line")) return null;
  const unverified = / \(merged-PR lookup unverified\)$/;
  if (answer.state === "unknown" && unverified.test(answer.evidence)) {
    const line = answer.evidence.replace(unverified, "").replace(/^parked into [^:]+: /, "");
    if (/^## Status:\s*(pending|ready)([^A-Za-z0-9_-]|$)/.test(line)) return "open";
  }
  return answer.state;
}

/** Whether version `a` (`x.y.z`) is older than `b`; anything that is not `x.y.z` is never older. */
function olderThan(a: string, b: string): boolean {
  const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
  if (x.length !== 3 || y.length !== 3 || [...x, ...y].some((n) => Number.isNaN(n))) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] as number) < (y[i] as number);
  return false;
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Studio's status for every fixture file, read as folder backlogs from a checkout holding them. */
function studioStatuses(): Record<string, string | null> {
  const ws = mkdtempSync(join(tmpdir(), "item-status-parity-"));
  dirs.push(ws);
  for (const [path, text] of Object.entries(FILES)) {
    const file = join(ws, ".supervisor", "requirements", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const read = readAutomateHistory(ws, 0, 50);
  if (!read.ok) throw new Error(read.reason);
  const out: Record<string, string | null> = {};
  for (const plan of read.plans) for (const item of plan.items) out[item.path.replace(/^\.supervisor\/requirements\//, "")] = item.status ?? null;
  return out;
}

const expected = (items: Record<string, { state: string; evidence: string }>): Record<string, string | null> =>
  Object.fromEntries(Object.entries(items).map(([k, v]) => [k, asStudio(v)]));

describe("item status parity with Loomwright's item-state", () => {
  it(`agrees with Loomwright ${PINNED.plugin_version} on every pinned fixture file`, () => {
    // The capture holds only what Loomwright counts as an item, so this also pins the skip list (`isNotAnItem`).
    expect(Object.keys(FILES).filter((k) => !(k in PINNED.items)).sort()).toEqual(["a/00-overview.md", "a/README.md", "a/_notes.md", "a/operator-run/01-walk.md", "operator-run/02-x.md"]);
    expect(studioStatuses()).toEqual(expected(PINNED.items));
  });

  /** The newest Loomwright install under the plugin cache, else undefined. */
  const install = ((): string | undefined => {
    const fromEnv = process.env.LOOMWRIGHT_INSTALL;
    if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
    const cache = join(homedir(), ".claude", "plugins", "cache");
    const found: string[] = [];
    try {
      for (const market of readdirSync(cache)) {
        const lw = join(cache, market, "loomwright");
        if (existsSync(lw)) for (const v of readdirSync(lw)) if (/^\d+\.\d+\.\d+$/.test(v)) found.push(join(lw, v));
      }
    } catch {
      return undefined;
    }
    const key = (p: string): number[] => (p.split("/").pop() ?? "").split(".").map(Number);
    found.sort((a, b) => {
      const [x, y] = [key(a), key(b)];
      for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
      return 0;
    });
    return found.pop();
  })();

  it.skipIf(install === undefined || !existsSync(join(install ?? "", "scripts", "automate-helpers.sh")))(
    `agrees with the installed Loomwright (${install ?? "none found"}) on the same files`,
    () => {
      const have = (install as string).split("/").pop() ?? "";
      if (olderThan(have, PINNED.plugin_version)) {
        throw new Error(`the installed Loomwright ${have} is older than the pinned ${PINNED.plugin_version}, whose rules Studio follows: update the plugin (or set LOOMWRIGHT_INSTALL to a newer one)`);
      }
      const out = execFileSync("bash", [join(FIXTURES, "capture-item-status.sh"), join(FIXTURES, "item-status-files.json"), install as string], { encoding: "utf8", timeout: 120_000 });
      expect(studioStatuses()).toEqual(expected(JSON.parse(out) as Record<string, { state: string; evidence: string }>));
    },
    150_000,
  );
});
