// The cockpit fields of Loomwright's contract (lc-1, D53): what each command changes, the read-only reports and
// guarded actions an install declares, how its setup is checked, and which signals say what to run when.
// `docs/architecture/loomwright-contract-v2.md` documents every field.
//
// Every field is optional, and none ever throws: unlike the rest of `contract.ts` (where a bad required field is a
// `LoomwrightContractError`), a wrong-typed entry or field is dropped and noted, so an install with a newer or odd
// contract never stops the kernel. Each value is built field by field, never spread from the raw JSON, so unknown
// fields are dropped too. A `script` must be install-relative: an absolute one, one with a `..` segment, or one
// that `isInsideResolved` (the kernel's one admission containment check, which follows symlinks) does not place
// inside the install is dropped.
//
// `resolveCockpitContract` picks each section's source: a section the contract declares (its key present, even with
// a value of the wrong type, which reads as declared and empty) comes from the contract alone (`source: "contract"`);
// the command effects are declared when any command carries an `effect` or `exclusive` key, well typed or not;
// otherwise from `PINNED_COCKPIT_CONTRACTS` for the install's exact version (`source: "pinned"`); otherwise it is
// empty. Sections are never merged.
//
// Imports only `node:*` and `../protected-paths.js` (itself node-only), so `contract.ts`, which the `studio` CLI
// loads, may import it.
import { isAbsolute, resolve } from "node:path";
import { isInsideResolved } from "../protected-paths.js";
import { words } from "../host/words.js";

/** Where a resolved cockpit entry came from. */
export type CockpitSource = "contract" | "pinned";

/** What running a command or an action changes. */
export const COCKPIT_EFFECTS = ["read", "local-write", "outward"] as const;
export type CockpitEffect = (typeof COCKPIT_EFFECTS)[number];

/** How urgent a signal is. */
export const SIGNAL_SEVERITIES = ["info", "attention", "blocked"] as const;
export type SignalSeverity = (typeof SIGNAL_SEVERITIES)[number];

/** A signal's comparison. `empty` / `non_empty` take no `value`; `gt`, `gte`, `lt` and `lte` take a number. */
export const SIGNAL_OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "empty", "non_empty"] as const;
export type SignalOp = (typeof SIGNAL_OPS)[number];

const VALUELESS_OPS: ReadonlySet<string> = new Set(["empty", "non_empty"]);
const NUMERIC_OPS: ReadonlySet<string> = new Set(["gt", "gte", "lt", "lte"]);

/** A JSON pointer (RFC 6901): empty, or `/`-separated tokens where `~` appears only as `~0` or `~1`. */
const JSON_POINTER = /^(?:\/(?:[^~/]|~[01])*)*$/;

/** A step of a command that needs the owner's approval before it runs (a command's declared `approval_steps`). */
export interface CommandApprovalStep {
  /** The script's path relative to the install's `scripts/` (`adapters/x.sh` included). */
  readonly script: string;
  /**
   * The first arguments (argv[1]) that do NOT need approval; every other call of the script does, a call with no
   * argument included. Empty: every call.
   */
  readonly except: readonly string[];
  /** One line: why it needs approval. */
  readonly why: string;
}

/** A command's optional cockpit fields; a field the contract omits (or mistypes) is absent. */
export interface CommandCockpitFields {
  readonly effect?: CockpitEffect;
  /** One run per checkout. */
  readonly exclusive?: boolean;
  readonly interactive?: boolean;
  /**
   * The effect of a start that names a flag, subcommand or module word (`default`: a start naming none), as
   * Loomwright declares it per command (18.16.0+). A word it does not list runs with `effect`.
   */
  readonly effect_by?: Readonly<Record<string, CockpitEffect>>;
  /** The subcommand or module words the command takes (`setup`'s modules), in contract order. */
  readonly subcommands?: readonly string[];
  /** Every Loomwright script the command runs whatever its args, by basename under `scripts/`. */
  readonly scripts?: readonly string[];
  /** The scripts a start naming one subcommand or module word adds, by that word. */
  readonly scripts_by?: Readonly<Record<string, readonly string[]>>;
  /** The steps that need the owner's approval before they run. */
  readonly approval_steps?: readonly CommandApprovalStep[];
}

/** A read-only report: a script under the install that prints JSON. */
export interface CockpitReport {
  readonly name: string;
  /** Install-relative. */
  readonly script: string;
  readonly args: readonly string[];
  /** `null` when the report carries none (Loomwright's contract allows an explicit `null`): nothing checks its output's version. */
  readonly schema_version: number | null;
  readonly typical_seconds: number | null;
  /** Whether it may run with the host switch on; `"unknown"` when the source does not say. */
  readonly host_mode_safe: boolean | "unknown";
  readonly scope: string | null;
  /** The values a caller fills in before a run, each a `<name>` in `args`; absent when it takes none. */
  readonly needs_input?: readonly string[];
}

/** A guarded action: a script under the install that acts on rows of a report. */
export interface CockpitAction {
  readonly name: string;
  /** The report whose row ids it takes; `null` when it takes none (Loomwright's contract allows an explicit `null`). */
  readonly report: string | null;
  /** Install-relative. */
  readonly script: string;
  /** A template: `<ids>` is the picked row ids, any other `<name>` the `needs_input` field of that name. */
  readonly args: readonly string[];
  /** `null` when the source does not say: a caller treats that as the strongest effect. */
  readonly effect: CockpitEffect | null;
  readonly manual_only: boolean;
  readonly never_from_host: boolean;
  /** D225: only the owner's press on the card Studio shows for it may start it. A key only when it is declared. */
  readonly owner_tap_only?: true;
  /** The input fields the owner must fill. */
  readonly needs_input: readonly string[];
  /** One line: what it refuses to do. */
  readonly refuses: string | null;
}

