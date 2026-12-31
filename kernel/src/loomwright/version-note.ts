// The version watcher (D32, with D13's goal): the `loomwright` feature's due
// work. At kernel start, then at most once a minute, it resolves the active
// Loomwright (the user-scope view `/status` uses) and compares its install
// path, plugin version and contract schema version with the latest
// `loomwright_contract_seen` row. The first observation ever is recorded
// silently (a baseline). A new plugin or schema version writes a markdown note
// of what the contract diff shows to
// `<dataDir>/memory/shared/loomwright-updates/<old>-to-<new>.md` (invariant 8)
// and creates one notification (`kernel:loomwright_version`). Breaking signals
// come first in both.
//
// The cockpit fields (lc-4) are diffed too (`./cockpit-updates.ts`): reports,
// actions, setup modules and signals added, removed or changed, a command's
// changed effect or `exclusive` and a removed report or action as Breaking
// lines, and a section's first sighting in the contract (it was Studio's
// pinned table). The one notification also lists what the update proposes
// (the workspaces whose readiness checklist changed, each with its Setup link,
// and the playbooks whose step text names a removed or changed command or
// flag) and the one thing it applies by itself: an Auto mode of an action
// whose effect became broader, or that changed or returned so the owner's
// Auto no longer covers it (`reconsent`, `./cockpit-updates.ts`), goes back to
// Ask, in the same transaction.
//
// Mechanism only (invariant 1): the note reports, it decides nothing. The
// contract is data (invariant 3): both versions are diffed field by field and
// nothing is spread from the raw JSON (unknown fields are ignored), a plugin
// version is sanitised before it names a file, and nothing a hook does (its
// script, matcher or write paths) reaches the note, which goes into Wright's
// context (the `capabilities.ts` rule).
//
// Crash safety (invariant 2): the note is written before the row and never
// over an existing file. A retry after a crash between the two finds its own
// note by the provenance marker on the note's first line and reuses it. The
// row, the Auto-to-Ask reset and the notification commit in one transaction.
//
// Imports only `node:*`, its siblings, `../notifications/record.js` (and,
// through it, `../loop/internal.js`) and type-level kernel modules: never the
// Agent SDK (the `studio` CLI loads `loomwright/index.ts`).
import { openRunFile } from "../fence/read-plain.js";
import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, linkSync, mkdirSync, readSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { DueWorkContext, LoomwrightInstallSettings } from "../loop/types.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { resolveLoomwrightInstallWithText } from "./active-install.js";
import { applyCockpitUpdate, diffCockpitSections, isEmptyPlan, planCockpitUpdate } from "./cockpit-updates.js";
import { messageManagersOfUpdate } from "./project-crew.js";
import type { AppliedModeReset, CockpitEntrySection, CockpitInstallPaths, CockpitSectionsDiff, CockpitSourceSection, CockpitUpdatePlan, ConsentChangeReason } from "./cockpit-updates.js";
import type { CockpitEffect } from "./cockpit-contract.js";
import { CONTRACT_FILE, LoomwrightContractError } from "./contract.js";
import type { LoomwrightContractErrorReason } from "./contract.js";

/** The highest `contract_schema_version` this kernel was written against. A diffed change that crosses to a newer one is a breaking signal, never a refusal (D32); the baseline observation itself is never diffed, so it is silent even when above it. */
export const KNOWN_CONTRACT_SCHEMA_VERSION = 1;

/** The source of every notification the watcher creates. */
export const VERSION_NOTE_SOURCE = "kernel:loomwright_version";

/** The watcher checks at most this often per kernel (the first tick after start always checks). */
export const VERSION_CHECK_INTERVAL_MS = 60_000;

/** Where the notes go, under the data dir. */
export const VERSION_NOTES_DIR = join("memory", "shared", "loomwright-updates");

/** The title of the notification for an active install without a usable contract. */
export const NO_CONTRACT_TITLE = "The active Loomwright has no usable contract";

/** A version in a note's file name is cut to this many characters. */
const MAX_VERSION_COMPONENT = 64;

/** `<old>-to-<new>.md`, then `-2` … up to this suffix; beyond it the check throws. */
const MAX_NOTE_SUFFIX = 1_000;

// ---- The diff --------------------------------------------------------------

/** The contract lists whose entries are keyed by `name`, in the note's order. */
export const CONTRACT_ENTRY_GROUPS = ["agent", "command", "skill", "result_schema"] as const;
export type ContractEntryGroup = (typeof CONTRACT_ENTRY_GROUPS)[number];

const GROUP_FIELD: Readonly<Record<ContractEntryGroup, string>> = {
  agent: "agents",
  command: "commands",
  skill: "skills",
  result_schema: "result_schemas",
};

const GROUP_LABEL: Readonly<Record<ContractEntryGroup, string>> = {
  agent: "Agent",
  command: "Command",
  skill: "Skill",
  result_schema: "Result schema",
};

/** The install paths `diffLoomwrightContracts` checks scripts against when the caller gives none: a root no install uses. */
const NO_INSTALL_PATHS: CockpitInstallPaths = Object.freeze({ from: "/nonexistent-loomwright-install", to: "/nonexistent-loomwright-install" });

/** An entry added or removed: its group, name and one-line description (`null` when it has none). */
export interface ContractDiffEntry {
  readonly group: ContractEntryGroup;
  readonly name: string;
  readonly description: string | null;
}

export interface DescriptionChange {
  readonly group: ContractEntryGroup;
  readonly name: string;
  readonly from: string | null;
  readonly to: string | null;
}

export interface ResultSchemaVersionChange {
  readonly name: string;
  readonly from: number | null;
  readonly to: number | null;
}

/** What happened to one hook (identity: event, matcher and script). */
export const HOOK_CHANGE_KINDS = ["added", "removed", "host_mode_changed", "writes_changed"] as const;
export type HookChangeKind = (typeof HOOK_CHANGE_KINDS)[number];

