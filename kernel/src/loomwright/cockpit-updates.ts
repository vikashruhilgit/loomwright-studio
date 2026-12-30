// What a Loomwright update changes in the cockpit (lc-4, AC6-AC9), for the version watcher (`./version-note.ts`).
//
// The cockpit diff (`diffCockpitSections`). Both contracts are resolved exactly as the cockpit resolves them
// (`resolveCockpitContract`: each section from the contract when it declares it, else the pinned table for that exact
// version, else empty), read tolerantly: text that is not a JSON object is a contract with nothing in it, never a
// throw, and a wrong-typed entry is dropped (silently here: the adapter already warned when it read the install).
// Then, per section: reports, guarded actions, setup modules (each keyed by name) and signals (keyed by id) added,
// removed or changed (the names of the fields that differ, never their values); a command's changed `effect` or
// `exclusive`; a section whose source moved from `pinned` to `contract`; each cockpit action (`cockpitActionsOf`:
// every command and guarded action) whose effect became broader; the rows of the readiness checklist the setup gives
// (`setup:<module>`, as `./readiness.ts` builds them); and the `--flag` words the old cockpit's args used that the new
// one's no longer do.
//
// The proposals (`planCockpitUpdate`). Read-only SQL on the store: the saved workspaces (each one's checklist
// changes when the setup rows do: the setup is the contract's, the same for every workspace), and the playbooks whose
// current version's step text (`intent`) names a command the update removed or whose effect or `exclusive` changed
// (`/loomwright:<name>` or `/<name>` as a whole word) or a removed `--flag` (as a whole word). It writes no playbook
// and no setup: each is only listed, for the owner (invariant 1). A false match costs one dismissed suggestion.
//
// The reset (`applyCockpitUpdate`). The one thing an update applies by itself: an owner's `auto` is consent to one
// action as it was, so it never carries over to a changed one. A stored `auto` mode goes back to `ask`
// (`resetBroadenedAutoModes`, `./actions.ts`, the one module that writes the modes table) for every cockpit action of
// the new contract whose effect became broader (`broadened`) or that changed in a way that lets an Auto start do more
// or something else (`reconsent`, `ConsentChangeReason`):
// - `returned`: it is not in the old contract. Mode rows outlive the action (only removing the workspace deletes
//   them), so an action that left and comes back finds the `auto` the owner gave the old one. The rule is one rule
//   whatever its effect now is (broader, equal or narrower): the kernel never carries consent across a remove and
//   return, because the old action's effect is not in the diffed pair and the owner never saw the returning one.
//   A truly new action has no row, so nothing is reset (it runs as `manual`).
// - `kind_changed`: a command became a guarded action, or the reverse (a different thing runs under the name);
// - `exclusive_dropped`: a command that ran one at a time per checkout (`exclusive`) no longer does;
// - `guard_lifted`: it was always `manual` (`forcedManualReason`) and no longer is, so a stored `auto` would start
//   applying for the first time;
// - `run_changed`: a guarded action's script or args template changed.
// It only narrows (`auto` → `ask`, `set_by = 'kernel'`); a row in any other mode is untouched. Run inside the
// watcher's transaction, with the notification that says so.
//
// Honest limits: the watcher resolves the user-scope install, so a workspace whose project-scope install differs is
// listed (and its modes reset) by the user-scope contract all the same; that only ever narrows a mode. The diff is
// between the last version the watcher recorded and the one it sees now: an action that was removed and returned
// between two checks (the kernel was down across the middle version) is in both and unchanged, so it is not reset. A
// command's own prompt text is not in the contract, so a command that keeps its name, effect and `exclusive` keeps
// its mode. A same-version install whose contract differs is recorded silently (`./version-note.ts`), with no diff.
//
// Imports only `node:*`, its siblings and type-level kernel modules (never the Agent SDK: the `studio` CLI loads the
// version watcher).
import { cockpitActionsOf, forcedManualReason, resetBroadenedAutoModes } from "./actions.js";
import type { CockpitActionDef, KernelModeReset } from "./actions.js";
import { PINNED_COCKPIT_CONTRACTS, parseCockpitSections, parseCommandCockpitFields, resolveCockpitContract } from "./cockpit-contract.js";
import type { CockpitEffect, CockpitSource, CommandCockpitFields, LoomwrightCockpitFields, ResolvedCockpitContract } from "./cockpit-contract.js";
import { PINNED_SETUP_STATUS } from "./readiness.js";
import type { Store } from "../store/store.js";

