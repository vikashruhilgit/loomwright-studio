// D170 (amends D157 and D55): the owner's page or plan start of `/automate` on a checkout whose live run takes added
// items joins that run, through Loomwright's own `automate-queue.sh add`, instead of queueing a second run behind it.
//
// The owner, 2026-12-21: "why a button is needed at all": starting another run should simply join the live one. So
// there is no "Add to the running run" control and no "Queue after it" default any more: the kernel decides at the
// start, from what it reads, and says what it did.
//
// **The rule (`joinPlanOf`, pure).** A start joins the live run when ALL of these hold, else it is queued behind it as
// D55 queues it (the fallback), with the reason in the owner's words:
// - the start is the owner's own: the API request was the app's or the owner's `studio` CLI's, never a kernel-started
//   session's, a tool's, the Manager's or a signal's (`owner_join` on the start's envelope, set only by the start route).
//   Any other start is queued exactly as before, with no reason, because the join never applies to it;
// - the active install's contract declares the guarded action `automate-queue-add` (feature detection by contract,
//   never by version);
// - one run file reads `## Status: running`, it is a `--parallel N` run with N > 1, and its `## Run Config` reads
//   `- wave_mode: off` (a per-PR run);
// - the run is the one Studio started as this project's Manager (`lane_runs.agent`) with no playbook, so it runs on the
//   Manager's model and settings, as the new start would;
// - its merge mode and `trust_unprotected` come from the defaults or the repo's profile (`(source: default|profile)`),
//   as a page start's would: a run whose mode came from its own flag runs differently from this start;
// - each Loomwright flag the owner set on this start (`--limit`, `--parallel`, `--max-tokens`) equals the live run's
//   own, because the live run would ignore a different one; an unset flag is not a difference;
// - at least one of the plan's open items is not already a row of the run's Queue (those are skipped and named).
//
// **What it runs.** `bash <install>/<script> <args>`, where `<args>` is the contract's own `args` template with
// `<runfile>` the run file's absolute path, `--item <items>` repeated once per item in plan order, and
// `<owner_command>` the owner's start as Loomwright's command (`/loomwright:automate --backlog <path> …`). Any other
// placeholder the template names makes the start fall back (this build can't fill it). The env is the run's
// coordinator's lane command env with `LOOMWRIGHT_AUTO_RESUME_LAUNCHER` set to the kernel's host launcher (D118's path),
// so Loomwright's own `queue_added` fire never spawns a session outside the kernel. Loomwright checks everything again
// under its run lock and adds all or nothing; the kernel never writes the run file and never starts a lane.
//
// **The answer** (`parseQueueAddJson`, Loomwright's `docs/result-schemas/automate-queue-add-json.md`, schema 1) is
// shown in plain words (`addedWords`, `refusalWords`). A refusal, an exit the kernel can't read, or a timeout falls
// back to the queue with the reason. Mechanism only (invariant 1): every judgement about an item is Loomwright's.
//
// **D183 (amends D170's "nothing is retried").** An add that gave no answer, or met a busy run lock, is not a refusal:
// the run still waits as the fallback, and the kernel tries the join again on `JOIN_RETRY_DELAYS_MS`, reading the run
// file first (an add Studio stopped may have written its rows anyway), until it joins, Loomwright refuses, the run ends
// or the tries are spent (`addVerdictOf`, `retryWords`, `spentWords`; the tries themselves are `actions.ts`
// `joinRetriesDue`).
import type { RunFlags } from "../automate/run-flags.js";

/** The contract action that adds items to a live run (Loomwright 18.31.0+, loomwright#1254). */
export const QUEUE_ADD_ACTION = "automate-queue-add";

/** The inputs this build fills in the action's `args` template. */
export const QUEUE_ADD_INPUTS: readonly string[] = Object.freeze(["runfile", "items", "owner_command"]);