/** One hook change: its event, kind, host modes and how many write paths came and went. Never its script, matcher or paths. */
export interface HookChange {
  readonly kind: HookChangeKind;
  readonly event: string;
  readonly host_mode_from: string | null;
  readonly host_mode_to: string | null;
  readonly writes_added: number;
  readonly writes_removed: number;
}

export const HOST_SWITCH_FIELDS = ["presence", "env", "state_dir_env", "effect"] as const;
export type HostSwitchField = (typeof HOST_SWITCH_FIELDS)[number];

export interface HostSwitchNames {
  readonly env: string | null;
  readonly state_dir_env: string | null;
}

export interface HostSwitchChange {
  /** `presence` when one side has no host switch; otherwise the fields that differ. */
  readonly fields: readonly HostSwitchField[];
  readonly from: HostSwitchNames | null;
  readonly to: HostSwitchNames | null;
}

/** The breaking signals, in the note's order. The last four are the cockpit's (lc-4, `./cockpit-updates.ts`). */
export const BREAKING_KINDS = [
  "command_removed",
  "agent_removed",
  "host_switch_changed",
  "schema_above_known",
  "command_effect_changed",
  "command_exclusive_changed",
  "report_removed",
  "action_removed",
] as const;
export type BreakingKind = (typeof BREAKING_KINDS)[number];

export interface BreakingSignal {
  readonly kind: BreakingKind;
  /** The removed command, agent, report or action, or the command whose effect or `exclusive` changed; `null` for the other kinds. */
  readonly name: string | null;
  readonly description: string | null;
}

export interface ContractVersion {
  readonly plugin_version: string | null;
  readonly contract_schema_version: number | null;
}

/** What changed between two contracts (see `diffLoomwrightContracts`). */
export interface LoomwrightContractDiff {
  readonly from: ContractVersion;
  readonly to: ContractVersion;
  readonly added: readonly ContractDiffEntry[];
  readonly removed: readonly ContractDiffEntry[];
  readonly description_changes: readonly DescriptionChange[];
  readonly result_schema_versions: readonly ResultSchemaVersionChange[];
  readonly hooks: readonly HookChange[];
  readonly host_switch: HostSwitchChange | null;
  readonly contract_schema_version: { readonly from: number | null; readonly to: number | null } | null;
  /** The cockpit fields' changes (`diffCockpitSections`). */
  readonly cockpit: CockpitSectionsDiff;
  readonly breaking: readonly BreakingSignal[];
}

type Raw = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Collapse text to one line, each run of white space and control characters
 * (C0 and DEL) to one space; empty ⇒ `null`. A NUL must not reach the note's
 * notification: `recordNotification` refuses one, which would roll the check back.
 */
function oneLine(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const line = value.replace(/[\s\u0000-\u001f\u007f]+/gu, " ").trim();
  return line === "" ? null : line;
}

function integerOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

interface EntryView {
  readonly description: string | null;
  readonly schema_version: number | null;
}

interface HookView {
  readonly event: string;
  readonly host_mode: string | null;
  readonly writes: readonly string[];
}

interface HostSwitchView {
  readonly env: string | null;
  readonly state_dir_env: string | null;
  readonly effect: string | null;
}

/** The fields the diff reads, built field by field. */
interface ContractView {
  readonly version: ContractVersion;
  readonly entries: Readonly<Record<ContractEntryGroup, ReadonlyMap<string, EntryView>>>;
  /** Keyed by identity (event, matcher, script) plus an ordinal for duplicates. */
  readonly hooks: ReadonlyMap<string, HookView>;
  readonly host_switch: HostSwitchView | null;
}

/**
 * A tolerant view of a contract's text: what is missing or mistyped is
 * absent, never an error (text that is not a JSON object is an empty view).
 * An entry needs a non-empty string `name` (the first of two equal names
 * wins); a hook needs a string `event`.
 */
function viewOf(text: string): ContractView {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const raw: Raw = isObject(parsed) ? parsed : {};
  const list = (field: string): readonly unknown[] => {
    const value = raw[field];
    return Array.isArray(value) ? value : [];
  };

  const entries = {} as Record<ContractEntryGroup, Map<string, EntryView>>;
  for (const group of CONTRACT_ENTRY_GROUPS) {
    const map = new Map<string, EntryView>();
    for (const entry of list(GROUP_FIELD[group])) {
      if (!isObject(entry) || typeof entry.name !== "string" || entry.name.trim() === "" || map.has(entry.name)) continue;
      map.set(entry.name, { description: oneLine(entry.description), schema_version: integerOrNull(entry.schema_version) });
    }
    entries[group] = map;
  }

  const hooks = new Map<string, HookView>();
  const ordinals = new Map<string, number>();
  for (const hook of list("hooks")) {
    if (!isObject(hook) || typeof hook.event !== "string") continue;
    const identity = JSON.stringify([hook.event, stringOrNull(hook.matcher), stringOrNull(hook.script)]);
    const ordinal = (ordinals.get(identity) ?? 0) + 1;
    ordinals.set(identity, ordinal);
    const writes = Array.isArray(hook.writes) ? [...new Set(hook.writes.filter((w): w is string => typeof w === "string"))].sort() : [];
    hooks.set(`${identity}#${ordinal}`, { event: hook.event, host_mode: stringOrNull(hook.host_mode), writes });
  }

  const rawSwitch = raw.host_switch;
  const hostSwitch: HostSwitchView | null = isObject(rawSwitch)
    ? { env: stringOrNull(rawSwitch.env), state_dir_env: stringOrNull(rawSwitch.state_dir_env), effect: stringOrNull(rawSwitch.effect) }
    : null;

  return {
    version: { plugin_version: stringOrNull(raw.plugin_version), contract_schema_version: integerOrNull(raw.contract_schema_version) },
    entries,
    hooks,
    host_switch: hostSwitch,
  };
}