// ---- The diff ----------------------------------------------------------------------------------------------------

/** The cockpit's entry lists, in the note's order. */
export const COCKPIT_ENTRY_SECTIONS = ["report", "action", "setup_module", "signal"] as const;
export type CockpitEntrySection = (typeof COCKPIT_ENTRY_SECTIONS)[number];

/** The sections a contract may declare (or the pinned table fill), in the note's order. */
export const COCKPIT_SOURCE_SECTIONS = ["commands", "reports", "actions", "setup", "signals"] as const;
export type CockpitSourceSection = (typeof COCKPIT_SOURCE_SECTIONS)[number];

/** The fields compared per entry list (everything an entry carries but its key and its `source`). */
const ENTRY_FIELDS: Readonly<Record<CockpitEntrySection, readonly string[]>> = Object.freeze({
  report: ["script", "args", "schema_version", "typical_seconds", "host_mode_safe", "scope"],
  action: ["report", "script", "args", "effect", "manual_only", "never_from_host", "owner_tap_only", "needs_input", "refuses"],
  setup_module: ["fix", "needs_owner_input", "input_is_secret"],
  signal: ["report", "field", "op", "value", "severity", "resolve", "explain"],
});

/** An entry added to or removed from one list. */
export interface CockpitEntryRef {
  readonly section: CockpitEntrySection;
  /** A report's, action's or setup module's `name`; a signal's `id`. */
  readonly name: string;
}

/** An entry in both contracts whose fields differ: the field names only, never their values. */
export interface CockpitEntryChange extends CockpitEntryRef {
  readonly fields: readonly string[];
}

/** A command in both contracts whose resolved `effect` or `exclusive` differs (`null`: nothing says). */
export interface CommandEffectChange {
  readonly name: string;
  readonly effect: { readonly from: CockpitEffect | null; readonly to: CockpitEffect | null } | null;
  readonly exclusive: { readonly from: boolean | null; readonly to: boolean | null } | null;
}

/** A cockpit action (a command or a guarded action) in both contracts whose effect became broader. */
export interface BroadenedAction {
  readonly name: string;
  readonly kind: "command" | "action";
  readonly from: CockpitEffect | null;
  readonly to: CockpitEffect | null;
}

/**
 * Why an owner's `auto` for an action does not carry over to the new contract's action of that name (see the file
 * header): in this order.
 */
export const CONSENT_CHANGE_REASONS = Object.freeze(["returned", "kind_changed", "exclusive_dropped", "guard_lifted", "run_changed"] as const);
export type ConsentChangeReason = (typeof CONSENT_CHANGE_REASONS)[number];

/** A cockpit action of the new contract, not broadened, whose stored `auto` mode the update resets all the same. */
export interface ConsentChange {
  readonly name: string;
  readonly kind: "command" | "action";
  /** Every reason that applies, in `CONSENT_CHANGE_REASONS` order; never empty. */
  readonly reasons: readonly ConsentChangeReason[];
}

/** How the readiness checklist's setup rows (`setup:<module>`, or the one `setup` row when nothing pins any) changed. */
export interface ChecklistChange {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
}

/** What changed in the cockpit between two contracts (see `diffCockpitSections`). */
export interface CockpitSectionsDiff {
  readonly added: readonly CockpitEntryRef[];
  readonly removed: readonly CockpitEntryRef[];
  readonly changed: readonly CockpitEntryChange[];
  /** The setup status report's name, when it changed. */
  readonly setup_report: { readonly from: string | null; readonly to: string | null } | null;
  readonly command_effects: readonly CommandEffectChange[];
  /** Sections whose source moved from Studio's pinned table to the contract: the first sighting of that section. */
  readonly sources_to_contract: readonly CockpitSourceSection[];
  readonly broadened: readonly BroadenedAction[];
  /** Cockpit actions of the new contract, not in `broadened`, whose `auto` does not carry over (`ConsentChange`). */
  readonly reconsent: readonly ConsentChange[];
  /** `null` when the checklist's setup rows are the same. */
  readonly checklist: ChecklistChange | null;
  /** `--flag` words in the old cockpit's report, action and signal args that the new one's no longer use, sorted. */
  readonly removed_flags: readonly string[];
}

