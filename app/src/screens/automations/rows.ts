// "Yours" in words: what starts each one, what it does, and what became of it last. Every string of the kernel's is
// untrusted: it goes through `safe` and is drawn as text.
import type { Approval, PlaybookListing, PlaybookRun, RosterEntry, Trigger } from "../../api/contract";
import { WRIGHT, triggerState } from "../chat/model";
import { isOn, pendingEnableApproval, runStatusWord, safe, stateOf } from "../playbooks/model";
import { isPlaybookOff, safe as inert, triggerName, whenLabel } from "../schedules/model";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

function dayWords(field: string): string | undefined {
  if (field === "*") return "every day";
  if (field === "1-5") return "every workday";
  if (field === "0,6" || field === "6,0" || field === "6-7") return "every weekend day";
  if (!/^[0-7](,[0-7])*$/.test(field)) return undefined;
  const days = field.split(",").map((d) => DAYS[Number(d) % 7] as string);
  return `every ${days.length === 1 ? days[0] : `${days.slice(0, -1).join(", ")} and ${days.at(-1)}`}`;
}

/** A repeating time in everyday words ("every workday at 18:00"), or undefined for one only its own notation can say. */
export function cronWords(cron: string): string | undefined {
  const [minute = "", hour = "", date, month, weekday = "", ...rest] = cron.trim().split(/\s+/);
  if (rest.length > 0 || date !== "*" || month !== "*") return undefined;
  const days = dayWords(weekday);
  if (days === undefined) return undefined;
  // A step that doesn't fit whole into an hour or a day has an uneven gap at its end, so it isn't "every N".
  const minutes = Number(/^\*\/(\d{1,2})$/.exec(minute)?.[1]);
  if (hour === "*" && minutes > 1 && 60 % minutes === 0) return `${days}, every ${minutes} minutes`;
  if (!/^\d{1,2}$/.test(minute)) return undefined;
  const mm = minute.padStart(2, "0");
  if (/^\d{1,2}$/.test(hour)) return `${days} at ${hour.padStart(2, "0")}:${mm}`;
  const hours = Number(/^\*\/(\d{1,2})$/.exec(hour)?.[1]);
  if (mm === "00" && hours > 1 && hours < 24 && 24 % hours === 0) return `${days}, every ${hours} hours`;
  if (hour === "*") return `${days}, each hour at :${mm}`;
  const [, from, to, step] = /^(\d{1,2})-(\d{1,2})(?:\/(\d{1,2}))?$/.exec(hour) ?? [];
  if (from === undefined || to === undefined) return undefined;
  const last = Number(from) + Math.floor((Number(to) - Number(from)) / Number(step ?? 1)) * Number(step ?? 1);
  return `${days}, every ${step === undefined || step === "1" ? "hour" : `${step} hours`} from ${from.padStart(2, "0")}:${mm} to ${String(last).padStart(2, "0")}:${mm}`;
}

const POLL_WORDS: Readonly<Record<string, string>> = {
  "github.pulls": "When a pull request changes",
  "github.issues": "When an issue changes",
  "github.pr_comments": "When someone comments on a pull request",
  "jira.issues": "When a Jira issue changes",
  "clickup.tasks": "When a ClickUp task changes",
};

/** This window's time zone: a time in another one says so. */
export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** What starts it: "When a pull request changes in acme/widgets", "Every workday at 18:00". */
export function startWords(trigger: Trigger | undefined, now: Date, zone = localZone()): string {
  if (trigger === undefined) return "Only when you press Run now";
  const spec = isRecord(trigger.spec) ? trigger.spec : {};
  // A page or a run's end (D324) is said in the kernel's own words.
  if (trigger.watch !== undefined) return inert(`When ${trigger.watch.waits}`);
  if (trigger.kind === "once" && typeof spec.at === "string") return `Once, ${whenLabel(spec.at, now)}`;
  if (trigger.kind === "cron" && typeof spec.cron === "string") {
    const words = cronWords(spec.cron);
    const at = words === undefined ? `At the set times ${spec.cron}` : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
    return inert(typeof spec.tz === "string" && spec.tz !== zone ? `${at} (${spec.tz})` : at);
  }
  if (trigger.kind === "poll") {
    const words = (typeof spec.source === "string" ? POLL_WORDS[spec.source] : undefined) ?? "When something changes";
    const repos = Array.isArray(spec.repos) ? spec.repos.filter((r): r is string => typeof r === "string") : [];
    return inert(repos.length === 0 ? words : `${words} in ${repos.join(", ")}`);
  }
  return inert(trigger.kind);
}

/** What starts a playbook. A trigger that couldn't be read is named by its number. */
export function playbookStart(trigger: Trigger | undefined, playbook: Pick<PlaybookListing, "trigger_id">, now: Date): string {
  if (trigger === undefined && playbook.trigger_id !== null) return `trigger ${playbook.trigger_id}`;
  return startWords(trigger, now);
}