function hookChanges(from: ReadonlyMap<string, HookView>, to: ReadonlyMap<string, HookView>): HookChange[] {
  const changes: HookChange[] = [];
  for (const [key, old] of from) {
    const now = to.get(key);
    if (now === undefined) {
      changes.push({ kind: "removed", event: old.event, host_mode_from: old.host_mode, host_mode_to: null, writes_added: 0, writes_removed: old.writes.length });
      continue;
    }
    if (old.host_mode !== now.host_mode) {
      changes.push({ kind: "host_mode_changed", event: old.event, host_mode_from: old.host_mode, host_mode_to: now.host_mode, writes_added: 0, writes_removed: 0 });
    }
    const oldWrites = new Set(old.writes);
    const newWrites = new Set(now.writes);
    const added = now.writes.filter((w) => !oldWrites.has(w)).length;
    const removed = old.writes.filter((w) => !newWrites.has(w)).length;
    if (added > 0 || removed > 0) {
      changes.push({ kind: "writes_changed", event: old.event, host_mode_from: old.host_mode, host_mode_to: now.host_mode, writes_added: added, writes_removed: removed });
    }
  }
  for (const [key, now] of to) {
    if (from.has(key)) continue;
    changes.push({ kind: "added", event: now.event, host_mode_from: null, host_mode_to: now.host_mode, writes_added: now.writes.length, writes_removed: 0 });
  }
  // By event, then by kind; the sort is stable, so contract order holds within a pair.
  return changes.sort((a, b) => (a.event < b.event ? -1 : a.event > b.event ? 1 : HOOK_CHANGE_KINDS.indexOf(a.kind) - HOOK_CHANGE_KINDS.indexOf(b.kind)));
}

function hostSwitchChange(from: HostSwitchView | null, to: HostSwitchView | null): HostSwitchChange | null {
  const names = (s: HostSwitchView | null): HostSwitchNames | null => (s === null ? null : { env: s.env, state_dir_env: s.state_dir_env });
  if (from === null && to === null) return null;
  if (from === null || to === null) return { fields: ["presence"], from: names(from), to: names(to) };
  const fields = (["env", "state_dir_env", "effect"] as const).filter((f) => from[f] !== to[f]);
  return fields.length === 0 ? null : { fields, from: names(from), to: names(to) };
}

/**
 * What changed from the contract text `oldText` to `newText`. Both are read
 * tolerantly and field by field (unknown fields at every level are ignored,
 * so a contract carrying extra fields diffs the same as one without them):
 * agents, commands, skills and result schemas keyed by `name` (added,
 * removed, description changed; a result schema's `schema_version` too);
 * hooks keyed by event, matcher and script, duplicates by ordinal (added,
 * removed, `host_mode` changed, `writes` changed as a set); the host switch
 * (`env`, `state_dir_env`, `effect`, or presence); `contract_schema_version`.
 *
 * The cockpit fields too (`diffCockpitSections`, with the scripts checked
 * against `paths`; without them, against a root no install uses, so every
 * install-relative script without a `..` reads as inside).
 *
 * Breaking: a removed command or agent, any host-switch change, a
 * `contract_schema_version` that crosses `KNOWN_CONTRACT_SCHEMA_VERSION`: the
 * new one is above it and the old one is not, a command whose resolved
 * `effect` or `exclusive` changed, and a removed report or guarded action. A
 * schema change between two versions above it, or back down to it, is not
 * flagged again; the Changed section still reports it. Only a diff can flag
 * it, so the baseline observation (never diffed) is not flagged even when
 * above it; a later change down to it and back up is a crossing. A schema
 * version that stays the same is never a line.
 */
export function diffLoomwrightContracts(oldText: string, newText: string, paths: CockpitInstallPaths = NO_INSTALL_PATHS): LoomwrightContractDiff {
  const from = viewOf(oldText);
  const to = viewOf(newText);
  const added: ContractDiffEntry[] = [];
  const removed: ContractDiffEntry[] = [];
  const descriptionChanges: DescriptionChange[] = [];
  const resultSchemaVersions: ResultSchemaVersionChange[] = [];

  for (const group of CONTRACT_ENTRY_GROUPS) {
    const before = from.entries[group];
    const after = to.entries[group];
    for (const [name, entry] of after) if (!before.has(name)) added.push({ group, name, description: entry.description });
    for (const [name, entry] of before) {
      const now = after.get(name);
      if (now === undefined) {
        removed.push({ group, name, description: entry.description });
        continue;
      }
      if (entry.description !== now.description) descriptionChanges.push({ group, name, from: entry.description, to: now.description });
      if (group === "result_schema" && entry.schema_version !== now.schema_version) {
        resultSchemaVersions.push({ name, from: entry.schema_version, to: now.schema_version });
      }
    }
  }

  const hostSwitch = hostSwitchChange(from.host_switch, to.host_switch);
  const schemaFrom = from.version.contract_schema_version;
  const schemaTo = to.version.contract_schema_version;

  const breaking: BreakingSignal[] = [];
  for (const kind of ["command", "agent"] as const) {
    for (const e of removed) if (e.group === kind) breaking.push({ kind: `${kind}_removed`, name: e.name, description: e.description });
  }
  if (hostSwitch !== null) breaking.push({ kind: "host_switch_changed", name: null, description: null });
  // Only the change that crosses the known version; `schemaFrom` is the stored row's, validated when stored, so `null` is defensive.
  const crossesKnown = schemaTo !== null && schemaTo > KNOWN_CONTRACT_SCHEMA_VERSION && (schemaFrom === null || schemaFrom <= KNOWN_CONTRACT_SCHEMA_VERSION);
  if (crossesKnown) breaking.push({ kind: "schema_above_known", name: null, description: null });

  const cockpit = diffCockpitSections(oldText, newText, paths);
  for (const c of cockpit.command_effects) if (c.effect !== null) breaking.push({ kind: "command_effect_changed", name: c.name, description: null });
  for (const c of cockpit.command_effects) if (c.exclusive !== null) breaking.push({ kind: "command_exclusive_changed", name: c.name, description: null });
  for (const [section, kind] of [["report", "report_removed"], ["action", "action_removed"]] as const) {
    for (const e of cockpit.removed) if (e.section === section) breaking.push({ kind, name: e.name, description: null });
  }

  return {
    from: from.version,
    to: to.version,
    added,
    removed,
    description_changes: descriptionChanges,
    result_schema_versions: resultSchemaVersions,
    hooks: hookChanges(from.hooks, to.hooks),
    host_switch: hostSwitch,
    contract_schema_version: schemaFrom === schemaTo ? null : { from: schemaFrom, to: schemaTo },
    cockpit,
    breaking,
  };
}

