// D104: what an update says about the new version's cockpit comes from that install's own contract, not only from
// Studio's hand-pinned table. Live case, 2026-12-14T16:38:14Z: an unattended update (D66) installed 18.19.0 → 18.20.0,
// whose `capabilities.json` declares every command's effect and its reports, actions and signals. Notification 401
// still said "Studio has no cockpit pin for 18.20.0 … every Loomwright command counts as outward until one is
// written", because the update asked only `isExactCockpitPin` (newest key 18.11.4). Session policy already read the
// declared effects (session 602 ran convert and wave-build on 18.20.0 with `allow` at 17:00Z), so the notice was false.
//
// What does not change: session policy (still `resolveCockpitContract` over the install's contract), and a version
// whose contract declares nothing that Studio pins none for still reads every command as outward, and says so.
// Every test stubs the runner: the real `claude plugin` commands never run here.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunStateRead } from "../src/automate/run-state.js";
import {
  MARKETPLACE_UPDATE_ARGS,
  UPDATE_NOTIFICATION_SOURCE,
  cockpitLine,
  installCockpitOf,
  pluginUpdateView,
  resetPluginUpdateForTests,
  setUnattendedUpdate,
  startPluginUpdate,
  unattendedUpdateDue,
} from "../src/loomwright/plugin-update.js";
import type { PluginUpdateDeps, StepRun, UnattendedDeps, UpdateRunner } from "../src/loomwright/plugin-update.js";
import { applyCatchUp } from "../src/loomwright/pin-adoption.js";
import type { PinHashes } from "../src/loomwright/pin-adoption.js";
import { Store } from "../src/store/store.js";

const T0 = new Date("2026-12-14T16:38:00.000Z");
const IDLE: RunStateRead = { ok: true, runs: [], lock: { held: false, pid: null } };
const OK: StepRun = { exit: 0, signal: null, timed_out: false, spawn_error: null, output: "ok" };
const BIN = "/fake/bin/claude";
const FULL = JSON.parse(readFileSync(join(__dirname, "fixtures/loomwright/capabilities-cockpit-full.json"), "utf8")) as Record<string, unknown>;
const BARE = JSON.parse(readFileSync(join(__dirname, "fixtures/loomwright/capabilities.json"), "utf8")) as Record<string, unknown>;

let tmp: string;
let store: Store;
let installedFile: string;
let marketFile: string;

const installDir = (version: string): string => join(tmp, "cache", version);

/** An install folder whose contract is `contract` at `version` (or no contract at all). */
function writeInstall(version: string, contract: Record<string, unknown> | null): void {
  mkdirSync(installDir(version), { recursive: true });
  if (contract !== null) writeFileSync(join(installDir(version), "capabilities.json"), JSON.stringify({ ...contract, plugin_version: version }));
}
function writeInstalled(version: string): void {
  writeFileSync(installedFile, JSON.stringify({ version: 2, plugins: { "loomwright@atelier": [{ scope: "user", installPath: installDir(version), version }] } }));
}
function writeMarket(version: string): void {
  writeFileSync(marketFile, JSON.stringify({ name: "atelier", plugins: [{ name: "loomwright", source: "./loomwright", version }] }));
}
function stub(offer: string): UpdateRunner {
  return async (_file, args) => {
    if (args.join(" ") === MARKETPLACE_UPDATE_ARGS.join(" ")) writeMarket(offer);
    else writeInstalled(offer);
    return OK;
  };
}

function deps(over: Partial<UnattendedDeps> = {}): UnattendedDeps {
  return {
    store,
    now: () => T0,
    workspaces: () => [],
    homeDir: () => tmp,
    env: { PATH: "/fake/bin", HOME: tmp },
    isExecutable: (p) => p === BIN,
    readRunState: () => IDLE,
    killSwitchEngaged: () => false,
    paused: () => false,
    installedPluginsPath: installedFile,
    marketplacePath: marketFile,
    runner: stub("18.20.0"),
    checkVersionNow: () => null,
    ...over,
  };
}

