// The Loomwright half of the owner's Retire (phase 8 item 28c): close a retired run for Loomwright too, through
// Loomwright's own documented abandon path and nothing else (invariant 4: Studio never writes, moves or deletes a
// Loomwright run file itself). Before 28c a retire was the kernel's memory only, and the run file kept reading
// `## Status: running` or `paused`, so Loomwright's own `/automate` start still listed it as unfinished (its
// AUT-RESUME ask, or `resume_requires_flag_non_interactive` where it can't ask).
//
// The steps, in order, each a Loomwright script run with the checkout as its cwd:
// 1. Each unchecked `- [ ] <item>` line of the run file's `## Queue` (read here, never written) is checked off with
//    `automate-helpers.sh queue-checkoff <runfile> <item> "retired by the owner in Loomwright Studio" abandoned`
//    (Loomwright 18.3.0: it writes `- [x] <item>  # abandoned: <reason>`, atomic, idempotent). A queue line this
//    reader cannot pass on exactly (a control character, too long, too many lines) stops everything before any script
//    runs, and a checkoff that fails stops before the driver: the driver would otherwise pick the item left.
// 2. Once the queue reads no unchecked line, Loomwright's driver runs once:
//    `automate-next-step.sh --resume <checkout>/.supervisor/automate --run <run_id> --session-id studio-retire-<run_id>
//    --inline-phases`, with `LOOMWRIGHT_CLAIM_HOLDER` in its environment (28h, below).
//    It prints one JSON object on its last stdout line: `{"do":"done","step":"terminate",…,"status":"done"}` when it
//    closed the run (observed on the owner's sandbox 2026-12-03, ~50 s), `{"do":"park",…,"pause_reason":"…"}` when it
//    paused it instead (for example `trail_pr_open`), or it exits non-zero with a `next-step: <reason>` line.
//    A `--parallel` parent run (its `## Run Config` reads `- parallel: N`, `lanes.md` §14) is closed instead by
//    `automate-lanes.sh fleet-closeout <runfile>` (same cwd and holder): the per-item driver never picks such a run (it
//    answers `do: done` with `stop: coordinator_run` and writes nothing), while `fleet-closeout` closes out the lanes
//    and, the Queue empty, finalizes the parent and releases the run lock, printing `fleet-closeout: wave closed — …`.
//    D125: on such a run `fleet-closeout` also runs once BEFORE step 1, so each lane whose PR merged (through the wave
//    PR, or by hand) is closed out and its item checked off as done; step 1 then abandons only what it left unchecked.
//    A first pass that fails stops everything before any checkoff; one that already finalized is not run again.
// 3. `done` is believed only when the run file then reads `## Status: done` (read again here), or is gone.
//
// The outcome is one of `done`, `parked`, `failed` or `unsupported` (no install recorded, or its scripts missing).
// 28h: the driver resumes in the phase mode every Studio run is launched in (`--inline-phases`, `automateInvocation`),
// with the run's PR claim holder. Without the flag, a run whose first PICK stopped before Loomwright persisted its
// inline mode (`flag_inline_phases`) resumes as fresh phases, whose `phase-check` needs `claude` on the kernel's PATH:
// seen live 2026-12-03, run `20261203-163153` parked `phase_relay_unavailable` instead of closing. Under the flag,
// Loomwright's claim guard admits only the holder in the environment, so the close sets the run's recorded
// `- claim_holder:` (Loomwright's own record, used only when `isClaimHolder` accepts it), else the repo's
// `studioClaimHolder` (28g), the holder a run without one records at PICK.
//
// Every value read from the scripts is untrusted data: bounded output, a token shape for `do`, `status` and
// `pause_reason`, one short cleaned line for a reason, never interpreted and never put into a prompt.
//
// Asynchronous with a long timeout, through an injectable runner, as `attempt-leftovers.ts` runs janitor: the driver
// runs `gh`, a process registry and a dry sweep, and a synchronous call would stop the kernel daemon serving every
// other session that long.
import { readRunText } from "../fence/read-plain.js";
import { existsSync, lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { host } from "../host/current.js";
import { CLAIM_HOLDER_ENV, CLAIM_OWNERS_ENV, isClaimHolder, studioClaimHolder } from "../sessions/kernel-env.js";
import { execWork } from "../sessions/work-user.js";
import { oneReason } from "./attempt-branch.js";

/** The reason every queue-checkoff writes after `# abandoned:`. */
export const RETIRE_REASON = "retired by the owner in Loomwright Studio";

/** One script call's timeout: the driver took ~50 s on the owner's sandbox, and its lock retries can add ~60 s. */
export const CLOSE_TIMEOUT_MS = 300_000;

/** The most stdout or stderr read from one script call. */
const MAX_OUTPUT_BYTES = 1024 * 1024;

/** The largest run file read (as `run-state.ts` reads them). */
const MAX_RUN_FILE_BYTES = 1024 * 1024;

/** The most unchecked queue lines a retire checks off; a longer queue is not touched. */
export const MAX_QUEUE_ITEMS = 200;

/** The longest queue item passed on. */
const MAX_ITEM_CHARS = 1024;

/** The shape `do`, `status` and `pause_reason` must have to be kept. */
const TOKEN = /^[a-z][a-z0-9_-]{0,63}$/;

/** What a script call did. Never a rejection: a timeout and an output overflow are flags. */
export interface ScriptResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly tooLarge: boolean;
}