// ---- The note --------------------------------------------------------------

/** What the note says about itself besides the diff. */
export interface VersionNoteMeta {
  /** The note's heading (the notification's title). */
  readonly title: string;
  /** The provenance marker line (`versionNoteMarker`): always the note's first line. */
  readonly marker: string;
  readonly fromInstallPath: string;
  readonly toInstallPath: string;
  /** When the change was seen (ISO). */
  readonly at: string;
  /** What the update proposes and resets (`planCockpitUpdate`); absent or empty: no Proposals section. */
  readonly plan?: CockpitUpdatePlan;
}

// Every string the contract supplies (names, descriptions, plugin versions,
// hook events and host modes, host-switch variable names) is rendered as a
// code span (`codeSpan`), so no markdown in it is live: inside a code span
// CommonMark gives no meaning to emphasis, links, HTML, entities or backslash
// escapes. The heading is the notification title, which also carries plugin
// versions; it is backslash-escaped instead (`escapeMarkdown`), since it is
// one plain-text string. The notification's own title and body are plain
// text, not markdown, and are not escaped. What the kernel writes itself
// (labels, counts, `(none)`, `(no description)`) stays plain.

/** The longest run of consecutive backticks in `text` (0 when there is none). */
function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return longest;
}

/**
 * `text` (collapsed to one line, non-empty) as one CommonMark code span: the
 * delimiter is one backtick longer than the longest backtick run inside, so
 * no run inside can close it. The text is padded with a space on each side
 * when it holds a backtick or starts or ends with a space; CommonMark strips
 * exactly one space from each side, so the span shows `text` unchanged.
 */