/** The order of effects, weakest first; an unknown effect (`null`) counts as the strongest (it runs as `outward`). */
const EFFECT_RANK: Readonly<Record<CockpitEffect, number>> = Object.freeze({ read: 0, "local-write": 1, outward: 2 });

/** An effect's rank: `null` (nothing says) ranks with `outward`, the strongest. */
export function effectRank(effect: CockpitEffect | null): number {
  return effect === null ? EFFECT_RANK.outward : EFFECT_RANK[effect];
}

type Raw = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ignore = (): void => undefined;

/** One contract text's cockpit, resolved as the cockpit resolves it, and where each section came from. */
interface CockpitView {
  readonly resolved: ResolvedCockpitContract;
  readonly sources: Readonly<Record<CockpitSourceSection, CockpitSource | null>>;
}

/**
 * The cockpit of contract text `text` for the install at `installPath` (scripts are checked against it, as the
 * adapter checks them). Tolerant: text that is not a JSON object, a missing `commands` list or a nameless command
 * reads as nothing there; every dropped entry is dropped silently.
 */
function cockpitViewOf(text: string, installPath: string): CockpitView {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const raw: Raw = isObject(parsed) ? parsed : {};
  const version = typeof raw.plugin_version === "string" ? raw.plugin_version : "";
  const commands: ({ readonly name: string } & CommandCockpitFields)[] = [];
  const seen = new Set<string>();
  (Array.isArray(raw.commands) ? raw.commands : []).forEach((entry: unknown, i) => {
    if (!isObject(entry) || typeof entry.name !== "string" || entry.name.trim() === "" || seen.has(entry.name)) return;
    seen.add(entry.name);
    commands.push({ name: entry.name, ...parseCommandCockpitFields(entry, `commands[${i}]`, ignore) });
  });
  const cockpit: LoomwrightCockpitFields = { ...parseCockpitSections(raw, installPath, ignore), dropped: [] };
  const resolved = resolveCockpitContract({ plugin_version: version, commands, cockpit });
  const pinned = Object.hasOwn(PINNED_COCKPIT_CONTRACTS, version) ? PINNED_COCKPIT_CONTRACTS[version] : undefined;
  const listSource = (declared: unknown): CockpitSource | null => (declared !== null ? "contract" : pinned !== undefined ? "pinned" : null);
  const declaresCommands = cockpit.command_effects_declared;
  return {
    resolved,
    sources: {
      commands: declaresCommands ? "contract" : resolved.commands.some((c) => c.source === "pinned") ? "pinned" : null,
      reports: listSource(cockpit.reports),
      actions: listSource(cockpit.actions),
      setup: resolved.setup?.source ?? null,
      signals: listSource(cockpit.signals),
    },
  };
}

/** An entry's compared fields, in a fixed order, as one comparable string per field. */
function fieldValues(entry: object, fields: readonly string[]): Map<string, string> {
  const record = entry as Readonly<Record<string, unknown>>;
  return new Map(fields.map((f) => [f, JSON.stringify(record[f] ?? null)]));
}

/** Added, removed and changed entries of one list keyed by `key`, in contract order (removed: the old contract's). */
function entryDiff<T extends object>(
  section: CockpitEntrySection,
  before: readonly T[],
  after: readonly T[],
  key: (t: T) => string,
): { added: CockpitEntryRef[]; removed: CockpitEntryRef[]; changed: CockpitEntryChange[] } {
  const old = new Map(before.map((e) => [key(e), e] as const));
  const now = new Map(after.map((e) => [key(e), e] as const));
  const fields = ENTRY_FIELDS[section];
  const added = after.filter((e) => !old.has(key(e))).map((e) => ({ section, name: key(e) }));
  const removed = before.filter((e) => !now.has(key(e))).map((e) => ({ section, name: key(e) }));
  const changed: CockpitEntryChange[] = [];
  for (const e of after) {
    const was = old.get(key(e));
    if (was === undefined) continue;
    const a = fieldValues(was, fields);
    const b = fieldValues(e, fields);
    const differ = fields.filter((f) => a.get(f) !== b.get(f));
    if (differ.length > 0) changed.push({ section, name: key(e), fields: differ });
  }
  return { added, removed, changed };
}

/**
 * The readiness checklist's setup rows of a resolved cockpit, by row id, each with what the row is built from: the
 * contract's (or pinned cockpit's) setup modules with the status report; else `PINNED_SETUP_STATUS` for the exact
 * version; else the one `setup` row that reads `unknown` (`setupChecks` in `./readiness.ts`).
 */
