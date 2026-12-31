// The approved setup's words and shapes (D317): which group a file or entry is listed under, how a folder with thousands
// of them becomes one line, and what the page says. Names come from files the owner may not have written: text only. Pure.
import type { ApprovedSetupOpenResponse, ApprovedSetupPast, ApprovedSetupPlaceResult, ApprovedSetupResponse, SetupReviewChange } from "../../api/contract";
import { countText } from "../../components/format";
import { WORDS } from "../../platform/words";
import { printable } from "../approvals/printable";
import { changeName, lineText, refusedWords, setupFindings, unreadableWords } from "../approvals/setup-approval";
import type { Item } from "../approvals/SetupApprovalCard";

/** A folder with more files than this is one line until it is opened. */
export const FOLD_OVER = 20;

export const counted = (n: number, one: string, many = `${one}s`): string => `${countText(n)} ${n === 1 ? one : many}`;
/** "a", "a and b", "a, b and c". */
export const listed = (words: readonly string[]): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** The files in `items`: a dependency folder that Loomwright gives as one change counts as all of its files. */
export const filesIn = (items: readonly Item[]): number => items.reduce((n, { change: c }) => n + (c.files ?? 1), 0);

// ---- groups --------------------------------------------------------------------------------------------------------

export interface SetupGroup {
  readonly id: string;
  readonly title: string;
  readonly side: string;
  /** What the group's count leaves out or means, or undefined. */
  readonly notes: readonly string[];
  readonly items: readonly Item[];
  /** Studio has no approval of it, so what is new in it doesn't say so. */
  readonly first: boolean;
}

const SKILLS = /^(?:skills|commands|agents|output-styles|workflows)\//;
const isTool = (c: SetupReviewChange): boolean => c.kind === "mcp_server";
const isPlugin = (c: SetupReviewChange): boolean => c.kind === "plugin" || c.kind === "marketplace" || c.scope.startsWith("plugin:");

const itemsOf = (read: ApprovedSetupOpenResponse): Item[] => read.review.changes.map((change, i) => ({ change, lines: read.lines[i] }));

/** The groups of what every project shares, in the order they matter. Empty ones are left out. */
export function sharedGroups(read: ApprovedSetupOpenResponse, first: boolean): SetupGroup[] {
  const mine: Item[] = [];
  const skills: Item[] = [];
  const plugins: Item[] = [];
  const running: Item[] = [];
  for (const item of itemsOf(read)) {
    const { change: c } = item;
    if (isPlugin(c)) plugins.push(item);
    else if (c.kind !== "instruction") running.push(item);
    else (SKILLS.test(c.label === "" ? c.name : c.label) ? skills : mine).push(item);
  }
  const own = plugins.filter((p) => p.change.kind === "plugin");
  const tools = running.filter((r) => isTool(r.change)).length;
  const side = [tools === 0 ? undefined : counted(tools, "tool"), running.length === tools ? undefined : counted(running.length - tools, "command")].filter((w) => w !== undefined).join(", ");
  const loomwright = own.find((p) => p.change.name === "loomwright@atelier");
  const version = loomwright?.lines?.added?.find((l) => l.text.startsWith("version: "))?.text.slice("version: ".length);
  const name = `Loomwright${version === undefined ? "" : ` ${printable(version)}`}`;
  const published = loomwright === undefined || read.published === null ? [] : [read.published ? `${name} matches its published release.` : `${name} is not the same as its published release.`];
  return [
    { id: "mine", title: "Your own instructions", side: counted(filesIn(mine), "file"), notes: [], items: mine },
    { id: "skills", title: "Your skills, commands and agents", side: counted(filesIn(skills), "file"), notes: [], items: skills },
    { id: "plugins", title: "Plugins", side: own.length === 0 ? counted(filesIn(plugins), "file") : counted(own.length, "plugin"), notes: published, items: [...plugins].sort((a, b) => Number(a.change.kind === "instruction") - Number(b.change.kind === "instruction")) },
    { id: "running", title: "Connected tools and automatic commands", side, notes: [], items: running },
  ].flatMap((g) => (g.items.length === 0 ? [] : [{ ...g, first }]));
}

/** One project's own files and entries. */
export function projectGroup(read: ApprovedSetupOpenResponse, first: boolean): SetupGroup {
  const items = itemsOf(read);
  const files = items.filter((i) => i.change.kind === "instruction").length;
  const merged = first ? 0 : (read.review.counts.via_git ?? 0);
  const side = read.review.state === "unreadable" || read.review.state === "not_supported" ? "couldn't be read" : items.length === 0 ? "nothing to approve" : files === items.length ? counted(filesIn(items), "file") : counted(filesIn(items), "file or entry", "files and entries");
  return {
    id: `project:${read.workspace_id}`,
    title: printable(read.project ?? ""),
    side,
    notes: merged === 0 ? [] : [`${counted(merged, "file")} came through merged pull requests. ${merged === 1 ? "It needs" : "They need"} no yes.`],
    items,
    first,
  };
}

