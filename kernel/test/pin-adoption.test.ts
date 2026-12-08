// Catch-up (the Loomwright page's Catch up button): adopt a pin entry only when its script bytes still match the
// newest pinned version, write that choice where the owner can read it, and leave a changed script out.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loomwrightSummaryOf } from "../src/brain/context.js";
import { resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { PINNED_SETUP_STATUS } from "../src/loomwright/readiness.js";
import { CATCH_UP_SOURCE, PIN_CATCH_UP_FROM, PIN_SCRIPT_CLOSURE, PIN_SCRIPT_SHA256, applyCatchUp, catchUpView, closureSha256, planCatchUp, resolveInstallCockpit } from "../src/loomwright/pin-adoption.js";
import type { CatchUpPlan } from "../src/loomwright/pin-adoption.js";

const sha = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");
const HASH = "abc";
const OPEN: CatchUpPlan["effects"] = "unread";
const NONE = { reports: false, actions: false, signals: false, setup: false };
/** A Loomwright newer than every pin, so catch-up applies to it. */
const UNPINNED = "99.0.0";

const expectedOf = (hash: string): Record<string, string> =>
  Object.fromEntries(CATCH_UP_SOURCE.flatMap((entry) => (entry.script === null ? [] : [[entry.script, hash]])));

function plan(over: Partial<Parameters<typeof planCatchUp>[0]> = {}): CatchUpPlan {
  return planCatchUp({
    pluginVersion: UNPINNED,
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
    expect(plan({ pluginVersion: PIN_CATCH_UP_FROM }).from_version).toBeNull();
    expect(plan({ declared: { reports: true, actions: true, signals: true, setup: true } }).from_version).toBeNull();
  });

  it("an entry already verified is adoptable and not pending", () => {
    const again = plan({ already: new Set(["report:janitor"]) });
    expect(again.pending.map((item) => item.name)).not.toContain("janitor");
    expect(again.adoptable.map((item) => item.name)).toContain("janitor");
  });
});

