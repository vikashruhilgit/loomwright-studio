// The setup card's words and shapes (D225, D304): what each changed thing is called, what its lines warn about, and which
// of its characters are hidden. Every name and line comes from files the owner may not have written, so it is text only,
// and nothing here decides whether a change is fine: it points out three things a person easily misses. Pure.
import type { Approval, SetupCardPayload, SetupReviewChange, SetupReviewLine, SetupReviewRead } from "../../api/contract";
import { countText } from "../../components/format";
import { printable } from "./printable";

/** The kernel's `SETUP_APPROVAL_CARD_SOURCE` (`kernel/src/approvals/store.ts`). */
export const SETUP_APPROVAL_CARD_SOURCE = "setup-approval";

/** The setup card approval `a` is, or `undefined`. Only the kernel files one, so a session's card is none. */
export function setupCardOf(a: Pick<Approval, "payload" | "requesting_session">): SetupCardPayload | undefined {
  const p = a.payload as Partial<SetupCardPayload> | null;
  return a.requesting_session === null && typeof p === "object" && p !== null && p.source === SETUP_APPROVAL_CARD_SOURCE && Array.isArray(p.waiting) && Array.isArray(p.kinds) ? (p as SetupCardPayload) : undefined;
}

const TITLES: Readonly<Record<string, string>> = { instruction: "Your instructions changed", mcp_server: "A connected tool changed", plugin: "A plugin changed", marketplace: "A plugin source changed", hook: "An automatic step changed" };

/** What changed, in a few words. */
export function setupTitle(card: SetupCardPayload): string {
  if (card.state === "unreadable") return "Studio can't read your setup";
  if (card.lane !== null) return `Files in lane ${printable(card.lane.lane)} changed`;
  const [only, ...more] = card.kinds;
  return (more.length === 0 && only !== undefined ? TITLES[only] : undefined) ?? "Your setup changed";
}

const lanesOf = (lanes: readonly string[]): string => (lanes.length === 1 ? `Lane ${lanes[0]}` : `Lanes ${lanes.slice(0, -1).join(", ")} and ${lanes.at(-1)}`);

/** Who waits for the answer. */
export function waitingSentence(card: SetupCardPayload): string {
  const runs = new Map<string, { title: string; lanes: string[]; whole: boolean }>();
  for (const w of card.waiting) {
    const run = runs.get(w.run_id) ?? { title: printable(w.title).trim() === "" ? printable(w.run_id) : printable(w.title), lanes: [], whole: false };
    if (w.lane === null) run.whole = true;
    else run.lanes.push(printable(w.lane));
    runs.set(w.run_id, run);
  }
  const where = printable(card.project);
  const all = [...runs.values()];
  const first = all[0];
  if (first === undefined) return `Runs in ${where} wait for this answer.`;
  if (all.length > 1) return `${all.length} runs in ${where} stopped and wait for this answer.`;
  if (first.whole || first.lanes.length === 0) return `“${first.title}” in ${where} stopped and waits for this answer.`;
  return `${lanesOf(first.lanes)} of “${first.title}” in ${where} stopped and ${first.lanes.length === 1 ? "waits" : "wait"} for this answer.`;
}

/** Whether a change counts in every project, not only in this one. */
export const everywhere = (c: Pick<SetupReviewChange, "scope">): boolean => c.scope !== "repo" && !c.scope.startsWith("repo:");

/** The group a change is shown under. */
export function changeHeading(c: SetupReviewChange, card: SetupCardPayload): string {
  const where = card.lane === null ? printable(card.project) : `lane ${printable(card.lane.lane)}`;
  const place = everywhere(c) ? "every project" : where;
  switch (c.kind) {
    case "instruction":
      if (c.scope.startsWith("plugin:")) return `Instructions in the plugin ${printable(c.scope.slice("plugin:".length).replace(/@.*$/, ""))}`;
      return everywhere(c) ? "Your instructions for every project" : `Instructions and settings for ${where}`;
    case "mcp_server":
      return `Connected tools for ${place}`;
    case "plugin":
      return `Plugins for ${place}`;
    case "marketplace":
      return `Plugin sources for ${place}`;
    case "hook":
      return `Automatic steps for ${place}`;
    default:
      return `Other setup for ${place}`;
  }
}