// ---- what to look at twice -------------------------------------------------------------------------------------------

/** When Claude runs an automatic command, by the event's name. */
const WHEN: Readonly<Record<string, string>> = {
  SessionStart: "each time a session starts",
  SessionEnd: "each time a session ends",
  Stop: "each time Claude finishes a reply",
  SubagentStart: "each time a helper starts",
  SubagentStop: "each time a helper finishes",
  UserPromptSubmit: "each time you send a message",
  PreToolUse: "before a session uses a tool",
  PostToolUse: "after a session used a tool",
  Notification: "with each notification",
  PreCompact: "before a long session is shortened",
};

/** When an automatic command runs, for its row; undefined for anything else. */
export function runsWhen(c: SetupReviewChange): string | undefined {
  const event = c.name.split(":")[0] as string;
  return c.kind === "hook" && Object.hasOwn(WHEN, event) ? `runs ${WHEN[event]}` : undefined;
}

/** What a finding is about, for one and for more. */
function subject(c: SetupReviewChange): readonly [one: string, many: string] {
  if (c.kind === "mcp_server") return ["A connected tool", "connected tools"];
  if (c.kind === "instruction") return ["A file", "files"];
  if (c.kind === "plugin") return ["A plugin", "plugins"];
  if (c.kind === "marketplace") return ["A plugin source", "plugin sources"];
  if (c.kind !== "hook") return ["An entry", "entries"];
  const event = c.name.split(":")[0] as string;
  return Object.hasOwn(WHEN, event) ? [`A command that runs ${WHEN[event]}`, `commands that run ${WHEN[event]}`] : ["An automatic command", "automatic commands"];
}

const FOLDERS: Readonly<Record<string, string>> = { Downloads: "your Downloads folder", "the Desktop": "your Desktop", "the Trash": "the Trash", "a temporary folder": "a temporary folder" };

/** One sentence worth a look. `names` come from files the owner may not have written: they are drawn as names, outside the sentence. */
export interface Warning {
  readonly text: string;
  readonly names: readonly string[];
  /** How many more there are than `names`. */
  readonly more: number;
}

/** Names in one warning. */
const NAMES = 3;
/** Characters of one name: a longer one is cut, and its row has all of it. */
const NAME_LENGTH = 80;
const short = (name: string): string => (Array.from(name).length > NAME_LENGTH ? `${Array.from(name).slice(0, NAME_LENGTH).join("")}…` : name);

/** What to look at twice in everything that was read: programs from odd places first, then hidden characters, then addresses. */
export function lookTwice(reads: readonly ApprovedSetupOpenResponse[]): Warning[] {
  const found = new Map<string, { readonly rank: number; readonly one: string; readonly many: string; readonly names: string[] }>();
  const note = (rank: number, [one, many]: readonly [string, string], does: string, do_: string, name: string): void => {
    const key = `${rank} ${one} ${does}`;
    const group = found.get(key) ?? { rank, one: `${one} ${does}`, many: `${many} ${do_}`, names: [] };
    found.set(key, group);
    group.names.push(short(name));
  };
  for (const read of reads) {
    const where = read.project === null ? "" : ` in ${printable(read.project)}`;
    for (const { change: c, places, hosts, invisible } of setupFindings(read)) {
      const who = subject(c).map((w) => `${w}${where}`) as [string, string];
      for (const p of places) note(0, who, `starts a program from ${FOLDERS[p] ?? p}`, `start a program from ${FOLDERS[p] ?? p}`, changeName(c));
      if (invisible) note(1, who, "has characters you can't see, or codes for them", "have characters you can't see, or codes for them", changeName(c));
      if (hosts.length > 0) note(2, who, "names a web address", "name a web address", `${short(changeName(c))} (${short(hosts.slice(0, NAMES).map(lineText).join(", "))}${hosts.length > NAMES ? ` and ${countText(hosts.length - NAMES)} more` : ""})`);
    }
  }
  return [...found.values()]
    .sort((a, b) => a.rank - b.rank)
    .map((g) => ({ text: g.names.length === 1 ? g.one : `${countText(g.names.length)} ${g.many}`, names: g.names.slice(0, NAMES), more: Math.max(0, g.names.length - NAMES) }));
}

// ---- folders -------------------------------------------------------------------------------------------------------

export type Row = { readonly item: Item } | { readonly folder: string; readonly items: readonly Item[]; readonly leftover: boolean };