function checklistRows(cockpit: ResolvedCockpitContract): Map<string, string> {
  if (cockpit.setup !== null) {
    const report = cockpit.setup.report;
    return new Map(cockpit.setup.modules.map((m) => [`setup:${m.name}`, JSON.stringify([report, m.fix, m.needs_owner_input, m.input_is_secret])] as const));
  }
  const pinned = Object.hasOwn(PINNED_SETUP_STATUS, cockpit.plugin_version) ? PINNED_SETUP_STATUS[cockpit.plugin_version] : undefined;
  if (pinned === undefined) return new Map([["setup", "none"]]);
  return new Map(pinned.map((s) => [`setup:${s.module}`, JSON.stringify([s.script, s.args, s.skip])] as const));
}

function checklistChange(before: ResolvedCockpitContract, after: ResolvedCockpitContract): ChecklistChange | null {
  const a = checklistRows(before);
  const b = checklistRows(after);
  const added = [...b.keys()].filter((k) => !a.has(k));
  const removed = [...a.keys()].filter((k) => !b.has(k));
  const changed = [...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k));
  return added.length + removed.length + changed.length === 0 ? null : { added, removed, changed };
}

/** A `--flag` word of an arg (`--state` of `--state=open`), or `undefined`. */
const FLAG = /^(--[A-Za-z0-9][A-Za-z0-9-]*)(?:=.*)?$/s;

/** Every `--flag` word in a resolved cockpit's report, action and signal args. */
function flagsOf(cockpit: ResolvedCockpitContract): Set<string> {
  const args = [...cockpit.reports.flatMap((r) => r.args), ...cockpit.actions.flatMap((a) => a.args), ...cockpit.signals.flatMap((s) => s.resolve.args)];
  const out = new Set<string>();
  for (const arg of args) {
    const m = FLAG.exec(arg);
    if (m?.[1] !== undefined) out.add(m[1]);
  }
  return out;
}

/**
 * Why an owner's `auto` for `was` (the old contract's action of that name; `undefined`: none) does not carry over to
 * `now` (see the file header), in `CONSENT_CHANGE_REASONS` order; empty when it carries over. Its effect is compared
 * by the caller (`broadened`). Pure.
 */
function consentChangeReasons(was: CockpitActionDef | undefined, now: CockpitActionDef): ConsentChangeReason[] {
  if (was === undefined) return ["returned"];
  const out: ConsentChangeReason[] = [];
  if (was.kind !== now.kind) out.push("kind_changed");
  if (was.exclusive && !now.exclusive) out.push("exclusive_dropped");
  if (forcedManualReason(was) !== null && forcedManualReason(now) === null) out.push("guard_lifted");
  if (was.kind === "action" && now.kind === "action" && (was.script !== now.script || JSON.stringify(was.args_template) !== JSON.stringify(now.args_template))) {
    out.push("run_changed");
  }
  return out;
}

/** The install paths the two contracts' scripts are checked against. */
export interface CockpitInstallPaths {
  readonly from: string;
  readonly to: string;
}

/**
 * What changed in the cockpit from contract text `oldText` (the install at `paths.from`) to `newText` (at
 * `paths.to`); see the file header. Pure but for the scripts' containment check, which reads the file system as the
 * adapter's does. Never throws on contract content.
 */
