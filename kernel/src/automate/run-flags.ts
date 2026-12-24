// lq8 (D60): the Loomwright `/automate` flags a page start may carry, `--limit N`, `--parallel N` and
// `--max-tokens T`. Pure: the cockpit's start parses the owner's words with `parseRunFlagArgs`, the queued payload
// carries them as checked numbers (`runFlagsOf` re-checks them at launch), and the kernel builds the prompt's words
// from the numbers alone (`runFlagWords`), never from text. There is no Studio default (invariant 1): an absent flag is
// not sent, so Loomwright's own default applies (`--limit` 5, no `--parallel`, no ceiling, Loomwright 18.11.0).
// D175: `--parallel 0` is the owner's "one item at a time" (Loomwright 18.34.0, loomwright#1276: a sequential run even
// when the repo's profile sets a lanes-at-once default); it is the one value 0 any flag takes.

/** Loomwright's `--parallel` bounds (`automate-lanes.sh init-check`: `parallel_out_of_range`, 18.11.0). */
export const PARALLEL_MIN = 1;
/** D175: `--parallel 0`, a sequential run whatever the profile's lanes-at-once default says (Loomwright 18.34.0). */
export const PARALLEL_SEQUENTIAL = 0;
export const PARALLEL_MAX = 10;

/** The flags a page run passes on, each absent unless the owner set it. */
export interface RunFlags {
  readonly limit?: number;
  readonly parallel?: number;
  readonly max_tokens?: number;
}

/** The owner's word for each flag, in the order the prompt carries them. */
const FLAG_WORDS = Object.freeze([
  ["--limit", "limit"],
  ["--parallel", "parallel"],
  ["--max-tokens", "max_tokens"],
] as const);

type FlagKey = (typeof FLAG_WORDS)[number][1];

/** A positive whole number written plainly (no sign, no leading zero, at most 15 digits, so it is a safe integer). */
function wholeOf(text: string): number | undefined {
  return /^[1-9]\d{0,14}$/.test(text) ? Number(text) : undefined;
}

/** Why `value` is not a valid `key`, or `undefined`. */
function flagProblem(key: FlagKey, value: number): string | undefined {
  if (key === "parallel" && value === PARALLEL_SEQUENTIAL) return undefined;
  if (!Number.isSafeInteger(value) || value < 1) return `${key} must be a positive whole number`;
  if (key === "parallel" && (value < PARALLEL_MIN || value > PARALLEL_MAX)) return `parallel must be ${PARALLEL_MIN} to ${PARALLEL_MAX} (Loomwright's bounds)`;
  return undefined;
}

/**
 * The flags in `words` (what follows `--backlog <path>` in a page start's args): each of `--limit N`,
 * `--parallel N` and `--max-tokens T` at most once, in any order, each value a positive whole number and `--parallel`
 * within Loomwright's 1 to 10, or exactly `0` (D175: one item at a time). Anything else, a repeat or a missing value is
 * an error naming it. Pure.
 */
export function parseRunFlagArgs(words: readonly string[]): { readonly flags: RunFlags } | { readonly error: string } {
  const flags: Partial<Record<FlagKey, number>> = {};
  for (let i = 0; i < words.length; i += 2) {
    const word = words[i] as string;
    const entry = FLAG_WORDS.find(([w]) => w === word);
    if (entry === undefined) return { error: `${word} is not a flag a page start takes (--limit, --parallel, --max-tokens)` };
    const key = entry[1];
    if (flags[key] !== undefined) return { error: `${word} is given twice` };
    const raw = words[i + 1];
    const value = raw === undefined ? undefined : key === "parallel" && raw === "0" ? PARALLEL_SEQUENTIAL : wholeOf(raw);
    if (value === undefined) return { error: key === "parallel" ? `${word} needs 0 (one item at a time) or a whole number from ${PARALLEL_MIN} to ${PARALLEL_MAX}` : `${word} needs a positive whole number` };
    const problem = flagProblem(key, value);
    if (problem !== undefined) return { error: problem };
    flags[key] = value;
  }
  return { flags };
}

/**
 * A queued payload's `flags`, checked again at launch: absent, or an object of only `limit`, `parallel` and
 * `max_tokens`, each a valid number. Throws `TypeError` (through `bad`) otherwise, so a malformed event fails.
 */
export function runFlagsOf(raw: unknown, bad: (what: string) => TypeError): RunFlags {
  if (raw === undefined || raw === null) return {};
  const what = "flags, absent or an object of limit, parallel and max_tokens, each a positive whole number (parallel 0, or 1 to 10)";
  if (typeof raw !== "object" || Array.isArray(raw)) throw bad(what);
  const out: Partial<Record<FlagKey, number>> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const entry = FLAG_WORDS.find(([, key]) => key === k);
    if (entry === undefined || typeof v !== "number" || flagProblem(entry[1], v) !== undefined) throw bad(what);
    out[entry[1]] = v;
  }
  return out;
}

/** The prompt words for `flags`, in a fixed order (`--limit`, `--parallel`, `--max-tokens`), from the numbers only. Pure. */
export function runFlagWords(flags: RunFlags): string[] {
  const words: string[] = [];
  for (const [word, key] of FLAG_WORDS) {
    const value = flags[key];
    if (value !== undefined) words.push(word, String(value));
  }
  return words;
}

/**
 * The run provider a parallel run must start on (D60, owner question b revised 2026-12-07): `cli-login` (`CLI_LOGIN_ID`,
 * `auth/registry.ts`, spelled here so this pure module imports no auth code), whose env carries no key for a lane to inherit.
 */
export const PARALLEL_AUTH_PROVIDER = "cli-login";

/** D60 (owner, 2026-12-06: "for single requirement we dont parellel mode"): `--parallel` needs at least this many items still to do. */
export const PARALLEL_MIN_OPEN_ITEMS = 2;

/** What a plan item says about itself: the plan's tick, and its own file's status when it was read. */
type PlanItemState = { readonly checked: boolean; readonly status?: string | null };

/** Still to do: unchecked in the plan doc, and (D186) not stamped done or abandoned in its own file. */
const stillToDo = (i: PlanItemState): boolean => !i.checked && i.status !== "done" && i.status !== "abandoned";

/** A plan's items still to do. Pure. */
export function openItemCount(items: readonly PlanItemState[]): number {
  return items.filter(stillToDo).length;
}

/**
 * The items a page start offers the live run (D170), in plan order: those still to do. Loomwright's add is all or
 * nothing and refuses a finished item, so one would keep the rest out. When every unticked item is finished they are all
 * named, so a run that already holds them still answers `already`. Pure.
 */
export function startItemPaths(items: readonly (PlanItemState & { readonly path: string })[]): string[] {
  const open = items.filter(stillToDo);
  return (open.length > 0 ? open : items.filter((i) => !i.checked)).map((i) => i.path);
}

/** A run file's `## Run Config` `- parallel: N`, or `null`. Pure. */
export function runFileParallel(text: string): number | null {
  let inConfig = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("## ")) inConfig = line.trimEnd() === "## Run Config";
    else if (inConfig) {
      const m = /^- parallel:\s*([1-9]\d?)\s*$/.exec(line);
      if (m !== null) return Number(m[1]);
    }
  }
  return null;
}

/**
 * Whether a run with `flags` runs lanes (`--parallel` at any N from 1): its prompt drops `--inline-phases` and its policy
 * is the parallel one. D175: `--parallel 0` is a sequential run.
 */
export function isParallel(flags: RunFlags): boolean {
  return flags.parallel !== undefined && flags.parallel >= PARALLEL_MIN;
}