export interface CockpitSetupModule {
  readonly name: string;
  /** What fixes it (a command or an action name), as the contract writes it. */
  readonly fix: string | null;
  readonly needs_owner_input: boolean;
  readonly input_is_secret: boolean;
}

export interface CockpitSetup {
  /** The status report. */
  readonly report: string | null;
  readonly modules: readonly CockpitSetupModule[];
}

/** What a signal suggests running: an action or a command, with its args. */
export type CockpitSignalResolve =
  | { readonly action: string; readonly args: readonly string[] }
  | { readonly command: string; readonly args: readonly string[] };

export interface CockpitSignal {
  readonly id: string;
  readonly report: string;
  /** A JSON pointer into the report's output. */
  readonly field: string;
  readonly op: SignalOp;
  /** `null` for `empty` / `non_empty`. */
  readonly value: string | number | boolean | null;
  readonly severity: SignalSeverity;
  readonly resolve: CockpitSignalResolve;
  readonly explain: string | null;
}

/**
 * The contract's cockpit sections as parsed: `null` is a section the contract does not declare (its key absent). A
 * section whose key is present with a value of the wrong type is declared and empty (`[]`, or `setup` with no report
 * and no modules), with a `dropped` note, so the pinned table never fills it. `dropped` notes every entry or field
 * dropped, in contract order.
 */
export interface LoomwrightCockpitFields {
  readonly reports: readonly CockpitReport[] | null;
  readonly actions: readonly CockpitAction[] | null;
  readonly setup: CockpitSetup | null;
  readonly signals: readonly CockpitSignal[] | null;
  /**
   * Whether the command-effects section is declared: any `commands[]` entry carries an `effect` or `exclusive` key,
   * well typed or not. A wrong-typed value is dropped (noted, never on the entry) but still declares the section, so
   * every command resolves from the contract (`effect` / `exclusive` null where it gives none), never the pinned row.
   * Kept here, not on the command entries, so an entry without the fields keeps exactly its keys.
   */
  readonly command_effects_declared: boolean;
  readonly dropped: readonly string[];
}

type Raw = Readonly<Record<string, unknown>>;

/** Called with one note per dropped entry or field (`<where>: <why>`). */
export type DropNote = (note: string) => void;