/** Folders that a tool fills by itself. */
const LEFTOVER = /(?:^|\/)(?:node_modules|\.cache|\.vite|\.vitest-cache|__pycache__|\.trash)(?:\/|$)/;
/** The folder a tool filled, from a path in it. */
const LEFTOVER_IN = /^(.*?(?:^|\/)(?:node_modules|\.cache|\.vite|\.vitest-cache|__pycache__|\.trash))(?:\/|$)/;

/** Whether an item is a file, and its path as it is named. */
const pathOf = (i: Item): string | undefined => (i.change.kind === "instruction" ? changeName(i.change) : undefined);

/**
 * `items` as rows: a folder with more than `FOLD_OVER` files is one, named as deep as nearly all of them are, and a
 * folder a tool filled is named as that. `under`: the folder being opened.
 */
export function rowsOf(items: readonly Item[], under = ""): Row[] {
  const direct: Row[] = [];
  const folders = new Map<string, Item[]>();
  for (const item of items) {
    const path = pathOf(item);
    const rest = path?.startsWith(under) === true ? path.slice(under.length) : undefined;
    const at = rest?.indexOf("/") ?? -1;
    // Two plugins can have a file of the same name: each plugin's are a folder of their own.
    const owner = item.change.scope.startsWith("plugin:") && under === "" ? `\u0000${item.change.scope}` : "";
    if (path === undefined || rest === undefined || (at < 0 && owner === "")) direct.push({ item });
    else {
      const key = owner === "" ? `${under}${rest.slice(0, at + 1)}` : owner;
      const inside = folders.get(key);
      if (inside === undefined) folders.set(key, [item]);
      else inside.push(item);
    }
  }
  const rows = [...folders].flatMap(([folder, inside]): Row[] => {
    if (folder.startsWith("\u0000")) {
      const plugin = printable(folder.slice("\u0000plugin:".length).replace(/@.*$/, ""));
      return [{ folder: `Files of ${plugin}`, items: inside, leftover: false }];
    }
    if (inside.length <= FOLD_OVER) return inside.map((item) => ({ item }));
    const leftover = LEFTOVER.test(folder);
    if (leftover) return [{ folder: folder.slice(0, -1), items: inside, leftover }];
    // Nearly everything sits in one folder further in: name that one, and what is beside it.
    const deeper = rowsOf(inside, folder);
    const [most] = deeper.flatMap((r) => ("folder" in r ? [r] : [])).sort((a, b) => b.items.length - a.items.length);
    return most !== undefined && most.items.length > inside.length * 0.9 ? deeper : [{ folder: folder.slice(0, -1), items: inside, leftover }];
  });
  return [...rows, ...direct].sort((a, b) => Number("folder" in b) - Number("folder" in a));
}

export interface Leftover {
  readonly folder: string;
  readonly files: number;
}

/** The folders in a project that a tool filled, when they hold more than a few files. */
export function leftovers(read: ApprovedSetupOpenResponse): Leftover[] {
  const found = new Map<string, number>();
  for (const { change: c } of itemsOf(read)) {
    const folder = c.kind === "instruction" ? LEFTOVER_IN.exec(changeName(c))?.[1] : undefined;
    if (folder !== undefined) found.set(folder, (found.get(folder) ?? 0) + (c.files ?? 1));
  }
  return [...found].map(([folder, files]) => ({ folder, files })).filter((l) => l.files > FOLD_OVER);
}

// ---- what can be approved -------------------------------------------------------------------------------------------

const isWhole = (r: ApprovedSetupOpenResponse): boolean => r.review.state === "none" || (r.review.state === "changes" && r.review.can_approve && r.review.counts.cannot_approve === 0);

/** Why a place can't be approved, or undefined when it can. */
export function whyNot(r: ApprovedSetupOpenResponse): string | undefined {
  if (isWhole(r) && r.review.review_id !== null) return undefined;
  if (r.review.state === "not_supported") return "This version of Loomwright has no such check. Update Loomwright first.";
  if (r.review.state === "unreadable") return unreadableWords(r.review);
  const parts = r.review.changes.filter((c) => c.cannot_approve !== null).length;
  return parts > 1 ? `${countText(parts)} parts of it can't be approved as they are. They are open below, with the reason.` : "One part of it can't be approved as it is. It is open below, with the reason.";
}

export interface Plan {
  readonly places: readonly { readonly workspace_id: number | null; readonly review_id: string }[];
  /** Projects that would be left out, and why. */
  readonly left: readonly { readonly project: string; readonly why: string }[];
  /** Why nothing at all can be approved. */
  readonly blocked: string | undefined;
  /** Whether there is anything to approve. */
  readonly some: boolean;
}

