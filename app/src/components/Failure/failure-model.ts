// A failure as the owner is told it (D240): one plain sentence for the screen, and the actual error for whoever asks
// (`./Failure.tsx`) and for the record (`./failure-log.ts`).
//
// The sentence says whether anything was done, and only what Studio knows:
//   nothing was done     the call never left the app, or the kernel said no (a 4xx).
//   Studio can't tell    the call went out and no usable answer came back (a deadline, a lost connection, a 5xx, an answer
//                        nobody can read): the kernel may have done it. Never "nothing changed" here.
import type { ApiResult, AppFailureBody, KernelUnreachableReason } from "../../api/contract";
import { printable } from "../../screens/approvals/printable";
import { dateTimeText } from "../format";

/** The actual error: what "Show the actual error" opens. */
export interface FailureReport {
  /** Studio's own words for the step that failed ("Approve a card"): letters and spaces only, never a name or an id. */
  readonly action: string;
  readonly happened: "no" | "unknown";
  /** What became of it, for a step that was half done: said in place of `happened`'s words. Studio's own words, shown only. */
  readonly result?: string;
  /** When, as ISO time. */
  readonly at: string;
  /** What went wrong, as a code (`timeout`, `approval_not_pending`). */
  readonly code: string;
  readonly status?: number;
  /** The route's declared pattern, never a filled one. */
  readonly request?: string;
  /** More about it, one line each: codes, field names, or words made safe (`safeWords`). Shown only, never recorded. */
  readonly more?: readonly (readonly [label: string, value: string])[];
  /** What the kernel answered, made safe (`safeWords`). Shown here only: never recorded. */
  readonly said?: string;
}

export interface Failure {
  /** The sentence on the screen. */
  readonly text: string;
  readonly report: FailureReport;
}

/** Words on the screen that may be a failed call's: `report` when they are. */
export interface Told {
  readonly text: string;
  readonly report?: FailureReport;
}

/** What was being done, for the sentence and the report. */
export interface FailedStep {
  readonly action: string;
  readonly request: string;
  /** What did not happen, said after "so": "nothing was decided". */
  readonly undone: string;
  /** What to do when nobody knows: "Look at the card again before you answer it a second time." */
  readonly check: string;
  /** This step's own sentence for a refusal it knows by its code. */
  readonly refused?: (code: string, status: number, body: Readonly<Record<string, unknown>>) => string | undefined;
}

/**
 * What became of a card somebody answers a second time (`409 approval_not_pending`, with the card's `status` now), or
 * `undefined` for any other refusal. The first answer worked, so this never says that nothing was changed. A question
 * is answered or closed (declined, or withdrawn by the kernel); any other card is approved or denied.
 */
export function alreadyAnswered(code: string, body: Readonly<Record<string, unknown>>, question = false): string | undefined {
  if (code !== "approval_not_pending") return undefined;
  if (body.status === "approved") return question ? "Already answered." : "Already approved.";
  if (body.status === "denied") return question ? "Already closed." : "Already denied.";
  return "This card no longer waits for an answer.";
}

type Unanswered = KernelUnreachableReason | "not_installed";
/** The reasons that come before anything is sent (`electron/kernel-connection.ts`, `locate`). */
const NEVER_SENT: ReadonlySet<Unanswered> = new Set<Unanswered>(["not_installed", "api_info_unreadable", "daemon_not_running", "token_unavailable", "token_rejected"]);

const unansweredOf = (result: Extract<ApiResult<unknown>, { readonly status: 0 }>): Unanswered => (result.connection.state === "unreachable" ? result.connection.reason : result.connection.state);

/** Whether the kernel may have done what was asked although no usable answer came back. `undefined`: the call threw inside the app. */
export function mayHaveHappened(result: ApiResult<unknown> | undefined): boolean {
  if (result === undefined) return false;
  // A yes the caller couldn't read.
  if (result.ok) return true;
  if ("connection" in result) return !NEVER_SENT.has(unansweredOf(result));
  return result.status < 400 || result.status >= 500;
}

const MAX_WORDS = 300;
/** A run's name, which the owner sees on its card: long, but no key. */
const RUN_ID = /^automate-[\d-]+\.?$/;
/**
 * Text from outside the app, fit for the screen, the details and a copy: inert, one line, short, and without what must not leave with it:
 * an email address, a home folder, or a long run that could be a key: letters and digits mixed, or 20 or more
 * of either without a break. Plain words joined by dashes, dots, slashes or underscores stay readable.
 */