function isObject(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

/** Reads one entry's optional fields: an absent field gives `fallback`, a wrong-typed one is noted and gives it too. */
class FieldReader {
  constructor(
    private readonly entry: Raw,
    private readonly where: string,
    private readonly drop: DropNote,
  ) {}

  private read<T>(field: string, fallback: T, ok: (v: unknown) => boolean, must: string, map: (v: unknown) => T): T {
    const value = this.entry[field];
    if (value === undefined) return fallback;
    if (ok(value)) return map(value);
    this.drop(`${this.where}.${field}: must be ${must}`);
    return fallback;
  }

  string(field: string): string | null {
    return this.read<string | null>(field, null, isNonEmptyString, "a non-empty string", (v) => oneLine(v as string));
  }

  boolean(field: string, fallback: boolean): boolean {
    return this.read(field, fallback, (v) => typeof v === "boolean", "a boolean", (v) => v as boolean);
  }

  integer(field: string): number | null {
    return this.read<number | null>(field, null, (v) => typeof v === "number" && Number.isInteger(v) && v >= 0, "a non-negative integer", (v) => v as number);
  }

  /** `string`, where an explicit `null` is allowed too and reads as absent (no note). */
  nullableString(field: string): string | null {
    return this.entry[field] === null ? null : this.string(field);
  }

  /** `integer`, where an explicit `null` is allowed too and reads as absent (no note). */
  nullableInteger(field: string): number | null {
    return this.entry[field] === null ? null : this.integer(field);
  }

  strings(field: string): string[] {
    return this.read(field, [], (v) => Array.isArray(v) && v.every((s) => typeof s === "string"), "an array of strings", (v) => [...(v as string[])]);
  }

  effect(field: string): CockpitEffect | null {
    return this.read<CockpitEffect | null>(field, null, (v) => isOneOf(COCKPIT_EFFECTS, v), `one of ${COCKPIT_EFFECTS.join(", ")}`, (v) => v as CockpitEffect);
  }
}

/** Why `script` may not be run from the install at `installPath`, or `undefined` when it may. */
function scriptProblem(script: unknown, installPath: string): string | undefined {
  if (!isNonEmptyString(script)) return "must be a non-empty string";
  // A NUL or other control character can't name a file a process can run (spawn refuses a NUL).
  if (/[\u0000-\u001f\u007f]/.test(script)) return "must not contain a control character";
  if (isAbsolute(script)) return "must be install-relative, not absolute";
  if (script.split(/[\\/]/).includes("..")) return "must not contain a .. segment";
  if (!isInsideResolved(resolve(installPath, script), installPath)) return "must stay inside the install (symlinks followed)";
  return undefined;
}

/**
 * The entries of section `field`: `null` when it is absent; `[]` (declared and empty, noted) when it is present but
 * not an array, so a wrong-typed section never falls back to the pinned table. Each raw entry goes through
 * `parse` (which returns `undefined` for an entry it drops); a later entry repeating an earlier one's `key` is dropped.
 */
function section<T>(raw: Raw, field: string, drop: DropNote, key: (t: T) => string, parse: (entry: Raw, where: string) => T | undefined): T[] | null {
  const value = raw[field];
  if (value === undefined) return null;
  if (!Array.isArray(value)) {
    drop(`${field}: must be an array`);
    return [];
  }
  const out: T[] = [];
  const seen = new Set<string>();
  value.forEach((entry: unknown, i) => {
    const where = `${field}[${i}]`;
    if (!isObject(entry)) {
      drop(`${where}: must be an object`);
      return;
    }
    const parsed = parse(entry, where);
    if (parsed === undefined) return;
    if (seen.has(key(parsed))) {
      drop(`${where}: repeats ${JSON.stringify(key(parsed))}`);
      return;
    }
    seen.add(key(parsed));
    out.push(parsed);
  });
  return out;
}

/** A required name-like field, or `undefined` (noted) when it is missing or wrong-typed. */
function required(entry: Raw, where: string, field: string, drop: DropNote): string | undefined {
  const value = entry[field];
  if (isNonEmptyString(value)) return value.trim();
  drop(`${where}.${field}: must be a non-empty string`);
  return undefined;
}

function requiredScript(entry: Raw, where: string, installPath: string, drop: DropNote): string | undefined {
  const problem = scriptProblem(entry.script, installPath);
  if (problem === undefined) return entry.script as string;
  drop(`${where}.script: ${problem}`);
  return undefined;
}

function parseReport(entry: Raw, where: string, installPath: string, drop: DropNote): CockpitReport | undefined {
  const name = required(entry, where, "name", drop);
  if (name === undefined) return undefined;
  const script = requiredScript(entry, where, installPath, drop);
  if (script === undefined) return undefined;
  const f = new FieldReader(entry, where, drop);
  let hostModeSafe: boolean | "unknown" = "unknown";
  if (typeof entry.host_mode_safe === "boolean" || entry.host_mode_safe === "unknown") hostModeSafe = entry.host_mode_safe;
  else if (entry.host_mode_safe !== undefined) drop(`${where}.host_mode_safe: must be a boolean or "unknown"`);
  return {
    name,
    script,
    args: f.strings("args"),
    // Loomwright's contract: "the integer … or `null` when it carries none".
    schema_version: f.nullableInteger("schema_version"),
    typical_seconds: f.integer("typical_seconds"),
    host_mode_safe: hostModeSafe,
    scope: f.string("scope"),
    // A wrong-typed value (noted) keeps the report out of the plain runs: its args may hold a placeholder.
    ...(entry.needs_input === undefined ? {} : { needs_input: f.strings("needs_input") }),
  };
}

function parseAction(entry: Raw, where: string, installPath: string, drop: DropNote): CockpitAction | undefined {
  const name = required(entry, where, "name", drop);
  if (name === undefined) return undefined;
  const script = requiredScript(entry, where, installPath, drop);
  if (script === undefined) return undefined;
  const f = new FieldReader(entry, where, drop);
  return {
    name,
    // Loomwright's contract: "the report whose row ids it takes, or `null`".
    report: f.nullableString("report"),
    script,
    args: f.strings("args"),
    effect: f.effect("effect"),
    manual_only: f.boolean("manual_only", false),
    never_from_host: f.boolean("never_from_host", false),
    // Only a guard, so a wrong-typed value (noted) keeps it on rather than dropping it.
    ...(f.boolean("owner_tap_only", entry.owner_tap_only !== undefined) ? { owner_tap_only: true as const } : {}),
    needs_input: f.strings("needs_input"),
    refuses: f.string("refuses"),
  };
}

function parseSetup(raw: Raw, drop: DropNote): CockpitSetup | null {
  const value = raw.setup;
  if (value === undefined) return null;
  if (!isObject(value)) {
    // Declared (its key is present) but unreadable: empty, never the pinned row.
    drop("setup: must be an object");
    return { report: null, modules: [] };
  }
  const report = new FieldReader(value, "setup", drop).string("report");
  const modules =
    section<CockpitSetupModule>(value, "modules", (note) => drop(`setup.${note}`), (m) => m.name, (entry, where) => {
      const name = required(entry, where, "name", (note) => drop(`setup.${note}`));
      if (name === undefined) return undefined;
      const f = new FieldReader(entry, `setup.${where}`, drop);
      return { name, fix: f.string("fix"), needs_owner_input: f.boolean("needs_owner_input", false), input_is_secret: f.boolean("input_is_secret", false) };
    }) ?? [];
  return { report, modules };
}

function parseSignal(entry: Raw, where: string, drop: DropNote): CockpitSignal | undefined {
  const id = required(entry, where, "id", drop);
  if (id === undefined) return undefined;
  const report = required(entry, where, "report", drop);
  if (report === undefined) return undefined;
  const field = entry.field;
  if (typeof field !== "string" || !JSON_POINTER.test(field)) {
    drop(`${where}.field: must be a JSON pointer`);
    return undefined;
  }
  const op = entry.op;
  if (!isOneOf(SIGNAL_OPS, op)) {
    drop(`${where}.op: must be one of ${SIGNAL_OPS.join(", ")}`);
    return undefined;
  }
  let value: string | number | boolean | null = null;
  if (!VALUELESS_OPS.has(op)) {
    const v = entry.value;
    const ok = NUMERIC_OPS.has(op) ? typeof v === "number" && Number.isFinite(v) : typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));
    if (!ok) {
      drop(`${where}.value: must be ${NUMERIC_OPS.has(op) ? "a number" : "a string, number or boolean"} for op ${op}`);
      return undefined;
    }
    value = v as string | number | boolean;
  }
  const severity = entry.severity;
  if (!isOneOf(SIGNAL_SEVERITIES, severity)) {
    drop(`${where}.severity: must be one of ${SIGNAL_SEVERITIES.join(", ")}`);
    return undefined;
  }
  const rawResolve = entry.resolve;
  const target = isObject(rawResolve) ? (isNonEmptyString(rawResolve.action) ? "action" : isNonEmptyString(rawResolve.command) ? "command" : undefined) : undefined;
  const args = isObject(rawResolve) ? (rawResolve.args ?? []) : [];
  if (
    !isObject(rawResolve) ||
    target === undefined ||
    (rawResolve.action !== undefined && rawResolve.command !== undefined) ||
    !Array.isArray(args) ||
    !args.every((a) => typeof a === "string")
  ) {
    drop(`${where}.resolve: must be {action, args} or {command, args} with string args`);
    return undefined;
  }
  const name = (rawResolve[target] as string).trim();
  const resolveTo: CockpitSignalResolve = target === "action" ? { action: name, args: [...args] } : { command: name, args: [...args] };
  return { id, report, field, op, value, severity, resolve: resolveTo, explain: new FieldReader(entry, where, drop).string("explain") };
}