/** Runs a Loomwright script with `env` added to the kernel's environment; injectable for tests. */
export type CloseRunner = (script: string, args: readonly string[], cwd: string, env?: Readonly<Record<string, string>>) => Promise<ScriptResult>;

/**
 * The real runner: `bash <script> <args>` in `cwd`, no shell, `CLOSE_TIMEOUT_MS`, output bounded, the kernel's env plus
 * `env`. 28l: an inherited `LOOMWRIGHT_CLAIM_OWNERS` is dropped, so only the close's own value (or none) reaches Loomwright.
 */
export const runCloseScript: CloseRunner = (script, args, cwd, env = {}) =>
  new Promise((done) => {
    const { [CLAIM_OWNERS_ENV]: _inherited, ...kernelEnv } = process.env;
    execWork("bash", [script, ...args], { cwd, encoding: "utf8", timeout: CLOSE_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, env: { ...kernelEnv, ...env } }, (err, stdout, stderr) => {
      if (err === null) return done({ code: 0, stdout, stderr, timedOut: false, tooLarge: false });
      const e = err as { code?: unknown; killed?: unknown; signal?: unknown };
      const tooLarge = e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      const timedOut = !tooLarge && (e.killed === true || e.signal === "SIGTERM");
      done({ code: typeof e.code === "number" ? e.code : null, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), timedOut, tooLarge });
    });
  });

/** How Loomwright's driver left the run. */
export type CloseOutcome = "done" | "parked" | "failed" | "unsupported";

/** The driver's outcome, with the fields read from its last line (each a token) and a short reason when not `done`. */
export interface RunClose {
  readonly outcome: CloseOutcome;
  readonly do?: string;
  readonly status?: string;
  readonly pause_reason?: string;
  readonly reason?: string;
}

/** What a retire did for Loomwright: the queue items it checked off as abandoned, then the driver's outcome. */
export interface LoomwrightRetire {
  readonly abandoned: readonly string[];
  readonly close: RunClose;
}

/**
 * `<loomwright_path>/scripts/{automate-helpers.sh, automate-next-step.sh}` when both are regular files under an absolute
 * path, with `automate-lanes.sh` as `lanes` when it is one too (`null` otherwise: only a parallel run's close needs it).
 */
export function automateScriptsOf(loomwrightPath: string | null): { helpers: string; nextStep: string; lanes: string | null } | undefined {
  if (loomwrightPath === null || !isAbsolute(loomwrightPath)) return undefined;
  const helpers = join(loomwrightPath, "scripts", "automate-helpers.sh");
  const nextStep = join(loomwrightPath, "scripts", "automate-next-step.sh");
  const lanesScript = join(loomwrightPath, "scripts", "automate-lanes.sh");
  try {
    if (!lstatSync(helpers).isFile() || !lstatSync(nextStep).isFile()) return undefined;
  } catch {
    return undefined;
  }
  let lanes: string | null = null;
  try {
    lanes = lstatSync(lanesScript).isFile() ? lanesScript : null;
  } catch {
    lanes = null;
  }
  return { helpers, nextStep, lanes };
}

/**
 * The `- parallel: N` of the run file's `## Run Config` (Loomwright writes it on every `--parallel` parent run, `1`
 * included, and never on a sequential run or inside a lane: `lanes.md` §14), or `null`. Pure.
 */
export function runParallelOf(text: string): number | null {
  let inConfig = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("## ")) {
      inConfig = line.trimEnd() === "## Run Config";
      continue;
    }
    if (!inConfig) continue;
    const m = /^- parallel: ([0-9]{1,3})\s*$/.exec(line);
    if (m !== null) return Number(m[1]);
  }
  return null;
}

