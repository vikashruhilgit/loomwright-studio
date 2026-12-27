// D222: the words of the power strip, the Power card, the battery alerts row, keep awake and its cup. The kernel decides what there
// is to say and when (`kernel/src/health/power-watch.ts`); this only words it.
import type { KeepAwakeChoice, KeepAwakeView, OnBatteryChoice, PowerAlertChoice, PowerReading, PowerView, PowerWarning } from "../../api/contract";
import { asleepText } from "../loomwright/slowed";
import type { Reply } from "../schedules/model";
import { WORDS } from "../../platform/words";

export const LOW_PERCENT_MIN = 5;
export const LOW_PERCENT_MAX = 50;

/** `about 50 minutes`, `about 1 h 5 min`; nothing without an estimate. */
export function minutesText(minutes: number | null): string | null {
  if (minutes === null) return null;
  return minutes < 60 ? `about ${minutes} ${minutes === 1 ? "minute" : "minutes"}` : `about ${asleepText(minutes * 60_000)}`;
}

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

export interface StripText {
  /** What to do. */
  readonly title: string;
  readonly text: string;
  /** The button that closes it, or null: a low battery stays until the Mac is plugged in. */
  readonly close: "Hide" | "Close" | null;
}

/** Keep awake, for a warning with no run at work: what it does on battery, and the low mark. */
export interface KeptOnly {
  readonly on_battery: OnBatteryChoice;
  readonly low_percent: number;
}

/** The strip for one warning. `kept`: no run works, and the Mac is only kept awake for the owner. */
export function stripText(w: PowerWarning, p: PowerReading, kept: KeptOnly | null = null): StripText {
  const left = minutesText(p.minutes_left);
  const at = p.battery_percent === null ? "" : ` at ${p.battery_percent}%`;
  if (w.kind === "low") {
    return {
      title: `Plug in the ${WORDS.computer} now. The battery is${at}${left === null ? "" : `, ${left} left`}.`,
      text: kept === null ? `When it runs out, the ${WORDS.computer} sleeps and the run stops until you plug in. Finished work is kept.` : `When it runs out, the ${WORDS.computer} sleeps. Keep awake has stopped.`,
      close: null,
    };
  }
  if (w.kind === "unplugged" && kept !== null) {
    return {
      title: `Plug in the ${WORDS.computer}.`,
      text: `It is on battery${at}${left === null ? "" : `, ${left}`}. Keep awake ${kept.on_battery === "pause" ? "is paused until you do" : `stops at ${kept.low_percent}%`}.`,
      close: "Hide",
    };
  }
  if (w.kind === "unplugged") {
    return {
      title: `Plug in the ${WORDS.computer}.`,
      text: `It is on battery${at}${left === null ? "" : `, ${left},`} and a run is working. Keep the lid open too: closing it puts the ${WORDS.computer} to sleep and the run stops moving.`,
      close: "Hide",
    };
  }
  const onBattery = p.plugged_in === false;
  const lid = p.lid_closed === true ? "open the lid" : "keep the lid open";
  const slept = w.slept;
  // Under half the time asleep, the run did more than barely move.
  const effect = slept !== null && slept.asleep_ms * 2 >= slept.of_ms ? "this run barely moved" : "this run was slowed";
  return {
    title: onBattery ? `Plug in the ${WORDS.computer} and ${lid}.` : `${sentence(lid)}.`,
    text: `${slept === null ? `The ${WORDS.computer} was asleep` : `${onBattery ? "It" : `The ${WORDS.computer}`} was asleep for ${asleepText(slept.asleep_ms)} of the last ${asleepText(slept.of_ms)}`}, so ${effect}. The run is working again now.${onBattery && at !== "" ? ` The battery is${at}.` : ""}`,
    close: "Close",
  };
}

const CLOCK = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

export interface CardText {
  readonly value: string;
  readonly detail: string | null;
  readonly quiet: string | null;
}

