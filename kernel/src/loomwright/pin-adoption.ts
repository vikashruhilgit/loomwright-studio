// Catch-up for a Loomwright version Studio has no cockpit pin for (the owner presses Catch up on the Loomwright
// page). Studio reads a cockpit from the contract, else from `PINNED_COCKPIT_CONTRACTS` for that exact version, else
// it has none (`resolveCockpitContract`). 18.11.0 still publishes no cockpit section, and the pin stops at 18.7.1,
// so Cleanup, Insights and Setup go empty even though the scripts are still in the install.
//
// Catch-up does not invent a pin. It adopts an entry from the newest pinned version only when that entry's script
// bytes are the bytes the pin was read from (`PIN_SCRIPT_SHA256`, 18.7.1, hashed 2026-12-07). A script that differs,
// or is missing, is withheld and named. Command effects are never adopted: an unread effect stays the strongest
// (`outward`). A setup module the pin never runs (`script: null`, providers) is adopted with the pin, because
// catch-up still does not run it.
//
// The owner's press writes `<dataDir>/config/loomwright-pin-adoption.json` (inspectable, `config/` is protected).
// Later reads adopt only names in that file whose script still matches. Nothing here is applied until the press.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isInsideResolved } from "../protected-paths.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "./cockpit-contract.js";
import type { CockpitContractInput, ResolvedCockpitContract } from "./cockpit-contract.js";

/** The pinned version catch-up copies from. The newest key of `PINNED_COCKPIT_CONTRACTS`. */
export const PIN_CATCH_UP_FROM = "18.7.1";

/** One cockpit entry catch-up can adopt or withhold. `script` null: the pin never runs it. */
export interface CatchUpEntry {
  readonly kind: "report" | "action" | "signal" | "setup";
  readonly name: string;
  /** Install-relative. Null when the pin runs no script for it. */
  readonly script: string | null;
  /** A signal's report, or an action's report. */
  readonly report: string | null;
}

/**
 * The 18.7.1 pin's entries, in pin order. A test checks these names and scripts against `PINNED_COCKPIT_CONTRACTS`
 * and `PINNED_SETUP_STATUS`, so a pin edit that is not reflected here fails.
 */
export const CATCH_UP_SOURCE: readonly CatchUpEntry[] = Object.freeze([
  Object.freeze({ kind: "report" as const, name: "backlog", script: "scripts/automate-helpers.sh", report: null }),
  Object.freeze({ kind: "report" as const, name: "janitor", script: "scripts/janitor-report.sh", report: null }),
  Object.freeze({ kind: "report" as const, name: "feature-scorecard", script: "scripts/build-feature-scorecard.sh", report: null }),
  Object.freeze({ kind: "report" as const, name: "curation-status", script: "scripts/curation-status.sh", report: null }),
  Object.freeze({ kind: "report" as const, name: "machine-load", script: "scripts/machine-load.sh", report: null }),
  Object.freeze({ kind: "report" as const, name: "loop-evidence", script: "scripts/build-loop-evidence.sh", report: null }),
  Object.freeze({ kind: "action" as const, name: "janitor-act", script: "scripts/janitor-report.sh", report: "janitor" }),
  Object.freeze({ kind: "signal" as const, name: "janitor-actionable", script: null, report: "janitor" }),
  Object.freeze({ kind: "signal" as const, name: "backlog-stale-runs", script: null, report: "backlog" }),
  Object.freeze({ kind: "signal" as const, name: "backlog-unknown", script: null, report: "backlog" }),
  Object.freeze({ kind: "signal" as const, name: "backlog-follow-up", script: null, report: "backlog" }),
  Object.freeze({ kind: "setup" as const, name: "base-branch", script: "scripts/setup-base-branch.sh", report: null }),
  Object.freeze({ kind: "setup" as const, name: "memory", script: "scripts/setup-memory.sh", report: null }),
  Object.freeze({ kind: "setup" as const, name: "providers-routing", script: "scripts/setup-routing.sh", report: null }),
  Object.freeze({ kind: "setup" as const, name: "statusline", script: "scripts/setup-statusline.sh", report: null }),
  Object.freeze({ kind: "setup" as const, name: "providers", script: null, report: null }),
]);

