// A change to one of the app's own preferences that didn't stick (D240), as the owner is told it: under its row in Settings,
// and as a toast when it was made from the dock or the palette.
import type { AppPreferences } from "../../api/contract";
import type { Failure } from "../../components/Failure/failure-model";
import type { ToastItem } from "../../components/Toast/Toast";
import { WORDS } from "../../platform/words";
import { loginNote } from "./model";

export type PrefKey = "login" | "notifications" | "theme" | "browser" | "search";

const ACTIONS: Readonly<Record<PrefKey, string>> = { login: "Change launch at login", notifications: "Save the notifications setting", theme: "Save the theme", browser: "Save where a browser task starts", search: "Save the search engine" };
const NAMES: Readonly<Record<Exclude<PrefKey, "login">, string>> = { notifications: "Notifications", theme: "The theme", browser: "Where a browser task starts", search: "The search engine" };

/**
 * What went wrong with a change of `key`, from what the main process answered; `undefined` when it is saved.
 * No answer at all: nobody knows. `unsaved`: it holds until the app quits. `loginRefused`: the OS still says otherwise.
 */
export function prefFailure(key: PrefKey, answer: AppPreferences | undefined, loginRefused: boolean, at: Date = new Date()): Failure | undefined {
  const report = { action: ACTIONS[key], at: at.toISOString() } as const;
  if (answer === undefined) return { text: "Studio can't tell if that was saved. Open Settings again to see how it stands.", report: { ...report, happened: "unknown", code: "no_answer" } };
  if (key === "login") {
    if (!loginRefused) return undefined;
    const { status } = answer.launchAtLogin;
    return { text: loginNote(answer.launchAtLogin, true) ?? "", report: { ...report, happened: "no", code: "login_not_changed", ...(status === null ? {} : { more: [[`${WORDS.system} says`, status]] }) } };
  }
  if (answer.unsaved === undefined) return undefined;
  return { text: `${NAMES[key]} changed, but Studio couldn't save it. It may go back when Studio starts again.`, report: { ...report, happened: "no", result: "Changed for now, not saved", code: "not_saved", more: [["Reason", answer.unsaved]] } };
}

export function prefFailureToast({ text, report }: Failure): Omit<ToastItem, "id"> {
  return { status: { state: "failed", label: report.happened === "no" ? "not saved" : "not known" }, title: report.happened === "no" ? "That wasn't saved." : "That may not be saved.", body: text, report };
}
