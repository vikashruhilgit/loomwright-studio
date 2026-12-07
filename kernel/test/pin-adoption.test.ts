// Catch-up (the Loomwright page's Catch up button): adopt a pin entry only when its script bytes still match the
// newest pinned version, write that choice where the owner can read it, and leave a changed script out.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { PINNED_SETUP_STATUS } from "../src/loomwright/readiness.js";
import { CATCH_UP_SOURCE, PIN_CATCH_UP_FROM, PIN_SCRIPT_SHA256, applyCatchUp, catchUpView, planCatchUp, resolveInstallCockpit } from "../src/loomwright/pin-adoption.js";
import type { CatchUpPlan } from "../src/loomwright/pin-adoption.js";

const HASH = "abc";
const OPEN: CatchUpPlan["effects"] = "unread";
const NONE = { reports: false, actions: false, signals: false, setup: false };

const expectedOf = (hash: string): Record<string, string> =>
  Object.fromEntries(CATCH_UP_SOURCE.flatMap((entry) => (entry.script === null ? [] : [[entry.script, hash]])));

function plan(over: Partial<Parameters<typeof planCatchUp>[0]> = {}): CatchUpPlan {
  return planCatchUp({
    pluginVersion: "18.11.0",
    declared: NONE,
    effects: OPEN,
    entries: CATCH_UP_SOURCE,
    sha256: () => HASH,
    expectedSha256: expectedOf(HASH),
    already: new Set(),
    ...over,
  });
}

describe("planCatchUp", () => {
  it("adopts every entry whose script matches, and leaves a changed script and the signals that read it", () => {
    const matched = plan();
    expect(matched.from_version).toBe(PIN_CATCH_UP_FROM);
    expect(matched.withheld).toEqual([]);
    expect(matched.pending.map((item) => `${item.kind}:${item.name}`)).toEqual(CATCH_UP_SOURCE.map((entry) => `${entry.kind}:${entry.name}`));

    const differ = plan({ sha256: (script) => (script === "scripts/automate-helpers.sh" ? "other" : HASH) });
    expect(differ.withheld.map((item) => item.name)).toEqual(["backlog", "backlog-stale-runs", "backlog-unknown", "backlog-follow-up"]);
    expect(differ.pending.map((item) => item.name)).not.toContain("backlog");
    expect(differ.pending.map((item) => item.name)).toContain("janitor");
    expect(differ.pending.find((item) => item.name === "providers")?.reason).toBe(`Loomwright ${PIN_CATCH_UP_FROM} does not run it`);
  });

  it("an exact pin, and a contract that declares every section, has nothing to catch up", () => {
    expect(plan({ pluginVersion: "18.7.1" }).from_version).toBeNull();
    expect(plan({ declared: { reports: true, actions: true, signals: true, setup: true } }).from_version).toBeNull();
  });

  it("an entry already verified is adoptable and not pending", () => {
    const again = plan({ already: new Set(["report:janitor"]) });
    expect(again.pending.map((item) => item.name)).not.toContain("janitor");
    expect(again.adoptable.map((item) => item.name)).toContain("janitor");
  });
});

describe("the source table", () => {
  it("names the same reports, action, signals and setup scripts as the 18.7.1 pin", () => {
    const pin = resolveCockpitContract({ plugin_version: PIN_CATCH_UP_FROM, commands: [] });
    const of = (kind: (typeof CATCH_UP_SOURCE)[number]["kind"]): (typeof CATCH_UP_SOURCE)[number][] => CATCH_UP_SOURCE.filter((entry) => entry.kind === kind);
    expect(of("report").map((entry) => [entry.name, entry.script])).toEqual(pin.reports.map((report) => [report.name, report.script]));
    expect(of("action").map((entry) => [entry.name, entry.script, entry.report])).toEqual(pin.actions.map((action) => [action.name, action.script, action.report]));
    expect(of("signal").map((entry) => [entry.name, entry.report])).toEqual(pin.signals.map((signal) => [signal.id, signal.report]));
    const setup = PINNED_SETUP_STATUS[PIN_CATCH_UP_FROM] ?? [];
    expect(of("setup").map((entry) => [entry.name, entry.script])).toEqual(setup.map((module) => [module.module, module.script]));
    const scripts = [...new Set(CATCH_UP_SOURCE.flatMap((entry) => (entry.script === null ? [] : [entry.script])))].sort();
    expect(Object.keys(PIN_SCRIPT_SHA256).sort()).toEqual(scripts);
  });
});

describe("the adoption file", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("adopts a matching script and drops it when the bytes change, without copying command effects", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "studio-catch-up-"));
    const install = mkdtempSync(join(tmpdir(), "studio-lw-"));
    dirs.push(dataDir, install);
    const body = "janitor\n";
    mkdirSync(join(install, "scripts"));
    writeFileSync(join(install, "scripts", "janitor-report.sh"), body);
    const expected = { "scripts/janitor-report.sh": createHash("sha256").update(body).digest("hex") };
    const contract = { plugin_version: "18.11.0", commands: [] };
    const wrote = applyCatchUp(dataDir, contract, install, new Date("2026-12-07T00:00:00.000Z"), expected);
    expect(wrote.pending).toEqual([]);
    expect(wrote.adoptable.map((item) => `${item.kind}:${item.name}`)).toEqual(["report:janitor", "action:janitor-act", "signal:janitor-actionable", "setup:providers"]);

    const cockpit = resolveInstallCockpit(contract, install, dataDir, expected);
    expect(cockpit.plugin_version).toBe("18.11.0");
    expect(cockpit.reports.map((report) => report.name)).toEqual(["janitor"]);
    expect(cockpit.actions.map((action) => action.name)).toEqual(["janitor-act"]);
    expect(cockpit.signals.map((signal) => signal.id)).toEqual(["janitor-actionable"]);
    expect(cockpit.commands).toEqual([]);

    writeFileSync(join(install, "scripts", "janitor-report.sh"), "changed\n");
    const drifted = resolveInstallCockpit(contract, install, dataDir, expected);
    expect(drifted.reports).toEqual([]);
    expect(drifted.actions).toEqual([]);
    expect(drifted.signals).toEqual([]);
    expect(catchUpView(null, null, dataDir).plugin_version).toBeNull();
  });
});