/**
 * At most this long for one add. D183: Loomwright 19.0.0's add checks each item against every other run file in the
 * checkout (one `is-run-file` per file per item) and runs `lane-status --json` and a dry `plan-waves --fill` BEFORE it
 * waits up to 60 s for the run lock. With the owner's 939 run files that took 117 s at load 8 on a copy (2026-12-23),
 * so the 150 s of D170 was spent at load 90. Ten minutes is room for a loaded machine; a run that holds its lock longer
 * answers `run_busy` itself.
 */
export const QUEUE_ADD_TIMEOUT_MS = 600_000;

/**
 * D183: after an add that gave no answer (it timed out, was killed, or printed nothing readable) or met a busy run lock
 * (`run_busy`), the kernel tries the join again this long after each try: 1, 5 and 15 minutes, then it stops. Neither
 * is Loomwright refusing the items, so neither falls back for good on its first try.
 */
export const JOIN_RETRY_DELAYS_MS: readonly number[] = Object.freeze([60_000, 300_000, 900_000]);

/** D183: every try of one join, the first included. */
export const JOIN_TRIES = JOIN_RETRY_DELAYS_MS.length + 1;

/** D183: Loomwright's usage exit: the same command answers the same, so it is never tried again. */
const USAGE_EXIT = 2;

/** D183: what one add's process said: added, refused for good, or no answer the kernel can act on (try again). */
export type AddVerdict =
  | { readonly kind: "added"; readonly answer: QueueAddAnswer }
  | { readonly kind: "refused"; readonly reason: string; readonly answer?: QueueAddAnswer }
  | { readonly kind: "unanswered"; readonly reason: string; readonly busy: boolean };

/**
 * D183: an add's result read as a verdict. No readable answer is `unanswered` (a timeout, a kill, a crash), except
 * Loomwright's usage exit, which would answer the same again. A `run_busy` refusal and nothing else is `unanswered`
 * too: Loomwright says "try again in a moment". Every other refusal is Loomwright's for good. Pure.
 */
export function addVerdictOf(res: { readonly code: number | null; readonly stdout: string; readonly stderr: string }, firstLineOf: (s: string) => string): AddVerdict {
  const answer = parseQueueAddJson(res.stdout);
  if (answer === undefined) {
    // A crashed add's output can carry control bytes (a NUL); they never reach a reason, an event or a notice.
    const said = line(firstLineOf(res.stderr)) || line(firstLineOf(res.stdout)) || (res.code === null ? "no answer in time" : `exit ${String(res.code)}`);
    const reason = `Loomwright's add gave no answer Studio can read (${said})`;
    return res.code === USAGE_EXIT ? { kind: "refused", reason: `${reason}, so the new run waits its turn.` } : { kind: "unanswered", reason, busy: false };
  }
  if (res.code === 0 && answer.refused.length === 0 && answer.added.length > 0) return { kind: "added", answer };
  if (answer.refused.length > 0 && answer.refused.every((r) => r.code === "run_busy")) return { kind: "unanswered", reason: refusalWords(answer).replace(/\.$/, ""), busy: true };
  return { kind: "refused", reason: refusalWords(answer.refused.length > 0 ? answer : { ...answer, refused: [{ item: "run", code: "no_items", words: "" }] }), answer };
}

/** D183: "17:12 UTC". Pure. */
const clock = (at: Date): string => `${at.toISOString().slice(11, 16)} UTC`;

/** D183: the outcome's reason while a join waits for its next try. Pure. */
export function retryWords(reason: string, runId: string, nextTry: number, at: Date): string {
  return `${reason}. That is not a refusal, so Studio tries again to add these items to the running run ${runId} at ${clock(at)} (try ${nextTry} of ${JOIN_TRIES}); until then this run waits its turn behind it.`;
}

/** D183: the outcome's reason once every try is spent. Pure. */
export function spentWords(reason: string, runId: string): string {
  return `${reason}. Studio tried ${JOIN_TRIES} times to add these items to the running run ${runId} and stopped, so this run waits its turn behind it.`;
}

