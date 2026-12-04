// lc-4 Part 2 (AC6, AC7, AC9): what a Loomwright update changes in the cockpit (`src/loomwright/cockpit-updates.ts`):
// the cockpit diff, the proposal planner and the kernel's one mode write (`resetBroadenedAutoModes`,
// `src/loomwright/actions.ts`). The note and the notification built from them are pinned in
// `loomwright-version-note.test.ts`.
//
// A real temp `Store`, the hand-written cockpit fixtures (`capabilities-cockpit-full.json` and its update,
// `capabilities-cockpit-update.json`: one setup module more and `lane-remove`'s effect `local-write` → `outward`),
// never a real Loomwright install, the network, the SDK or a model. Each pin names the mutation it must fail under
// (the brief's `## Pin mutations`).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cockpitModesOf, resetBroadenedAutoModes, setCockpitMode } from "../src/loomwright/actions.js";
import { resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { applyCockpitUpdate, diffCockpitSections, effectRank, isEmptyCockpitDiff, planCockpitUpdate, setupLink } from "../src/loomwright/cockpit-updates.js";
import type { CockpitSectionsDiff } from "../src/loomwright/cockpit-updates.js";
import { parseLoomwrightContract } from "../src/loomwright/contract.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import { runReadiness } from "../src/loomwright/readiness.js";
import type { ReportInstall } from "../src/loomwright/reports.js";
import { Store } from "../src/store/store.js";
import { contractFixturePath } from "./fixtures/loomwright/helpers.js";

const T0 = new Date("2026-12-03T10:00:00.000Z");
const T1 = new Date("2026-12-04T10:00:00.000Z");
const UPDATE_FIXTURE = join(import.meta.dirname, "fixtures", "loomwright", "capabilities-cockpit-update.json");

let tmp: string;
let store: Store;
let installA: string;
let installB: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lw-cockpit-updates-"));
  installA = join(tmp, "install-a");
  installB = join(tmp, "install-b");
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

type Contract = Record<string, unknown>;

const full = (): Contract => JSON.parse(readFileSync(contractFixturePath("cockpitFull"), "utf8")) as Contract;
const update = (): Contract => JSON.parse(readFileSync(UPDATE_FIXTURE, "utf8")) as Contract;

/** `base` with `plugin_version` = `version` and `edit` applied. */
function variant(base: Contract, version: string, edit?: (c: Contract) => void): Contract {
  const c = structuredClone(base);
  c.plugin_version = version;
  edit?.(c);
  return c;
}

const list = <T>(c: Contract, field: string): T[] => c[field] as T[];
type Named = { name: string; [field: string]: unknown };

/** The 18.3.0 contract as the real install ships it: commands with name and description only, no cockpit section. */
function plain1830(): Contract {
  return variant(full(), "18.3.0", (c) => {
    c.commands = list<Named>(c, "commands").map((e) => ({ name: e.name, description: e.description }));
    for (const field of ["reports", "actions", "setup", "signals"]) delete c[field];
  });
}

const diff = (a: Contract, b: Contract): CockpitSectionsDiff => diffCockpitSections(JSON.stringify(a), JSON.stringify(b), { from: installA, to: installB });

function resolved(c: Contract, installPath = installB): ResolvedCockpitContract {
  return resolveCockpitContract(parseLoomwrightContract(JSON.stringify(c), installPath, { warn: () => undefined }));
}

function saveWorkspace(path: string): number {
  return store
    .prepare<[string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, ?, ?) RETURNING id")
    .pluck()
    .get(path, T0.toISOString(), T0.toISOString()) as number;
}

function modeRows(): unknown[] {
  return store.prepare("SELECT workspace_id, action, mode, set_by, set_at FROM loomwright_action_modes ORDER BY workspace_id, action").all();
}

// ---- AC6: the cockpit diff ----------------------------------------------------------------------------------------

describe("AC6: diffCockpitSections", () => {
  it("the two fixture contracts differ by one setup module (added, a new checklist row) and one action's effect (changed, broader)", () => {
    const d = diff(full(), update());
    expect(d.added).toEqual([{ section: "setup_module", name: "statusline" }]);
    expect(d.removed).toEqual([]);
    expect(d.changed).toEqual([{ section: "action", name: "lane-remove", fields: ["effect"] }]);
    expect(d.broadened).toEqual([{ name: "lane-remove", kind: "action", from: "local-write", to: "outward" }]);
    expect(d.reconsent).toEqual([]);
    expect(d.checklist).toEqual({ added: ["setup:statusline"], removed: [], changed: [] });
    expect(d.command_effects).toEqual([]);
    expect(d.sources_to_contract).toEqual([]);
    expect(d.setup_report).toBeNull();
    expect(d.removed_flags).toEqual([]);
  });

  it("the same contract diffs as empty", () => {
    expect(isEmptyCockpitDiff(diff(full(), variant(full(), "18.3.1")))).toBe(true);
  });

  it("each section: reports, actions, setup modules and signals added, removed and changed (field names only, never values)", () => {
    const next = variant(full(), "18.4.0", (c) => {
      const reports = list<Named>(c, "reports");
      c.reports = [
        ...reports.filter((r) => r.name !== "backlog"),
        { name: "machine-load", script: "scripts/machine-load.sh", args: ["--json"] },
      ];
      const setupStatus = reports.find((r) => r.name === "setup-status") as Named;
      setupStatus.typical_seconds = 9;
      c.actions = [{ name: "lane-park", report: "setup-status", script: "scripts/lane.sh", args: ["park", "<ids>"], effect: "read" }];
      const setup = c.setup as { modules: Named[] };
      setup.modules = setup.modules.filter((m) => m.name !== "webhook");
      (setup.modules[0] as Named).fix = "rules";
      const signals = list<Named & { id: string }>(c, "signals");
      (signals[0] as Named).value = 3;
      c.signals = [...signals.filter((s) => s.id !== "setup-webhook-missing"), { id: "load-high", report: "machine-load", field: "/load", op: "gt", value: 4, severity: "info", resolve: { command: "backlog", args: [] } }];
    });
    const d = diff(full(), next);
    expect(d.added).toEqual([
      { section: "report", name: "machine-load" },
      { section: "action", name: "lane-park" },
      { section: "signal", name: "load-high" },
    ]);
    expect(d.removed).toEqual([
      { section: "report", name: "backlog" },
      { section: "action", name: "lane-remove" },
      { section: "setup_module", name: "webhook" },
      { section: "signal", name: "setup-webhook-missing" },
    ]);
    expect(d.changed).toEqual([
      { section: "report", name: "setup-status", fields: ["typical_seconds"] },
      { section: "setup_module", name: "memory", fields: ["fix"] },
      { section: "signal", name: "backlog-unknown", fields: ["value"] },
    ]);
    expect(d.checklist).toEqual({ added: [], removed: ["setup:webhook"], changed: ["setup:memory"] });
    // The removed report's `--offline` is gone from every arg list; `--json` and `--unknown` are still used.
    expect(d.removed_flags).toEqual(["--offline"]);
    expect(JSON.stringify(d)).not.toContain("scripts/");
  });

  it("a command's resolved effect or exclusive change is listed (from, to); an added command is not", () => {
    const next = variant(full(), "18.4.0", (c) => {
      const commands = list<Named>(c, "commands");
      (commands.find((e) => e.name === "janitor") as Named).effect = "outward";
      (commands.find((e) => e.name === "backlog") as Named).exclusive = true;
      commands.push({ name: "doctor", description: "new", effect: "read" });
    });
    expect(diff(full(), next).command_effects).toEqual([
      { name: "backlog", effect: null, exclusive: { from: false, to: true } },
      { name: "janitor", effect: { from: "local-write", to: "outward" }, exclusive: null },
    ]);
  });

  it("a broader effect: read < local-write < outward, and an unknown effect counts as the strongest (outward)", () => {
    expect([effectRank("read"), effectRank("local-write"), effectRank("outward"), effectRank(null)]).toEqual([0, 1, 2, 2]);
    const withEffects = (version: string, janitor: string | undefined, backlog: string | undefined, automate: string | undefined): Contract =>
      variant(full(), version, (c) => {
        const commands = list<Named>(c, "commands");
        const set = (name: string, effect: string | undefined): void => {
          const e = commands.find((x) => x.name === name) as Named;
          if (effect === undefined) delete e.effect;
          else e.effect = effect;
        };
        set("janitor", janitor);
        set("backlog", backlog);
        set("automate", automate);
      });
    // janitor local-write → unknown is broader; backlog read → local-write is broader; automate outward → unknown is not.
    const d = diff(withEffects("1.0.0", "local-write", "read", "outward"), withEffects("1.0.1", undefined, "local-write", undefined));
    expect(d.broadened.map((b) => [b.name, b.from, b.to])).toEqual([
      ["backlog", "read", "local-write"],
      ["janitor", "local-write", null],
    ]);
    // Narrowing is never broader.
    expect(diff(withEffects("1.0.1", undefined, "local-write", undefined), withEffects("1.0.0", "local-write", "read", "outward")).broadened).toEqual([]);
  });

  it("a section moving from Studio's pinned table to the contract is reported once: on 18.3.0 → a contract declaring it, not on contract → contract", () => {
    const declaresReports = variant(plain1830(), "18.3.1", (c) => {
      c.reports = full().reports;
    });
    const first = diff(plain1830(), declaresReports);
    expect(first.sources_to_contract).toEqual(["reports"]);
    // The pinned reports the contract no longer lists are removed; its own `setup-status` is added.
    expect(first.added).toContainEqual({ section: "report", name: "setup-status" });
    expect(first.removed).toContainEqual({ section: "report", name: "janitor" });
    expect(diff(declaresReports, variant(declaresReports, "18.3.2")).sources_to_contract).toEqual([]);
    // Every section and the command effects at once (the full fixture declares them all).
    expect(diff(plain1830(), variant(full(), "18.3.1")).sources_to_contract).toEqual(["commands", "reports", "actions", "signals"]);
  });

  it("text that is not a contract diffs as an empty cockpit, never a throw", () => {
    const d = diffCockpitSections("not json", JSON.stringify(full()), { from: installA, to: installB });
    expect(d.added.map((e) => e.name)).toEqual(["backlog", "setup-status", "lane-remove", "memory", "webhook", "backlog-unknown", "setup-webhook-missing"]);
    expect(d.command_effects).toEqual([]);
    expect(() => diffCockpitSections("[]", "null", { from: installA, to: installB })).not.toThrow();
  });
});

// ---- AC7: a new entry needs no Studio change ----------------------------------------------------------------------

describe("AC7: a new action, report or setup module appears with no Studio change", () => {
  it("a new action has no mode row, so it runs as Manual; a new report is in the resolved cockpit", () => {
    const next = variant(full(), "18.4.0", (c) => {
      list<Named>(c, "actions").push({ name: "lane-park", report: "backlog", script: "scripts/automate-helpers.sh", args: ["lane-park", "<ids>"], effect: "local-write" });
      list<Named>(c, "reports").push({ name: "machine-load", script: "scripts/machine-load.sh", args: ["--json"] });
    });
    const ws = saveWorkspace(join(tmp, "w1"));
    const cockpit = resolved(next);
    expect(cockpit.reports.map((r) => r.name)).toContain("machine-load");
    expect(cockpitModesOf(store, cockpit, ws).find((m) => m.action === "lane-park")).toEqual({ action: "lane-park", mode: "manual", stored: false, set_at: null, forced_manual: null });
    expect(store.prepare("SELECT count(*) FROM loomwright_action_modes").pluck().get()).toBe(0);
  });

  it("a new setup module adds a row to every workspace's readiness checklist on its next run (readiness.ts unchanged)", async () => {
    const run = async (contract: Contract, path: string): Promise<string[]> => {
      const install: ReportInstall = { installPath: installB, contract: parseLoomwrightContract(JSON.stringify(contract), installB, { warn: () => undefined }) as LoomwrightContract };
      const result = await runReadiness(
        {
          store,
          now: () => T0,
          homeDir: () => join(tmp, "home"),
          resolveInstall: () => install,
          gh: async () => {
            throw new Error("no gh in tests");
          },
          // Engaged: no subprocess runs; every check still answers.
          killSwitchEngaged: () => true,
        },
        { id: saveWorkspace(path), path },
      );
      return result.checks.map((c) => c.id).filter((id) => id.startsWith("setup"));
    };
    expect(await run(full(), join(tmp, "w1"))).toEqual(["setup:memory", "setup:webhook"]);
    expect(await run(update(), join(tmp, "w2"))).toEqual(["setup:memory", "setup:webhook", "setup:statusline"]);
  });
});

// ---- AC8: the proposals -----------------------------------------------------------------------------------------

describe("AC8: planCockpitUpdate (read-only)", () => {
  function addPlaybook(slug: string, intent: string, snapshotIntent?: string): number {
    const id = store
      .prepare<[string, string, string], number>("INSERT INTO playbooks (slug, name, owning_agent, intent) VALUES (?, ?, 'wright', ?) RETURNING id")
      .pluck()
      .get(slug, `Playbook ${slug}`, intent) as number;
    if (snapshotIntent !== undefined) {
      store.prepare("INSERT INTO playbook_versions (playbook, version, snapshot_json) VALUES (?, 1, ?)").run(id, JSON.stringify({ slug, intent: snapshotIntent }));
    }
    return id;
  }

  const snapshot = (): unknown => ({
    playbooks: store.prepare("SELECT * FROM playbooks ORDER BY id").all(),
    versions: store.prepare("SELECT * FROM playbook_versions ORDER BY playbook, version").all(),
    workspaces: store.prepare("SELECT * FROM saved_workspaces ORDER BY id").all(),
    modes: modeRows(),
  });

  it("every saved workspace when the checklist changed, each with its Setup link; none when it did not", () => {
    const w1 = saveWorkspace(join(tmp, "w1"));
    const w2 = saveWorkspace(join(tmp, "w2"));
    const plan = planCockpitUpdate(store, diff(full(), update()), []);
    expect(plan.checklists).toEqual([
      { workspace_id: w1, path: join(tmp, "w1"), setup_link: `#/loomwright/${w1}/setup` },
      { workspace_id: w2, path: join(tmp, "w2"), setup_link: `#/loomwright/${w2}/setup` },
    ]);
    expect(setupLink(12)).toBe("#/loomwright/12/setup");
    expect(plan.broadened).toEqual(["lane-remove"]);
    expect(plan.reconsent).toEqual([]);
    expect(planCockpitUpdate(store, diff(full(), variant(full(), "18.3.1")), []).checklists).toEqual([]);
  });

  it("playbooks whose current step text names a removed or changed command or a removed flag, as a whole word; nothing is written", () => {
    const next = variant(full(), "18.4.0", (c) => {
      (list<Named>(c, "commands").find((e) => e.name === "backlog") as Named).effect = "local-write";
      const backlog = list<Named>(c, "reports").find((r) => r.name === "backlog") as Named;
      backlog.args = ["backlog", "--json"];
    });
    const d = diff(full(), next);
    expect(d.removed_flags).toEqual(["--offline"]);
    const named = addPlaybook("nightly", "Every night run /loomwright:backlog and then /loomwright:janitor.");
    const short = addPlaybook("short", "Run `/janitor` on the repo.");
    const flag = addPlaybook("flag", "Use backlog --offline=yes for speed");
    addPlaybook("lookalike", "Read /loomwright:janitors and x/janitor and --offline-mode and https://x.test/janitor");
    addPlaybook("untouched", "Run /loomwright:automate");
    // The stored version's text wins over the row's: this one's current version no longer names janitor.
    addPlaybook("snapshotted", "Run /loomwright:janitor", "Run /loomwright:automate only");
    const before = snapshot();

    const plan = planCockpitUpdate(store, d, ["janitor"]);
    expect(plan.playbooks).toEqual([
      { playbook_id: named, slug: "nightly", name: "Playbook nightly", names: ["/loomwright:janitor", "/loomwright:backlog"] },
      { playbook_id: short, slug: "short", name: "Playbook short", names: ["/loomwright:janitor"] },
      { playbook_id: flag, slug: "flag", name: "Playbook flag", names: ["--offline"] },
    ]);
    expect(snapshot()).toEqual(before);
  });

  it("no removed or changed command or flag: no playbook is read or listed", () => {
    addPlaybook("nightly", "Every night run /loomwright:backlog");
    expect(planCockpitUpdate(store, diff(full(), update()), []).playbooks).toEqual([]);
  });
});

// ---- AC9: the Auto → Ask reset ------------------------------------------------------------------------------------

describe("AC9: resetBroadenedAutoModes narrows only", () => {
  it("a broadened action's auto mode becomes ask with set_by kernel; its other modes, other actions and workspaces without a row are untouched", () => {
    const cockpit = resolved(full());
    const w1 = saveWorkspace(join(tmp, "w1"));
    const w2 = saveWorkspace(join(tmp, "w2"));
    const w3 = saveWorkspace(join(tmp, "w3"));
    for (const [ws, action, mode] of [
      [w1, "lane-remove", "auto"],
      [w1, "backlog", "auto"],
      [w2, "lane-remove", "manual"],
      [w3, "lane-remove", "ask"],
    ] as const) {
      expect(setCockpitMode(store, cockpit, ws, { action, mode }, T0)).toMatchObject({ ok: true });
    }
    const w4 = saveWorkspace(join(tmp, "w4"));

    const resets = store.transaction(() => applyCockpitUpdate(store, planCockpitUpdate(store, diff(full(), update()), []), T1));
    expect(resets).toEqual([{ workspace_id: w1, action: "lane-remove", path: join(tmp, "w1") }]);
    expect(modeRows()).toEqual([
      { workspace_id: w1, action: "backlog", mode: "auto", set_by: "owner", set_at: T0.toISOString() },
      { workspace_id: w1, action: "lane-remove", mode: "ask", set_by: "kernel", set_at: T1.toISOString() },
      { workspace_id: w2, action: "lane-remove", mode: "manual", set_by: "owner", set_at: T0.toISOString() },
      { workspace_id: w3, action: "lane-remove", mode: "ask", set_by: "owner", set_at: T0.toISOString() },
    ]);
    expect(cockpitModesOf(store, resolved(update()), w4).find((m) => m.action === "lane-remove")?.stored).toBe(false);
  });

  it("never widens: no action, an unknown action, or a second run changes nothing", () => {
    const w1 = saveWorkspace(join(tmp, "w1"));
    expect(setCockpitMode(store, resolved(full()), w1, { action: "lane-remove", mode: "auto" }, T0)).toMatchObject({ ok: true });
    expect(resetBroadenedAutoModes(store, [], T1)).toEqual([]);
    expect(resetBroadenedAutoModes(store, ["no-such-action"], T1)).toEqual([]);
    expect(resetBroadenedAutoModes(store, ["lane-remove", "lane-remove"], T1)).toEqual([{ workspace_id: w1, action: "lane-remove" }]);
    expect(resetBroadenedAutoModes(store, ["lane-remove"], T1)).toEqual([]);
    expect(modeRows()).toEqual([{ workspace_id: w1, action: "lane-remove", mode: "ask", set_by: "kernel", set_at: T1.toISOString() }]);
  });

  // The review's reproduction: lane-remove (local-write) set to Auto; v2 removes it (its mode row is kept); v3 brings it
  // back. The v2 → v3 diff has no old effect to compare, so before this fix the Auto carried over to the returning action.
  const withoutLaneRemove = (version: string): Contract => variant(full(), version, (c) => (c.actions = list<Named>(c, "actions").filter((a) => a.name !== "lane-remove")));
  const laneRemoveAs = (version: string, effect: string): Contract =>
    variant(full(), version, (c) => ((list<Named>(c, "actions").find((a) => a.name === "lane-remove") as Named).effect = effect));

  it("an action that left and returns: its leftover Auto becomes Ask whatever its effect now is (broader, equal or narrower); Ask and Manual rows are untouched", () => {
    expect((list<Named>(full(), "actions").find((a) => a.name === "lane-remove") as Named).effect).toBe("local-write");
    for (const effect of ["outward", "local-write", "read"]) {
      const d = diff(withoutLaneRemove("18.4.0"), laneRemoveAs("18.5.0", effect));
      // Pin: dropping the `was === undefined` reason from consentChangeReasons fails this.
      expect(d.broadened).toEqual([]);
      expect(d.reconsent).toEqual([{ name: "lane-remove", kind: "action", reasons: ["returned"] }]);
    }

    const cockpit = resolved(full());
    const w1 = saveWorkspace(join(tmp, "w1"));
    const w2 = saveWorkspace(join(tmp, "w2"));
    expect(setCockpitMode(store, cockpit, w1, { action: "lane-remove", mode: "auto" }, T0)).toMatchObject({ ok: true });
    expect(setCockpitMode(store, cockpit, w2, { action: "lane-remove", mode: "ask" }, T0)).toMatchObject({ ok: true });
    // v1 → v2 resets nothing (a removal: the row is kept, inert).
    const removal = planCockpitUpdate(store, diff(full(), withoutLaneRemove("18.4.0")), []);
    expect(store.transaction(() => applyCockpitUpdate(store, removal, T1))).toEqual([]);

    const plan = planCockpitUpdate(store, diff(withoutLaneRemove("18.4.0"), laneRemoveAs("18.5.0", "outward")), []);
    expect(plan.broadened).toEqual([]);
    expect(plan.reconsent).toEqual([{ name: "lane-remove", kind: "action", reasons: ["returned"], held_auto: true }]);
    expect(store.transaction(() => applyCockpitUpdate(store, plan, T1))).toEqual([{ workspace_id: w1, action: "lane-remove", path: join(tmp, "w1") }]);
    expect(modeRows()).toEqual([
      { workspace_id: w1, action: "lane-remove", mode: "ask", set_by: "kernel", set_at: T1.toISOString() },
      { workspace_id: w2, action: "lane-remove", mode: "ask", set_by: "owner", set_at: T0.toISOString() },
    ]);
    // Idempotent: a rerun of the same plan finds no Auto left.
    expect(store.transaction(() => applyCockpitUpdate(store, plan, T1))).toEqual([]);
    expect(planCockpitUpdate(store, diff(withoutLaneRemove("18.4.0"), laneRemoveAs("18.5.0", "outward")), []).reconsent[0]?.held_auto).toBe(false);
  });

  it("a truly new action has no row, so nothing is reset or written (AC7: it runs as Manual)", () => {
    const w1 = saveWorkspace(join(tmp, "w1"));
    expect(setCockpitMode(store, resolved(full()), w1, { action: "backlog", mode: "auto" }, T0)).toMatchObject({ ok: true });
    const next = variant(full(), "18.4.0", (c) => list<Named>(c, "actions").push({ name: "lane-park", report: "backlog", script: "scripts/automate-helpers.sh", args: ["lane-park", "<ids>"], effect: "local-write" }));
    const plan = planCockpitUpdate(store, diff(full(), next), []);
    expect(plan.reconsent).toEqual([{ name: "lane-park", kind: "action", reasons: ["returned"], held_auto: false }]);
    expect(store.transaction(() => applyCockpitUpdate(store, plan, T1))).toEqual([]);
    expect(modeRows()).toEqual([{ workspace_id: w1, action: "backlog", mode: "auto", set_by: "owner", set_at: T0.toISOString() }]);
  });

  it("the class: a changed kind, a dropped exclusive, a lifted always-Manual guard or a guarded action's changed script or args resets Auto; a gained exclusive or a narrower effect alone does not", () => {
    const next = variant(full(), "18.4.0", (c) => {
      const commands = list<Named>(c, "commands");
      (commands.find((e) => e.name === "automate") as Named).exclusive = false;
      (commands.find((e) => e.name === "backlog") as Named).exclusive = true;
      // janitor: a command becomes a guarded action of the same name (same effect).
      c.commands = commands.filter((e) => e.name !== "janitor");
      const actions = list<Named>(c, "actions");
      const laneRemove = actions.find((a) => a.name === "lane-remove") as Named;
      laneRemove.manual_only = false;
      laneRemove.never_from_host = false;
      laneRemove.args = ["lane-remove", "--all"];
      actions.push({ name: "janitor", report: "backlog", script: "scripts/janitor-report.sh", args: ["--json"], effect: "local-write" });
    });
    const d = diff(full(), next);
    expect(d.broadened).toEqual([]);
    expect(d.reconsent).toEqual([
      { name: "automate", kind: "command", reasons: ["exclusive_dropped"] },
      { name: "lane-remove", kind: "action", reasons: ["guard_lifted", "run_changed"] },
      // The janitor command is `policy_blocked` (always Manual); the guarded action of that name is not.
      { name: "janitor", kind: "action", reasons: ["kind_changed", "guard_lifted"] },
    ]);
    const narrower = variant(full(), "18.4.0", (c) => ((list<Named>(c, "commands").find((e) => e.name === "janitor") as Named).effect = "read"));
    expect(diff(full(), narrower).reconsent).toEqual([]);

    const w1 = saveWorkspace(join(tmp, "w1"));
    for (const action of ["automate", "lane-remove", "janitor", "backlog"]) {
      expect(setCockpitMode(store, resolved(full()), w1, { action, mode: "auto" }, T0)).toMatchObject({ ok: true });
    }
    const resets = store.transaction(() => applyCockpitUpdate(store, planCockpitUpdate(store, d, []), T1));
    expect(resets.map((r) => r.action)).toEqual(["automate", "janitor", "lane-remove"]);
    expect(modeRows().map((r) => [(r as { action: string }).action, (r as { mode: string }).mode])).toEqual([
      ["automate", "ask"],
      ["backlog", "auto"],
      ["janitor", "ask"],
      ["lane-remove", "ask"],
    ]);
  });

  it("an owner's later choice is the owner's again: setCockpitMode writes set_by owner over the kernel's row", () => {
    const w1 = saveWorkspace(join(tmp, "w1"));
    expect(setCockpitMode(store, resolved(full()), w1, { action: "lane-remove", mode: "auto" }, T0)).toMatchObject({ ok: true });
    resetBroadenedAutoModes(store, ["lane-remove"], T1);
    expect(setCockpitMode(store, resolved(update()), w1, { action: "lane-remove", mode: "auto" }, T1)).toMatchObject({ ok: true });
    expect(modeRows()).toEqual([{ workspace_id: w1, action: "lane-remove", mode: "auto", set_by: "owner", set_at: T1.toISOString() }]);
  });
});