/**
 * sha256 of each pinned script at 18.7.1 (`/Users/<name>/.claude/plugins/cache/atelier/loomwright/18.7.1/`),
 * hashed 2026-12-07. Keyed by the install-relative path.
 */
export const PIN_SCRIPT_SHA256: Readonly<Record<string, string>> = Object.freeze({
  "scripts/automate-helpers.sh": "ff656ea9af157432d005d85f2c99eac4ec1416f85ebbbe30a38f99a2668f1d23",
  "scripts/janitor-report.sh": "e7f795428901da4857a14737dbe8e22ffa025856cf24a9695d33193c7712bb42",
  "scripts/build-feature-scorecard.sh": "f44784339694034055b03b16510308b4cc922feae86bc99dca745865227f6660",
  "scripts/curation-status.sh": "598e45eef951f4bd3540a1504d3ab99bdc2b73bfd07ad9cc38b11d32c603ae22",
  "scripts/machine-load.sh": "77aeab9c7693079bda56ad5ea0d482a27543cf8fbdb6ded27569b96ddc2a25f2",
  "scripts/build-loop-evidence.sh": "8d62e79dbfa701df0c207baab419a41e9e3cebb0487e141a631f2c4a14709f98",
  "scripts/setup-base-branch.sh": "4a468615db25ce2678c6c719112304804f5e80de83523156e10a798332619e1f",
  "scripts/setup-memory.sh": "e4e9fdb0c0b0ba6e857be3f49f4a529fbd1700c44a97f51f0a29878993b91c83",
  "scripts/setup-routing.sh": "7c0975bf1c13c713ef4ee33983d3b7871cdf8e1aa6fec4f057abf0b9b5216309",
  "scripts/setup-statusline.sh": "d024f87929e8740fa4a2f1b3120a4d7aedbeb4136942de917772fa1a3647fce5",
});

/** Where the owner's catch-up is kept, under the data dir. */
export const PIN_ADOPTION_FILE = join("config", "loomwright-pin-adoption.json");

export type CatchUpEffects = "pinned" | "declared" | "unread";

export interface CatchUpItem {
  readonly kind: CatchUpEntry["kind"];
  readonly name: string;
  readonly script: string | null;
  readonly reason: string;
}

export interface CatchUpPlan {
  readonly from_version: string | null;
  readonly effects: CatchUpEffects;
  /** Matching entries not yet in the adoption file. The button adopts these. */
  readonly pending: readonly CatchUpItem[];
  /** Entries whose script differs or whose report was withheld. The button leaves these out. */
  readonly withheld: readonly CatchUpItem[];
  /** Every matching entry, pending or already adopted. This is what a press writes. */
  readonly adoptable: readonly CatchUpItem[];
}

export interface StoredAdoption {
  readonly plugin_version: string;
  readonly install_path: string;
  readonly from_version: string;
  readonly adopted_at: string;
  readonly reports: readonly string[];
  readonly actions: readonly string[];
  readonly signals: readonly string[];
  readonly setup_modules: readonly string[];
}

const KINDS = ["report", "action", "signal", "setup"] as const;

const keyOf = (kind: string, name: string): string => `${kind}:${name}`;

/** Whether `version` is a key of the pinned cockpit table. */
export function isExactCockpitPin(version: string): boolean {
  return Object.hasOwn(PINNED_COCKPIT_CONTRACTS, version);
}

function declaredSections(contract: CockpitContractInput): { readonly reports: boolean; readonly actions: boolean; readonly signals: boolean; readonly setup: boolean } {
  const cockpit = contract.cockpit;
  if (cockpit === undefined) return { reports: false, actions: false, signals: false, setup: false };
  return { reports: cockpit.reports !== null, actions: cockpit.actions !== null, signals: cockpit.signals !== null, setup: cockpit.setup !== null };
}