function codeSpan(text: string): string {
  const fence = "`".repeat(longestBacktickRun(text) + 1);
  const pad = text.includes("`") || text.startsWith(" ") || text.endsWith(" ") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** A contract-supplied value as inert inline code; `(none)` when it is missing or empty. */
function code(text: string | null): string {
  const t = oneLine(text);
  return t === null ? "`(none)`" : codeSpan(t);
}

/** A contract-supplied description as inert inline code; `(no description)` (plain) when there is none. */
function descriptionText(description: string | null): string {
  const t = oneLine(description);
  return t === null ? "(no description)" : codeSpan(t);
}

/** Every CommonMark ASCII punctuation character, which a backslash makes literal. */
const MARKDOWN_PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g;

/** `text` with every ASCII punctuation character backslash-escaped, so none of it is live markdown. */
function escapeMarkdown(text: string): string {
  return text.replace(MARKDOWN_PUNCTUATION, (c) => `\\${c}`);
}

function described(name: string, description: string | null): string {
  return `${code(name)} — ${descriptionText(description)}`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function versionLabel(v: ContractVersion): string {
  const version = oneLine(v.plugin_version);
  return `Loomwright ${version === null ? "(unknown)" : codeSpan(version)} (contract ${v.contract_schema_version ?? "unknown"})`;
}

/** An effect as the note shows it: `null` (nothing says) runs as the strongest. */
function effectText(effect: CockpitEffect | null): string {
  return effect === null ? "(unknown, runs as `outward`)" : code(effect);
}

function flagText(value: boolean | null): string {
  return value === null ? "(unknown)" : code(String(value));
}

function breakingLine(signal: BreakingSignal, diff: LoomwrightContractDiff): string {
  switch (signal.kind) {
    case "command_effect_changed": {
      const change = diff.cockpit.command_effects.find((c) => c.name === signal.name)?.effect ?? null;
      return `- Command ${code(signal.name)} effect changed: ${effectText(change?.from ?? null)} → ${effectText(change?.to ?? null)}`;
    }
    case "command_exclusive_changed": {
      const change = diff.cockpit.command_effects.find((c) => c.name === signal.name)?.exclusive ?? null;
      return `- Command ${code(signal.name)} exclusive (one run per checkout) changed: ${flagText(change?.from ?? null)} → ${flagText(change?.to ?? null)}`;
    }
    case "report_removed":
      return `- Report removed: ${code(signal.name)}. The cockpit no longer runs or shows it.`;
    case "action_removed":
      return `- Action removed: ${code(signal.name)}. A start of it now does nothing; its stored mode is kept.`;
    case "command_removed":
      return `- Command removed: ${described(signal.name ?? "", signal.description)}`;
    case "agent_removed":
      return `- Agent removed: ${described(signal.name ?? "", signal.description)}`;
    case "host_switch_changed": {
      const change = diff.host_switch;
      const names = (n: HostSwitchNames | null): string => (n === null ? "none" : `${code(n.env)} / ${code(n.state_dir_env)}`);
      const what = change === null ? "" : ` (${change.fields.join(", ")})`;
      return `- Host switch changed${what}: ${names(change?.from ?? null)} → ${names(change?.to ?? null)}. Sessions use the new contract's switch; a session without one is refused.`;
    }
    case "schema_above_known":
      return (
        `- Contract schema version ${diff.to.contract_schema_version ?? "unknown"} is newer than this kernel knows (${KNOWN_CONTRACT_SCHEMA_VERSION}). ` +
        "The adapter still reads the contract and does not refuse sessions; fields it does not know are ignored."
      );
  }
}

function hookLine(h: HookChange): string {
  const event = code(h.event);
  switch (h.kind) {
    case "added":
      return `- Hook ${event} added: host mode ${code(h.host_mode_to)}, ${plural(h.writes_added, "write path")}`;
    case "removed":
      return `- Hook ${event} removed: host mode ${code(h.host_mode_from)}, ${plural(h.writes_removed, "write path")}`;
    case "host_mode_changed":
      return `- Hook ${event} host mode changed: ${code(h.host_mode_from)} → ${code(h.host_mode_to)}`;
    case "writes_changed":
      return `- Hook ${event} writes changed: ${plural(h.writes_added, "path")} added, ${h.writes_removed} removed`;
  }
}

const COCKPIT_LABEL: Readonly<Record<CockpitEntrySection, string>> = {
  report: "Report",
  action: "Action",
  setup_module: "Setup module",
  signal: "Signal",
};

const SOURCE_LABEL: Readonly<Record<CockpitSourceSection, string>> = {
  commands: "Command effects",
  reports: "Reports",
  actions: "Actions",
  setup: "Setup",
  signals: "Signals",
};

/**
 * The Changed section's lines: hooks, result-schema versions, the contract schema version, then the cockpit's
 * changed entries (field names only, never values), the setup status report, and each section whose source moved
 * from Studio's pinned table to the contract (its first sighting). Never description changes; a command's changed
 * effect or `exclusive` is a Breaking line instead.
 */
function changedLines(diff: LoomwrightContractDiff): string[] {
  const c = diff.cockpit;
  return [
    ...diff.hooks.map(hookLine),
    ...diff.result_schema_versions.map((s) => `- Result schema ${code(s.name)} schema version: ${s.from ?? "none"} → ${s.to ?? "none"}`),
    ...(diff.contract_schema_version === null
      ? []
      : [`- Contract schema version: ${diff.contract_schema_version.from ?? "unknown"} → ${diff.contract_schema_version.to ?? "unknown"}`]),
    ...c.changed.map((e) => `- ${COCKPIT_LABEL[e.section]} ${code(e.name)} changed: ${e.fields.join(", ")}`),
    ...(c.setup_report === null ? [] : [`- Setup status report: ${code(c.setup_report.from)} → ${code(c.setup_report.to)}`]),
    ...c.sources_to_contract.map((s) => `- ${SOURCE_LABEL[s]} now come from the contract (first sighting; until now Studio's pinned table for ${versionLabel(diff.from)})`),
  ];
}

/** Why an Auto mode does not carry over to a changed action, in the note's and the notification's words. */
const CONSENT_REASON_TEXT: Readonly<Record<ConsentChangeReason, string>> = Object.freeze({
  returned: "it is back in the contract after being removed (an Auto choice never carries over a removal)",
  kind_changed: "it changed between a command and a guarded action",
  exclusive_dropped: "it no longer runs one at a time per checkout",
  guard_lifted: "it is no longer always Manual",
  run_changed: "its script or args changed",
});

/** The note's Proposals section: nothing here is applied but the Auto-to-Ask reset (`applyCockpitUpdate`). */
function proposalLines(plan: CockpitUpdatePlan): string[] {
  return [
    ...plan.broadened.map((a) => `- Action ${code(a)}: its effect became broader, so any Auto mode for it goes back to Ask.`),
    ...plan.reconsent
      .filter((c) => c.held_auto)
      .map((c) => `- Action ${code(c.name)}: ${c.reasons.map((r) => CONSENT_REASON_TEXT[r]).join("; ")}, so any Auto mode for it goes back to Ask.`),
    ...plan.checklists.map((w) => `- Workspace ${code(w.path)}: its setup checklist changed. Setup: ${code(w.setup_link)}`),
    ...plan.playbooks.map((p) => `- Playbook ${code(p.name)} (${code(p.slug)}) names ${p.names.map((n) => code(n)).join(", ")}. Ask Wright to update this playbook.`),
  ];
}

function section(heading: string, lines: readonly string[]): string[] {
  return ["", `## ${heading}`, "", ...(lines.length === 0 ? ["- (none)"] : lines)];
}

/**
 * The note's markdown. Its first line is `meta.marker`; then the heading, the
 * two versions, and the sections in this order: Breaking (only when there is
 * a breaking signal), Added, Removed (each with the cockpit's entries after
 * the contract's), Changed (hooks, result-schema versions, the contract
 * schema version, the cockpit's), Proposals (only when `meta.plan` proposes
 * or resets something), Description changes (last). Each entry shows
 * its name and one-line description, or `(no description)`. A hook is shown by
 * its event and change kind with counts of write paths, never its script,
 * matcher or paths. Every contract-supplied string is an inert code span and
 * the heading is backslash-escaped (see `codeSpan`), so the contract cannot
 * put live markdown in the note.
 */
export function renderVersionNote(diff: LoomwrightContractDiff, meta: VersionNoteMeta): string {
  const lines = [
    meta.marker,
    `# ${escapeMarkdown(oneLine(meta.title) ?? "Loomwright")}`,
    "",
    `- From: ${versionLabel(diff.from)} at ${code(meta.fromInstallPath)}`,
    `- To: ${versionLabel(diff.to)} at ${code(meta.toInstallPath)}`,
    `- Seen: ${meta.at}`,
    "",
    `Built only from the two versions' \`${CONTRACT_FILE}\` contracts.`,
  ];
  const cockpitEntry = (e: { readonly section: CockpitEntrySection; readonly name: string }): string => `- ${COCKPIT_LABEL[e.section]} ${code(e.name)}`;
  if (diff.breaking.length > 0) lines.push(...section("Breaking", diff.breaking.map((b) => breakingLine(b, diff))));
  lines.push(...section("Added", [...diff.added.map((e) => `- ${GROUP_LABEL[e.group]} ${described(e.name, e.description)}`), ...diff.cockpit.added.map(cockpitEntry)]));
  lines.push(...section("Removed", [...diff.removed.map((e) => `- ${GROUP_LABEL[e.group]} ${described(e.name, e.description)}`), ...diff.cockpit.removed.map(cockpitEntry)]));
  lines.push(...section("Changed", changedLines(diff)));
  if (meta.plan !== undefined && !isEmptyPlan(meta.plan)) lines.push(...section("Proposals", proposalLines(meta.plan)));
  lines.push(
    ...section(
      "Description changes",
      diff.description_changes.map((d) => `- ${GROUP_LABEL[d.group]} ${code(d.name)}: ${descriptionText(d.from)} → ${descriptionText(d.to)}`),
    ),
  );
  return `${lines.join("\n")}\n`;
}

/**
 * The counts a notification carries: breaking signals, additions and removals
 * (the contract's entries and the cockpit's), and the lines of the note's
 * Changed section (hooks, result-schema versions, the contract schema version,
 * the cockpit's). Description changes are never counted.
 */
export function versionNoteCounts(diff: LoomwrightContractDiff): {
  readonly breaking: number;
  readonly added: number;
  readonly removed: number;
  readonly changed: number;
} {
  return {
    breaking: diff.breaking.length,
    added: diff.added.length + diff.cockpit.added.length,
    removed: diff.removed.length + diff.cockpit.removed.length,
    changed: changedLines(diff).length,
  };
}

/** One line of the notification body is cut to this many characters. */
const MAX_BODY_LINE = 300;

/** The line under each playbook the notification lists (AC8). */
export const ASK_WRIGHT_LINE = "Ask Wright to update this playbook";

/**
 * The notification's lines after the counts line: the modes the update set back to Ask (`resets`), the workspaces
 * whose checklist changed (each with its Setup link) and the playbooks that name a removed or changed command or flag
 * (each followed by `ASK_WRIGHT_LINE`). Plain text: every value is collapsed to one line, never markdown.
 */
function proposalBodyLines(plan: CockpitUpdatePlan, resets: readonly AppliedModeReset[]): string[] {
  const out: string[] = [];
  const one = (text: string): string => oneLine(text) ?? "(none)";
  const where = (r: AppliedModeReset): string => (r.path === null ? `workspace ${r.workspace_id}` : one(r.path));
  const broadened = new Set(plan.broadened);
  const broader = resets.filter((r) => broadened.has(r.action));
  if (broader.length > 0) {
    out.push("Set back to Ask, because the action's effect became broader:");
    for (const r of broader) out.push(`- ${one(r.action)} in ${where(r)}`);
  }
  const reasons = new Map(plan.reconsent.map((c) => [c.name, c.reasons] as const));
  const changed = resets.filter((r) => !broadened.has(r.action));
  if (changed.length > 0) {
    out.push("Set back to Ask, because the action changed since the Auto choice:");
    for (const r of changed) out.push(`- ${one(r.action)} in ${where(r)}: ${(reasons.get(r.action) ?? []).map((x) => CONSENT_REASON_TEXT[x]).join("; ")}`);
  }
  if (plan.checklists.length > 0) {
    out.push("Setup checklist changed (review it; nothing was changed):");
    for (const w of plan.checklists) out.push(`- ${one(w.path)}: ${w.setup_link}`);
  }
  if (plan.playbooks.length > 0) {
    out.push("Playbooks that name a command or flag this update removed or changed (nothing was changed):");
    for (const p of plan.playbooks) {
      out.push(`- ${one(p.name)} (${one(p.slug)}) names ${p.names.map(one).join(", ")}`);
      out.push(`  ${ASK_WRIGHT_LINE}`);
    }
  }
  return out.map((l) => clipText(l, MAX_BODY_LINE));
}

/**
 * The notification body: `[<b> breaking, ]<a> added, <r> removed[, <c> changed]. Note: <path>`, then the proposal
 * lines when `plan` proposes something or `resets` is non-empty. The changed clause appears only when the note's
 * Changed section is non-empty. Within `MAX_NOTIFICATION_BODY`: lines that do not fit are replaced by one
 * `… <n> more (see the note)` line.
 */
export function versionNoteBody(diff: LoomwrightContractDiff, notePath: string, plan?: CockpitUpdatePlan, resets: readonly AppliedModeReset[] = []): string {
  const counts = versionNoteCounts(diff);
  const head = clipText(
    `${counts.breaking > 0 ? `${counts.breaking} breaking, ` : ""}${counts.added} added, ${counts.removed} removed` +
      `${counts.changed > 0 ? `, ${counts.changed} changed` : ""}. Note: ${notePath}`,
    MAX_NOTIFICATION_BODY,
  );
  const rest = plan === undefined ? [] : proposalBodyLines(plan, resets);
  const lines = [head];
  let length = head.length;
  for (let i = 0; i < rest.length; i++) {
    const line = rest[i] as string;
    const left = rest.length - i - 1;
    // Keep room for the "more" line unless this is the last line.
    const reserve = left > 0 ? `\n… ${left} more (see the note)`.length : 0;
    if (length + 1 + line.length + reserve > MAX_NOTIFICATION_BODY) {
      const more = `… ${rest.length - i} more (see the note)`;
      if (length + 1 + more.length <= MAX_NOTIFICATION_BODY) lines.push(more);
      break;
    }
    lines.push(line);
    length += 1 + line.length;
  }
  return lines.join("\n");
}

// ---- The note file ---------------------------------------------------------

/** One observed (install path, plugin version, contract schema version). */
export interface ObservedContract {
  readonly install_path: string;
  readonly plugin_version: string;
  readonly contract_schema_version: number;
}

/**
 * The note's provenance marker: the row it diffs from, and the observed
 * triple (percent-encoded, so it is one line and cannot end the comment).
 */
export function versionNoteMarker(fromRowId: number, to: ObservedContract): string {
  const triple = [encodeURIComponent(to.install_path), encodeURIComponent(to.plugin_version), String(to.contract_schema_version)].join("|");
  return `<!-- loomwright-version-note from:${fromRowId} to:${triple} -->`;
}

/** A version as one file-name component: `[A-Za-z0-9._-]` only (any other character → `_`), no leading `.`, at most 64 characters; empty ⇒ `unknown`. */
export function safeVersionComponent(version: string): string {
  const safe = version.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, MAX_VERSION_COMPONENT);
  return safe === "" ? "unknown" : safe;
}

/** `<dir>/<name>`, resolved; throws when it would not sit directly inside `dir`. */
export function containedNotePath(dir: string, name: string): string {
  const base = resolve(dir);
  const path = resolve(base, name);
  if (dirname(path) !== base) throw new Error(`version note name ${JSON.stringify(name)} leaves ${base}`);
  return path;
}

/**
 * Create `path` with `content` only if nothing is there: a temp file in the
 * same directory, hard-linked to `path` (the link fails when `path` exists),
 * then removed. So `path` is either absent or complete, never torn, and never
 * overwritten. Returns false when `path` already exists.
 */
function createExclusive(path: string, content: string): boolean {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try {
      linkSync(tmp, path);
    } catch (err) {
      if ((err as { code?: unknown } | null)?.code === "EEXIST") return false;
      throw err;
    }
    return true;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Whether the first line of the file at `path` is exactly `marker`. Reads
 * `marker`'s UTF-8 length plus one byte (its newline), however long the
 * marker is: the marker carries the percent-encoded install path and plugin
 * version, which only the contract's size bounds. A smaller file is read
 * whole, and no more is allocated than its size. `false` when the file
 * cannot be read.
 */
function startsWithMarkerLine(path: string, marker: string): boolean {
  const line = firstLineOf(path, Buffer.byteLength(marker, "utf8") + 1);
  return line === marker;
}

/**
 * The first line within the first `maxBytes` bytes of the file at `path`, or
 * `undefined` when it cannot be read. The buffer is `maxBytes` or the file's
 * size when that is smaller, so a small file costs only its size. A file that
 * grows after the size is read is read only up to that size; a note file never
 * grows, since `createExclusive` links it into place complete.
 */
function firstLineOf(path: string, maxBytes: number): string | undefined {
  let fd: number;
  try {
    fd = openRunFile(path);
  } catch {
    return undefined;
  }
  try {
    const size = fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(maxBytes, size));
    let n = 0;
    // A read may return fewer bytes than asked: read until full or end of file.
    while (n < buffer.length) {
      const got = readSync(fd, buffer, n, buffer.length - n, n);
      if (got === 0) break;
      n += got;
    }
    const text = buffer.subarray(0, n).toString("utf8");
    const end = text.indexOf("\n");
    return end === -1 ? text : text.slice(0, end);
  } catch {
    return undefined;
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Nothing to do: the read already has its answer.
    }
  }
}