/** One word Studio may pass as a command arg (a subcommand, module or flag), the start's own `SAFE_WORD` shape. */
const COMMAND_WORD = /^[A-Za-z0-9._:/@=+,%-]{1,200}$/;

/** A script basename: a `scripts/<name>` entry with no further `/`, `..` or control character. */
const SCRIPT_BASENAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

/**
 * The basename of a declared script: `scripts/<name>` (install-relative, directly under the install's `scripts/`,
 * which is all the session manager admits by exact path), or `undefined` for any other form.
 */
function scriptBasename(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("scripts/")) return undefined;
  // Relative to `scripts/`, subfolders kept (`adapters/pr-claim.sh`): the name admission joins under `<install>/scripts/`.
  const name = value.slice("scripts/".length);
  const parts = name.split("/");
  return parts.length <= 4 && parts.every((p) => SCRIPT_BASENAME.test(p) && p !== "." && p !== "..") ? name : undefined;
}

/**
 * Loomwright's `approval_steps[].why` reasons (the final shape, 2026-12-11), in the owner's words. Another non-empty
 * string is shown as written (one line), so a reason a later version adds still reads.
 */
const APPROVAL_WHY_WORDS: Readonly<Record<string, string>> = Object.freeze({
  user_settings: "it writes your user-scope Claude settings",
  memory_branch: "it writes to the project's memory branch",
  get egress() {
    return `it sends data off this ${words().computer}`;
  },
  file_borne_commands: "it runs command lines read from a file",
});

/** A declared `why` in the owner's words: each `|`-joined enum value mapped, another string kept (one line). */
function whyWords(why: string): string {
  return why
    .split("|")
    .map((w) => w.trim())
    .filter((w) => w !== "")
    .map((w) => (Object.hasOwn(APPROVAL_WHY_WORDS, w) ? (APPROVAL_WHY_WORDS[w] as string) : oneLine(w)))
    .join("; ");
}

/** A list of declared scripts relative to `scripts/`, without repeats; `undefined` (noted) when it is not an array of `scripts/<path>`. */
function scriptList(value: unknown, where: string, drop: DropNote): string[] | undefined {
  if (!Array.isArray(value)) {
    drop(`${where}: must be an array of scripts/<name> paths`);
    return undefined;
  }
  const out: string[] = [];
  value.forEach((v: unknown, i) => {
    const name = scriptBasename(v);
    if (name === undefined) drop(`${where}[${i}]: must be a scripts/<name> path`);
    else if (!out.includes(name)) out.push(name);
  });
  return out;
}

/** A command's `effect_by`, `subcommands`, `scripts`, `scripts_by` and `approval_steps`, each absent when not declared. */
function parseCommandDeclarations(entry: Raw, where: string, drop: DropNote): Pick<CommandCockpitFields, "effect_by" | "subcommands" | "scripts" | "scripts_by" | "approval_steps"> {
  const out: { -readonly [K in "effect_by" | "subcommands" | "scripts" | "scripts_by" | "approval_steps"]?: CommandCockpitFields[K] } = {};
  if (entry.effect_by !== undefined) {
    if (!isObject(entry.effect_by)) drop(`${where}.effect_by: must be an object`);
    else {
      const map: Record<string, CockpitEffect> = Object.create(null) as Record<string, CockpitEffect>;
      for (const [word, effect] of Object.entries(entry.effect_by)) {
        if (!COMMAND_WORD.test(word)) drop(`${where}.effect_by: ${JSON.stringify(word.slice(0, 40))} is not one word`);
        else if (!isOneOf(COCKPIT_EFFECTS, effect)) drop(`${where}.effect_by.${word}: must be one of ${COCKPIT_EFFECTS.join(", ")}`);
        else map[word] = effect;
      }
      out.effect_by = map;
    }
  }
  if (entry.subcommands !== undefined) {
    if (!Array.isArray(entry.subcommands)) drop(`${where}.subcommands: must be an array of words`);
    else {
      const words: string[] = [];
      entry.subcommands.forEach((w: unknown, i) => {
        if (typeof w !== "string" || !COMMAND_WORD.test(w) || w.startsWith("-")) drop(`${where}.subcommands[${i}]: must be one word`);
        else if (!words.includes(w)) words.push(w);
      });
      out.subcommands = words;
    }
  }
  if (entry.scripts !== undefined) {
    const list = scriptList(entry.scripts, `${where}.scripts`, drop);
    // A mistyped list still declares the command's scripts (empty), never the pinned fallback.
    out.scripts = list ?? [];
  }
  if (entry.scripts_by !== undefined) {
    if (!isObject(entry.scripts_by)) drop(`${where}.scripts_by: must be an object`);
    else {
      const map: Record<string, readonly string[]> = Object.create(null) as Record<string, readonly string[]>;
      for (const [word, list] of Object.entries(entry.scripts_by)) {
        if (!COMMAND_WORD.test(word)) {
          drop(`${where}.scripts_by: ${JSON.stringify(word.slice(0, 40))} is not one word`);
          continue;
        }
        const names = scriptList(list, `${where}.scripts_by.${word}`, drop);
        if (names !== undefined) map[word] = names;
      }
      out.scripts_by = map;
    }
  }
  if (entry.approval_steps !== undefined) {
    if (!Array.isArray(entry.approval_steps)) drop(`${where}.approval_steps: must be an array`);
    else {
      const steps: CommandApprovalStep[] = [];
      entry.approval_steps.forEach((raw: unknown, i) => {
        const at = `${where}.approval_steps[${i}]`;
        if (!isObject(raw)) return drop(`${at}: must be an object`);
        const script = scriptBasename(raw.script);
        if (script === undefined) return drop(`${at}.script: must be a scripts/<name> path`);
        // `{script, why, except?}` (Loomwright's cockpit branch, 2026-12-11): a call needs a card unless its first
        // argument is in `except`. An older `subcommand` key is ignored, so such an entry holds every call (narrower).
        const exc = raw.except;
        if (exc !== undefined && exc !== null && (!Array.isArray(exc) || !exc.every((w: unknown) => typeof w === "string" && COMMAND_WORD.test(w)))) {
          return drop(`${at}.except: must be an array of single words`);
        }
        const why = isNonEmptyString(raw.why) ? whyWords(raw.why) : `Loomwright marks ${script} as a step that needs your approval`;
        steps.push({ script, except: Array.isArray(exc) ? [...new Set(exc as string[])] : [], why });
      });
      // One entry per (script, why) upstream: the same script's entries are merged into one, and a call is exempt only
      // when every entry exempts it (the intersection of their `except` lists), so a merge never widens a hold.
      const merged = new Map<string, CommandApprovalStep>();
      for (const step of steps) {
        const prior = merged.get(step.script);
        merged.set(
          step.script,
          prior === undefined
            ? step
            : { script: step.script, except: prior.except.filter((w) => step.except.includes(w)), why: prior.why === step.why ? prior.why : `${prior.why}; ${step.why}` },
        );
      }
      steps.length = 0;
      steps.push(...merged.values());
      out.approval_steps = steps;
    }
  }
  return out;
}

