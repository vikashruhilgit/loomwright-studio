// The cockpit fields of Loomwright's contract (lc-1, D53, `docs/architecture/loomwright-contract-v2.md`): the
// optional fields parse drop-not-throw, a script must stay inside the install (`isInsideResolved`, symlinks
// followed), and each section resolves from the contract alone, else the pinned table for the exact version, else
// nothing. Every install is a fixture under a temp dir: no test reads a real Loomwright install.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changesOf, cockpitActionsOf } from "../src/loomwright/actions.js";
import { loomwrightCapabilities } from "../src/loomwright/capabilities.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { LoomwrightContractError, readLoomwrightContract } from "../src/loomwright/contract.js";
import { fixtureContract, writeLoomwrightInstall } from "./fixtures/loomwright/helpers.js";

/** A resolved command's per-command declaration when the contract declares none. */
const NO_DECL = { effect_by: {}, subcommands: [], scripts: null, scripts_by: {}, approval_steps: [] } as const;
import type { ContractFixture } from "./fixtures/loomwright/helpers.js";

/** Every command of the real Loomwright 18.3.0 `capabilities.json` (read 2026-12-03), in its order. */
const COMMANDS_18_3_0 = [
  "agent-help", "automate", "autonomous", "backlog", "capability-check", "code-reviewer", "dreaming", "handoff",
  "insights", "janitor", "launch-pad", "obsidian", "orchestrator", "pr-postmortem", "product-owner", "propose",
  "red-team-reviewer", "review-pr", "rules", "setup", "supervisor", "telemetry",
];

let tmp: string;
let n = 0;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "lw-cockpit-"));
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function install(contract: ContractFixture | Record<string, unknown>): string {
  return writeLoomwrightInstall(join(tmp, `install-${n++}`), contract);
}

/** An 18.3.0-shaped contract: every real 18.3.0 command, with `name` and `description` only, and no cockpit field. */
function contract1830(): Record<string, unknown> {
  const c = fixtureContract("valid");
  c.plugin_version = "18.3.0";
  c.commands = COMMANDS_18_3_0.map((name) => ({ name, description: `/${name}` }));
  return c;
}

function quiet(): { warn: (line: string) => void; lines: string[] } {
  const lines: string[] = [];
  return { warn: (line) => void lines.push(line), lines };
}