/**
 * Write the note into `dir` (created, mode 0700) as `<base>.md`, or the first
 * free `<base>-2.md`, `<base>-3.md`, … ; an existing file is never
 * overwritten. A file whose first line is `marker` is this transition's own
 * note from a run that crashed before its row committed: it is reused, and its
 * path returned.
 */
export function writeVersionNote(dir: string, base: string, content: string, marker: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let n = 1; n <= MAX_NOTE_SUFFIX; n++) {
    const path = containedNotePath(dir, n === 1 ? `${base}.md` : `${base}-${n}.md`);
    if (createExclusive(path, content)) return path;
    if (startsWithMarkerLine(path, marker)) return path;
  }
  throw new Error(`no free version note name for ${base}.md in ${dir} (tried ${MAX_NOTE_SUFFIX})`);
}

// ---- The check -------------------------------------------------------------

const RELEASE = /^(\d{1,15})\.(\d{1,15})\.(\d{1,15})$/;

/** Whether `to` is a lower `MAJOR.MINOR.PATCH` than `from`. A version that is not three numbers is never a downgrade. */
export function isDowngrade(from: string, to: string): boolean {
  const a = RELEASE.exec(from);
  const b = RELEASE.exec(to);
  if (a === null || b === null) return false;
  for (let i = 1; i <= 3; i++) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    if (x !== y) return y < x;
  }
  return false;
}

