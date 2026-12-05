// The installed Loomwright has a cockpit. A Loomwright whose `capabilities.json` declares no cockpit gets its reports,
// actions, setup and signals only from the pinned table for its EXACT version (D53), so upgrading the plugin to a
// version with no pinned row silently empties Studio's cockpit (2026-12-05: 18.7.1 resolved 0 reports, 0 actions, 0
// signals and 0 of 22 command effects until this repo pinned it). CI has no install, so this runs only where one is
// found (the newest under the plugin cache, or `LOOMWRIGHT_INSTALL`): an upgrade fails here on the next local test run.
// The fix is a pinned row checked against the new install (see `docs/evidence/pin-loomwright-18.7.1.md` for the
// checks), or a Loomwright that declares `cockpit` in its own contract.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { readLoomwrightContract } from "../src/loomwright/contract.js";

/** The newest Loomwright install under the plugin cache (or `LOOMWRIGHT_INSTALL`), else undefined. */
function newestInstall(): string | undefined {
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
}

const install = newestInstall();

describe("the installed Loomwright's cockpit", () => {
  it.skipIf(install === undefined || !existsSync(join(install ?? "", "capabilities.json")))(`resolves reports and command effects for ${install ?? "no install found"}`, () => {
    const cockpit = resolveCockpitContract(readLoomwrightContract(install as string));
    const hint = `Loomwright ${cockpit.plugin_version} declares no cockpit and has no pinned row: pin it in PINNED_COCKPIT_CONTRACTS, PINNED_SETUP_STATUS and HOST_MODE_UNSAFE_REPORTS after checking it against the last pinned version`;
    expect(cockpit.reports.length, hint).toBeGreaterThan(0);
    expect(cockpit.commands.filter((c) => c.effect === null).map((c) => c.name), hint).toEqual([]);
  });
});