function effectsOf(contract: CockpitContractInput): CatchUpEffects {
  const declares = contract.cockpit?.command_effects_declared === true || contract.commands.some((c) => c.effect !== undefined || c.exclusive !== undefined);
  if (declares) return "declared";
  if (isExactCockpitPin(contract.plugin_version)) return "pinned";
  return "unread";
}

/**
 * What catch-up would adopt and withhold. Pure. `sha256` returns the install's current hash, or null when the
 * script is missing or outside the install. `already` holds `kind:name` keys the adoption file still verifies.
 */
export function planCatchUp(input: {
  readonly pluginVersion: string;
  readonly declared: { readonly reports: boolean; readonly actions: boolean; readonly signals: boolean; readonly setup: boolean };
  readonly effects: CatchUpEffects;
  readonly entries: readonly CatchUpEntry[];
  readonly sha256: (script: string) => string | null;
  readonly expectedSha256: Readonly<Record<string, string>>;
  readonly already: ReadonlySet<string>;
}): CatchUpPlan {
  const idle = (effects: CatchUpEffects): CatchUpPlan => ({ from_version: null, effects, pending: [], withheld: [], adoptable: [] });
  if (isExactCockpitPin(input.pluginVersion)) return idle(input.effects === "unread" ? "pinned" : input.effects);
  if (input.declared.reports && input.declared.actions && input.declared.signals && input.declared.setup) return idle(input.effects);

  const scriptState = new Map<string, "match" | "differ">();
  const stateOf = (script: string | null): "match" | "differ" | "none" => {
    if (script === null) return "none";
    const cached = scriptState.get(script);
    if (cached !== undefined) return cached;
    const expected = Object.hasOwn(input.expectedSha256, script) ? input.expectedSha256[script] : undefined;
    const actual = input.sha256(script);
    const state = expected !== undefined && actual === expected ? "match" : "differ";
    scriptState.set(script, state);
    return state;
  };

  const sectionOf = (kind: CatchUpEntry["kind"]): "reports" | "actions" | "signals" | "setup" =>
    kind === "signal" ? "signals" : kind === "setup" ? "setup" : kind === "action" ? "actions" : "reports";
  const reportMatch = new Map<string, boolean>();
  for (const entry of input.entries) {
    if (entry.kind !== "report" || input.declared.reports) continue;
    reportMatch.set(entry.name, stateOf(entry.script) === "match");
  }

  const pending: CatchUpItem[] = [];
  const withheld: CatchUpItem[] = [];
  const adoptable: CatchUpItem[] = [];
  for (const entry of input.entries) {
    if (input.declared[sectionOf(entry.kind)]) continue;
    const scriptStateNow = stateOf(entry.script);
    let reason: string | null = null;
    if (entry.script !== null && scriptStateNow === "differ") reason = `its script differs from Loomwright ${PIN_CATCH_UP_FROM}, or is missing`;
    else if (entry.report !== null && input.declared.reports) reason = "its report is declared by the contract, so this pin is not applied to it";
    else if (entry.report !== null && reportMatch.get(entry.report) !== true) reason = "its report is left unread";
    const item: CatchUpItem = {
      kind: entry.kind,
      name: entry.name,
      script: entry.script,
      reason: reason ?? (entry.script === null ? `Loomwright ${PIN_CATCH_UP_FROM} does not run it` : `same bytes as Loomwright ${PIN_CATCH_UP_FROM}`),
    };
    if (reason !== null) {
      withheld.push(item);
      continue;
    }
    adoptable.push(item);
    if (!input.already.has(keyOf(entry.kind, entry.name))) pending.push(item);
  }
  return { from_version: PIN_CATCH_UP_FROM, effects: input.effects, pending, withheld, adoptable };
}