describe("18.3.0 with no cockpit fields resolves from the pinned table", () => {
  it("six reports, the janitor-act action, every command's effect and four signals, each source pinned", () => {
    const sink = quiet();
    const contract = readLoomwrightContract(install(contract1830()), sink);
    expect(contract.cockpit).toEqual({ reports: null, actions: null, setup: null, signals: null, command_effects_declared: false, dropped: [] });
    expect(sink.lines).toEqual([]);
    const cockpit = resolveCockpitContract(contract);

    expect(cockpit.reports.map((r) => [r.name, r.script, r.args, r.host_mode_safe, r.source])).toEqual([
      ["backlog", "scripts/automate-helpers.sh", ["backlog", "--json"], "unknown", "pinned"],
      ["janitor", "scripts/janitor-report.sh", ["--json"], "unknown", "pinned"],
      ["feature-scorecard", "scripts/build-feature-scorecard.sh", ["--json"], "unknown", "pinned"],
      ["curation-status", "scripts/curation-status.sh", ["status", "--json"], "unknown", "pinned"],
      ["machine-load", "scripts/machine-load.sh", ["--json"], "unknown", "pinned"],
      ["loop-evidence", "scripts/build-loop-evidence.sh", ["--jsonl"], "unknown", "pinned"],
    ]);
    expect(cockpit.actions.map((a) => [a.name, a.report, a.script, a.args, a.source])).toEqual([
      ["janitor-act", "janitor", "scripts/janitor-report.sh", ["act", "--confirm", "<ids>"], "pinned"],
    ]);
    expect(cockpit.signals.map((s) => [s.report, s.field, s.op, s.value, s.source])).toEqual([
      ["janitor", "/summary/actionable", "gt", 0, "pinned"],
      ["backlog", "/stale_runs", "non_empty", null, "pinned"],
      ["backlog", "/totals/unknown", "gt", 0, "pinned"],
      ["backlog", "/totals/follow_up", "gt", 0, "pinned"],
    ]);
    expect(cockpit.setup).toBeNull();

    // Every 18.3.0 command has a pinned effect and exclusivity, and the table has no other command.
    expect(Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).sort()).toEqual([...COMMANDS_18_3_0].sort());
    expect(cockpit.commands.map((c) => c.name)).toEqual(COMMANDS_18_3_0);
    expect(cockpit.commands.every((c) => c.source === "pinned" && c.effect !== null && c.exclusive !== null)).toBe(true);
    const byName = Object.fromEntries(cockpit.commands.map((c) => [c.name, c]));
    expect(byName.propose).toMatchObject({ effect: "local-write", exclusive: false });
    expect(byName.backlog).toMatchObject({ effect: "outward" }); // `--verify` can push stamps in branch mode
    for (const exclusive of ["automate", "autonomous", "supervisor"]) expect(byName[exclusive]).toMatchObject({ effect: "outward", exclusive: true });
    expect(cockpit.commands.filter((c) => c.exclusive).map((c) => c.name)).toEqual(["automate", "autonomous", "supervisor"]);
  });

  it("kernel_loomwright_capabilities lists the cockpit by name and source only, never a script or its args", () => {
    const dir = install(contract1830());
    const caps = loomwrightCapabilities(readLoomwrightContract(dir, quiet()), dir);
    expect(caps.reports).toEqual(
      ["backlog", "janitor", "feature-scorecard", "curation-status", "machine-load", "loop-evidence"].map((name) => ({ name, source: "pinned" })),
    );
    expect(caps.actions).toEqual([{ name: "janitor-act", source: "pinned" }]);
    expect(caps.setup_modules).toEqual([]);
    expect(caps.signals).toEqual(
      ["janitor-actionable", "backlog-stale-runs", "backlog-unknown", "backlog-follow-up"].map((id) => ({ id, source: "pinned" })),
    );
    // The no-path pin: each cockpit entry's keys are exactly these.
    for (const list of [caps.reports, caps.actions, caps.setup_modules]) for (const e of list) expect(Object.keys(e)).toEqual(["name", "source"]);
    for (const s of caps.signals) expect(Object.keys(s)).toEqual(["id", "source"]);
    for (const c of caps.command_effects) expect(Object.keys(c)).toEqual(["name", "effect", "exclusive", "source"]);
    expect(caps.command_effects.find((c) => c.name === "propose")).toEqual({ name: "propose", effect: "local-write", exclusive: false, source: "pinned" });
    // The existing `commands` entries stay {name, description}.
    for (const c of caps.commands) expect(Object.keys(c)).toEqual(["name", "description"]);
    const text = JSON.stringify(caps);
    for (const leak of ['"script"', '"args"', "scripts/", ".sh"]) expect(text, leak).not.toContain(leak);
  });

  it("a version with no pinned row and no declared field resolves to empty sections; a prototype key is no version", () => {
    for (const version of ["17.2.0", "18.3.1", "__proto__", "constructor", "toString"]) {
      const c = contract1830();
      c.plugin_version = version;
      const cockpit = resolveCockpitContract(readLoomwrightContract(install(c), quiet()));
      expect(cockpit, version).toMatchObject({ reports: [], actions: [], setup: null, signals: [] });
      expect(cockpit.commands.every((cmd) => cmd.effect === null && cmd.exclusive === null && cmd.source === null), version).toBe(true);
    }
  });

  it("a contract built by hand without `cockpit` reads as nothing declared", () => {
    const cockpit = resolveCockpitContract({ plugin_version: "18.3.0", commands: [{ name: "propose" }] });
    expect(cockpit.reports).toHaveLength(6);
    expect(cockpit.commands).toEqual([{ name: "propose", effect: "local-write", exclusive: false, interactive: null, source: "pinned", ...NO_DECL }]);
  });
});

