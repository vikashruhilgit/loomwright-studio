// Catch-up for a Loomwright version Studio has no cockpit pin for (the owner presses Catch up on the Loomwright
// page). Studio reads a cockpit from the contract, else from `PINNED_COCKPIT_CONTRACTS` for that exact version, else
// it has none (`resolveCockpitContract`). Loomwright still publishes no cockpit section (18.11.4), so a version newer
// than the last pin gets empty Cleanup, Insights and Setup even though the scripts are still in the install.
//
// Catch-up does not invent a pin. It adopts an entry from the newest pinned version only when that entry's script,
// and every script and module folder it runs (`PIN_SCRIPT_CLOSURE`), are the bytes the pin was read from
// (`PIN_SCRIPT_SHA256`, 18.11.4). A script that differs, or runs something that differs or is missing, is withheld
// and named. Command effects are never adopted: an unread effect stays the strongest
// (`outward`). A setup module the pin never runs (`script: null`, providers) is adopted with the pin, because
// catch-up still does not run it.
//
// The owner's press writes `<dataDir>/config/loomwright-pin-adoption.json` (inspectable, `config/` is protected).
// Later reads adopt only names in that file whose script still matches. Nothing here is applied until the press.
import { readRunText } from "../fence/read-plain.js";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { isInsideResolved } from "../protected-paths.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "./cockpit-contract.js";
import type { CockpitContractInput, ResolvedCockpitContract } from "./cockpit-contract.js";

/** The pinned version catch-up copies from. The newest key of `PINNED_COCKPIT_CONTRACTS`. */
export const PIN_CATCH_UP_FROM = "18.11.4";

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
 * The catch-up source pin's entries (`PIN_CATCH_UP_FROM`), in pin order. A test checks these names and scripts against `PINNED_COCKPIT_CONTRACTS`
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
 * What each pinned script runs at `PIN_CATCH_UP_FROM` (the same at 18.7.1, 18.11.0 and 18.11.4), besides itself: every
 * script it names by path (`$HERE/x.sh`, `$script_dir/x.sh`, `. "$dir/x.sh"`), followed transitively, comments
 * dropped. A path ending in `/` is a module
 * folder (`automate-helpers.d/`) the script loads by name at run time, so every file in it counts, and a module added
 * or removed changes the digest. Found in review of #383: on 18.11.0 `janitor-report.sh` was byte-identical to
 * 18.7.1 while the `automate-helpers.sh` and `run-lock.sh` it runs had changed, and checking the entry script alone
 * adopted `janitor-act`. `kernel/test/pin-adoption.test.ts` re-derives this table and the digests below from the
 * `PIN_CATCH_UP_FROM` install when one is on the machine.
 */