/** What a live run's `## Run Config` says, as the join reads it. Every field is `null` when the file doesn't say. */
export interface LiveRunConfig {
  readonly mode: string | null;
  readonly mode_source: string | null;
  readonly trust_source: string | null;
  readonly limit: number | null;
  readonly parallel: number | null;
  readonly wave_mode: string | null;
  readonly max_tokens: number | null;
}

/** The lines of `## <heading>` in `text`, up to the next `## `. Pure. */
function sectionLines(text: string, heading: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      inside = line.trimEnd() === `## ${heading}`;
      continue;
    }
    if (inside) out.push(line);
  }
  return out;
}

/** A plain whole number, or `null`. */
const wholeOr = (raw: string | undefined): number | null => (raw !== undefined && /^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : null);

/**
 * The `## Run Config` fields the join compares, read as Loomwright writes them (`skills/automate-loop/run-file.md`):
 * `- mode: safe (source: default) | limit: 43 | trust_unprotected: false (source: default)`, `- parallel: 5`,
 * `- wave_mode: off (source: profile)`, `- max_tokens: N`. Each `|`-separated field is read on its own; the first
 * occurrence wins. Pure.
 */
export function runConfigOf(text: string): LiveRunConfig {
  const fields = new Map<string, { value: string; source: string | null }>();
  for (const line of sectionLines(text, "Run Config")) {
    if (!line.startsWith("-")) continue;
    for (const part of line.replace(/^-\s*/, "").split("|")) {
      const m = /^\s*([a-z_]+):\s*(\S+)(?:\s*\(source:\s*([a-z_-]+)\))?/.exec(part);
      if (m === null) continue;
      const key = m[1] as string;
      if (!fields.has(key)) fields.set(key, { value: m[2] as string, source: m[3] ?? null });
    }
  }
  return {
    mode: fields.get("mode")?.value ?? null,
    mode_source: fields.get("mode")?.source ?? null,
    trust_source: fields.get("trust_unprotected")?.source ?? null,
    limit: wholeOr(fields.get("limit")?.value),
    parallel: wholeOr(fields.get("parallel")?.value),
    wave_mode: fields.get("wave_mode")?.value ?? null,
    max_tokens: wholeOr(fields.get("max_tokens")?.value),
  };
}

/** Every item path the run file's `## Queue` lists, checked or not (a row's trailing `# …` comment dropped). Pure. */
export function queueItemsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const line of sectionLines(text, "Queue")) {
    const m = /^- \[[ xX]\] (.+)$/.exec(line);
    if (m === null) continue;
    const path = (m[1] as string).replace(/\s+#.*$/, "").trim();
    if (path !== "") out.add(path);
  }
  return out;
}

/** The live run the join reads: the `running` run file, its text, and how Studio started it (absent: not Studio). */
export interface LiveRunRead {
  readonly run_id: string;
  readonly text: string;
  /** The linked coordinator (`lane_runs`): who started the run and whether its launch named a playbook. */
  readonly linked?: { readonly agent: string; readonly coordinator_session: number; readonly playbook: string | null };
}

/** What the join needs to decide. */
export interface JoinInput {
  /** The start is the owner's own request (`owner_join`). */
  readonly ownerStart: boolean;
  /** The checkout's run state: `live` when a run (or the lock, or lanes) is working. */
  readonly state: "live" | "parked" | "idle";
  /** The `running` run file, when one reads so (a live checkout may have none: a held lock, a lane-only run). */
  readonly run: LiveRunRead | undefined;
  /** The active install's `automate-queue-add` declaration, or `undefined`. */
  readonly action: { readonly args_template: readonly string[]; readonly script: string | null } | undefined;
  /** The project's Manager (the new start's crew member). */
  readonly manager: string;
  /** The Loomwright flags the owner set on this start. */
  readonly flags: RunFlags;
  /** The plan's items still to do, in plan order. */
  readonly items: readonly string[];
}