/** A change's own name: a file as a path, a tool or plugin by its name. */
export function changeName(c: SetupReviewChange): string {
  // `label` is the name as text, also where Loomwright's own `name` is only a placeholder.
  const name = printable(c.label === "" ? c.name : c.label);
  return c.kind === "instruction" && c.scope === "user:claude" ? `~/.claude/${name}` : name;
}

const NOT_SHOWN: Readonly<Record<string, string>> = {
  first_approval: "This was never approved before, so there is nothing to compare it with.",
  approved_copy_missing: "The version you approved is gone, so the whole file is shown as new.",
  too_large: "This file is too big to show here. Open it yourself before you approve.",
  too_long: "This file has too many lines to show here. Open it yourself before you approve.",
  plugin_files: "The plugin's own files changed. They aren't listed here.",
  script_file: "This runs a script. The script's own text isn't shown here.",
};

/** Many files of one dependency folder, which Loomwright gives as one change. */
function dependencyWords(c: SetupReviewChange): string {
  const from = `These ${c.files === undefined ? "" : `${countText(c.files)} `}files come with a dependency, so they are one line here.`;
  return c.not_shown === "first_approval" ? `${from} They were never approved before, so there is nothing to compare them with.` : from;
}

/** What the owner can't see of a change, or `undefined` when all of it is on the screen. */
export function notShownWords(c: SetupReviewChange, lines: SetupReviewRead["lines"][number] | undefined): string | undefined {
  const words = c.files !== undefined || c.not_shown === "dependency_files" ? dependencyWords(c) : c.not_shown === null ? undefined : (NOT_SHOWN[c.not_shown] ?? "Not all of this change can be shown here.");
  const cut = [...(lines?.added ?? []), ...(lines?.removed ?? [])].some((l) => l.cut);
  const more = c.lines_omitted > 0 ? `${c.lines_omitted === 1 ? "1 line isn't" : `${c.lines_omitted} lines aren't`} shown.` : cut ? "Some long lines are cut short." : undefined;
  const end = words === undefined && more === undefined && c.kind === "instruction" && c.change === "changed" && c.lines_added + c.lines_removed === 0 ? "No line changed: only the end of the file or what kind of file it is." : undefined;
  const all = [c.link === true ? "This is a link to another file. Loomwright checks where it leads, not what that file says, so that file can change later without asking you." : undefined, words, more, end].filter((w) => w !== undefined);
  return all.length === 0 ? undefined : all.join(" ");
}

export function cannotApproveWords(why: string): string {
  return why === "mcp_entry_unpinned"
    ? "This can't be approved as it is: it starts whatever version is newest that day. Name one version in its settings first."
    : "This can't be approved as it is. Runs stay stopped until it is changed.";
}

// ---- lines ---------------------------------------------------------------------------------------------------------

/** Kinds of change that name a program to run. */
const RUNS_PROGRAMS: readonly string[] = ["mcp_server", "hook"];

/** Characters that show nothing, or change the order of what is shown. */
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

/** The same characters as Loomwright writes them: each byte as `\xHH`. */
const WRITTEN_OUT = /\\x[0-9a-f]{2}/;
const hasInvisible = (text: string): boolean => text.search(INVISIBLE) >= 0 || WRITTEN_OUT.test(text);

/** A line's text with every character that shows nothing written out. A tab stays: it is what indents a line. */
export function lineText(text: string): string {
  return text.replace(INVISIBLE, (c) => `\\u{${(c.codePointAt(0) as number).toString(16)}}`);
}

export interface LinePart {
  readonly text: string;
  readonly hidden: boolean;
}

/** A line cut at its hidden parts, counted in whole characters as Loomwright counts them. */
export function lineParts(line: SetupReviewLine): LinePart[] {
  const chars = Array.from(line.text);
  const parts: LinePart[] = [];
  let at = 0;
  for (const [start, end] of [...line.masked].sort((a, b) => a[0] - b[0])) {
    const from = Math.max(at, start);
    if (end <= from) continue;
    if (from > at) parts.push({ text: chars.slice(at, from).join(""), hidden: false });
    parts.push({ text: chars.slice(from, end).join(""), hidden: true });
    at = end;
  }
  if (at < chars.length) parts.push({ text: chars.slice(at).join(""), hidden: false });
  return parts;
}