export const PIN_SCRIPT_CLOSURE: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "scripts/automate-helpers.sh": Object.freeze(["scripts/automate-dismissed.sh", "scripts/automate-helpers.d/", "scripts/automate-lanes.d/", "scripts/automate-lanes.sh", "scripts/automate-merge-watch.sh", "scripts/automate-trail.d/", "scripts/automate-trail.sh", "scripts/automate-wave.sh", "scripts/brief-pointer.sh", "scripts/build-capabilities.sh", "scripts/ci-slot.sh", "scripts/classify-risk.sh", "scripts/contained-path-lib.sh", "scripts/emit-script-event.sh", "scripts/host-mode.sh", "scripts/lane-policy.sh", "scripts/machine-load.sh", "scripts/meta-sync.d/", "scripts/meta-sync.sh", "scripts/notify-click-target.sh", "scripts/notify-desktop.sh", "scripts/phase-timing.sh", "scripts/proc-registry.sh", "scripts/progress-line-match.sh", "scripts/propose-common.sh", "scripts/protection-paid-plan.sh", "scripts/read-token-ledger.sh", "scripts/reconcile-jobs.sh", "scripts/required-checks-named.sh", "scripts/required-checks-rulesets.sh", "scripts/requirement-heading.sh", "scripts/resolve-base-branch.sh", "scripts/resolve-egress-config.sh", "scripts/resolve-loomwright-root.sh", "scripts/rules-check.sh", "scripts/rules-gate-verdict.sh", "scripts/rules-replay-lib.sh", "scripts/run-lock.sh", "scripts/run-root.sh", "scripts/send-telemetry-core.sh", "scripts/send-telemetry.sh", "scripts/send-webhook.sh", "scripts/setup-memory.d/", "scripts/setup-memory.sh", "scripts/token-ledger-call-kinds.sh", "scripts/wait-for-checks-line.sh", "scripts/wait-for-checks.sh", "scripts/worktree-salvage.sh"]),
  "scripts/janitor-report.sh": Object.freeze(["scripts/automate-dismissed.sh", "scripts/automate-helpers.d/", "scripts/automate-helpers.sh", "scripts/automate-lanes.d/", "scripts/automate-lanes.sh", "scripts/automate-merge-watch.sh", "scripts/automate-trail.d/", "scripts/automate-trail.sh", "scripts/automate-wave.sh", "scripts/brief-pointer.sh", "scripts/build-capabilities.sh", "scripts/ci-slot.sh", "scripts/classify-risk.sh", "scripts/contained-path-lib.sh", "scripts/curation-status.sh", "scripts/emit-script-event.sh", "scripts/host-mode.sh", "scripts/lane-policy.sh", "scripts/machine-load.sh", "scripts/meta-sync.d/", "scripts/meta-sync.sh", "scripts/notify-click-target.sh", "scripts/notify-desktop.sh", "scripts/phase-timing.sh", "scripts/proc-registry.sh", "scripts/progress-line-match.sh", "scripts/propose-common.sh", "scripts/protection-paid-plan.sh", "scripts/read-token-ledger.sh", "scripts/reconcile-jobs.sh", "scripts/required-checks-named.sh", "scripts/required-checks-rulesets.sh", "scripts/requirement-heading.sh", "scripts/resolve-base-branch.sh", "scripts/resolve-egress-config.sh", "scripts/resolve-loomwright-root.sh", "scripts/retention-sweep.sh", "scripts/rules-check.sh", "scripts/rules-gate-verdict.sh", "scripts/rules-replay-lib.sh", "scripts/run-lock.sh", "scripts/run-root.sh", "scripts/send-telemetry-core.sh", "scripts/send-telemetry.sh", "scripts/send-webhook.sh", "scripts/setup-memory.d/", "scripts/setup-memory.sh", "scripts/token-ledger-call-kinds.sh", "scripts/wait-for-checks-line.sh", "scripts/wait-for-checks.sh", "scripts/worktree-salvage.sh"]),
  "scripts/build-feature-scorecard.sh": Object.freeze([]),
  "scripts/curation-status.sh": Object.freeze([]),
  "scripts/machine-load.sh": Object.freeze([]),
  "scripts/build-loop-evidence.sh": Object.freeze([]),
  "scripts/setup-base-branch.sh": Object.freeze(["scripts/contained-path-lib.sh", "scripts/drain-gh-read.sh", "scripts/protection-paid-plan.sh", "scripts/required-checks-named.sh", "scripts/required-checks-rulesets.sh", "scripts/resolve-base-branch.sh"]),
  "scripts/setup-memory.sh": Object.freeze(["scripts/contained-path-lib.sh", "scripts/emit-script-event.sh", "scripts/host-mode.sh", "scripts/resolve-egress-config.sh", "scripts/run-root.sh", "scripts/send-telemetry-core.sh", "scripts/send-telemetry.sh", "scripts/setup-memory.d/"]),
  "scripts/setup-routing.sh": Object.freeze(["scripts/contained-path-lib.sh", "scripts/resolve-egress-config.sh", "scripts/resolve-routing.sh", "scripts/setup-providers.sh"]),
  "scripts/setup-statusline.sh": Object.freeze(["scripts/status-line.sh"]),
});