/** The join's answer: nothing live (queue as before), fall back with a reason, or join with these items. */
export type JoinPlan =
  | { readonly kind: "none" }
  | { readonly kind: "fallback"; readonly reason: string }
  /** D170 (2026-12-22): every open item of the plan is already a row of the running run's Queue: nothing is added or queued. */
  | { readonly kind: "already"; readonly run_id: string; readonly words: string }
  | { readonly kind: "join"; readonly run_id: string; readonly items: readonly string[]; readonly skipped: readonly string[]; readonly coordinator_session: number };

/** The fields a page start may set, each with the run's own value and the owner's word. */
const FLAG_CHECKS = Object.freeze([
  ["limit", "limit", "a limit"],
  ["parallel", "parallel", "a lane count"],
  ["max_tokens", "max_tokens", "a token ceiling"],
] as const);

/** Whether a Run Config source is one a page start shares (the defaults or the repo's profile). */
const sharedSource = (source: string | null): boolean => source === "default" || source === "profile";

/** "All 5 of its open items are already in run X; nothing new was started." Pure. */
export function alreadyWords(n: number, runId: string): string {
  return `${n === 1 ? "Its one open item is" : `All ${n} of its open items are`} already in the running run ${runId}; nothing new was started.`;
}

/** Decide whether this start joins the live run. Pure. */
export function joinPlanOf(input: JoinInput): JoinPlan {
  // A start that is not the owner's own request (Wright's tool, a signal) never joins: it is queued as D55 queues it.
  if (input.state !== "live" || !input.ownerStart) return { kind: "none" };
  const fallback = (reason: string): JoinPlan => ({ kind: "fallback", reason });
  const run = input.run;
  if (run === undefined) return fallback("Another run is working in this project, but no run file reads running, so Studio can't tell which run to add to.");
  // Before any join check: a run that already holds every open item is never joined again, and no second run of the
  // same items is queued behind it (seen live 2026-12-22: the plan row offered Start again after the add).
  if (input.items.length > 0) {
    const inRun = queueItemsOf(run.text);
    if (input.items.every((i) => inRun.has(i))) return { kind: "already", run_id: run.run_id, words: alreadyWords(input.items.length, run.run_id) };
  }
  if (input.action === undefined || input.action.script === null) return fallback("This project's Loomwright can't add items to a running run (it declares no automate-queue-add), so the new run waits its turn.");
  const unknown = input.action.args_template.map((w) => /^<([^<>]+)>$/.exec(w)?.[1]).filter((n): n is string => n !== undefined && !QUEUE_ADD_INPUTS.includes(n));
  if (unknown.length > 0) return fallback(`This Loomwright's add takes an input Studio doesn't fill yet (${unknown.join(", ")}), so the new run waits its turn.`);
  const config = runConfigOf(run.text);
  if (config.parallel === null || config.parallel < 2) return fallback(`The running run ${run.run_id} doesn't run lanes in parallel, so it can't take more items.`);
  if (config.wave_mode !== "off") return fallback(`The running run ${run.run_id} builds waves; only a run that opens one PR per item takes added items.`);
  if (run.linked === undefined) return fallback(`Studio didn't start the running run ${run.run_id}, so it can't tell whether that run uses this project's Manager and model.`);
  if (run.linked.agent !== input.manager) return fallback(`The running run ${run.run_id} is ${run.linked.agent}'s, not this project's Manager's, so it would run these items on other settings.`);
  if (run.linked.playbook !== null) return fallback(`The running run ${run.run_id} belongs to the playbook ${run.linked.playbook}, so it would run these items on that playbook's settings.`);
  if (!sharedSource(config.mode_source)) return fallback(`The running run ${run.run_id}'s merge mode (${config.mode ?? "unreadable"}) was set for that run alone, and this start doesn't set it.`);
  if (!sharedSource(config.trust_source)) return fallback(`The running run ${run.run_id}'s trust setting was set for that run alone, and this start doesn't set it.`);
  for (const [flag, key, words] of FLAG_CHECKS) {
    const want = input.flags[flag];
    if (want === undefined) continue;
    const has = config[key];
    if (has !== want) return fallback(`You set ${words} of ${want}; the running run ${run.run_id} keeps its own (${has ?? "none"}), so it would ignore yours.`);
  }
  const inRun = queueItemsOf(run.text);
  const items = input.items.filter((i) => !inRun.has(i));
  const skipped = input.items.filter((i) => inRun.has(i));
  if (items.length === 0) return fallback("This plan has no items still to do.");
  return { kind: "join", run_id: run.run_id, items, skipped, coordinator_session: run.linked.coordinator_session };
}