function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max - 1);
  // Never end on half a surrogate pair.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** What one check did. */
export type VersionCheckOutcome =
  /** The table was empty: the first observation, recorded silently. */
  | { readonly kind: "baseline"; readonly row_id: number }
  /** The latest row is the active contract. */
  | { readonly kind: "unchanged" }
  /** Only the install path changed: recorded silently. */
  | { readonly kind: "recorded"; readonly row_id: number }
  /** A new plugin or schema version: a note, a row and one notification. */
  | { readonly kind: "noted"; readonly row_id: number; readonly note_path: string; readonly notification_id: number }
  /** The active install has no usable contract; `notification_id` is `null` when that notification already exists. */
  | { readonly kind: "no_contract"; readonly notification_id: number | null }
  /** No install was found (`/status` reports why): nothing done. */
  | { readonly kind: "unresolved"; readonly reason: LoomwrightContractErrorReason };

interface SeenRow {
  readonly id: number;
  readonly install_path: string;
  readonly plugin_version: string;
  readonly contract_schema_version: number;
  readonly contract_json: string;
}

/**
 * Record `observed` with `text` (the contract as read) as the latest row. An
 * older row with the same triple is deleted first (the triple is UNIQUE), so a
 * re-activated triple becomes the latest row. Run inside a transaction.
 */
function recordSeen(store: Store, observed: ObservedContract, text: string, at: string): number {
  store
    .prepare("DELETE FROM loomwright_contract_seen WHERE install_path = ? AND plugin_version = ? AND contract_schema_version = ?")
    .run(observed.install_path, observed.plugin_version, observed.contract_schema_version);
  const inserted = store
    .prepare("INSERT INTO loomwright_contract_seen (install_path, plugin_version, contract_schema_version, contract_json, first_seen_at) VALUES (?, ?, ?, ?, ?)")
    .run(observed.install_path, observed.plugin_version, observed.contract_schema_version, text, at);
  return Number(inserted.lastInsertRowid);
}

/** One notification per (source, title, body): looked up in the table, so a restart does not repeat it. */
function notifyNoContract(store: Store, err: LoomwrightContractError, now: Date): VersionCheckOutcome {
  const body = clipText(
    `Install: ${err.path}\n${err.message}\nSessions with this Loomwright are refused until its ${CONTRACT_FILE} is valid.`,
    MAX_NOTIFICATION_BODY,
  );
  return store.transaction((): VersionCheckOutcome => {
    const existing = store
      .prepare<[string, string, string], number>("SELECT id FROM notifications WHERE source = ? AND title = ? AND body = ? LIMIT 1")
      .pluck()
      .get(VERSION_NOTE_SOURCE, NO_CONTRACT_TITLE, body);
    if (existing !== undefined) return { kind: "no_contract", notification_id: null };
    const row = recordNotification(store, { source: VERSION_NOTE_SOURCE, title: NO_CONTRACT_TITLE, body }, now);
    return { kind: "no_contract", notification_id: row.id };
  });
}

