// The card that asks before a process that looks stuck is stopped (D227 part 5, D318): its shape and its words. Pure.
import type { Approval, HealthKillRecord, StuckCardPayload } from "../../api/contract";
import { formatHomePath } from "../../shell/home-path";
import { minutesText } from "../health/stuck-model";
import { printable } from "./printable";

/** The card approval `a` is, or `undefined`. Only the kernel files one, so a session's card is none. */
export function stopCardOf(a: Pick<Approval, "payload" | "requesting_session">): StuckCardPayload | undefined {
  const p = a.payload as Partial<StuckCardPayload> | null;
  return a.requesting_session === null && typeof p === "object" && p !== null && p.source === "health-kill" && p.stuck === true && typeof p.pid === "number" && typeof p.name === "string" && typeof p.busy_s === "number" && typeof p.started_at === "string" ? (p as StuckCardPayload) : undefined;
}

export const stopTitle = (p: StuckCardPayload): string => (p.test === null ? `Stop ${printable(p.name)}?` : "Stop an old test run?");

export function stopWhy(p: StuckCardPayload, computer: string): string {
  return `It looks stuck and has kept your ${computer} busy for ${minutesText(p.busy_s)}. ${p.under_another ? "What started the program above it is already gone." : "What started it is already gone."}`;
}

export const STOP_LOSES = "Anything it hasn't saved is lost. Nothing else is stopped.";
export const STOP_LEFT = "It may go on using power and slow things down.";

export function stopDetails(p: StuckCardPayload, home: string | undefined, started: string): readonly (readonly [string, string])[] {
  return [
    ["Program", `${printable(p.name)}, ID ${p.pid}${p.test === null ? "" : `, part of a ${printable(p.test)} test run`}`],
    ...(p.file == null || p.name.toLowerCase().includes(p.file.toLowerCase()) ? [] : [["Runs from", `A file called ${printable(p.file)}`] as const]),
    ["Folder", p.folder === null ? "Not known" : printable(formatHomePath(p.folder, home))],
    ["Started", `${started}, ${minutesText(p.age_s)} before this card`],
    ["After your yes", `Studio looks again, and stops it only if it is the same one and still looks stuck. It asks it to end first, and forces it after 5 seconds. Programs it started keep running.${p.under_another ? " The program above it may start it again." : ""}`],
    ["Not sure", "Whether it is still doing something useful."],
  ];
}

/** What a settled card says. `record` is what the kernel did; absent while it isn't known. */
export function stopOutcome(a: Pick<Approval, "status">, record: HealthKillRecord | undefined, read: boolean): string {
  if (a.status === "denied") return "You left it running. Nothing was stopped.";
  if (record?.text != null) return `You said yes. ${printable(record.text)}`;
  if (read && record === undefined) return "You said yes. Studio no longer shows what became of it.";
  return "You said yes. Studio looks at it once more before it stops it.";
}