/**
 * The contract's `args` template filled: `<runfile>` and `<owner_command>` by value, and the pair `--item <items>` once
 * per item (Loomwright: "a host passes one --item per item"). A bare `<items>` not after `--item` is each item on its
 * own. Any other word as written. `undefined` when a placeholder has no value. Pure.
 */
export function queueAddArgs(template: readonly string[], values: { readonly runfile: string; readonly items: readonly string[]; readonly owner_command: string }): string[] | undefined {
  const out: string[] = [];
  for (let i = 0; i < template.length; i++) {
    const w = template[i] as string;
    if (w === "--item" && template[i + 1] === "<items>") {
      for (const item of values.items) out.push("--item", item);
      i++;
      continue;
    }
    const m = /^<([^<>]+)>$/.exec(w);
    if (m === null) {
      out.push(w);
      continue;
    }
    const name = m[1] as string;
    if (name === "runfile") out.push(values.runfile);
    else if (name === "owner_command") out.push(values.owner_command);
    else if (name === "items") out.push(...values.items);
    else return undefined;
  }
  return out;
}

/** One added item, as Loomwright's dry fill reads it. */
export interface QueueAddAdded {
  readonly item: string;
  /** `start` (can start at the next fill) or `wait`. */
  readonly fill: string;
  readonly reason: string;
}

/** One refusal: the subject (`run` or an item), its code and Loomwright's words. */
export interface QueueAddRefused {
  readonly item: string;
  readonly code: string;
  readonly words: string;
}

/** Loomwright's `automate-queue-add-json` answer, schema 1. */
export interface QueueAddAnswer {
  readonly run_id: string;
  readonly added: readonly QueueAddAdded[];
  readonly refused: readonly QueueAddRefused[];
  readonly limit: { readonly value: number | null; readonly processed: number; readonly unchecked_after: number; readonly past_limit: number } | null;
  readonly woke: string | null;
}