/** The line `fleet-closeout` prints once it finalized the parent run and released the lock (18.11.4's `automate-lanes.sh` header and `lanes.md` "Wave close" step 6). */
const FLEET_CLOSED = /^fleet-closeout: wave closed\b/;
/** `fleet-closeout: <step> — waiting — …` / `fleet-closeout: … waiting — L<n> <state>`: a lane it must wait for. */
const FLEET_WAITING = /^fleet-closeout: .*\bwaiting\b/;
/** `fleet-closeout: finalize — finalize FAILED — <reason>` (and any other `FAILED` step line). */
const FLEET_FAILED = /^fleet-closeout: .*\bFAILED\b/;

/** `fleet-closeout`'s own `fleet-closeout: ` lines, trimmed. Pure. */
function fleetLines(res: ScriptResult): string[] {
  return res.stdout.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("fleet-closeout: "));
}

/**
 * Why a `fleet-closeout` call failed, or `undefined` when it did not (pure): a timeout, an overflow, a `FAILED` step
 * line (even on exit 0) or a non-zero exit. `waiting`, `lock kept` and `wave closed` are not failures.
 */
export function fleetCloseoutFailure(res: ScriptResult): string | undefined {
  if (res.timedOut || res.tooLarge) return scriptFailure(res);
  const failed = fleetLines(res).find((l) => FLEET_FAILED.test(l));
  if (failed !== undefined) return `fleet_closeout_failed: ${oneReason(failed.slice("fleet-closeout: ".length))}`;
  return res.code !== 0 ? scriptFailure(res) : undefined;
}

/**
 * `fleet-closeout`'s outcome from its result (pure). It prints one `fleet-closeout: <step> — <detail>` line per step
 * and stops at the first that must wait. `done` only on its `wave closed` line; a `waiting` line is `parked`
 * (`lanes_waiting`), a `FAILED` line, a non-zero exit or no `wave closed` line is `failed`. Only a short cleaned
 * reason is kept, never the raw output.
 */
export function parseFleetCloseout(res: ScriptResult): RunClose {
  const failure = fleetCloseoutFailure(res);
  if (failure !== undefined) return { outcome: "failed", reason: failure };
  const lines = fleetLines(res);
  if (lines.some((l) => FLEET_CLOSED.test(l))) return { outcome: "done", do: "done", status: "done" };
  const waiting = lines.find((l) => FLEET_WAITING.test(l));
  if (waiting !== undefined) return { outcome: "parked", pause_reason: "lanes_waiting", reason: oneReason(waiting.slice("fleet-closeout: ".length)) };
  const last = lines.at(-1);
  return { outcome: "failed", reason: `not_closed: fleet-closeout printed no wave closed line${last === undefined ? "" : ` (last: ${oneReason(last.slice("fleet-closeout: ".length))})`}` };
}

/** The run file's text, or `undefined` when it is not a regular file within `MAX_RUN_FILE_BYTES`. Reads only. */
export function readRunFile(path: string): string | undefined {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > MAX_RUN_FILE_BYTES) return undefined;
    return readRunText(path);
  } catch {
    return undefined;
  }
}

/**
 * The payloads of the unchecked `- [ ] <item>` lines in `## Queue` (the text after `- [ ] `, exactly as Loomwright's
 * queue-checkoff matches it), in order, and how many such lines can't be passed on exactly (a control character, over
 * `MAX_ITEM_CHARS`, empty, or past `MAX_QUEUE_ITEMS`). Pure.
 */
export function uncheckedQueueItems(text: string): { items: string[]; unusable: number } {
  const items: string[] = [];
  let unusable = 0;
  let inQueue = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("## ")) {
      inQueue = line.trimEnd() === "## Queue";
      continue;
    }
    if (!inQueue || !line.startsWith("- [ ] ")) continue;
    const item = line.slice(6);
    // A control character (a `\r` included) would not survive as one argv entry Loomwright's awk compares exactly.
    if (item.trim() === "" || item.length > MAX_ITEM_CHARS || /[\u0000-\u001f\u007f]/.test(item) || items.length >= MAX_QUEUE_ITEMS) unusable += 1;
    else items.push(item);
  }
  return { items, unusable };
}

/** The `- claim_holder:` the run file's `## Run Config` records (Loomwright writes it at PICK), when `isClaimHolder` accepts it. Pure. */
export function recordedClaimHolder(text: string): string | undefined {
  let inConfig = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("## ")) {
      inConfig = line.trimEnd() === "## Run Config";
      continue;
    }
    if (inConfig && line.startsWith("- claim_holder: ")) {
      const holder = line.slice("- claim_holder: ".length).trim();
      return isClaimHolder(holder) ? holder : undefined;
    }
  }
  return undefined;
}