/** The Power card in System health. */
export function cardText(view: PowerView | null): CardText {
  const p = view?.power ?? null;
  if (view === null || p === null) return { value: "No reading", detail: `This ${WORDS.computer} didn't say how it is powered.`, quiet: null };
  const percent = p.battery_percent === null ? "" : `, ${p.battery_percent}%`;
  const value = p.plugged_in === false ? `On battery${percent}` : p.plugged_in === null ? "No reading" : p.charging ? `Charging${percent}` : `Plugged in${percent}`;
  const left = minutesText(p.minutes_left);
  const detail =
    p.plugged_in === false
      ? [left === null ? null : `${sentence(left)} left.`, view.run_working === true ? `A run is working, so plug in the ${WORDS.computer}.` : null].filter((s) => s !== null).join(" ")
      : p.plugged_in === true && p.battery_percent === null
        ? `This ${WORDS.computer} has no battery.`
        : "";
  const lid = p.lid_closed === null ? null : `Lid ${p.lid_closed ? "closed" : "open"}.`;
  const slept = view.sleep === null || view.sleep.asleep_ms < 60_000 ? null : `Asleep for ${asleepText(view.sleep.asleep_ms)}, from ${CLOCK.format(new Date(view.sleep.from))} to ${CLOCK.format(new Date(view.sleep.to))}.`;
  const quiet = [lid, slept].filter((s) => s !== null).join(" ");
  return { value, detail: detail === "" ? null : detail, quiet: quiet === "" ? null : quiet };
}

/** A Mac known to have no battery. */
export const hasNoBattery = (p: PowerReading | null): boolean => p !== null && p.plugged_in === true && p.battery_percent === null;

export const ALERT_CHOICES: readonly { readonly value: PowerAlertChoice; readonly label: string }[] = [
  { value: "all", label: "And when unplugged" },
  { value: "low", label: "Only when low" },
  { value: "off", label: "Off" },
];

/** The Battery alerts row's line: when they come, and the battery now. */
export function alertsCaption(view: PowerView | null, choice: PowerAlertChoice): string {
  const when = choice === "off" ? "No alerts. Studio still shows it on the page." : choice === "low" ? "While a run works or keep awake is on." : `While a run works or keep awake is on, and once after the ${WORDS.computer} slept through a run.`;
  const p = view?.power ?? null;
  const at = p?.battery_percent ?? null;
  const now = p === null || p.plugged_in === null ? "" : hasNoBattery(p) ? ` This ${WORDS.computer} has no battery.` : ` ${p.plugged_in === false ? "On battery" : p.charging ? "Charging" : "Plugged in"} now${at === null ? "" : `, ${at}%`}.`;
  return `${when}${now}`;
}

export const KEEP_AWAKE_CHOICES: readonly { readonly value: KeepAwakeChoice; readonly label: string }[] = [
  { value: "run", label: "While a run is working" },
  { value: "hour", label: "For 1 hour" },
  { value: "until", label: "Until I turn it off" },
  { value: "off", label: "Off" },
];

export const ON_BATTERY_CHOICES: readonly { readonly value: OnBatteryChoice; readonly label: string }[] = [
  { value: "pause", label: "Pause until plugged in" },
  { value: "low", label: "Keep going until low" },
];

/** What keep awake does now, in one line. */
function keepAwakeNow(k: KeepAwakeView, p: PowerReading | null): string {
  const end = k.ends_at === null ? null : CLOCK.format(new Date(k.ends_at));
  if (k.state === "off") return "Off now.";
  if (k.state === "ready") return "Ready. No run is working.";
  if (k.state === "paused") return `Paused until you plug in the ${WORDS.computer}.${end === null ? "" : ` It ends at ${end}.`}`;
  if (k.state === "low") return `Stopped${p?.battery_percent == null ? "" : `: the battery is at ${p.battery_percent}%`}. Plug in the ${WORDS.computer}.`;
  if (!k.holding) return `Not on yet: ${WORDS.system} did not take the request. Studio tries again.`;
  return `On now, until ${k.choice === "run" ? "the run ends" : (end ?? "you turn it off")}.`;
}