/**
 * A command entry's optional cockpit fields, built field by field (an absent field adds no key). `where` names the
 * entry in drop notes (`commands[3]`).
 */
export function parseCommandCockpitFields(entry: Raw, where: string, drop: DropNote): CommandCockpitFields {
  const effect = entry.effect === undefined ? undefined : (new FieldReader(entry, where, drop).effect("effect") ?? undefined);
  const flag = (field: string): boolean | undefined => {
    const value = entry[field];
    if (value === undefined || typeof value === "boolean") return value;
    drop(`${where}.${field}: must be a boolean`);
    return undefined;
  };
  const exclusive = flag("exclusive");
  const interactive = flag("interactive");
  return {
    ...(effect === undefined ? {} : { effect }),
    ...(exclusive === undefined ? {} : { exclusive }),
    ...(interactive === undefined ? {} : { interactive }),
    ...parseCommandDeclarations(entry, where, drop),
  };
}

/**
 * The contract's top-level cockpit sections (`reports`, `actions`, `setup`, `signals`) for the install at
 * `installPath`, and whether the command-effects section is declared (`command_effects_declared`). Never throws; every dropped entry or field goes to `drop`, and the returned `dropped` is empty
 * (`parseLoomwrightContract` fills it with every note, the commands' included).
 */
export function parseCockpitSections(raw: Raw, installPath: string, drop: DropNote): Omit<LoomwrightCockpitFields, "dropped"> {
  const commands = raw.commands;
  return {
    command_effects_declared:
      Array.isArray(commands) && commands.some((entry: unknown) => isObject(entry) && (Object.hasOwn(entry, "effect") || Object.hasOwn(entry, "exclusive"))),
    reports: section<CockpitReport>(raw, "reports", drop, (r) => r.name, (e, w) => parseReport(e, w, installPath, drop)),
    actions: section<CockpitAction>(raw, "actions", drop, (a) => a.name, (e, w) => parseAction(e, w, installPath, drop)),
    setup: parseSetup(raw, drop),
    signals: section<CockpitSignal>(raw, "signals", drop, (s) => s.id, (e, w) => parseSignal(e, w, drop)),
  };
}

/** The lines `defaultCockpitWarn` wrote; past the bound it starts over, so a line may come again but never every read. */
const warned = new Set<string>();
const MAX_WARNED = 500;

/**
 * The default warn sink: one line on stderr (the kernel's `warn` dependency idiom), once per line. The contract is read
 * many times a minute, and one install's four dropped fields once made 472,000 lines, 80 MB, of the kernel's log.
 */
export const defaultCockpitWarn = (line: string): void => {
  if (warned.has(line)) return;
  if (warned.size >= MAX_WARNED) warned.clear();
  warned.add(line);
  process.stderr.write(`${line}\n`);
};

// ---- The pinned table -------------------------------------------------------------------------------------------

/** The cockpit of a Loomwright version whose contract declares none, read by hand from that install. */
export interface PinnedCockpitContract {
  readonly commands: Readonly<Record<string, { readonly effect: CockpitEffect; readonly exclusive: boolean }>>;
  readonly reports: readonly CockpitReport[];
  readonly actions: readonly CockpitAction[];
  readonly setup: CockpitSetup | null;
  readonly signals: readonly CockpitSignal[];
}

const report = (name: string, script: string, args: readonly string[]): CockpitReport =>
  Object.freeze({ name, script, args: Object.freeze([...args]), schema_version: null, typical_seconds: null, host_mode_safe: "unknown" as const, scope: null });

const signal = (id: string, reportName: string, field: string, op: SignalOp, value: number | null, explain: string, resolveTo: CockpitSignalResolve): CockpitSignal =>
  Object.freeze({ id, report: reportName, field, op, value, severity: "attention" as const, resolve: resolveTo, explain });