describe("18.11.4's pin: 18.3.0's, except that the janitor can push", () => {
  it("janitor and janitor-act are outward; every other entry is 18.3.0's", () => {
    const base = PINNED_COCKPIT_CONTRACTS["18.3.0"]!;
    const pin = PINNED_COCKPIT_CONTRACTS["18.11.4"]!;
    // A `run-finalize` row runs finalize-empty, whose run end runs trail-pr: it pushes the trail and may open a PR.
    expect(pin.commands.janitor).toEqual({ effect: "outward", exclusive: false });
    expect({ ...pin.commands, janitor: base.commands.janitor }).toEqual(base.commands);
    expect(pin.actions).toHaveLength(1);
    const act = pin.actions[0]!;
    expect(act).toMatchObject({ name: "janitor-act", effect: "outward", manual_only: true });
    expect(act.refuses).toContain("never merges");
    expect(act.refuses).not.toContain("never merges or pushes");
    expect({ ...act, effect: "local-write", refuses: base.actions[0]!.refuses }).toEqual(base.actions[0]);
    expect([pin.reports, pin.signals, pin.setup]).toEqual([base.reports, base.signals, base.setup]);
    // 18.11.0 keeps 18.3.0's local-write janitor: its act has no run-finalize row.
    expect(PINNED_COCKPIT_CONTRACTS["18.11.0"]).toBe(base);
  });

  it("the approval card for 18.11.4's janitor-act says it may push and never merges", () => {
    const cockpit = resolveCockpitContract({ plugin_version: "18.11.4", commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.11.4"]!.commands).map((name) => ({ name })) });
    const act = cockpitActionsOf(cockpit).find((a) => a.name === "janitor-act")!;
    const text = changesOf(act, "/w");
    expect(text).toContain("It may push branches and open or update pull requests for /w on GitHub; it never merges.");
    expect(text).toContain("run-finalize");
    expect(text).not.toContain("pushes nothing");
    expect(cockpitActionsOf(cockpit).find((a) => a.name === "janitor")?.handled_by).toBe("janitor-act");
  });
});

describe("the full fixture resolves from the contract", () => {
  it("every declared field lands on the parsed contract, every resolved entry is source contract, nothing pinned", () => {
    const sink = quiet();
    const dir = install("cockpitFull");
    const contract = readLoomwrightContract(dir, sink);
    expect(sink.lines).toEqual([]);
    expect(contract.cockpit?.dropped).toEqual([]);
    expect(contract.commands).toEqual([
      { name: "backlog", description: "One read-only board of every requirement item's real state", effect: "read", exclusive: false, interactive: false },
      { name: "automate", description: "Generic automation engine", effect: "outward", exclusive: true, interactive: true },
      { name: "janitor", description: "One read-only report of everything the plugin left running", effect: "local-write", exclusive: false },
    ]);
    expect(contract.cockpit?.reports?.[0]).toEqual({
      name: "backlog",
      script: "scripts/automate-helpers.sh",
      args: ["backlog", "--json", "--offline"],
      schema_version: 1,
      typical_seconds: 4,
      host_mode_safe: true,
      scope: "checkout",
    });
    // Built field by field: the unknown `future_action_field` is not on the entry.
    expect(contract.cockpit?.actions).toEqual([
      {
        name: "lane-remove",
        report: "backlog",
        script: "scripts/automate-helpers.sh",
        args: ["lane-remove", "<ids>"],
        effect: "local-write",
        manual_only: true,
        never_from_host: true,
        needs_input: ["reason"],
        refuses: "a lane whose PR is still open",
      },
    ]);
    expect(contract.cockpit?.setup).toEqual({
      report: "setup-status",
      modules: [
        { name: "memory", fix: "setup", needs_owner_input: false, input_is_secret: false },
        { name: "webhook", fix: "setup", needs_owner_input: true, input_is_secret: true },
      ],
    });
    expect(contract.cockpit?.signals?.map((s) => [s.id, s.field, s.op, s.value, s.severity, s.resolve])).toEqual([
      ["backlog-unknown", "/totals/unknown", "gt", 0, "attention", { command: "backlog", args: ["--unknown"] }],
      ["setup-webhook-missing", "/modules/webhook/configured", "eq", false, "info", { action: "lane-remove", args: [] }],
    ]);

    const caps = loomwrightCapabilities(contract, dir);
    expect(caps.reports).toEqual([{ name: "backlog", source: "contract" }, { name: "setup-status", source: "contract" }]);
    expect(caps.actions).toEqual([{ name: "lane-remove", source: "contract" }]);
    expect(caps.setup_modules).toEqual([{ name: "memory", source: "contract" }, { name: "webhook", source: "contract" }]);
    expect(caps.signals).toEqual([{ id: "backlog-unknown", source: "contract" }, { id: "setup-webhook-missing", source: "contract" }]);
    expect(caps.command_effects).toEqual([
      { name: "backlog", effect: "read", exclusive: false, source: "contract" },
      { name: "automate", effect: "outward", exclusive: true, source: "contract" },
      { name: "janitor", effect: "local-write", exclusive: false, source: "contract" },
    ]);
    const text = JSON.stringify(caps);
    for (const leak of ['"script"', '"args"', "scripts/", "lane-remove\",\"<ids>"]) expect(text, leak).not.toContain(leak);
  });
});

describe("a declared section comes from the contract alone, never merged with the pinned table", () => {
  it("the partial fixture (only reports): contract reports, pinned commands, actions and signals", () => {
    const cockpit = resolveCockpitContract(readLoomwrightContract(install("cockpitPartial"), quiet()));
    expect(cockpit.reports).toEqual([
      {
        name: "backlog",
        script: "scripts/automate-helpers.sh",
        args: ["backlog", "--json", "--offline"],
        schema_version: null,
        typical_seconds: null,
        host_mode_safe: true,
        scope: null,
        source: "contract",
      },
    ]);
    expect(cockpit.commands).toEqual([
      { name: "backlog", effect: "outward", exclusive: false, interactive: null, source: "pinned", ...NO_DECL },
      { name: "janitor", effect: "local-write", exclusive: false, interactive: null, source: "pinned", ...NO_DECL },
      { name: "supervisor", effect: "outward", exclusive: true, interactive: null, source: "pinned", ...NO_DECL },
    ]);
    expect(cockpit.actions.map((a) => [a.name, a.source])).toEqual([["janitor-act", "pinned"]]);
    expect(cockpit.signals.map((s) => s.source)).toEqual(["pinned", "pinned", "pinned", "pinned"]);
    expect(cockpit.setup).toBeNull();
  });

  it("an empty declared section stays empty; command effects declared on one command leave the others unknown", () => {
    const c = contract1830();
    c.reports = [];
    c.signals = [];
    (c.commands as Record<string, unknown>[])[0]!.effect = "read";
    const cockpit = resolveCockpitContract(readLoomwrightContract(install(c), quiet()));
    expect(cockpit.reports).toEqual([]);
    expect(cockpit.signals).toEqual([]);
    expect(cockpit.actions.map((a) => a.source)).toEqual(["pinned"]);
    expect(cockpit.commands[0]).toEqual({ name: "agent-help", effect: "read", exclusive: null, interactive: null, source: "contract", ...NO_DECL });
    expect(cockpit.commands.slice(1).every((cmd) => cmd.effect === null && cmd.exclusive === null && cmd.source === "contract")).toBe(true);
  });

  it("a section of the wrong type is dropped whole but still declared: it resolves empty from the contract, never from the pinned row", () => {
    const c = contract1830();
    c.reports = "scripts/automate-helpers.sh";
    c.signals = {};
    c.setup = ["not", "an", "object"];
    const sink = quiet();
    const contract = readLoomwrightContract(install(c), sink);
    expect(contract.cockpit?.dropped).toEqual(["reports: must be an array", "setup: must be an object", "signals: must be an array"]);
    expect(sink.lines).toHaveLength(3);
    expect(contract.cockpit?.reports).toEqual([]);
    expect(contract.cockpit?.signals).toEqual([]);
    const cockpit = resolveCockpitContract(contract);
    expect(cockpit.reports).toEqual([]);
    expect(cockpit.signals).toEqual([]);
    expect(cockpit.setup).toEqual({ report: null, modules: [], source: "contract" });
    // The section the contract leaves out still comes from the pinned row.
    expect(cockpit.actions.map((a) => [a.name, a.source])).toEqual([["janitor-act", "pinned"]]);
  });

  it("a report that takes input is read with it, and is not among the reports a refresh runs (D294)", () => {
    const c = contract1830();
    const plain = { name: "plain", script: "scripts/good.sh", args: ["--json"] };
    c.reports = [plain, { ...plain, name: "by-pr", args: ["prs", "<prs>"], needs_input: ["prs"] }, { ...plain, name: "odd", needs_input: "prs" }];
    const contract = readLoomwrightContract(install(c), quiet());
    expect(contract.cockpit?.dropped).toEqual(["reports[2].needs_input: must be an array of strings"]);
    const cockpit = resolveCockpitContract(contract);
    expect(cockpit.reports.map((r) => r.name)).toEqual(["plain"]);
    expect(cockpit.input_reports.map((r) => [r.name, r.needs_input])).toEqual([["by-pr", ["prs"]], ["odd", []]]);
  });

  it("a wrong-typed reports object with an 18.3.0 plugin_version yields zero reports and a dropped note, not the pinned six", () => {
    const c = contract1830();
    c.reports = {};
    const sink = quiet();
    const contract = readLoomwrightContract(install(c), sink);
    expect(contract.cockpit?.dropped).toEqual(["reports: must be an array"]);
    expect(resolveCockpitContract(contract).reports).toEqual([]);
  });

  it("a wrong-typed command effect or exclusive at 18.3.0 still declares the command effects: source contract, effect null, never the pinned value", () => {
    for (const [field, value] of [["effect", 42], ["effect", "network"], ["effect", null], ["exclusive", "yes"]] as const) {
      const c = contract1830();
      const cmds = c.commands as Record<string, unknown>[];
      // `automate` is pinned outward + exclusive; `interactive` alone never declares the section.
      const automate = cmds.find((cmd) => cmd.name === "automate")!;
      automate[field] = value;
      automate.interactive = true;
      const sink = quiet();
      const contract = readLoomwrightContract(install(c), sink);
      const note = field === "effect" ? "commands[1].effect: must be one of read, local-write, outward" : "commands[1].exclusive: must be a boolean";
      expect(contract.cockpit?.dropped, `${field}=${String(value)}`).toEqual([note]);
      expect(sink.lines).toHaveLength(1);
      expect(contract.cockpit?.command_effects_declared).toBe(true);
      // The wrong-typed value is not on the entry, and no other key is added.
      expect(Object.keys(contract.commands[1]!).sort()).toEqual(["description", "interactive", "name"]);
      const cockpit = resolveCockpitContract(contract);
      expect(cockpit.commands[1]).toEqual({ name: "automate", effect: null, exclusive: null, interactive: true, source: "contract", ...NO_DECL });
      expect(cockpit.commands.every((cmd) => cmd.source === "contract" && cmd.effect === null && cmd.exclusive === null)).toBe(true);
    }
  });

  it("a command declaring only `interactive` leaves the command effects undeclared: pinned effect and exclusive, contract interactive", () => {
    const c = contract1830();
    (c.commands as Record<string, unknown>[])[1]!.interactive = true;
    const contract = readLoomwrightContract(install(c), quiet());
    expect(contract.cockpit?.command_effects_declared).toBe(false);
    expect(resolveCockpitContract(contract).commands[1]).toEqual({ name: "automate", effect: "outward", exclusive: true, interactive: true, source: "pinned", ...NO_DECL });
  });
});

describe("wrong-typed entries and fields, and escaping scripts, are dropped with a warning, never thrown", () => {
  /** The bad fixture's install, with `scripts/good.sh` and `scripts/escape.sh` → a file outside the install. */
  function badInstall(edit?: (c: Record<string, unknown>, dir: string) => void): string {
    const dir = join(tmp, `install-${n++}`);
    const c = fixtureContract("cockpitBad");
    edit?.(c, dir);
    writeLoomwrightInstall(dir, c);
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "good.sh"), "#!/bin/sh\n");
    mkdirSync(join(tmp, "outside"), { recursive: true });
    writeFileSync(join(tmp, "outside", "evil.sh"), "#!/bin/sh\n");
    symlinkSync(join(tmp, "outside", "evil.sh"), join(dir, "scripts", "escape.sh"));
    return dir;
  }

  it("the bad fixture: each drop is noted and warned, the well-typed rest parses", () => {
    const sink = quiet();
    const dir = badInstall();
    const contract = readLoomwrightContract(dir, sink);
    const dropped = [
      "commands[0].effect: must be one of read, local-write, outward",
      "commands[0].exclusive: must be a boolean",
      "commands[0].interactive: must be a boolean",
      'reports[0].host_mode_safe: must be a boolean or "unknown"',
      "reports[0].typical_seconds: must be a non-negative integer",
      "reports[1]: must be an object",
      "reports[2].name: must be a non-empty string",
      "reports[3].script: must be install-relative, not absolute",
      "reports[4].script: must not contain a .. segment",
      "reports[5].script: must not contain a .. segment",
      "reports[6].script: must stay inside the install (symlinks followed)",
      'reports[7]: repeats "good"',
      "actions[0].args: must be an array of strings",
      "actions[0].effect: must be one of read, local-write, outward",
      "actions[0].manual_only: must be a boolean",
      "actions[0].needs_input: must be an array of strings",
      "actions[1].script: must be a non-empty string",
      "setup.report: must be a non-empty string",
      "setup.modules[0].needs_owner_input: must be a boolean",
      "setup.modules[1].name: must be a non-empty string",
      "signals[0].op: must be one of eq, ne, gt, gte, lt, lte, empty, non_empty",
      "signals[1].field: must be a JSON pointer",
      "signals[2].value: must be a number for op gt",
      "signals[3].severity: must be one of info, attention, blocked",
      "signals[4].resolve: must be {action, args} or {command, args} with string args",
    ];
    expect(contract.cockpit?.dropped).toEqual(dropped);
    expect(sink.lines).toEqual(dropped.map((note) => `Loomwright at ${dir}: capabilities.json cockpit field dropped: ${note}`));

    // What survives: a command keeps its well-typed fields only, an entry keeps its well-typed fields.
    expect(contract.commands).toEqual([
      { name: "backlog", description: "Board" },
      { name: "janitor", description: "Report", effect: "local-write" },
    ]);
    expect(contract.cockpit?.reports).toEqual([
      { name: "good", script: "scripts/good.sh", args: ["--json"], schema_version: null, typical_seconds: null, host_mode_safe: "unknown", scope: null },
    ]);
    expect(contract.cockpit?.actions).toEqual([
      { name: "act", report: null, script: "scripts/good.sh", args: [], effect: null, manual_only: false, never_from_host: false, needs_input: [], refuses: null },
    ]);
    expect(contract.cockpit?.setup).toEqual({ report: null, modules: [{ name: "memory", fix: null, needs_owner_input: false, input_is_secret: false }] });
    expect(contract.cockpit?.signals).toEqual([
      { id: "ok", report: "good", field: "/x~1y", op: "non_empty", value: null, severity: "blocked", resolve: { command: "backlog", args: [] }, explain: null },
    ]);
  });

  it("each escaping script alone: absolute (even inside the install), `..` (even back inside), and a symlink out", () => {
    const cases: [string, (dir: string) => string, string][] = [
      ["absolute inside the install", (dir) => join(dir, "scripts", "good.sh"), "must be install-relative, not absolute"],
      ["`..` that lands back inside", () => "scripts/../scripts/good.sh", "must not contain a .. segment"],
      ["`..` out of the install", () => "../outside/evil.sh", "must not contain a .. segment"],
      ["a symlink to a file outside", () => "scripts/escape.sh", "must stay inside the install (symlinks followed)"],
      ["a backslash `..`", () => "scripts\\..\\..\\outside\\evil.sh", "must not contain a .. segment"],
      ["a NUL byte", () => "scripts/good.sh\u0000", "must not contain a control character"],
    ];
    for (const [what, script, why] of cases) {
      const sink = quiet();
      const dir = badInstall((c, d) => {
        c.reports = [{ name: "r", script: script(d) }];
        c.actions = [{ name: "a", script: script(d) }];
      });
      const contract = readLoomwrightContract(dir, sink);
      expect(contract.cockpit?.reports, what).toEqual([]);
      expect(contract.cockpit?.actions, what).toEqual([]);
      expect(contract.cockpit?.dropped.filter((d) => d.includes(".script:")), what).toEqual([`reports[0].script: ${why}`, `actions[0].script: ${why}`]);
      expect(sink.lines.length, what).toBe(contract.cockpit?.dropped.length);
    }
  });

  it("a script reached through a symlink that stays inside the install is kept", () => {
    const dir = badInstall((c) => {
      c.reports = [{ name: "r", script: "scripts/alias.sh" }];
    });
    symlinkSync(join(dir, "scripts", "good.sh"), join(dir, "scripts", "alias.sh"));
    expect(readLoomwrightContract(dir, quiet()).cockpit?.reports?.map((r) => r.script)).toEqual(["scripts/alias.sh"]);
  });

  it("with no `warn` option the lines go to stderr; a contract refused for a required field warns nothing", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const dir = badInstall();
      readLoomwrightContract(dir);
      expect(write.mock.calls.map((call) => String(call[0])).filter((l) => l.includes("cockpit field dropped"))).toHaveLength(25);
      write.mockClear();
      // D241: the contract is read many times a minute, so a line is said once.
      readLoomwrightContract(dir);
      expect(write).not.toHaveBeenCalled();
      const refused = badInstall((c) => {
        c.hooks = "not an array";
      });
      expect(() => readLoomwrightContract(refused)).toThrow(LoomwrightContractError);
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it("a contract without cockpit fields parses as before: a command entry gets no new key", () => {
    const contract = readLoomwrightContract(install("valid"), quiet());
    for (const c of contract.commands) expect(Object.keys(c).sort(), c.name).toEqual(["description", "name"]);
    expect(contract.cockpit).toEqual({ reports: null, actions: null, setup: null, signals: null, command_effects_declared: false, dropped: [] });
  });
});

describe("explicit null, as Loomwright's contract allows it: reports[].schema_version and actions[].report", () => {
  /** The real 18.18.0 `reports[]` and `actions[]`, verbatim (`fixtures/loomwright/cockpit-18.18.0.json`). */
  const real = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", "loomwright", "cockpit-18.18.0.json"), "utf8")) as {
    reports: Record<string, unknown>[];
    actions: Record<string, unknown>[];
  };

  function install18180(edit?: (c: Record<string, unknown>) => void): string {
    const c = fixtureContract("valid");
    c.plugin_version = "18.18.0";
    c.reports = real.reports.map((r) => ({ ...r }));
    c.actions = real.actions.map((a) => ({ ...a }));
    edit?.(c);
    const dir = install(c);
    mkdirSync(join(dir, "scripts"), { recursive: true });
    for (const e of [...real.reports, ...real.actions]) writeFileSync(join(dir, e.script as string), "#!/bin/sh\n");
    return dir;
  }

  it("the real 18.18.0 entries all parse with no drop note: machine-load, loop-evidence, automate-hold and automate-release survive with null", () => {
    const sink = quiet();
    const contract = readLoomwrightContract(install18180(), sink);
    expect(contract.cockpit?.dropped).toEqual([]);
    expect(sink.lines).toEqual([]);
    expect(contract.cockpit?.reports?.map((r) => r.name)).toEqual(real.reports.map((r) => r.name));
    expect(contract.cockpit?.actions?.map((a) => a.name)).toEqual(real.actions.map((a) => a.name));
    const report = (name: string) => contract.cockpit?.reports?.find((r) => r.name === name);
    const action = (name: string) => contract.cockpit?.actions?.find((a) => a.name === name);
    expect(report("machine-load")).toEqual({ name: "machine-load", script: "scripts/machine-load.sh", args: ["--json"], schema_version: null, typical_seconds: null, host_mode_safe: true, scope: "machine" });
    expect(report("loop-evidence")).toEqual({ name: "loop-evidence", script: "scripts/build-loop-evidence.sh", args: ["--jsonl"], schema_version: null, typical_seconds: null, host_mode_safe: true, scope: "checkout" });
    expect(report("curation-status")?.schema_version).toBe(2);
    expect(action("automate-hold")).toMatchObject({ name: "automate-hold", report: null, script: "scripts/automate-hold.sh", effect: "outward", manual_only: true, needs_input: ["runfile", "reason", "owner_command"] });
    expect(action("automate-release")).toMatchObject({ name: "automate-release", report: null, script: "scripts/automate-hold.sh", effect: "outward", manual_only: true, needs_input: ["runfile", "owner_command"] });
    expect(action("janitor-act")?.report).toBe("janitor");

    // And they reach the cockpit: the resolved contract keeps all four from the contract.
    const resolved = resolveCockpitContract(contract);
    expect(resolved.reports.filter((r) => r.name === "machine-load" || r.name === "loop-evidence").map((r) => [r.name, r.schema_version, r.source])).toEqual([
      ["machine-load", null, "contract"],
      ["loop-evidence", null, "contract"],
    ]);
    expect(resolved.actions.filter((a) => a.report === null).map((a) => a.name)).toEqual(["automate-hold", "automate-release"]);
  });

  it("null is allowed for exactly these two fields: a wrong type there, and null anywhere else, is still dropped and noted", () => {
    const sink = quiet();
    const contract = readLoomwrightContract(
      install18180((c) => {
        const reports = c.reports as Record<string, unknown>[];
        const actions = c.actions as Record<string, unknown>[];
        (reports[0] as Record<string, unknown>).schema_version = -1;
        (reports[1] as Record<string, unknown>).schema_version = "1";
        (reports[2] as Record<string, unknown>).typical_seconds = null;
        (reports[3] as Record<string, unknown>).scope = null;
        (actions[0] as Record<string, unknown>).report = 42;
        (actions[1] as Record<string, unknown>).report = "";
        (actions[2] as Record<string, unknown>).refuses = null;
      }),
      sink,
    );
    expect(contract.cockpit?.dropped).toEqual([
      "reports[0].schema_version: must be a non-negative integer",
      "reports[1].schema_version: must be a non-negative integer",
      "reports[2].typical_seconds: must be a non-negative integer",
      "reports[3].scope: must be a non-empty string",
      "actions[0].report: must be a non-empty string",
      "actions[1].report: must be a non-empty string",
      "actions[2].refuses: must be a non-empty string",
    ]);
    expect(sink.lines).toHaveLength(7);
  });
});