/** The `## Status:` word of a run file's text (lower case), or `null`. Pure. */
function statusOf(text: string): string | null {
  const line = text.split("\n").find((l) => l.startsWith("## Status:"));
  return line === undefined ? null : (/^[a-z_]+/.exec(line.slice("## Status:".length).trim().toLowerCase())?.[0] ?? null);
}

/** A token field of the driver's JSON, kept only in `TOKEN`'s shape. */
function token(value: unknown): string | undefined {
  return typeof value === "string" && TOKEN.test(value) ? value : undefined;
}

/** A failed script call's reason: a timeout, an overflow, its `next-step: …` line, its stderr's first line, else its exit. */
function scriptFailure(res: ScriptResult): string {
  if (res.timedOut) return "timeout";
  if (res.tooLarge) return "output_too_large";
  const lines = `${res.stdout}\n${res.stderr}`.split("\n");
  const ns = lines.find((l) => l.startsWith("next-step: "));
  if (ns !== undefined) return `next_step: ${oneReason(ns.slice("next-step: ".length))}`;
  const first = res.stderr.split("\n").find((l) => l.trim() !== "");
  return first !== undefined ? oneReason(first) : `exit ${res.code ?? "unknown"}`;
}

/** The driver's outcome from its result (pure): `done` on `do: done`, `parked` on `do: park`, else `failed`. */
export function parseNextStep(res: ScriptResult): RunClose {
  if (res.timedOut || res.tooLarge || res.code !== 0) return { outcome: "failed", reason: scriptFailure(res) };
  const last = res.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .pop();
  let parsed: unknown;
  try {
    parsed = last === undefined ? undefined : JSON.parse(last);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { outcome: "failed", reason: "unreadable_output: the last line is not a JSON object" };
  const p = parsed as Record<string, unknown>;
  const fields = { do: token(p["do"]), status: token(p["status"]), pause_reason: token(p["pause_reason"]) };
  const kept = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as { do?: string; status?: string; pause_reason?: string };
  if (fields.do === "done") return { outcome: "done", ...kept };
  if (fields.do === "park") return { outcome: "parked", ...kept };
  return { outcome: "failed", ...kept, reason: `not_closed: the driver answered do ${fields.do ?? "(unreadable)"}` };
}

/**
 * Closes `runId` in `checkout` for Loomwright through its abandon path (see the file comment), with the install at
 * `loomwrightPath` (the newest kernel run session's in the checkout, or `null` when none is recorded). `repo`
 * (`owner/name`, or `null` when unknown) names the claim holder when the run file records none. `claimOwners` (28l):
 * the `LOOMWRIGHT_CLAIM_OWNERS` the run's sessions ran with (`claimOwnersFor`: `studio.claim-off` for a playbook with
 * its PR claim off, the repo owner for on), set for the scripts too; `undefined` when the playbook is not known (a page
 * run, or no kernel run event names one), and then no value is set (the runner drops an inherited one). Never throws.
 */
export async function closeRunForLoomwright(
  loomwrightPath: string | null,
  checkout: string,
  runId: string,
  repo: string | null,
  claimOwners: string | undefined = undefined,
  run: CloseRunner = runCloseScript,
): Promise<LoomwrightRetire> {
  if (loomwrightPath === null) return { abandoned: [], close: { outcome: "unsupported", reason: "no_install: no Loomwright install is recorded for a kernel run session in this checkout" } };
  const scripts = automateScriptsOf(loomwrightPath);
  if (scripts === undefined) return { abandoned: [], close: { outcome: "unsupported", reason: "scripts_missing: the recorded Loomwright install has no automate-helpers.sh or automate-next-step.sh" } };
  const automateDir = join(checkout, ".supervisor", "automate");
  const runFile = join(automateDir, `${runId}.md`);
  const before = readRunFile(runFile);
  if (before === undefined) return { abandoned: [], close: { outcome: "failed", reason: "run_file_unreadable" } };
  let queue = uncheckedQueueItems(before);
  if (queue.unusable > 0) return { abandoned: [], close: { outcome: "failed", reason: `queue_unusable: ${queue.unusable} queue line(s) can't be passed on exactly; nothing was run` } };

  // 28h: the run's own holder, else the repo's (what a run without one records at PICK); with neither, none is set.
  // A queue-checkoff never touches `## Run Config`, so the holder read before the checkoffs is the one after them.
  const holder = recordedClaimHolder(before) ?? (repo === null ? undefined : studioClaimHolder(repo, host().computerName()));
  const holderEnv: Readonly<Record<string, string>> = {
    ...(holder === undefined ? {} : { [CLAIM_HOLDER_ENV]: holder }),
    ...(claimOwners === undefined ? {} : { [CLAIM_OWNERS_ENV]: claimOwners }),
  };
  // `lanes` is the script that closes a `--parallel` run (`null` on a sequential one, which the driver closes).
  const parallel = runParallelOf(before) !== null;
  if (parallel && scripts.lanes === null) return { abandoned: [], close: { outcome: "unsupported", reason: "scripts_missing: the recorded Loomwright install has no automate-lanes.sh to close a parallel run" } };
  const lanes = parallel ? scripts.lanes : null;

  // D125: on a `--parallel` run, fleet-closeout runs BEFORE any abandon checkoff. Its per-lane backstop closes out
  // each lane whose PR merged (through the wave PR, or by hand) and its step 3 checks that lane's item off as done;
  // with items left it finalizes nothing (`lock kept — …`). Only what it leaves unchecked is abandoned. Before D125
  // the checkoffs ran first, so on 2026-12-17 (run automate-2026-12-09-005520) the items of L21 and L22, whose PRs
  // had merged through wave PR loomwright#1230, were recorded `# abandoned` and fleet-closeout found them checked.
  // A first pass that fails stops here, nothing checked off: an item must never read abandoned on a guess.
  let firstPass: RunClose | undefined;
  if (lanes !== null && queue.items.length > 0) {
    const res = await run(lanes, ["fleet-closeout", runFile], checkout, holderEnv);
    const failure = fleetCloseoutFailure(res);
    if (failure !== undefined) return { abandoned: [], close: { outcome: "failed", reason: failure } };
    firstPass = parseFleetCloseout(res);
    // A run file Loomwright moved away after finalizing it no longer lists the run: closed, nothing left to abandon.
    if (firstPass.outcome === "done" && !existsSync(runFile)) return { abandoned: [], close: firstPass };
    const now = readRunFile(runFile);
    if (now === undefined) return { abandoned: [], close: { outcome: "failed", reason: "run_file_unreadable" } };
    queue = uncheckedQueueItems(now);
    if (queue.unusable > 0) return { abandoned: [], close: { outcome: "failed", reason: `queue_unusable: ${queue.unusable} queue line(s) can't be passed on exactly; nothing was checked off` } };
  }

  const abandoned: string[] = [];
  for (const item of queue.items) {
    const res = await run(scripts.helpers, ["queue-checkoff", runFile, item, RETIRE_REASON, "abandoned"], checkout);
    if (res.timedOut || res.tooLarge || res.code !== 0) return { abandoned, close: { outcome: "failed", reason: `queue_checkoff_failed: ${scriptFailure(res)}` } };
    abandoned.push(item);
  }
  const after = readRunFile(runFile);
  if (after === undefined) return { abandoned, close: { outcome: "failed", reason: "run_file_unreadable" } };
  const left = uncheckedQueueItems(after);
  if (left.items.length + left.unusable > 0) return { abandoned, close: { outcome: "failed", reason: `queue_items_left: ${left.items.length + left.unusable} unchecked after the checkoffs; the driver was not run` } };

  // A `--parallel` parent run is closed by `fleet-closeout`, never the per-item driver: on such a run the driver
  // answers `{"do":"done",…,"stop":"coordinator_run"}` and writes nothing (18.11.4, seen live 2026-12-08 on run
  // automate-2026-12-08-223227, whose retire was then recorded `run_file_not_done`). `fleet-closeout` closes out
  // every lane it can and, the Queue empty, finalizes the parent (`## Status: done`) and releases the run lock. A first
  // pass that already finalized (every item closed out as done, none abandoned) is not run again.
  const close =
    lanes !== null
      ? firstPass?.outcome === "done" && abandoned.length === 0
        ? firstPass
        : parseFleetCloseout(await run(lanes, ["fleet-closeout", runFile], checkout, holderEnv))
      : parseNextStep(await run(scripts.nextStep, ["--resume", automateDir, "--run", runId, "--session-id", `studio-retire-${runId}`, "--inline-phases"], checkout, holderEnv));
  if (close.outcome !== "done") return { abandoned, close };
  // A run file Loomwright moved away after closing it no longer lists the run either, so only a file still there must read done.
  const final = existsSync(runFile) ? readRunFile(runFile) : "## Status: done";
  if (final === undefined || statusOf(final) !== "done") return { abandoned, close: { ...close, outcome: "failed", reason: "run_file_not_done: Loomwright answered done but the run file does not read ## Status: done" } };
  return { abandoned, close };
}