/**
 * The cockpit by exact Loomwright version, for installs whose contract declares no cockpit fields. Read by hand from
 * the install (`/Users/<name>/.claude/plugins/cache/atelier/loomwright/<version>/`); paths below are install-relative.
 * Each command's `effect` is the STRONGEST effect any documented path of it has (a branch-mode publish that pushes
 * is `outward`); `exclusive` is true where the command doc takes the run lock. The contract supersedes a row as soon
 * as it declares the section (Loomwright PR A/B).
 */
/**
 * 18.3.0's cockpit, read by hand from that install. Line numbers cited below are 18.3.0's. 18.7.1 and 18.11.0 reuse it
 * unchanged (`PINNED_COCKPIT_CONTRACTS`); the evidence is `docs/evidence/pin-loomwright-18.7.1.md` and
 * `docs/evidence/pin-loomwright-18.11.0.md`.
 */
const COCKPIT_18_3_0 = Object.freeze<PinnedCockpitContract>({
  commands: Object.freeze<PinnedCockpitContract["commands"]>({
    // commands/agent-help.md:2 "List all available agent commands and usage examples".
    "agent-help": { effect: "read", exclusive: false },
    // commands/automate.md:2 "drive each item ... to a reviewed PR (opt-in trusted auto-merge)"; :107 "run lock".
    automate: { effect: "outward", exclusive: true },
    // commands/autonomous.md:2 "loop by default with stacked PRs"; :116 "acquire run lock".
    autonomous: { effect: "outward", exclusive: true },
    // commands/backlog.md:66 `--verify` stamps, in branch mode `meta-sync.sh push`.
    backlog: { effect: "outward", exclusive: false },
    // commands/capability-check.md:26,35 `--save` writes .supervisor/capability/, `--update-baseline` rewrites docs/CAPABILITY_BASELINE.json.
    "capability-check": { effect: "local-write", exclusive: false },
    // commands/code-reviewer.md:2 "Review code changes" (reports only).
    "code-reviewer": { effect: "read", exclusive: false },
    // commands/dreaming.md:5 "the TWO remote-affecting actions" (rules / memory delivery PRs).
    dreaming: { effect: "outward", exclusive: false },
    // commands/handoff.md:5 "writes only a derived digest".
    handoff: { effect: "local-write", exclusive: false },
    // commands/insights.md:5 "writes only a derived report".
    insights: { effect: "local-write", exclusive: false },
    // commands/janitor.md:5 acts on the picked rows (`act --confirm`); "never merges, never pushes".
    janitor: { effect: "local-write", exclusive: false },
    // commands/launch-pad.md:2 "save to jobs folder".
    "launch-pad": { effect: "local-write", exclusive: false },
    // commands/obsidian.md:5 "WRITES only into an external Obsidian vault".
    obsidian: { effect: "local-write", exclusive: false },
    // commands/orchestrator.md:119 branch-mode `meta-publish` "pushes exactly that path".
    orchestrator: { effect: "outward", exclusive: false },
    // commands/pr-postmortem.md:2 "append one fail-safe trend line to .supervisor/postmortem/".
    "pr-postmortem": { effect: "local-write", exclusive: false },
    // commands/product-owner.md:294 "Publish (branch mode)" through `meta-publish`.
    "product-owner": { effect: "outward", exclusive: false },
    // commands/propose.md:5 "writes only derived drafts".
    propose: { effect: "local-write", exclusive: false },
    // commands/red-team-reviewer.md:43 "the agent has no Write tool".
    "red-team-reviewer": { effect: "read", exclusive: false },
    // commands/review-pr.md:38 "push to the PR branch".
    "review-pr": { effect: "outward", exclusive: false },
    // commands/rules.md:5 `add` / `retract` write `.agent/rules/*.json` on confirmation.
    rules: { effect: "local-write", exclusive: false },
    // commands/setup.md:294 writes user-scope config (`egress.json`, settings).
    setup: { effect: "local-write", exclusive: false },
    // commands/supervisor.md:2 "to PR creation"; :54 "Run the run-lock acquire first".
    supervisor: { effect: "outward", exclusive: true },
    // commands/telemetry.md:174 "NEVER call `gh issue create` ... posting is the hook's job" (writes consent only).
    telemetry: { effect: "local-write", exclusive: false },
  }),
  reports: Object.freeze([
    report("backlog", "scripts/automate-helpers.sh", ["backlog", "--json"]),
    report("janitor", "scripts/janitor-report.sh", ["--json"]),
    report("feature-scorecard", "scripts/build-feature-scorecard.sh", ["--json"]),
    report("curation-status", "scripts/curation-status.sh", ["status", "--json"]),
    report("machine-load", "scripts/machine-load.sh", ["--json"]),
    report("loop-evidence", "scripts/build-loop-evidence.sh", ["--jsonl"]),
  ]),
  actions: Object.freeze([
    // commands/janitor.md:5 "Only after the owner answers the `JAN-ACT` question does it run `act --confirm` on
    // exactly the picked rows ... never merges, never pushes"; scripts/janitor-report.sh:9 the `act` usage.
    Object.freeze({
      name: "janitor-act",
      report: "janitor",
      script: "scripts/janitor-report.sh",
      args: Object.freeze(["act", "--confirm", "<ids>"]),
      effect: "local-write" as const,
      manual_only: true,
      never_from_host: false,
      needs_input: Object.freeze([]),
      refuses: "acts only on the picked row ids; never merges or pushes",
    }),
  ]),
  setup: null,
  signals: Object.freeze([
    signal("janitor-actionable", "janitor", "/summary/actionable", "gt", 0, "Janitor lists leftovers it can clear.", { action: "janitor-act", args: [] }),
    signal("backlog-stale-runs", "backlog", "/stale_runs", "non_empty", null, "A run file is unfinished but its item has moved on.", { command: "janitor", args: [] }),
    signal("backlog-unknown", "backlog", "/totals/unknown", "gt", 0, "Some items have no readable state.", { command: "backlog", args: ["--unknown"] }),
    signal("backlog-follow-up", "backlog", "/totals/follow_up", "gt", 0, "Follow-up drafts are waiting for a decision.", { command: "backlog", args: ["--state", "follow_up"] }),
  ]),
});

