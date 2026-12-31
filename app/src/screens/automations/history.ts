// A past fire in words: what happened, what came of it, and why not. Every string of the kernel's goes through `safe`.
import type { AutomationHistoryRow, AutomationStarted, Trigger } from "../../api/contract";
import { runStatusWord, runWaits } from "../playbooks/model";
import { type Tone, fireTime, reasonView, safe } from "../schedules/model";

const FOUND: Readonly<Record<string, readonly [string, string]>> = {
  "github.pulls": ["A pull request changed", "pull requests changed"],
  "github.issues": ["An issue changed", "issues changed"],
  "github.pr_comments": ["Someone commented on a pull request", "new comments on pull requests"],
  "jira.issues": ["A Jira issue changed", "Jira issues changed"],
  "clickup.tasks": ["A ClickUp task changed", "ClickUp tasks changed"],
};

const field = (value: unknown, name: string): unknown => (typeof value === "object" && value !== null ? (value as Readonly<Record<string, unknown>>)[name] : undefined);

/** "It was 08:00", "3 pull requests changed", "Looked, nothing new". The trigger is the one there is now, if any. */
export function whatHappened(row: AutomationHistoryRow, trigger: Trigger | undefined, now: Date): string {
  const due = `It was ${fireTime(row.scheduled_at ?? row.at, now)}`;
  if (trigger === undefined || trigger.kind === "once" || trigger.kind === "cron") return due;
  if (row.kind === "trigger_missed") return "It was time to look";
  // A page or a run's end (its own words), else a source it looks at.
  const waits = field(field(trigger, "watch"), "waits");
  if (typeof waits === "string" && waits !== "") return safe(`${waits.charAt(0).toUpperCase()}${waits.slice(1)}`);
  if (row.count === 0) return "Looked, nothing new";
  const source = field(trigger.spec, "source");
  const [one, many] = (typeof source === "string" ? FOUND[source] : undefined) ?? ["Something changed", "things changed"];
  return row.count === null || row.count === 1 ? one : `${row.count} ${many}`;
}

export interface Result {
  readonly text: string;
  readonly tone: Tone;
}

/** One started thing's state in a word. */
export function startedResult(started: AutomationStarted): Result {
  if (started.kind === "run" && started.state !== "running" && !runWaits(started.run)) {
    const word = started.run.status === "completed" ? "done" : runStatusWord(started.run.status);
    return { text: `${word.charAt(0).toUpperCase()}${word.slice(1)}`, tone: started.state === "failed" ? "danger" : started.state === "waiting" ? "attention" : "ok" };
  }
  switch (started.state) {
    case "running":
      return { text: "Running now", tone: "neutral" };
    case "waiting":
      return { text: "Waits to start", tone: "attention" };
    case "failed":
      return { text: "Failed", tone: "danger" };
    case "done":
      return { text: "Done", tone: "ok" };
    default:
      return { text: "Not known", tone: "neutral" };
  }
}

/** What came of a fire, for its row. */
export function resultOf(row: AutomationHistoryRow): Result {
  if (row.kind === "trigger_missed") {
    const { label, tone } = reasonView(row.reason);
    return { text: `${label.charAt(0).toUpperCase()}${label.slice(1)}`, tone };
  }
  if (row.action === "notify") return { text: "Notice sent", tone: "ok" };
  if (row.count === 0) return { text: "Nothing to do", tone: "neutral" };
  const [first] = row.started;
  if (row.count === 1 && first !== undefined) return startedResult(first);
  const words: Readonly<Record<string, Result>> = { running: { text: "Running now", tone: "neutral" }, waiting: { text: "Waits", tone: "attention" }, failed: { text: "Failed", tone: "danger" }, done: { text: "Done", tone: "ok" } };
  const said = words[row.state] ?? { text: "Not known", tone: "neutral" };
  return row.count === null ? said : { ...said, text: row.state === "done" ? `Done, ${row.count} runs` : `${said.text}, 1 or more of ${row.count}` };
}

const WHY_NOT: Readonly<Record<string, string>> = {
  paused: "Studio was paused, so nothing was started.",
  kill_switch: "Everything was stopped with the kill switch, so nothing was started.",
  playbook_not_enabled: "Its playbook was off, so nothing was started.",
  already_done: "This time had been dealt with already, so it wasn't started twice.",
  rate_limited: "The service asked Studio to wait before it looks again.",
  connector_missing: "What it looks at isn't connected.",
  source_error: "What it looks at answered with an error.",
};

/** Why a missed fire started nothing; the kernel's own word when Studio has no sentence for it. */
export function whyNot(reason: string | null): string {
  if (reason === null) return "Why wasn't kept.";
  return Object.hasOwn(WHY_NOT, reason) ? (WHY_NOT[reason] as string) : `The kernel's reason: ${safe(reason)}.`;
}

/** Fires in a row of one trigger with the same nothing to show for it: they are drawn as one until opened. */
export interface FireRun {
  /** The oldest one's id: it stays put as newer ones join. */
  readonly key: number;
  readonly rows: readonly AutomationHistoryRow[];
}

const alike = (a: AutomationHistoryRow, b: AutomationHistoryRow): boolean =>
  a.trigger_id === b.trigger_id && a.kind === b.kind && (a.kind === "trigger_missed" ? a.reason === b.reason : a.count === 0 && b.count === 0);

export function foldFires(rows: readonly AutomationHistoryRow[]): readonly FireRun[] {
  const runs: AutomationHistoryRow[][] = [];
  for (const row of rows) {
    const last = runs.at(-1);
    if (last !== undefined && alike(last[0] as AutomationHistoryRow, row)) last.push(row);
    else runs.push([row]);
  }
  return runs.map((r) => ({ key: (r.at(-1) as AutomationHistoryRow).id, rows: r }));
}