function sha256File(installPath: string, script: string): string | null {
  const abs = resolve(installPath, script);
  if (!isInsideResolved(abs, installPath)) return null;
  try {
    return createHash("sha256").update(readFileSync(abs)).digest("hex");
  } catch {
    return null;
  }
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function parseAdoption(value: unknown): StoredAdoption | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.plugin_version !== "string" || typeof row.install_path !== "string" || typeof row.from_version !== "string" || typeof row.adopted_at !== "string") return undefined;
  if (!isStringList(row.reports) || !isStringList(row.actions) || !isStringList(row.signals) || !isStringList(row.setup_modules)) return undefined;
  return {
    plugin_version: row.plugin_version,
    install_path: row.install_path,
    from_version: row.from_version,
    adopted_at: row.adopted_at,
    reports: row.reports,
    actions: row.actions,
    signals: row.signals,
    setup_modules: row.setup_modules,
  };
}

function readAdoptions(dataDir: string): StoredAdoption[] {
  let text: string;
  try {
    text = readFileSync(join(dataDir, PIN_ADOPTION_FILE), "utf8");
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { adoptions?: unknown }).adoptions)) return [];
  return ((parsed as { adoptions: unknown[] }).adoptions.map(parseAdoption).filter((row) => row !== undefined) as StoredAdoption[]);
}

function writeAdoptions(dataDir: string, rows: readonly StoredAdoption[]): void {
  writeFileAtomic(join(dataDir, PIN_ADOPTION_FILE), `${JSON.stringify({ adoptions: rows }, null, 2)}\n`);
}

/** The stored catch-up for this install and version whose scripts still match, or null. */
export function verifiedAdoption(dataDir: string, pluginVersion: string, installPath: string, expectedSha256: Readonly<Record<string, string>> = PIN_SCRIPT_SHA256): StoredAdoption | null {
  const row = readAdoptions(dataDir).find((r) => r.plugin_version === pluginVersion && r.install_path === installPath && r.from_version === PIN_CATCH_UP_FROM);
  if (row === undefined) return null;
  const matches = (entry: CatchUpEntry): boolean => {
    if (entry.script === null) return true;
    const expected = Object.hasOwn(expectedSha256, entry.script) ? expectedSha256[entry.script] : undefined;
    return expected !== undefined && sha256File(installPath, entry.script) === expected;
  };
  const keep = (kind: CatchUpEntry["kind"], names: readonly string[]): string[] =>
    names.filter((name) => {
      const entry = CATCH_UP_SOURCE.find((e) => e.kind === kind && e.name === name);
      return entry !== undefined && matches(entry);
    });
  const reports = keep("report", row.reports);
  const reportSet = new Set(reports);
  const linked = (kind: "action" | "signal", names: readonly string[]): string[] =>
    keep(kind, names).filter((name) => {
      const entry = CATCH_UP_SOURCE.find((e) => e.kind === kind && e.name === name);
      return entry !== undefined && (entry.report === null || reportSet.has(entry.report));
    });
  return { ...row, reports, actions: linked("action", row.actions), signals: linked("signal", row.signals), setup_modules: keep("setup", row.setup_modules) };
}

function alreadyKeys(row: StoredAdoption | null): Set<string> {
  const keys = new Set<string>();
  if (row === null) return keys;
  for (const name of row.reports) keys.add(keyOf("report", name));
  for (const name of row.actions) keys.add(keyOf("action", name));
  for (const name of row.signals) keys.add(keyOf("signal", name));
  for (const name of row.setup_modules) keys.add(keyOf("setup", name));
  return keys;
}

/** The plan for this install, given what is already verified on disk. */
export function catchUpPlan(contract: CockpitContractInput, installPath: string, dataDir: string, expectedSha256: Readonly<Record<string, string>> = PIN_SCRIPT_SHA256): CatchUpPlan {
  const saved = verifiedAdoption(dataDir, contract.plugin_version, installPath, expectedSha256);
  return planCatchUp({
    pluginVersion: contract.plugin_version,
    declared: declaredSections(contract),
    effects: effectsOf(contract),
    entries: CATCH_UP_SOURCE,
    sha256: (script) => sha256File(installPath, script),
    expectedSha256,
    already: alreadyKeys(saved),
  });
}