/**
 * 18.11.4's cockpit: 18.3.0's, except that the janitor can now push. Line numbers cited below are 18.11.4's.
 * `scripts/janitor-report.sh` adds a `runfin` row for a paused run file whose Queue is all checked off, with the
 * action `run-finalize` (:116, :825-834). `act` runs it as `automate-helpers.sh finalize-empty <runfile>` (:168,
 * :1136), and finalize-empty's run end calls `trail-pr --reason done` and, in branch mode, `trail-pr --settle`
 * (`scripts/automate-trail.d/finalize.sh`:243, :266). trail-pr pushes the run's trail and opens its trail PR
 * (`gh pr create`, `scripts/automate-trail.d/trail-pr.sh`:767-790). So `janitor-act`, and the `janitor` command
 * that acts through it, are `outward` here, although `commands/janitor.md`:5 still says "never pushes". It still
 * never merges. On the owner's workspace the 18.11.4 report offered one such row (`runfin-4a658523`), where 18.11.0
 * offered none (`docs/evidence/pin-loomwright-18.11.4.md`). Nothing else changes: the same 22 commands, and only
 * `janitor` gains a new executor (`finalize-empty`, :43). `review-pr` adds a sentence to its flags table.
 */
const COCKPIT_18_11_4 = Object.freeze<PinnedCockpitContract>({
  ...COCKPIT_18_3_0,
  commands: Object.freeze<PinnedCockpitContract["commands"]>({
    ...COCKPIT_18_3_0.commands,
    // commands/janitor.md:43 adds `finalize-empty` to the executors `act` calls; its run end pushes (above).
    janitor: { effect: "outward", exclusive: false },
  }),
  actions: Object.freeze(
    COCKPIT_18_3_0.actions.map((a) =>
      a.name === "janitor-act"
        ? Object.freeze({ ...a, effect: "outward" as const, refuses: "acts only on the picked row ids and never merges; a picked run-finalize row pushes that run's trail and may open its trail PR" })
        : a,
    ),
  ),
});

export const PINNED_COCKPIT_CONTRACTS: Readonly<Record<string, PinnedCockpitContract>> = Object.freeze({
  "18.3.0": COCKPIT_18_3_0,
  // 18.7.1 (2026-12-05) declares no cockpit either (`capabilities.json` `cockpit: null`). Checked against 18.3.0: the same
  // 22 commands, with no change to any effect or run lock; the six report scripts, janitor-report.sh (the action),
  // the setup status scripts and adapters/pr-claim.sh byte-identical; each report's JSON shape the same, run on a
  // real workspace with `git status --porcelain --ignored` unchanged; the signals' fields present; every command
  // names the same scripts (`test/fixtures/loomwright/command-scripts-18.7.1.json`).
  "18.7.1": COCKPIT_18_3_0,
  // 18.11.0 (2026-12-08) declares no cockpit either. Checked against 18.7.1: the same 22 commands; `automate` rewords
  // a resume line, `launch-pad` and `review-pr` gain a usage-budget start check (`automate-budget.sh check`, local
  // only), so no effect or run lock changes. Of the pinned scripts, `automate-helpers.sh` (backlog, and through it the
  // janitor) only gains a `run-archive` dispatch to `automate-trail.sh`, which neither report nor `act` calls;
  // `setup-routing.sh` adds a repo check on `apply` only (`status` unchanged); `setup-memory.sh`'s change is in
  // `run-root.sh` and `send-telemetry.sh`, which `check` does not reach. Each report and setup check, run under both
  // versions on the real workspace, gave the same JSON shape and left `git status --porcelain --ignored` unchanged
  // (`docs/evidence/pin-loomwright-18.11.0.md`; command scripts: `test/fixtures/loomwright/command-scripts-18.11.0.json`).
  "18.11.0": COCKPIT_18_3_0,
  // 18.11.4 (2026-12-08) declares no cockpit either. Checked against 18.11.0: see COCKPIT_18_11_4.
  "18.11.4": COCKPIT_18_11_4,
});

// ---- Resolution ---------------------------------------------------------------------------------------------------

/** A command's resolved effect: `effect` / `exclusive` / `interactive` are `null` and `source` is `null` when nothing says. */
export interface ResolvedCommandEffect {
  readonly name: string;
  readonly effect: CockpitEffect | null;
  readonly exclusive: boolean | null;
  readonly interactive: boolean | null;
  readonly source: CockpitSource | null;
  /** The contract's per-word effects (`{}` when it declares none). Only the contract declares them, never the pinned table. */
  readonly effect_by: Readonly<Record<string, CockpitEffect>>;
  /** The subcommand or module words the contract lists (`[]` when none). */
  readonly subcommands: readonly string[];
  /**
   * The scripts the contract declares the command runs, by basename, or `null` when it declares none: the session
   * policy then falls back to Studio's pinned script lists (`./action-policy.ts`).
   */
  readonly scripts: readonly string[] | null;
  readonly scripts_by: Readonly<Record<string, readonly string[]>>;
  readonly approval_steps: readonly CommandApprovalStep[];
}

/**
 * Whether Studio knows this install's cockpit: `declared` when the contract declares any of its reports, actions,
 * setup or signals; else `pinned` when Studio's pinned table has its exact version; else `unchecked` (an install
 * Studio has not checked yet, so its reports are not shown: never "does not declare" and never a worst-case guess).
 */
export type CockpitStatus = "declared" | "pinned" | "unchecked";

type Sourced<T> = T & { readonly source: CockpitSource };