/** One line of data: control characters dropped, trimmed, at most `max`. */
const line = (v: unknown, max = 300): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "");
const count = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The answer in `stdout` (the last JSON object Loomwright printed), or `undefined` when it isn't schema 1. Pure. */
export function parseQueueAddJson(stdout: string): QueueAddAnswer | undefined {
  const start = stdout.indexOf("{");
  if (start < 0) return undefined;
  let doc: unknown;
  try {
    doc = JSON.parse(stdout.slice(start));
  } catch {
    return undefined;
  }
  if (!isObj(doc) || doc.schema_version !== 1 || !Array.isArray(doc.added) || !Array.isArray(doc.refused)) return undefined;
  const added = doc.added.filter(isObj).map((a) => ({ item: line(a.item), fill: line(a.fill, 20), reason: line(a.reason) }));
  const refused = doc.refused.filter(isObj).map((r) => ({ item: line(r.item), code: line(r.code, 40), words: line(r.words) }));
  let limit: QueueAddAnswer["limit"] = null;
  if (isObj(doc.limit)) {
    const value = doc.limit.value === null ? null : count(doc.limit.value);
    limit = { value, processed: count(doc.limit.processed) ?? 0, unchecked_after: count(doc.limit.unchecked_after) ?? 0, past_limit: count(doc.limit.past_limit) ?? 0 };
  }
  return { run_id: line(doc.run_id, 120), added, refused, limit, woke: typeof doc.woke === "string" ? line(doc.woke) : null };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * What an add did, in the owner's words: "Added 3 items to the running run automate-…; they start as lanes free up."
 * and, when Loomwright counts items past the run's `--limit`, "2 won't start in this run unless its limit is raised."
 * Items already in the run that the kernel skipped are named last. Pure.
 */
export function addedWords(answer: QueueAddAnswer, skipped: readonly string[] = []): string {
  const n = answer.added.length;
  const parts = [`Added ${plural(n, "item")} to the running run ${answer.run_id}; ${n === 1 ? "it starts" : "they start"} as lanes free up.`];
  const past = answer.limit?.past_limit ?? 0;
  if (past > 0) parts.push(`${past} won't start in this run unless its limit${answer.limit?.value === null || answer.limit?.value === undefined ? "" : ` (${answer.limit.value})`} is raised.`);
  if (skipped.length > 0) parts.push(`${plural(skipped.length, "item was", "items were")} already in that run: ${skipped.join(", ")}.`);
  return parts.join(" ");
}

/** A refusal code in the owner's words; an unknown code is Loomwright's own words only. */
const REFUSAL_WORDS: Readonly<Record<string, string>> = Object.freeze({
  not_a_run_file: "the running run's file isn't one Loomwright reads as a run",
  run_not_live: "the running run no longer takes items (it is held or no longer running)",
  not_parallel: "the running run doesn't run lanes in parallel",
  wave_run: "the running run builds waves, and only a run that opens one PR per item takes added items",
  owner_command_missing: "Loomwright didn't read the start as yours",
  run_busy: "the running run stayed busy for a minute, so nothing was added",
  no_items: "no item was given",
  plan_breaks: "adding these items would break the running run's plan",
  item_missing: "isn't a requirement file in this checkout",
  duplicate: "is named twice",
  plan_doc: "is a plan doc, not an item",
  abandoned: "is abandoned",
  already_done: "is already done",
  not_ready: "is still a proposal or parked",
  in_this_run: "is already in the running run",
  in_other_run: "is queued in another unfinished run",
  no_touches: "has no ## Touches, so it would hold every lane",
  no_depends_on: "has no ## Depends on, so it would wait on every earlier item",
});

/** Loomwright's refusal as the fallback's reason. Run refusals lead; item refusals name each item. Pure. */
export function refusalWords(answer: QueueAddAnswer): string {
  const run = answer.refused.find((r) => r.item === "run" || r.item === "");
  if (run !== undefined) {
    const lead = REFUSAL_WORDS[run.code] ?? "Loomwright refused the add";
    return `Couldn't add to the running run: ${lead}${run.words === "" ? "" : ` (Loomwright: ${run.words})`}.`;
  }
  const items = answer.refused.slice(0, 5).map((r) => `${r.item} ${REFUSAL_WORDS[r.code] ?? `was refused (${r.code})`}`);
  const more = answer.refused.length > 5 ? `, and ${answer.refused.length - 5} more` : "";
  return `Couldn't add to the running run, which takes all of a plan's items or none: ${items.join("; ")}${more}.`;
}

/** Loomwright's `queue_added` fire resumed the run's coordinator under its claim, with the kernel as the host launcher. */
export function queueAddedResumed(woke: string | null): boolean {
  return woke !== null && /^auto-resume: queue_added — resumed the coordinator \(pid \d+\)/.test(woke);
}

/** The owner's start, as Loomwright's command (`--owner-command`): `/loomwright:automate` and the start's own words. */
export function ownerCommandOf(args: readonly string[]): string {
  return ["/loomwright:automate", ...args].join(" ").slice(0, 1000);
}

/**
 * D170: whether `method path` is a page `/automate` start, which may join the checkout's live run: the owner's alone, so
 * the API server refuses it to a request carrying a kernel-started session's marker (`403 session_refused`), before
 * routing, its body unread (D55's and D157's pattern). Wright's own start goes through its tool (`startedBy: wright`),
 * never this route, and only queues.
 */
export function isPageRunStart(method: string | undefined, path: string): boolean {
  return method === "POST" && /^\/loomwright\/workspaces\/[^/]+\/actions\/automate\/start$/.test(path);
}