export function diffCockpitSections(oldText: string, newText: string, paths: CockpitInstallPaths): CockpitSectionsDiff {
  const from = cockpitViewOf(oldText, paths.from);
  const to = cockpitViewOf(newText, paths.to);
  const a = from.resolved;
  const b = to.resolved;

  const lists = [
    entryDiff("report", a.reports, b.reports, (r) => r.name),
    entryDiff("action", a.actions, b.actions, (x) => x.name),
    entryDiff("setup_module", a.setup?.modules ?? [], b.setup?.modules ?? [], (m) => m.name),
    entryDiff("signal", a.signals, b.signals, (s) => s.id),
  ];

  const oldCommands = new Map(a.commands.map((c) => [c.name, c] as const));
  const commandEffects: CommandEffectChange[] = [];
  for (const c of b.commands) {
    const was = oldCommands.get(c.name);
    if (was === undefined) continue;
    const effect = was.effect === c.effect ? null : { from: was.effect, to: c.effect };
    const exclusive = was.exclusive === c.exclusive ? null : { from: was.exclusive, to: c.exclusive };
    if (effect !== null || exclusive !== null) commandEffects.push({ name: c.name, effect, exclusive });
  }

  const oldActions = new Map(cockpitActionsOf(a).map((x) => [x.name, x] as const));
  const broadened: BroadenedAction[] = [];
  const reconsent: ConsentChange[] = [];
  for (const x of cockpitActionsOf(b)) {
    const was = oldActions.get(x.name);
    if (was !== undefined && effectRank(x.effect) > effectRank(was.effect)) {
      broadened.push({ name: x.name, kind: x.kind, from: was.effect, to: x.effect });
      continue;
    }
    const reasons = consentChangeReasons(was, x);
    if (reasons.length > 0) reconsent.push({ name: x.name, kind: x.kind, reasons });
  }

  const oldReport = a.setup?.report ?? null;
  const newReport = b.setup?.report ?? null;
  const newFlags = flagsOf(b);

  return {
    added: lists.flatMap((l) => l.added),
    removed: lists.flatMap((l) => l.removed),
    changed: lists.flatMap((l) => l.changed),
    setup_report: oldReport === newReport ? null : { from: oldReport, to: newReport },
    command_effects: commandEffects,
    sources_to_contract: COCKPIT_SOURCE_SECTIONS.filter((s) => from.sources[s] === "pinned" && to.sources[s] === "contract"),
    broadened,
    reconsent,
    checklist: checklistChange(a, b),
    removed_flags: [...flagsOf(a)].filter((f) => !newFlags.has(f)).sort(),
  };
}

/** Whether a cockpit diff has nothing in it. */
export function isEmptyCockpitDiff(diff: CockpitSectionsDiff): boolean {
  return (
    diff.added.length === 0 &&
    diff.removed.length === 0 &&
    diff.changed.length === 0 &&
    diff.setup_report === null &&
    diff.command_effects.length === 0 &&
    diff.sources_to_contract.length === 0 &&
    diff.broadened.length === 0 &&
    diff.reconsent.length === 0 &&
    diff.checklist === null &&
    diff.removed_flags.length === 0
  );
}

// ---- The proposals ------------------------------------------------------------------------------------------------

/** A saved workspace whose readiness checklist the update changes: the owner reviews it on its Setup checks section. */
export interface ChecklistProposal {
  readonly workspace_id: number;
  readonly path: string;
  /** `#/loomwright/<workspace id>/setup`. */
  readonly setup_link: string;
}

/** A playbook whose current step text names a command or flag the update removed or changed. */
export interface PlaybookProposal {
  readonly playbook_id: number;
  readonly slug: string;
  readonly name: string;
  /** What its text names, as the update's words (`/loomwright:<command>` or `--flag`), in the order checked. */
  readonly names: readonly string[];
}

/** An action of `diff.reconsent` in the plan. */
export interface ReconsentProposal extends ConsentChange {
  /** Some workspace held an `auto` row for it when the plan was read: the note lists only these. */
  readonly held_auto: boolean;
}

/** What an update proposes, and the one thing it applies (the Auto modes of the broadened and `reconsent` actions). */
export interface CockpitUpdatePlan {
  readonly checklists: readonly ChecklistProposal[];
  readonly playbooks: readonly PlaybookProposal[];
  /** The actions whose effect became broader: their stored `auto` modes go back to `ask`. */
  readonly broadened: readonly string[];
  /**
   * Every action of `diff.reconsent`: their stored `auto` modes go back to `ask` too. All of them are applied (an
   * `auto` written after the plan was read is reset all the same); `held_auto` only decides what the note lists.
   */
  readonly reconsent: readonly ReconsentProposal[];
}