/**
 * The 18.11.4 digest of each pinned script together with everything it runs (`PIN_SCRIPT_CLOSURE`), computed
 * 2026-12-08 from `~/.claude/plugins/cache/atelier/loomwright/18.11.4/` by `closureSha256`. Keyed by the
 * install-relative entry script. Moved from 18.11.0 when 18.11.4 was pinned: two differ (automate-helpers and
 * janitor-report, through `automate-trail.d/` and the janitor's new `run-finalize`;
 * `docs/evidence/pin-loomwright-18.11.4.md`), the rest are unchanged.
 */
export const PIN_SCRIPT_SHA256: Readonly<Record<string, string>> = Object.freeze({
  "scripts/automate-helpers.sh": "3a77826b34434366b6448cf113e4840f70b6dea40ba19e3bef53072f851cde05",
  "scripts/janitor-report.sh": "87184e5b79da1c87ee486348ff1902da67ddfb28df24b971d8bc488ff2c7686d",
  "scripts/build-feature-scorecard.sh": "91bd7dec760971c1f60f3026675b123043a0b36d250438c6be381591257401a9",
  "scripts/curation-status.sh": "cbe8e06e69cba7db5ae421f808b4bc471e14fa17a6389d6063b14dde6aff6ce4",
  "scripts/machine-load.sh": "5b07c1bd8d4fb072731bb89340a7bba44830e8d97f1328417e07858de5cf3333",
  "scripts/build-loop-evidence.sh": "dd7c94de0e25093be8d1a4006d51def81ef238f3c616e8b4e63aa39cc374b1bb",
  "scripts/setup-base-branch.sh": "040abacf2d9cbb2c32f72bd0c6f6b277dbb0b577a1d8cd86cd57dfae3937a207",
  "scripts/setup-memory.sh": "8cd09a807977191636f95b392b0f3020d39e0cde3471f16bed8f5b615a8f4e3c",
  "scripts/setup-routing.sh": "3bc781b653581c4b3b0cae9d2da957ad92d44eec9e099133153047ceb9cfe261",
  "scripts/setup-statusline.sh": "43f143f5b016461e2a723e63c9c47f1c13c9355edcb47a3d0e5f8e15f5c0f858",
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

/** Where a contract's command effects come from: its own declaration, Studio's exact pin, or nowhere (`unread`: every command reads outward). */
export function effectsOf(contract: CockpitContractInput): CatchUpEffects {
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

/** The digests catch-up compares against, and what each pinned script runs. Tests pass their own. */
export interface PinHashes {
  readonly sha256: Readonly<Record<string, string>>;
  readonly closure: Readonly<Record<string, readonly string[]>>;
}

export const PIN_HASHES: PinHashes = Object.freeze({ sha256: PIN_SCRIPT_SHA256, closure: PIN_SCRIPT_CLOSURE });

/** One file's sha256, cached by path, size, mtime and inode so a cockpit read does not re-hash an unchanged install. */
const fileHashCache = new Map<string, { readonly stamp: string; readonly sha256: string }>();

function fileSha256(abs: string): string {
  const st = statSync(abs);
  const stamp = `${st.size}:${st.mtimeMs}:${st.ino}`;
  const cached = fileHashCache.get(abs);
  if (cached !== undefined && cached.stamp === stamp) return cached.sha256;
  const sha256 = createHash("sha256").update(readFileSync(abs)).digest("hex");
  fileHashCache.set(abs, { stamp, sha256 });
  return sha256;
}

/** Every file under an install-relative folder (`scripts/x.d/`), sorted, as install-relative paths. */
function filesUnder(installPath: string, folder: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const entry of readdirSync(resolve(installPath, rel), { withFileTypes: true })) {
      const path = `${rel}${entry.name}`;
      if (entry.isDirectory()) walk(`${path}/`);
      else out.push(path);
    }
  };
  walk(folder);
  return out;
}

/**
 * The digest of `script` with everything it runs (`closure[script]`, else the script alone): the files, folders
 * expanded, sorted, one `<path>\0<sha256>\n` line each, hashed. Null when any of them is missing, unreadable, or
 * resolves outside the install (a symlink out of it included), so it can never equal a pinned digest.
 */
export function closureSha256(installPath: string, script: string, closure: Readonly<Record<string, readonly string[]>> = PIN_SCRIPT_CLOSURE): string | null {
  const members = [script, ...(Object.hasOwn(closure, script) ? (closure[script] ?? []) : [])];
  try {
    const files = new Set<string>();
    for (const member of members) {
      const abs = resolve(installPath, member);
      if (!isInsideResolved(abs, installPath)) return null;
      for (const file of member.endsWith("/") ? filesUnder(installPath, member) : [member]) files.add(file);
    }
    const hash = createHash("sha256");
    for (const file of [...files].sort()) {
      const abs = resolve(installPath, file);
      if (!isInsideResolved(abs, installPath)) return null;
      hash.update(`${file}\0${fileSha256(abs)}\n`);
    }
    return hash.digest("hex");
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
    text = readRunText(join(dataDir, PIN_ADOPTION_FILE));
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
export function verifiedAdoption(dataDir: string, pluginVersion: string, installPath: string, pin: PinHashes = PIN_HASHES): StoredAdoption | null {
  const row = readAdoptions(dataDir).find((r) => r.plugin_version === pluginVersion && r.install_path === installPath && r.from_version === PIN_CATCH_UP_FROM);
  if (row === undefined) return null;
  const matches = (entry: CatchUpEntry): boolean => {
    if (entry.script === null) return true;
    const expected = Object.hasOwn(pin.sha256, entry.script) ? pin.sha256[entry.script] : undefined;
    return expected !== undefined && closureSha256(installPath, entry.script, pin.closure) === expected;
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
export function catchUpPlan(contract: CockpitContractInput, installPath: string, dataDir: string, pin: PinHashes = PIN_HASHES): CatchUpPlan {
  const saved = verifiedAdoption(dataDir, contract.plugin_version, installPath, pin);
  return planCatchUp({
    pluginVersion: contract.plugin_version,
    declared: declaredSections(contract),
    effects: effectsOf(contract),
    entries: CATCH_UP_SOURCE,
    sha256: (script) => closureSha256(installPath, script, pin.closure),
    expectedSha256: pin.sha256,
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
export function applyCatchUp(dataDir: string, contract: CockpitContractInput, installPath: string, at: Date, pin: PinHashes = PIN_HASHES): CatchUpPlan {
  const plan = catchUpPlan(contract, installPath, dataDir, pin);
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
export function resolveInstallCockpit(contract: CockpitContractInput, installPath: string, dataDir: string, pin: PinHashes = PIN_HASHES): ResolvedCockpitContract {
  const base = resolveCockpitContract(contract);
  const saved = verifiedAdoption(dataDir, contract.plugin_version, installPath, pin);
  if (saved === null || isExactCockpitPin(contract.plugin_version)) return base;
  const declared = declaredSections(contract);
  const source = sourceCockpit();
  const keepName = <T extends { readonly name: string }>(list: readonly T[], wanted: ReadonlySet<string>): T[] => list.filter((t) => wanted.has(t.name));
  const keepId = <T extends { readonly id: string }>(list: readonly T[], wanted: ReadonlySet<string>): T[] => list.filter((t) => wanted.has(t.id));
  return {
    ...base,
    // The owner's Catch up adopted a checked cockpit for this install: Studio knows what it shows.
    cockpit_status: base.cockpit_status === "declared" ? "declared" : "pinned",
    reports: declared.reports ? base.reports : keepName(source.reports, new Set(saved.reports)),
    actions: declared.actions ? base.actions : keepName(source.actions, new Set(saved.actions)),
    signals: declared.signals ? base.signals : keepId(source.signals, new Set(saved.signals)),
  };
}

/** The kinds, so a caller can tell a signal id from a report name without a second list. */
export const CATCH_UP_KINDS = KINDS;