/**
 * Whether a hidden part of a line may hold more than a key: a space, a separator or a letter no key has is in it. Loomwright hides up to the next
 * quote or comma, which can take a command or a sentence along. Such a part has to be shown before Approve.
 */
export function mayHideMore(line: SetupReviewLine): boolean {
  return lineParts(line).some((p) => p.hidden && /[^!-~]|[;|&<>`(){}]/.test(p.text));
}

const outline = (line: SetupReviewLine): string => lineParts(line).map((p) => (p.hidden ? "\u0000" : p.text)).join("");

/** The outlines of lines with a hidden value that is there before and after: that value changed. */
export function changedValues(lines: SetupReviewRead["lines"][number]): ReadonlySet<string> {
  const outlines = (list: readonly SetupReviewLine[] | null): string[] => (list ?? []).filter((l) => l.masked.length > 0).map(outline);
  const before = new Set(outlines(lines.removed));
  return new Set(outlines(lines.added).filter((o) => before.has(o)));
}
export const valueChanged = (line: SetupReviewLine, changed: ReadonlySet<string>): boolean => changed.has(outline(line));

// ---- what to look at twice ---------------------------------------------------------------------------------------------

export interface SetupWarning {
  readonly kind: "place" | "address" | "invisible";
  readonly title: string;
  /** Where, as the card names it. */
  readonly names: readonly string[];
}

const PLACES: readonly (readonly [RegExp, string])[] = [
  [/\/Downloads\//i, "Downloads"],
  [/\/Desktop\//i, "the Desktop"],
  [/(?:^|[\s"'=:([])(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)\//i, "a temporary folder"],
  [/\/\.Trash\//i, "the Trash"],
];

function hostsIn(text: string): string[] {
  // JSON may write a slash as `\/`.
  return (text.replaceAll("\\/", "/").match(/\b(?:https?|wss?):\/\/[^\s"'<>`)\]}]+/gi) ?? []).flatMap((url) => {
    try {
      const { host } = new URL(url);
      return host === "" ? [] : [host];
    } catch {
      return [];
    }
  });
}

const list = (words: readonly string[], most: number): string => `${words.slice(0, most).join(", ")}${words.length > most ? ` and ${words.length - most} more` : ""}`;

/** What one change's new lines ask to be looked at twice. */
export interface Finding {
  readonly change: SetupReviewChange;
  readonly places: readonly string[];
  readonly hosts: readonly string[];
  readonly invisible: boolean;
}

export function setupFindings(read: SetupReviewRead): Finding[] {
  return read.review.changes.flatMap((c, i): Finding[] => {
    const texts = (read.lines[i]?.added ?? []).map((l) => l.text);
    const runs = (text: string): boolean => RUNS_PROGRAMS.includes(c.kind) || /"(?:command|args)"/.test(text);
    const places = PLACES.filter(([pattern]) => texts.some((t) => runs(t) && pattern.test(t))).map(([, place]) => place);
    const hosts = [...new Set(texts.flatMap(hostsIn))];
    const invisible = texts.some(hasInvisible);
    return places.length + hosts.length === 0 && !invisible ? [] : [{ change: c, places, hosts, invisible }];
  });
}