/** What the Loomwright page reads. `plugin_version` null when no install resolved. */
export function catchUpView(contract: CockpitContractInput | null, installPath: string | null, dataDir: string): {
  readonly plugin_version: string | null;
  readonly from_version: string | null;
  readonly pending: readonly CatchUpItem[];
  readonly withheld: readonly CatchUpItem[];
  readonly effects: CatchUpEffects;
} {
  if (contract === null || installPath === null) return { plugin_version: null, from_version: null, pending: [], withheld: [], effects: "unread" };
  const plan = catchUpPlan(contract, installPath, dataDir);
  return { plugin_version: contract.plugin_version, from_version: plan.from_version, pending: plan.pending, withheld: plan.withheld, effects: plan.effects };
}

function names(items: readonly CatchUpItem[], kind: CatchUpEntry["kind"]): string[] {
  return items.filter((i) => i.kind === kind).map((i) => i.name);
}

/**
 * Write the adoptable entries for this install (the press). Returns the plan after the write, so `pending` is empty
 * when the write landed. An exact pin or a contract that declares every section writes nothing.
 */
export function applyCatchUp(dataDir: string, contract: CockpitContractInput, installPath: string, at: Date, expectedSha256: Readonly<Record<string, string>> = PIN_SCRIPT_SHA256): CatchUpPlan {
  const plan = catchUpPlan(contract, installPath, dataDir, expectedSha256);
  if (plan.from_version === null) return plan;
  const next: StoredAdoption = {
    plugin_version: contract.plugin_version,
    install_path: installPath,
    from_version: plan.from_version,
    adopted_at: at.toISOString(),
    reports: names(plan.adoptable, "report"),
    actions: names(plan.adoptable, "action"),
    signals: names(plan.adoptable, "signal"),
    setup_modules: names(plan.adoptable, "setup"),
  };
  const rows = readAdoptions(dataDir).filter((r) => r.plugin_version !== next.plugin_version || r.install_path !== next.install_path);
  writeAdoptions(dataDir, [...rows, next]);
  return { ...plan, pending: [] };
}

/** Setup module names the adoption file still verifies, for a version with no exact setup pin. */
export function adoptedSetupModuleNames(dataDir: string, pluginVersion: string, installPath: string): readonly string[] {
  if (isExactCockpitPin(pluginVersion)) return [];
  return verifiedAdoption(dataDir, pluginVersion, installPath)?.setup_modules ?? [];
}

function sourceCockpit(): ResolvedCockpitContract {
  return resolveCockpitContract({ plugin_version: PIN_CATCH_UP_FROM, commands: [] });
}

/**
 * The cockpit Studio reads for an install: the contract or the exact pin, and, when the owner has caught up, the
 * adopted entries whose scripts still match. Command effects are unchanged (never adopted).
 */
export function resolveInstallCockpit(contract: CockpitContractInput, installPath: string, dataDir: string, expectedSha256: Readonly<Record<string, string>> = PIN_SCRIPT_SHA256): ResolvedCockpitContract {
  const base = resolveCockpitContract(contract);
  const saved = verifiedAdoption(dataDir, contract.plugin_version, installPath, expectedSha256);
  if (saved === null || isExactCockpitPin(contract.plugin_version)) return base;
  const declared = declaredSections(contract);
  const source = sourceCockpit();
  const keepName = <T extends { readonly name: string }>(list: readonly T[], wanted: ReadonlySet<string>): T[] => list.filter((t) => wanted.has(t.name));
  const keepId = <T extends { readonly id: string }>(list: readonly T[], wanted: ReadonlySet<string>): T[] => list.filter((t) => wanted.has(t.id));
  return {
    ...base,
    reports: declared.reports ? base.reports : keepName(source.reports, new Set(saved.reports)),
    actions: declared.actions ? base.actions : keepName(source.actions, new Set(saved.actions)),
    signals: declared.signals ? base.signals : keepId(source.signals, new Set(saved.signals)),
  };
}

/** The kinds, so a caller can tell a signal id from a report name without a second list. */
export const CATCH_UP_KINDS = KINDS;