export function planOf(reads: readonly ApprovedSetupOpenResponse[], on: boolean): Plan {
  const shared = reads.find((r) => r.workspace_id === null);
  const blocked = shared === undefined ? "Studio couldn't read what your projects share." : whyNot(shared);
  const whole = reads.filter((r) => whyNot(r) === undefined);
  return {
    places: blocked === undefined ? whole.map((r) => ({ workspace_id: r.workspace_id, review_id: r.review.review_id as string })) : [],
    left: reads.flatMap((r) => (r.workspace_id === null || whyNot(r) === undefined ? [] : [{ project: printable(r.project ?? ""), why: whyNot(r) as string }])),
    blocked,
    some: whole.some((r) => r.review.state === "changes") || !on,
  };
}

/** "2 projects and everything they share on this Mac.", for the line under the buttons. */
export const coversWords = (projects: number): string => `${projects === 0 ? "What every project shares" : `${counted(projects, "project")} and everything ${projects === 1 ? "it shares with the others" : "they share"}`} on this ${WORDS.computer}.`;

// ---- after the press ------------------------------------------------------------------------------------------------

export const placeName = (p: Pick<ApprovedSetupPlaceResult, "workspace_id" | "project">): string => (p.workspace_id === null ? "What every project shares" : printable(p.project ?? "A project"));

export function placeWords(p: ApprovedSetupPlaceResult): string {
  switch (p.outcome) {
    case "recorded":
      return "approved";
    case "matches":
      return "nothing was left to approve";
    case "waiting":
      return "waiting";
    case "moved":
      return "not approved: something changed after you read it";
    case "not_tried":
      return "not approved, because the shared part wasn't";
    case "refused":
      return `not approved. ${p.why === "same_repo" ? "Another copy of the same project has other files, and Loomwright keeps one approval for both. Give both the same files, then look again" : p.why === "unreadable" ? "Studio couldn't read it again" : refusedWords(p.why ?? undefined).replace(/\.$/, "")}`;
    default:
      return "not known: no answer came back. Look again to see";
  }
}

const HOW: Readonly<Record<ApprovedSetupPast["how"], string>> = { first: "First approval", projects: "Approved on this page", card: "A card in Approvals", update: "Update Loomwright", off: "Turned off" };
export const howWords = (a: ApprovedSetupPast): string => (a.how === "update" && a.version !== null ? `Update to Loomwright ${printable(a.version)}` : HOW[a.how]);

/** What one entry of the list covered: places and counts, never a name of a file. */
export const coveredWords = (a: ApprovedSetupPast): string => (a.how === "off" ? "For every project." : `It covered ${placesWords(a)}.`);
const placesWords = (a: ApprovedSetupPast): string =>
  listed(a.places.map((p) => `${p.workspace_id === null ? "what every project shares" : `${printable(p.project ?? "a project")}${p.lane === null ? "" : `, lane ${printable(p.lane)}`}`} (${counted(p.changes, "change")}${p.partly ? ", not all of it" : ""})`));

// ---- turning it off (D334) ------------------------------------------------------------------------------------------

/** What the question says before it is turned off. `stopped`: runs that already wait for a changed setup. */
export const turnOffAsks = (stopped: number): readonly string[] => [
  "It goes off for every project at once. A changed setup then stops no run.",
  "Turning it on again shows your whole setup as new.",
  `A run that is going on isn't stopped.${stopped === 0 ? "" : ` ${counted(stopped, "run")} already stopped for a changed setup ${stopped === 1 ? "stays stopped until you resume it" : "stay stopped until you resume them"}.`}`,
];

/** Why it wasn't turned off, in one line. */
export function notOffWords(why: string | null, file: string | null): string {
  switch (why) {
    case "busy":
      return "Loomwright is still recording an approval. Try again in a minute.";
    case "approved_file_not_regular":
    case "approved_file_unreadable":
      return `The file with your approval isn't as Loomwright wrote it. Look at it yourself${file === null ? "." : `: ${printable(file)}`}`;
    case "in_session":
    case "claude_ancestor":
    case "not_studio":
    case "caller_unreadable":
      return "Loomwright didn't accept the call from Studio.";
    case "not_offered":
      return "This Loomwright can't do it. Update Loomwright first.";
    case null:
      return "Loomwright gave no answer, and the check is still on.";
    default:
      return "Loomwright couldn't do it.";
  }
}

/** The row's one line. */
export function standing(v: ApprovedSetupResponse): string {
  if (!v.on) return "Off. A changed setup doesn't stop a run.";
  const open = v.projects.filter((p) => p.covered_at === null).map((p) => printable(p.project));
  return open.length === 0 ? "On. A run you leave working stops if your setup changes without your yes." : `On. Studio has no current yes for ${open.length > 2 ? counted(open.length, "project") : listed(open)}.`;
}