describe("the source table", () => {
  it("names the same reports, action, signals and setup scripts as the catch-up source pin", () => {
    const pin = resolveCockpitContract({ plugin_version: PIN_CATCH_UP_FROM, commands: [] });
    const of = (kind: (typeof CATCH_UP_SOURCE)[number]["kind"]): (typeof CATCH_UP_SOURCE)[number][] => CATCH_UP_SOURCE.filter((entry) => entry.kind === kind);
    expect(of("report").map((entry) => [entry.name, entry.script])).toEqual(pin.reports.map((report) => [report.name, report.script]));
    expect(of("action").map((entry) => [entry.name, entry.script, entry.report])).toEqual(pin.actions.map((action) => [action.name, action.script, action.report]));
    expect(of("signal").map((entry) => [entry.name, entry.report])).toEqual(pin.signals.map((signal) => [signal.id, signal.report]));
    const setup = PINNED_SETUP_STATUS[PIN_CATCH_UP_FROM] ?? [];
    expect(of("setup").map((entry) => [entry.name, entry.script])).toEqual(setup.map((module) => [module.module, module.script]));
    const scripts = [...new Set(CATCH_UP_SOURCE.flatMap((entry) => (entry.script === null ? [] : [entry.script])))].sort();
    expect(Object.keys(PIN_SCRIPT_SHA256).sort()).toEqual(scripts);
    expect(Object.keys(PIN_SCRIPT_CLOSURE).sort()).toEqual(scripts);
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
    // The digest format, written out: one `<path>\0<sha256>\n` line per file, sorted, hashed.
    const expected = { sha256: { "scripts/janitor-report.sh": sha(`scripts/janitor-report.sh\0${sha(body)}\n`) }, closure: {} };
    const contract = { plugin_version: UNPINNED, commands: [] };
    const wrote = applyCatchUp(dataDir, contract, install, new Date("2026-12-07T00:00:00.000Z"), expected);
    expect(wrote.pending).toEqual([]);
    expect(wrote.adoptable.map((item) => `${item.kind}:${item.name}`)).toEqual(["report:janitor", "action:janitor-act", "signal:janitor-actionable", "setup:providers"]);

    const cockpit = resolveInstallCockpit(contract, install, dataDir, expected);
    expect(cockpit.plugin_version).toBe(UNPINNED);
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

describe("what a pinned script runs", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  // A janitor that runs a helper and loads modules from a folder, as 18.7.1's does.
  function install(): { readonly root: string; readonly pin: { sha256: Record<string, string>; closure: Record<string, readonly string[]> } } {
    const root = mkdtempSync(join(tmpdir(), "studio-lw-closure-"));
    dirs.push(root);
    mkdirSync(join(root, "scripts", "automate-helpers.d"), { recursive: true });
    writeFileSync(join(root, "scripts", "janitor-report.sh"), 'bash "$HERE/automate-helpers.sh" lane-status\n');
    writeFileSync(join(root, "scripts", "automate-helpers.sh"), '. "$HERE/automate-helpers.d/$1.sh"\n');
    writeFileSync(join(root, "scripts", "automate-helpers.d", "lanes.sh"), "lanes\n");
    const closure = { "scripts/janitor-report.sh": ["scripts/automate-helpers.sh", "scripts/automate-helpers.d/"] };
    const digest = closureSha256(root, "scripts/janitor-report.sh", closure);
    expect(digest).not.toBeNull();
    return { root, pin: { sha256: { "scripts/janitor-report.sh": digest ?? "" }, closure } };
  }

  const contract = { plugin_version: UNPINNED, commands: [] };

  it("withholds the janitor and its action when a script it runs changed, though its own bytes did not (#383)", () => {
    const { root, pin } = install();
    const dataDir = mkdtempSync(join(tmpdir(), "studio-catch-up-"));
    dirs.push(dataDir);
    expect(applyCatchUp(dataDir, contract, root, new Date("2026-12-08T00:00:00.000Z"), pin).adoptable.map((i) => i.name)).toContain("janitor-act");
    writeFileSync(join(root, "scripts", "automate-helpers.sh"), '. "$HERE/automate-helpers.d/$1.sh" --changed\n');
    const drifted = resolveInstallCockpit(contract, root, dataDir, pin);
    expect(drifted.reports).toEqual([]);
    expect(drifted.actions).toEqual([]);
    const plan = catchUpView(contract, root, dataDir);
    expect(plan.withheld.map((i) => i.name)).toContain("janitor-act");
  });

  it("counts a module added to, or removed from, a folder the script loads by name", () => {
    const { root, pin } = install();
    const before = closureSha256(root, "scripts/janitor-report.sh", pin.closure);
    writeFileSync(join(root, "scripts", "automate-helpers.d", "new.sh"), "new\n");
    expect(closureSha256(root, "scripts/janitor-report.sh", pin.closure)).not.toBe(before);
    rmSync(join(root, "scripts", "automate-helpers.d", "new.sh"));
    expect(closureSha256(root, "scripts/janitor-report.sh", pin.closure)).toBe(before);
    rmSync(join(root, "scripts", "automate-helpers.d", "lanes.sh"));
    expect(closureSha256(root, "scripts/janitor-report.sh", pin.closure)).not.toBe(before);
  });

  it("a missing script it runs, or one that links out of the install, has no digest", () => {
    const { root, pin } = install();
    const outside = mkdtempSync(join(tmpdir(), "studio-lw-outside-"));
    dirs.push(outside);
    writeFileSync(join(outside, "evil.sh"), "lanes\n");
    rmSync(join(root, "scripts", "automate-helpers.d", "lanes.sh"));
    symlinkSync(join(outside, "evil.sh"), join(root, "scripts", "automate-helpers.d", "lanes.sh"));
    expect(closureSha256(root, "scripts/janitor-report.sh", pin.closure)).toBeNull();
    rmSync(join(root, "scripts", "automate-helpers.sh"));
    expect(closureSha256(root, "scripts/janitor-report.sh", pin.closure)).toBeNull();
  });
});

// The pinned closures and digests, re-derived from the real install of the catch-up source pin when it is on this
// machine (CI has none).
// A script names what it runs by path (`$HERE/x.sh`, `$dir/x.d/$1.sh`); a bare name in prose or a comment runs nothing.
describe(`the ${PIN_CATCH_UP_FROM} pin, against the installed ${PIN_CATCH_UP_FROM}`, () => {
  const root = join(homedir(), ".claude", "plugins", "cache", "atelier", "loomwright");
  const pinned = join(root, PIN_CATCH_UP_FROM);
  const present = existsSync(join(pinned, "scripts"));

  function scan(installPath: string, entry: string): string[] {
    const names = new Set(readdirSync(join(installPath, "scripts")));
    const seen = new Set<string>();
    const queue = [entry];
    while (queue.length > 0) {
      const rel = queue.shift() ?? "";
      if (seen.has(rel)) continue;
      seen.add(rel);
      const files = rel.endsWith("/") ? readdirSync(join(installPath, rel), { recursive: true }).map(String).filter((f) => !statSync(join(installPath, rel, f)).isDirectory()).map((f) => `${rel}${f}`) : [rel];
      for (const file of files) {
        const code = readFileSync(join(installPath, file), "utf8").split("\n").filter((line) => !/^\s*#/.test(line)).map((line) => line.replace(/\s#\s.*$/, "")).join("\n");
        for (const match of code.matchAll(/(?<=\/)[A-Za-z0-9][A-Za-z0-9_-]*\.(?:sh|py|d)\b/g)) {
          const name = match[0];
          if (name.startsWith("test-") || !names.has(name)) continue;
          queue.push(statSync(join(installPath, "scripts", name)).isDirectory() ? `scripts/${name}/` : `scripts/${name}`);
        }
      }
    }
    return [...seen].filter((path) => path !== entry).sort();
  }

  it.skipIf(!present)("each closure is what the script runs, and each digest matches", () => {
    for (const script of Object.keys(PIN_SCRIPT_SHA256)) {
      expect([...(PIN_SCRIPT_CLOSURE[script] ?? [])].sort(), script).toEqual(scan(pinned, script));
      expect(closureSha256(pinned, script), script).toBe(PIN_SCRIPT_SHA256[script]);
    }
  });

  // 18.7.1 stands in for a newer version whose helpers changed: its janitor helpers differ from the catch-up source pin (`PIN_CATCH_UP_FROM`) while
  // machine-load is byte-identical, the same split #383 found going the other way.
  const older = join(root, "18.7.1");
  const hasOlder = present && existsSync(join(older, "scripts"));

  /** An install with 18.7.1's pinned scripts whose contract says `UNPINNED`, so no exact pin applies to it. */
  function relabelledOlder(): string {
    const dir = mkdtempSync(join(tmpdir(), "studio-lw-unpinned-"));
    const contract = JSON.parse(readFileSync(join(older, "capabilities.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(dir, "capabilities.json"), JSON.stringify({ ...contract, plugin_version: UNPINNED }));
    for (const [script, members] of Object.entries(PIN_SCRIPT_CLOSURE)) {
      for (const rel of [script, ...members]) cpSync(join(older, rel), join(dir, rel), { recursive: true });
    }
    return dir;
  }

  it.skipIf(!hasOlder)("an install whose janitor helpers differ keeps the janitor out", () => {
    expect(closureSha256(older, "scripts/janitor-report.sh")).not.toBe(PIN_SCRIPT_SHA256["scripts/janitor-report.sh"]);
    expect(closureSha256(older, "scripts/machine-load.sh")).toBe(PIN_SCRIPT_SHA256["scripts/machine-load.sh"]);
  });

  it.skipIf(!hasOlder)("after Catch up on an unpinned version, Wright's guide gets the adopted reports the page shows (#383)", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "studio-catch-up-wright-"));
    const installPath = relabelledOlder();
    try {
      const status = () => ({ status: "ok" as const, install_path: installPath, plugin_version: UNPINNED, contract_schema_version: 1, host_switch: true });
      const before = loomwrightSummaryOf(status, dataDir);
      const contract = { plugin_version: UNPINNED, commands: [] };
      applyCatchUp(dataDir, contract, installPath, new Date("2026-12-08T00:00:00.000Z"));
      const after = loomwrightSummaryOf(status, dataDir);
      const reports = (summary: typeof after): string[] => (summary.ok ? (summary.cockpit?.reports ?? []).map((r) => r.name) : []);
      expect(reports(before)).not.toContain("machine-load");
      expect(reports(after)).toContain("machine-load");
      expect(reports(after)).not.toContain("janitor");
      expect(reports(after)).toEqual(resolveInstallCockpit(contract, installPath, dataDir).reports.map((r) => r.name));
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(installPath, { recursive: true, force: true });
    }
  });
});
