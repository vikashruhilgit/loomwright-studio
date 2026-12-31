// D313: why a playbook run failed, parked or waits, in plain words, and when it is tried again. Both owner views of a run
// (`../gui/playbook-history.ts`, `../gui/tasks.ts`) serve it: `why`, and `again` on a run that no later one replaced.
//
// The run's `result_json` stays unserved: only a known code becomes words here, and an unknown one is shown as stored
// (data, never interpreted). `again.at` is read from the linked trigger now, so it follows an edit of the schedule.
import type { Store } from "../store/store.js";
import { getPlaybook, linkedTriggerOf } from "./store.js";

/** When a run is tried again: `at` null is never by itself. `how`: `try` this same run, `check` the poll finds its item again, `schedule` the playbook's next run. */
export interface RunAgain {
  readonly at: string | null;
  readonly how: "try" | "check" | "schedule" | null;
}

export interface RunWhy {
  readonly why?: string;
  readonly again?: RunAgain;
}

/** What `runWhy` reads of a run. */
export interface RunFacts {
  readonly id: number;
  readonly playbook: number;
  readonly kind: string;
  readonly status: string;
  readonly item_ref: string | null;
  readonly result_json: string | null;
}

const WORDS: Readonly<Record<string, string>> = Object.freeze({
  // Before a session started (`./runs.ts`).
  not_found: "This version of the playbook can't be read.",
  agent_off: "Its agent was turned off.",
  agent_not_routed: "Its agent isn't on the team.",
  model_unset: "No model is chosen for it.",
  dedupe_spec_invalid: "Its rule for what counts as already done can't be read.",
  dedupe_zone_invalid: "Its rule for what counts as already done has no usable time zone.",
  charter_missing: "Its agent's charter is missing.",
  memory_unwritable: "Studio couldn't write its agent's files.",
  settings_unwritable: "Studio couldn't write its agent's settings.",
  settings_invalid: "Its agent's settings can't be read.",
  settings_missing: "Its agent has no settings.",
  settings_unreadable: "Its agent's settings can't be read.",
  no_session_manager: "Studio couldn't start a session.",
  // How its session ended.
  session_interrupted: "Studio stopped while it ran.",
  session_orphaned: "Studio stopped while it ran.",
  session_abandoned: "Its session was dismissed.",
  session_stopped: "Its session was stopped.",
  session_failed: "Its session ended with an error.",
  "session_failed:auth": "Its session couldn't sign in to Claude.",
  session_silent: "It ended without saying or doing anything.",
});

/** Why a session may not start yet (`AdmissionRefusalReason`), for a run that waits. */
const WAITS: Readonly<Record<string, string>> = Object.freeze({
  cap_parked: "The Claude account reached its limit.",
  limit_stop: "It used five times its number of tokens, and waits for your answer.",
  limit_stop_ended: "You stopped it for today, at five times its number of tokens.",
  agent_daily_limit: "Its agent reached its limit for today.",
  agent_sessions_at_once: "Its agent has as many sessions as it may.",
  settings_invalid: "Its agent's settings can't be read.",
  settings_missing: "Its agent has no settings.",
  playbook_daily_limit: "This playbook reached its limit for today.",
  paused: "Studio is paused.",
  restarting: "Studio is restarting.",
  discard_running: "A discard is running.",
  update_hold: "Loomwright is being updated.",
  project_busy: "Other work has the project.",
});

const TRACKERS: Readonly<Record<string, string>> = Object.freeze({ jira: "Jira", clickup: "ClickUp" });

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;

function failedWhy(error: string): string {
  const known = Object.hasOwn(WORDS, error) ? error : error.split(":", 1)[0]!;
  if (Object.hasOwn(WORDS, known)) return WORDS[known]!;
  const detail = error.slice(known.length + 1).trim();
  if (known === "session_cut_short" && detail !== "") return sentence(detail);
  if (known === "session_refused" && detail !== "") return `Its session couldn't start: ${sentence(detail)}`;
  return error;
}

function parkedWhy(r: Readonly<Record<string, unknown>>): string | undefined {
  if (typeof r.settings_error === "string") return WORDS.settings_unreadable;
  if (r.reason === "needs_github") return r.missing === "grant" ? "Its agent may not use GitHub." : "GitHub isn't connected.";
  if (r.reason === "needs_tracker") return `Its agent may not read ${TRACKERS[String(r.tracker)] ?? "the tracker"}.`;
  return typeof r.reason === "string" ? r.reason : undefined;
}

function resultOf(json: string | null): Readonly<Record<string, unknown>> {
  if (json === null) return {};
  try {
    const r = JSON.parse(json) as unknown;
    return typeof r === "object" && r !== null ? (r as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** When run `r` is tried again, or undefined when a later run took its place. */
function againOf(store: Store, r: RunFacts): RunAgain | undefined {
  const never: RunAgain = { at: null, how: null };
  if (r.kind !== "fire") return never;
  const later =
    r.item_ref === null
      ? store.prepare<[number, number], number>("SELECT 1 FROM playbook_runs WHERE playbook = ? AND id > ? AND kind = 'fire' AND item_ref IS NULL LIMIT 1").pluck().get(r.playbook, r.id)
      : store.prepare<[number, number, string], number>("SELECT 1 FROM playbook_runs WHERE playbook = ? AND id > ? AND kind = 'fire' AND item_ref = ? LIMIT 1").pluck().get(r.playbook, r.id, r.item_ref);
  if (later !== undefined) return undefined;
  const playbook = getPlaybook(store, r.playbook);
  if (playbook === undefined || playbook.status !== "enabled") return never;
  const trigger = linkedTriggerOf(store, playbook);
  if (trigger === null || !trigger.enabled || trigger.next_fire_at === null) return never;
  return { at: trigger.next_fire_at, how: r.item_ref === null ? "schedule" : "check" };
}

/** Run `r`'s `why` and `again`: nothing for a run that neither failed, parked nor waits. */
export function runWhy(store: Store, r: RunFacts): RunWhy {
  const result = resultOf(r.result_json);
  if (r.status === "running") {
    // Not started: admission refused it for now, and its queued event runs it again (`./runs.ts`).
    if (typeof result.parked !== "string") return {};
    const at = typeof result.retry_at === "string" ? result.retry_at : null;
    return { why: WAITS[result.parked] ?? result.parked, ...(at === null ? {} : { again: { at, how: "try" as const } }) };
  }
  if (r.status !== "failed" && r.status !== "parked") return {};
  const why =
    r.status === "parked"
      ? parkedWhy(result)
      : typeof result.error === "string"
        ? failedWhy(result.error)
        : // A dry run keeps its own words.
          typeof result.why === "string"
          ? sentence(result.why)
          : undefined;
  const again = againOf(store, r);
  return { ...(why === undefined ? {} : { why }), ...(again === undefined ? {} : { again }) };
}