export function safeWords(text: string): string {
  const clean = printable(text.slice(0, MAX_WORDS * 4))
    .replace(/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+/g, "[address]")
    .replace(/(?:~|\/Users\/[^\s/]+|\/home\/[^\s/]+)(?:\/[^\s"'(),;]*)?/g, "[path]")
    .replace(/[A-Za-z0-9_+/=.-]{20,}/g, (run) => (((/\d/.test(run) && /[A-Za-z]/.test(run)) || /[A-Za-z0-9]{20,}/.test(run)) && !RUN_ID.test(run) ? "[hidden]" : run));
  return clean.length > MAX_WORDS ? `${clean.slice(0, MAX_WORDS)}…` : clean;
}

/** The kernel's words as a sentence: a full stop, and "that path" where a hidden path stands first. */
const sentence = (text: string): string => {
  const said = text.replace(/^\[path\]/, "That path");
  return /[.!?…]$/.test(said) ? said : `${said}.`;
};
/** The kernel's own words, then that nothing was done, unless they say so themselves. */
const withUndone = (said: string, undone: string): string => (/\bnothing\b|^not [^:]*:/i.test(said) ? said : `${said} ${undone.charAt(0).toUpperCase()}${undone.slice(1)}.`);

/** Why nobody can tell, in the words of what is known. */
function unsureWhy(result: ApiResult<unknown>): string {
  if ("connection" in result) {
    const reason = unansweredOf(result);
    return reason === "timeout" ? "The kernel took too long to answer" : reason === "connection_dropped" ? "The connection to the kernel broke off" : "The kernel didn't answer";
  }
  return result.status >= 500 ? "Something failed inside the kernel" : "Studio couldn't read the kernel's answer";
}

/** A failed call as the owner is told it. `undefined` is a call that threw before it left the app. */
export function failureOf(result: ApiResult<unknown> | undefined, step: FailedStep, at: Date = new Date()): Failure {
  const report = { action: step.action, request: step.request, at: at.toISOString() } as const;
  if (result === undefined) return { text: `Studio couldn't ask the kernel, so ${step.undone}.`, report: { ...report, happened: "no", code: "not_asked" } };
  const unsure = mayHaveHappened(result);
  const happened = unsure ? "unknown" : "no";
  const unsureText = `${unsureWhy(result)}, so Studio can't tell if that worked. ${step.check}`;
  if ("connection" in result) return { text: unsure ? unsureText : `Couldn't reach the kernel, so ${step.undone}.`, report: { ...report, happened, code: unansweredOf(result) } };
  const body: Readonly<Record<string, unknown>> = result.ok || typeof result.body !== "object" || result.body === null ? {} : result.body;
  const code = result.ok ? "invalid_response" : typeof body.error === "string" && body.error !== "" ? body.error : "refused";
  const message = typeof body.message === "string" && body.message.trim() !== "" ? body.message : undefined;
  const already = alreadyAnswered(code, body);
  const refused = step.refused?.(code, result.status, body) ?? already ?? (message === undefined ? `The kernel refused, so ${step.undone}.` : withUndone(sentence(safeWords(message)), step.undone));
  return {
    text: unsure ? unsureText : refused,
    report: { ...report, happened, ...(already === undefined ? {} : { result: "The card had its answer before this press" }), code: printable(code).slice(0, 80), status: result.status, ...(message === undefined ? {} : { said: safeWords(message) }) },
  };
}

/** Why a read has nothing to show: the words after "The run queue can't be read:", and the actual error. */
export interface ReadFailure {
  /** A clause: small letter unless the kernel's own words start with a capital, and no full stop. */
  readonly why: string;
  readonly report: FailureReport;
}

/** What was being read: Studio's own words for it ("Read the run queue"), the route's declared pattern, and the refusals the screen words itself. */
export type ReadStep = Pick<FailedStep, "action" | "request" | "refused">;

/** A failed read as the owner is told it. A read changes nothing, so nothing was done whatever became of the call. */
export function readFailureOf(result: ApiResult<unknown> | undefined, step: ReadStep, at: Date = new Date()): ReadFailure {
  const { report } = failureOf(result, { ...step, undone: "nothing was read", check: "" }, at);
  let why: string;
  if (result === undefined) why = "Studio couldn't ask the kernel";
  else if (mayHaveHappened(result)) why = unsureWhy(result).replace(/^The/, "the").replace(/^Something/, "something");
  else if ("connection" in result) why = "Studio couldn't reach the kernel";
  else why = (step.refused?.(report.code, result.status, typeof (result as { readonly body?: unknown }).body === "object" ? ((result as { readonly body?: Readonly<Record<string, unknown>> | null }).body ?? {}) : {}) ?? report.said?.replace(/^\[path\]/, "that path") ?? "the kernel refused").replace(/[.\s]+$/, "");
  return { why, report: { ...report, happened: "no", result: "Nothing was read" } };
}

/** A read's reason as a sentence of its own. */
export const asSentence = (why: string): string => `${why.charAt(0).toUpperCase()}${why.slice(1)}${/[!?…]$/.test(why) ? "" : "."}`;

/** What became of it, in the details' words. */
export const happenedWords = (happened: FailureReport["happened"]): string => (happened === "no" ? "Nothing was done" : "Studio can't tell if it was done");

/** The report line by line, as shown and as copied. */
export function reportLines(report: FailureReport): readonly (readonly [label: string, value: string])[] {
  return [
    ["Step", report.action],
    ["When", dateTimeText(new Date(report.at), { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })],
    ["Result", report.result ?? happenedWords(report.happened)],
    ["Error", report.status === undefined ? report.code : `${report.code} (status ${report.status})`],
    ...(report.request === undefined ? [] : [["Request", report.request] as const]),
    ...(report.more ?? []),
    ...(report.said === undefined ? [] : [["Answer", report.said] as const]),
  ];
}

export const reportText = (report: FailureReport): string => reportLines(report).map(([label, value]) => `${label}: ${value}`).join("\n");

/** The report as `POST /app/failures` takes it: closed shapes only, so nothing the kernel or a server said goes with it. */
export function recordOf(report: FailureReport): AppFailureBody {
  return {
    action: report.action,
    happened: report.happened,
    code: /^[a-z][a-z_]{0,63}$/.test(report.code) ? report.code : "other",
    at: report.at,
    ...(report.request === undefined ? {} : { request: report.request }),
    ...(report.status === undefined ? {} : { status: report.status }),
  };
}