/** The Setup checks section of a saved workspace in the app. */
export function setupLink(workspaceId: number): string {
  return `#/loomwright/${workspaceId}/setup`;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A matcher of command `name` written as `/loomwright:<name>` or `/<name>`, as a whole word (not inside a path or a longer name). */
function commandPattern(name: string): RegExp {
  return new RegExp(`(?<![\\w./:-])/(?:loomwright:)?${escapeRegExp(name)}(?![\\w-])`, "u");
}

/** A matcher of `--flag` as a whole word (`--state` in `--state=open`, never in `--states`). */
function flagPattern(flag: string): RegExp {
  return new RegExp(`(?<![\\w-])${escapeRegExp(flag)}(?![\\w-])`, "u");
}

/** A playbook's current step text: its current version's snapshot `intent`, else the row's own. */
function stepText(intent: string, snapshotJson: string | null): string {
  if (snapshotJson === null) return intent;
  try {
    const snapshot = JSON.parse(snapshotJson) as unknown;
    if (isObject(snapshot) && typeof snapshot.intent === "string") return snapshot.intent;
  } catch {
    // An unreadable snapshot: the row's own text.
  }
  return intent;
}

/**
 * The update's proposals (see the file header): read-only, nothing written. `removedCommands` are the commands the
 * contract diff lists as removed; the commands whose effect or `exclusive` changed and the removed flags come from
 * `diff`. Workspaces by id, playbooks by id.
 */
export function planCockpitUpdate(store: Store, diff: CockpitSectionsDiff, removedCommands: readonly string[]): CockpitUpdatePlan {
  const checklists: ChecklistProposal[] =
    diff.checklist === null
      ? []
      : store
          .prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces ORDER BY id")
          .all()
          .map((w) => ({ workspace_id: w.id, path: w.path, setup_link: setupLink(w.id) }));

  const commands = [...new Set([...removedCommands, ...diff.command_effects.map((c) => c.name)])].filter((c) => c.trim() !== "");
  const words: { readonly word: string; readonly pattern: RegExp }[] = [
    ...commands.map((c) => ({ word: `/loomwright:${c}`, pattern: commandPattern(c) })),
    ...diff.removed_flags.map((f) => ({ word: f, pattern: flagPattern(f) })),
  ];
  const playbooks: PlaybookProposal[] = [];
  if (words.length > 0) {
    const rows = store
      .prepare<[], { id: number; slug: string; name: string; intent: string; snapshot_json: string | null }>(
        `SELECT p.id, p.slug, p.name, p.intent, v.snapshot_json
         FROM playbooks p LEFT JOIN playbook_versions v ON v.playbook = p.id AND v.version = p.version
         ORDER BY p.id`,
      )
      .all();
    for (const row of rows) {
      const text = stepText(row.intent, row.snapshot_json);
      const names = words.filter((w) => w.pattern.test(text)).map((w) => w.word);
      if (names.length > 0) playbooks.push({ playbook_id: row.id, slug: row.slug, name: row.name, names });
    }
  }
  const heldAuto = store.prepare<[string], number>("SELECT 1 FROM loomwright_action_modes WHERE action = ? AND mode = 'auto' LIMIT 1").pluck();
  const reconsent = diff.reconsent.map((c) => ({ ...c, held_auto: heldAuto.get(c.name) !== undefined }));
  return { checklists, playbooks, broadened: diff.broadened.map((b) => b.name), reconsent };
}

/** Whether a plan proposes or applies anything the note lists (a `reconsent` action counts when it held an `auto`). */
export function isEmptyPlan(plan: CockpitUpdatePlan): boolean {
  return plan.checklists.length === 0 && plan.playbooks.length === 0 && plan.broadened.length === 0 && !plan.reconsent.some((c) => c.held_auto);
}

/** One Auto mode the update set back to Ask, with its workspace's path (`null` when no saved workspace has that id). */
export interface AppliedModeReset extends KernelModeReset {
  readonly path: string | null;
}

/**
 * Apply the plan's one automatic change: every stored `auto` mode of a broadened or `reconsent` action becomes `ask`
 * (`resetBroadenedAutoModes`), whether or not the plan saw it held. Run it inside the transaction that records the
 * notification. Nothing else is written.
 */
export function applyCockpitUpdate(store: Store, plan: CockpitUpdatePlan, now: Date): AppliedModeReset[] {
  const resets = resetBroadenedAutoModes(store, [...plan.broadened, ...plan.reconsent.map((c) => c.name)], now);
  // D313: a removed project keeps its modes for Undo, so it is narrowed too, but there is nothing to tell about it.
  const pathOf = store.prepare<[number], string>("SELECT path FROM saved_workspaces WHERE id = ?").pluck();
  const removed = store.prepare<[number], number>("SELECT 1 FROM removed_workspaces WHERE id = ?").pluck();
  return resets.filter((r) => removed.get(r.workspace_id) === undefined).map((r) => ({ ...r, path: pathOf.get(r.workspace_id) ?? null }));
}