/** The cockpit Studio reads for one install: each section from the contract, the pinned table or nothing. */
export interface ResolvedCockpitContract {
  readonly plugin_version: string;
  readonly cockpit_status: CockpitStatus;
  readonly commands: readonly ResolvedCommandEffect[];
  readonly reports: readonly Sourced<CockpitReport>[];
  /** Reports that take input: never part of a refresh; run by the reader that knows what to fill in (D294). */
  readonly input_reports: readonly Sourced<CockpitReport>[];
  readonly actions: readonly Sourced<CockpitAction>[];
  readonly setup: (Omit<CockpitSetup, "modules"> & { readonly modules: readonly Sourced<CockpitSetupModule>[]; readonly source: CockpitSource }) | null;
  readonly signals: readonly Sourced<CockpitSignal>[];
}

/** The slice of a parsed contract resolution reads (a `LoomwrightContract` is one). */
export interface CockpitContractInput {
  readonly plugin_version: string;
  readonly commands: readonly ({ readonly name: string } & CommandCockpitFields)[];
  /** Absent (a contract built by hand) reads as no section declared. */
  readonly cockpit?: LoomwrightCockpitFields;
}

const NOTHING_DECLARED: LoomwrightCockpitFields = Object.freeze({
  reports: null,
  actions: null,
  setup: null,
  signals: null,
  command_effects_declared: false,
  dropped: Object.freeze([]),
});

const copyReport = (r: CockpitReport, source: CockpitSource): Sourced<CockpitReport> => ({ ...r, args: [...r.args], ...(r.needs_input === undefined ? {} : { needs_input: [...r.needs_input] }), source });
const copyAction = (a: CockpitAction, source: CockpitSource): Sourced<CockpitAction> => ({ ...a, args: [...a.args], needs_input: [...a.needs_input], source });
const copySignal = (s: CockpitSignal, source: CockpitSource): Sourced<CockpitSignal> => ({ ...s, resolve: { ...s.resolve, args: [...s.resolve.args] }, source });

/**
 * The cockpit for `contract`: per section, the contract's own entries when it declares the section (every entry
 * `source: "contract"`, nothing merged from the pinned table), else the pinned row for its exact `plugin_version`
 * (every entry `source: "pinned"`), else empty (`setup: null`). The command effects are declared when any command
 * carries an `effect` or `exclusive` key, well typed or not (`cockpit.command_effects_declared`; a contract built by
 * hand without `cockpit` declares them by carrying either field): then every command is `source: "contract"`, with
 * `effect` / `exclusive` null where the contract gives no well-typed value, never the pinned one.
 */
export function resolveCockpitContract(contract: CockpitContractInput): ResolvedCockpitContract {
  const version = contract.plugin_version;
  // `Object.hasOwn`: a version string like `__proto__` or `constructor` never reads the prototype.
  const pinned = Object.hasOwn(PINNED_COCKPIT_CONTRACTS, version) ? PINNED_COCKPIT_CONTRACTS[version] : undefined;
  const cockpit = contract.cockpit ?? NOTHING_DECLARED;

  const declaresCommands = cockpit.command_effects_declared || contract.commands.some((c) => c.effect !== undefined || c.exclusive !== undefined);
  const commands = contract.commands.map((c): ResolvedCommandEffect => {
    // What only the contract declares (per-word effects, modules, scripts, approval steps), whatever the effect's source.
    const declared = {
      effect_by: { ...(c.effect_by ?? {}) },
      subcommands: [...(c.subcommands ?? [])],
      scripts: c.scripts === undefined ? null : [...c.scripts],
      scripts_by: Object.fromEntries(Object.entries(c.scripts_by ?? {}).map(([w, l]) => [w, [...l]])),
      approval_steps: (c.approval_steps ?? []).map((s) => ({ ...s })),
    };
    if (declaresCommands) {
      return { name: c.name, effect: c.effect ?? null, exclusive: c.exclusive ?? null, interactive: c.interactive ?? null, source: "contract", ...declared };
    }
    const row = pinned !== undefined && Object.hasOwn(pinned.commands, c.name) ? pinned.commands[c.name] : undefined;
    return row === undefined
      ? { name: c.name, effect: null, exclusive: null, interactive: c.interactive ?? null, source: null, ...declared }
      : { name: c.name, effect: row.effect, exclusive: row.exclusive, interactive: c.interactive ?? null, source: "pinned", ...declared };
  });
  const sectionDeclared = cockpit.reports !== null || cockpit.actions !== null || cockpit.setup !== null || cockpit.signals !== null;
  const cockpitStatus: CockpitStatus = sectionDeclared ? "declared" : pinned !== undefined ? "pinned" : "unchecked";

  const pick = <T, U>(declared: readonly T[] | null, fromPin: readonly T[] | undefined, copy: (t: T, s: CockpitSource) => U): U[] =>
    declared !== null ? declared.map((t) => copy(t, "contract")) : (fromPin ?? []).map((t) => copy(t, "pinned"));

  const setupFrom = (s: CockpitSetup, source: CockpitSource): ResolvedCockpitContract["setup"] => ({
    report: s.report,
    modules: s.modules.map((m) => ({ ...m, source })),
    source,
  });

  const allReports = pick(cockpit.reports, pinned?.reports, copyReport);
  return {
    plugin_version: version,
    cockpit_status: cockpitStatus,
    commands,
    reports: allReports.filter((r) => r.needs_input === undefined),
    input_reports: allReports.filter((r) => r.needs_input !== undefined),
    actions: pick(cockpit.actions, pinned?.actions, copyAction),
    setup: cockpit.setup !== null ? setupFrom(cockpit.setup, "contract") : pinned?.setup ? setupFrom(pinned.setup, "pinned") : null,
    signals: pick(cockpit.signals, pinned?.signals, copySignal),
  };
}