/**
 * One check (the due work's body; see the header). Resolves the active
 * install with `settings` and no project (the user-scope view `/status`
 * uses), reading its contract once: the resolver validates the text it read
 * and returns it (`resolveLoomwrightInstallWithText`), so the stored
 * `contract_json` is exactly the validated bytes. Then, against the latest
 * row (highest `id`): none ⇒ baseline; same triple ⇒ nothing; only the
 * install path differs ⇒ recorded silently; otherwise the update's proposals
 * are planned (read-only, `planCockpitUpdate`), the note is written, then the
 * row, the Auto-to-Ask reset of each broadened or `reconsent` action (`applyCockpitUpdate`)
 * and one notification commit together.
 *
 * A `contract_*` refusal: no note, no row, and one notification naming the
 * install, unless the same one exists. Any other refusal (no install found):
 * nothing, since `/status` reports it. An unexpected error throws (the loop
 * records `due_work_failed`).
 */
export function checkLoomwrightVersion(ctx: DueWorkContext, settings: LoomwrightInstallSettings = ctx.loomwright ?? {}): VersionCheckOutcome {
  const { store } = ctx;
  let observed: ObservedContract;
  let text: string;
  try {
    // One read: the resolver validates the text it read and returns it.
    const resolved = resolveLoomwrightInstallWithText({ configured: settings.configured, installedPluginsPath: settings.installedPluginsPath });
    const { installPath, contract } = resolved;
    text = resolved.contractText;
    observed = { install_path: installPath, plugin_version: contract.plugin_version, contract_schema_version: contract.contract_schema_version };
  } catch (err) {
    if (!(err instanceof LoomwrightContractError)) throw err;
    if (!err.reason.startsWith("contract_")) return { kind: "unresolved", reason: err.reason };
    return notifyNoContract(store, err, ctx.now());
  }

  const now = ctx.now();
  const at = now.toISOString();
  const latest = store
    .prepare<[], SeenRow>("SELECT id, install_path, plugin_version, contract_schema_version, contract_json FROM loomwright_contract_seen ORDER BY id DESC LIMIT 1")
    .get();
  // The first observation ever: a baseline, never a note.
  if (latest === undefined) return { kind: "baseline", row_id: store.transaction(() => recordSeen(store, observed, text, at)) };
  const sameVersion = latest.plugin_version === observed.plugin_version && latest.contract_schema_version === observed.contract_schema_version;
  if (sameVersion && latest.install_path === observed.install_path) return { kind: "unchanged" };
  if (sameVersion) return { kind: "recorded", row_id: store.transaction(() => recordSeen(store, observed, text, at)) };

  const diff = diffLoomwrightContracts(latest.contract_json, text, { from: latest.install_path, to: observed.install_path });
  // Read-only: which workspaces and playbooks the update concerns, and which actions' Auto modes it resets.
  const plan = planCockpitUpdate(
    store,
    diff.cockpit,
    diff.removed.filter((e) => e.group === "command").map((e) => e.name),
  );
  const from = oneLine(latest.plugin_version) ?? "(unknown)";
  const to = oneLine(observed.plugin_version) ?? "(unknown)";
  const title = clipText(`Loomwright ${isDowngrade(latest.plugin_version, observed.plugin_version) ? "downgrade " : ""}${from} → ${to}`, MAX_NOTIFICATION_TITLE);
  const marker = versionNoteMarker(latest.id, observed);
  const content = renderVersionNote(diff, { title, marker, fromInstallPath: latest.install_path, toInstallPath: observed.install_path, at, plan });
  const notePath = writeVersionNote(
    join(store.dataDir, VERSION_NOTES_DIR),
    `${safeVersionComponent(latest.plugin_version)}-to-${safeVersionComponent(observed.plugin_version)}`,
    content,
    marker,
  );

  return store.transaction((): VersionCheckOutcome => {
    const rowId = recordSeen(store, observed, text, at);
    // The one change an update applies by itself, committed with the notification that says so (AC9).
    const resets = applyCockpitUpdate(store, plan, now);
    // lq2 (D56): Wright keeps each project's Manager charter; a change to what an action needs reaches it as one
    // message per change, naming the Managers (nothing is sent while no project has one).
    messageManagersOfUpdate(store, `${from} → ${to}`, [...plan.reconsent, ...plan.broadened.map((name) => ({ name }))], now);
    const body = versionNoteBody(diff, notePath, plan, resets);
    const notification = recordNotification(store, { source: VERSION_NOTE_SOURCE, title, body }, now);
    return { kind: "noted", row_id: rowId, note_path: notePath, notification_id: notification.id };
  });
}

// ---- The due work ----------------------------------------------------------

export interface VersionWatchOptions {
  /** The least time between two checks of one kernel's store. Default `VERSION_CHECK_INTERVAL_MS`. */
  readonly minIntervalMs?: number;
}

/**
 * The due-work function: `checkLoomwrightVersion` at most once per
 * `minIntervalMs` per store, by the loop's clock. The last-check time is kept
 * in memory per store, so a kernel's first tick always checks; a clock that
 * went back checks again.
 */
export function createVersionWatchDueWork(options: VersionWatchOptions = {}): (ctx: DueWorkContext) => void {
  const interval = options.minIntervalMs ?? VERSION_CHECK_INTERVAL_MS;
  if (!Number.isFinite(interval) || interval < 0) throw new RangeError("minIntervalMs must be a finite number of at least 0");
  const lastCheck = new WeakMap<Store, number>();
  return (ctx) => {
    const now = ctx.now().getTime();
    const last = lastCheck.get(ctx.store);
    if (last !== undefined && now >= last && now - last < interval) return;
    lastCheck.set(ctx.store, now);
    checkLoomwrightVersion(ctx, ctx.loomwright ?? {});
  };
}

/** The shipped due work: a check at kernel start, then at most once a minute. */
export const versionWatchDueWork = createVersionWatchDueWork();