const notifications = (): { title: string; body: string }[] =>
  store.prepare<[string], { title: string; body: string }>("SELECT title, body FROM notifications WHERE source = ? ORDER BY id").all(UPDATE_NOTIFICATION_SOURCE);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "lw-d104-"));
  installedFile = join(tmp, "installed_plugins.json");
  marketFile = join(tmp, "marketplace.json");
  writeInstall("18.19.0", FULL);
  writeInstalled("18.19.0");
  writeMarket("18.19.0");
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  resetPluginUpdateForTests(store);
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the live case: an unattended update to a version that declares its own cockpit", () => {
  it("does not tell the owner every command counts as outward when the new contract declares the effects", async () => {
    writeInstall("18.20.0", FULL);
    setUnattendedUpdate(store, true, T0);
    writeMarket("18.20.0");
    const due = unattendedUpdateDue(deps());
    if (due.kind !== "started") throw new Error(JSON.stringify(due));
    const run = await due.done;
    expect(run).toMatchObject({ state: "updated", before: "18.19.0", after: "18.20.0", pinned: true, cockpit: { effects: "declared", sections: "declared" } });
    const [n] = notifications();
    expect(n?.body).not.toContain("no cockpit pin");
    expect(n?.body).not.toContain("counts as outward");
    expect(n?.body).toContain("Loomwright 18.20.0 declares its own command effects and cockpit");
  });

  it("the page reads the installed version's contract the same way", () => {
    expect(pluginUpdateView(deps() as PluginUpdateDeps)).toMatchObject({ installed: { version: "18.19.0" }, installed_pinned: true, installed_cockpit: { effects: "declared", sections: "declared" } });
  });
});

describe("what still reads outward", () => {
  it("a new version whose contract declares nothing, and that Studio pins none for, still says every command counts as outward", async () => {
    writeInstall("18.20.0", BARE);
    const started = startPluginUpdate(deps(), { by: "owner" });
    if (!started.ok) throw new Error(started.message);
    const run = await started.done;
    expect(run).toMatchObject({ state: "updated", after: "18.20.0", pinned: false, cockpit: { effects: "unread", sections: "unchecked" } });
  });

  it("an install with no readable contract falls back to the pin table only", () => {
    writeInstall("18.20.0", null);
    expect(installCockpitOf(installDir("18.20.0"), "18.20.0", store.dataDir)).toEqual({ effects: "unread", sections: "unchecked" });
    expect(installCockpitOf(null, "18.11.4", store.dataDir)).toEqual({ effects: "pinned", sections: "pinned" });
  });

  it("a contract whose plugin_version is not the installed version is not trusted", () => {
    mkdirSync(installDir("18.20.0"), { recursive: true });
    writeFileSync(join(installDir("18.20.0"), "capabilities.json"), JSON.stringify({ ...FULL, plugin_version: "18.19.0" }));
    expect(installCockpitOf(installDir("18.20.0"), "18.20.0", store.dataDir)).toEqual({ effects: "unread", sections: "unchecked" });
  });

  it("a contract that declares effects but no reports, actions, setup or signals reads declared effects, unchecked sections", () => {
    const effectsOnly: Record<string, unknown> = { ...FULL };
    for (const k of ["reports", "actions", "setup", "signals"]) delete effectsOnly[k];
    writeInstall("18.20.0", effectsOnly);
    expect(installCockpitOf(installDir("18.20.0"), "18.20.0", store.dataDir)).toEqual({ effects: "declared", sections: "unchecked" });
  });
});

describe("the owner's line for every pair of effects and sections (review of #486)", () => {
  it("effects declared, sections pinned: a pinned version whose contract declares only effects never says Catch up", () => {
    const effectsOnly: Record<string, unknown> = { ...FULL };
    for (const k of ["reports", "actions", "setup", "signals"]) delete effectsOnly[k];
    writeInstall("18.11.4", effectsOnly);
    const c = installCockpitOf(installDir("18.11.4"), "18.11.4", store.dataDir);
    expect(c).toEqual({ effects: "declared", sections: "pinned" });
    const line = cockpitLine("18.11.4", c);
    expect(line).toBe("Loomwright 18.11.4 declares its own command effects, so Studio reads them from its contract; its reports, actions and signals come from Studio's pin.");
    expect(line).not.toContain("Catch up");
    expect(line).not.toContain("outward");
  });

  const EFFECTS = ["declared", "pinned", "unread"] as const;
  const SECTIONS = ["declared", "pinned", "unchecked"] as const;
  for (const effects of EFFECTS) {
    for (const sections of SECTIONS) {
      it(`effects ${effects}, sections ${sections}: says outward only for unread effects, Catch up only for unchecked sections`, () => {
        const line = cockpitLine("18.20.0", { effects, sections });
        expect(line.includes("outward")).toBe(effects === "unread");
        expect(line.includes("Catch up")).toBe(sections === "unchecked");
      });
    }
  }
});

