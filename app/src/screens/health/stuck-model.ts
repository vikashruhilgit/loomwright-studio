// The words for a process that looks stuck (D227 part 4, D303): what Studio measured, and what it can't know. It is
// never said to be stuck. Pure.
import type { HealthStuckProcess } from "../../api/contract";
import { formatHomePath } from "../../shell/home-path";
import { WORDS } from "../../platform/words";

/** The kernel's bounds (`kernel/src/health/stuck.ts`). */
export const STUCK_AFTER_MIN = 5;
export const STUCK_AFTER_MAX = 240;

/** `40 minutes`, `2 h 5 min`: whole minutes that have passed, never rounded up. */
export function minutesText(seconds: number): string {
  const min = Math.floor(seconds / 60);
  if (min < 120) return `${min} ${min === 1 ? "minute" : "minutes"}`;
  return min % 60 === 0 ? `${min / 60} h` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

function coresText(p: HealthStuckProcess): string {
  const cores = p.cpu_s / Math.max(1, p.busy_s);
  return cores < 0.9 ? "at least half a core" : cores < 1.5 ? "one core" : `about ${Math.round(cores)} cores`;
}

export function stuckTitle(p: HealthStuckProcess): string {
  const ended = p.under_another ? "what started the program above it has ended" : "what started it has ended";
  return `${p.test === null ? p.name : "A test run"} has kept ${coresText(p)} busy for ${minutesText(p.busy_s)}, and ${ended}.`;
}

export function stuckFacts(p: HealthStuckProcess, home: string | undefined): readonly (readonly [string, string])[] {
  const time = minutesText(p.busy_s);
  return [
    ["Sure", `It used ${minutesText(p.cpu_s)} of CPU time in the ${p.from_start ? `${time} since it started` : `last ${time}`}.`],
    ["Not sure", "Whether it is still doing something useful."],
    ["Process", `${p.name}, ID ${p.pid}`],
    ["Folder", p.folder === null ? "Not known" : formatHomePath(p.folder, home)],
    ...(p.kill?.offered === false ? ([["No Stop button", p.kill.why]] as const) : []),
  ];
}

export const stuckAbout = (afterMin: number | undefined): string =>
  afterMin === undefined
    ? ""
    : ` A process looks stuck when what started it has ended and it kept at least half a core busy for ${afterMin} minutes or more. Studio counts only time it was watching, so it counts again after a restart or a sleep. You can change the minutes in Settings, under This ${WORDS.computer}.`;

export const cannotTell = (): string => `Studio can't tell right now whether a process looks stuck: this ${WORDS.computer} doesn't give every figure that takes.`;