/** What the new lines of every change ask to be looked at twice, also in changes that are folded away. */
export function setupWarnings(read: SetupReviewRead): SetupWarning[] {
  const places = new Map<string, Set<string>>();
  const hosts = new Map<string, Set<string>>();
  const invisible = new Set<string>();
  const note = (map: Map<string, Set<string>>, key: string, name: string): void => void map.set(key, (map.get(key) ?? new Set()).add(name));
  for (const f of setupFindings(read)) {
    const name = changeName(f.change);
    for (const place of f.places) note(places, place, name);
    for (const host of f.hosts) note(hosts, host, name);
    if (f.invisible) invisible.add(name);
  }
  return [
    ...[...places].map(([place, names]): SetupWarning => ({ kind: "place", title: `It runs a program from ${place}`, names: [...names] })),
    ...(hosts.size === 0 ? [] : [{ kind: "address" as const, title: `It names ${hosts.size === 1 ? "a web address" : "web addresses"}: ${lineText([...hosts.keys()].join(", "))}`, names: [...new Set([...hosts.values()].flatMap((n) => [...n]))] }]),
    ...(invisible.size === 0 ? [] : [{ kind: "invisible" as const, title: "It has characters you can't see, or codes for them like \\xe2,", names: [...invisible] }]),
  ];
}
export const warningNames = (w: SetupWarning): string => list(w.names, 3);

/** Each new line of a read, so that a later read can say which are newer still. */
export function lineKeys(read: SetupReviewRead): ReadonlySet<string> {
  return new Set(read.review.changes.flatMap((c, i) => (["added", "removed"] as const).flatMap((side) => (read.lines[i]?.[side] ?? []).map((l) => lineKey(c, side, l)))));
}
export const lineKey = (c: SetupReviewChange, side: "added" | "removed", l: SetupReviewLine): string => JSON.stringify([c.kind, c.scope, c.name, c.label, side, l.text]);

// ---- how it ended ---------------------------------------------------------------------------------------------------

/** One word for the list row. */
export function setupRowWord(a: Pick<Approval, "status" | "setup">): string {
  return a.status === "approved" ? "approved" : a.setup?.outcome === "covered" ? "settled" : "closed";
}

export function setupEndWords(a: Pick<Approval, "setup">): string {
  switch (a.setup?.outcome) {
    case "recorded":
      return "Loomwright recorded this version.";
    case "covered":
      return "Your approval of another card covered this one too.";
    case "matches":
      return "Nothing is different any more, so there was nothing to approve. Resume the run yourself when you want it to go on.";
    case "off":
      return "The approved setup was turned off, so nothing asks any more. Resume the run yourself when you want it to go on.";
    default:
      return "Nothing waits for this any more.";
  }
}

const RUN_WORDS: Readonly<Record<NonNullable<Approval["setup"]>["runs"][number]["state"], string>> = {
  waiting: "starts again in a moment",
  starting: "is being started",
  started: "started again",
  moved_on: "had already moved on",
  not_started: "couldn't be started. Resume it from its own card",
};
export const setupRunWords = (r: NonNullable<Approval["setup"]>["runs"][number]): string => `${r.lane === null ? "The run" : `Lane ${printable(r.lane)}`} ${RUN_WORDS[r.state] ?? ""}.`;

const REFUSED: Readonly<Record<string, string>> = {
  busy: "Another approval was being recorded at that moment. Look again and press once more.",
  not_studio: "Loomwright takes an approval only from the Studio service this computer started. Restart Studio, then try again.",
  caller_unreadable: "Loomwright couldn't make sure that Studio asked. Restart Studio, then try again.",
  in_session: "Loomwright takes no approval from inside a Claude session.",
  claude_ancestor: "Loomwright takes no approval from inside a Claude session.",
  turned_off: "The approved setup was turned off meanwhile.",
};
/** Why Loomwright approved nothing. */
export const refusedWords = (why: string | undefined): string => (why !== undefined && Object.hasOwn(REFUSED, why) ? (REFUSED[why] as string) : "Loomwright couldn't record it. Look again and press once more.");

/** Why Studio can't say what changed. */
export function unreadableWords(review: SetupReviewRead["review"]): string {
  switch (review.reason) {
    case "timeout":
      return "Reading it took too long.";
    case "too_large":
      return "There is too much of it to read at once.";
    case "no_loomwright":
      return "Loomwright isn't installed, or Studio can't find it.";
    case "no_folder":
      return "The project's folder is gone.";
    case "loomwright": {
      const names = [...new Set(review.unreadable.map((u) => printable(u.name)))];
      return names.length === 0 ? "Loomwright couldn't read all of it." : `Loomwright couldn't read ${list(names, 4)}.`;
    }
    default:
      return "Loomwright's answer couldn't be used.";
  }
}