/** The Keep this Mac awake row's line, always with what it can't do. Null: the kernel can't be reached, so no claim. */
export const keepAwakeCaption = (k: KeepAwakeView | null, p: PowerReading | null): string => `${k === null ? "" : `${keepAwakeNow(k, p)} `}Closing the lid still puts it to sleep.`;

export interface CupText {
  readonly look: KeepAwakeView["state"];
  /** The tooltip, and the cup's name to a screen reader. */
  readonly tip: string;
  /** The menu's first line. */
  readonly heading: string;
  /** The battery left, once it stopped keep awake. */
  readonly badge: string | null;
}

/** The cup in the bottom bar: what keep awake does now. */
export function cupText(k: KeepAwakeView, view: PowerView | null): CupText {
  const end = k.ends_at === null ? null : CLOCK.format(new Date(k.ends_at));
  const until = k.choice === "run" ? "until the run ends" : `until ${end ?? "you turn it off"}`;
  if (k.state === "off") return { look: "off", tip: "Keep awake · off", heading: `Not keeping this ${WORDS.computer} awake`, badge: null };
  if (k.state === "ready") {
    // Chosen, with a run at work, and still not on: the kill switch.
    const why = view?.run_working === true ? "everything is stopped" : "no run is working";
    return { look: "ready", tip: `Keep awake ready · ${why}`, heading: `Ready: ${why}`, badge: null };
  }
  if (k.state === "paused") {
    return { look: "paused", tip: `Keep awake paused · on battery, plug in to continue${end === null ? "" : `, ends at ${end}`}`, heading: "Paused: the charger is out", badge: null };
  }
  if (k.state === "low") {
    const percent = view?.power?.battery_percent ?? null;
    const at = percent === null ? "low" : `at ${percent}%`;
    return { look: "low", tip: `Keep awake stopped · battery ${at}, plug in the ${WORDS.computer}`, heading: `Stopped: the battery is ${at}`, badge: percent === null ? null : `${percent}%` };
  }
  // macOS has not taken the request, so the Mac is not kept awake: never the look of "on".
  if (!k.holding) return { look: "ready", tip: `Keep awake not on yet · ${WORDS.system} did not take the request, Studio tries again`, heading: `Not on yet: ${WORDS.system} did not take the request`, badge: null };
  return { look: "on", tip: `Keeping this ${WORDS.computer} awake · ${until}`, heading: `Keeping this ${WORDS.computer} awake ${until}`, badge: null };
}

/** The disabled cup's words. It claims nothing about the Mac. */
export function cupUnknown(live: boolean, latest: Reply<unknown> | undefined): string {
  if (!live || latest?.kind === "unreachable") return "Keep awake · the kernel can't be reached";
  if (latest === undefined) return "Keep awake · not read yet";
  return latest.kind === "ok" || (latest.kind === "refused" && latest.status === 404) ? "Keep awake · needs a newer kernel" : "Keep awake · couldn't be read";
}

/** The line under a choice in the cup's menu. */
export function choiceNote(choice: KeepAwakeChoice, view: PowerView | null): string | null {
  if (choice === "until") return "Also ends if you quit Studio or the battery is low.";
  if (choice !== "run") return null;
  return view === null ? "Starts and ends by itself." : view.run_working ? "A run is working now. Ends by itself." : "No run is working now. Starts and ends by itself.";
}

/** The newest event in the feed that says keep awake changed, 0 when none. */
export function newestKeepAwakeEventId(eventLog: readonly { readonly id: number; readonly kind: string }[]): number {
  return eventLog.findLast((e) => e.kind.startsWith("keep_awake_"))?.id ?? 0;
}