describe("the kernel's words are the pinned table the app also pins (review of #486)", () => {
  // `test/fixtures/loomwright/cockpit-lines-d104.json` holds the nine lines. `app/src/screens/loomwright/cockpit-text.test.ts`
  // pins the app's `cockpitText` to the same file, read as text. No kernel file imports app code (`console-contract.test.ts`).
  it("cockpitLine gives exactly the fixture's line for every (effects, sections) pair", () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, "fixtures/loomwright/cockpit-lines-d104.json"), "utf8")) as { version: string; lines: Record<string, string> };
    const pairs: string[] = [];
    for (const effects of ["declared", "pinned", "unread"] as const) {
      for (const sections of ["declared", "pinned", "unchecked"] as const) {
        pairs.push(`${effects}/${sections}`);
        expect(cockpitLine(fixture.version, { effects, sections }), `${effects}/${sections}`).toBe(fixture.lines[`${effects}/${sections}`]);
      }
    }
    expect(Object.keys(fixture.lines).sort()).toEqual(pairs.sort());
  });
});

describe("the owner's Catch up counts (review of #486)", () => {
  const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
  const body = "janitor\n";
  // The digest format, as `pin-adoption.test.ts` writes it out: one `<path>\0<sha256>\n` line per file, hashed.
  const pin: PinHashes = { sha256: { "scripts/janitor-report.sh": sha(`scripts/janitor-report.sh\0${sha(body)}\n`) }, closure: {} };
  const effectsOnly = (): Record<string, unknown> => {
    const c: Record<string, unknown> = { ...FULL };
    for (const k of ["reports", "actions", "setup", "signals"]) delete c[k];
    return c;
  };
  /** 18.20.0 declaring only effects, with a janitor script the catch-up pin matches, caught up by the owner. */
  function caughtUp(): void {
    writeInstall("18.20.0", effectsOnly());
    mkdirSync(join(installDir("18.20.0"), "scripts"), { recursive: true });
    writeFileSync(join(installDir("18.20.0"), "scripts", "janitor-report.sh"), body);
    const contract = { plugin_version: "18.20.0", commands: [] };
    expect(applyCatchUp(store.dataDir, contract, installDir("18.20.0"), T0, pin).adoptable.length).toBeGreaterThan(0);
  }

  it("an install the owner caught up reads its sections pinned, not unchecked", () => {
    writeInstall("18.20.0", effectsOnly());
    expect(installCockpitOf(installDir("18.20.0"), "18.20.0", store.dataDir, pin)).toEqual({ effects: "declared", sections: "unchecked" });
    caughtUp();
    expect(installCockpitOf(installDir("18.20.0"), "18.20.0", store.dataDir, pin)).toEqual({ effects: "declared", sections: "pinned" });
  });

  it("the page's view and the update's result both read the adoption: neither says Catch up", async () => {
    caughtUp();
    writeInstalled("18.20.0");
    writeMarket("18.20.0");
    expect(pluginUpdateView({ ...deps(), pinHashes: pin } as PluginUpdateDeps)).toMatchObject({ installed_cockpit: { effects: "declared", sections: "pinned" } });

    writeInstalled("18.19.0");
    const started = startPluginUpdate({ ...deps(), pinHashes: pin }, { by: "owner" });
    if (!started.ok) throw new Error(started.message);
    const run = await started.done;
    expect(run).toMatchObject({ state: "updated", after: "18.20.0", cockpit: { effects: "declared", sections: "pinned" } });
    expect(cockpitLine("18.20.0", run.cockpit ?? { effects: "unread", sections: "unchecked" })).not.toContain("Catch up");
  });
});