export type RowTone = "plain" | "waits" | "wrong";
export interface RowStatus {
  readonly text: string;
  readonly tone: RowTone;
}
const plain = (text: string): RowStatus => ({ text, tone: "plain" });

function lookWords(trigger: Trigger | undefined, now: Date): RowStatus | undefined {
  const watch = trigger?.watch;
  if (watch === undefined || watch.looked_at === null) return undefined;
  // What it found is on its own page; a look that failed says why here, as it stops the work.
  if (watch.failed) return { text: `Couldn't look ${whenLabel(watch.looked_at, now)}. ${inert(watch.found ?? "")}`.trim(), tone: "wrong" };
  return plain(`Looked ${whenLabel(watch.looked_at, now)}`);
}

/** A playbook row's status: what it waits for, else what became of it last, else when it is next. */
export function playbookStatus(playbook: PlaybookListing, trigger: Trigger | undefined, approvals: readonly Approval[] | undefined, last: PlaybookRun | null | undefined, now: Date): RowStatus {
  if (last?.kind === "dry_run" && last.status === "running") return plain("Being tested now");
  if (!isOn(playbook)) {
    if (pendingEnableApproval(approvals, playbook) !== undefined) return { text: "Waits for your yes", tone: "waits" };
    if (stateOf(playbook) !== "draft") return plain("Off");
    if (last?.kind === "dry_run" && last.status === "failed") return { text: "Its test failed", tone: "wrong" };
    return plain(last?.kind === "dry_run" && last.status === "done" && last.version === playbook.version ? "Tested, not on yet" : "Not on yet");
  }
  // Both have a switch, and either stops it: a playbook that is on with its start off never runs by itself.
  if (trigger !== undefined && !trigger.enabled && triggerState(trigger) !== "spent") return { text: "On, but its start is off", tone: "waits" };
  const look = lookWords(trigger, now);
  if (look?.tone === "wrong") return look;
  if (last !== null && last !== undefined && last.kind !== "dry_run") {
    if (last.status === "running") return plain("Running now");
    if (last.status === "failed") return { text: `Failed ${whenLabel(last.started, now)}`, tone: "wrong" };
    if (look !== undefined) return look;
    if (last.status === "done") return plain(`Ran ${whenLabel(last.started, now)}`);
    return plain(`${runStatusWord(last.status)}, ${whenLabel(last.started, now)}`);
  }
  if (look !== undefined) return look;
  const next = playbook.next_fire_at ?? trigger?.next_fire_at ?? null;
  return plain(next === null ? "On, hasn't run yet" : `Next ${whenLabel(next, now)}`);
}

/** Whether a playbook waits on the owner: a draft, an enable to approve, or one that is on and isn't working. */
export function needsOwner(playbook: PlaybookListing, status: RowStatus): boolean {
  return stateOf(playbook) === "draft" || status.tone === "waits" || (isOn(playbook) && status.tone === "wrong");
}

/** A row for a start with no playbook of its own (a reminder, a scheduled message). */
export function triggerStatus(trigger: Trigger, playbookOff: boolean, now: Date): RowStatus {
  if (playbookOff && trigger.enabled) return { text: "Its playbook is off", tone: "waits" };
  const look = lookWords(trigger, now);
  if (look !== undefined) return look;
  if (trigger.enabled) return plain(trigger.next_fire_at === null ? "On" : `Next ${whenLabel(trigger.next_fire_at, now)}`);
  return plain(triggerState(trigger) === "spent" ? "Done" : "Off");
}

/** Who does it, when that isn't Wright. */
export function whoWords(agent: string, roster: readonly RosterEntry[] | undefined): string | undefined {
  if (agent === WRIGHT) return undefined;
  return safe(roster?.find((a) => a.id === agent)?.display_name ?? agent);
}

/** The starts that get a row of their own: every one whose playbook has none here. */
export function looseTriggers(triggers: readonly Trigger[] | undefined, playbooks: readonly PlaybookListing[]): readonly Trigger[] {
  const linked = new Set(playbooks.map((p) => p.trigger_id));
  return (triggers ?? []).filter((t) => !linked.has(t.id));
}

/** Whether a start can start anything: it is on, and so is its playbook. */
export function isRunning(trigger: Trigger, playbooks: readonly PlaybookListing[] | undefined): boolean {
  return trigger.enabled && !isPlaybookOff(trigger.playbook, playbooks);
}

export { triggerName };

/** "4 automations · 3 on". */
export function countWords(playbooks: readonly PlaybookListing[], triggers: readonly Trigger[] | undefined): string {
  const loose = looseTriggers(triggers, playbooks);
  const all = playbooks.length + loose.length;
  return `${all} ${all === 1 ? "automation" : "automations"} · ${playbooks.filter(isOn).length + loose.filter((t) => isRunning(t, playbooks)).length} on`;
}
