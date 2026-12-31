// A held Loomwright step (`loomwright_step <script> <subcommand>: <why>`, the kernel's `LOOMWRIGHT_STEP_ACTION`) in
// plain words, for the card that asks the owner about it. Only what is SHOWN: the stored `action` is what a grant
// matches, so it is never changed, and the exact command stays in Full payload.
//
// The command is untrusted text (a session wrote it). It is put into words only when it is read with certainty: one
// plain `bash <…>/scripts/automate-helpers.sh backlog-stamp|meta-publish …`, every word literal, every option one that
// Loomwright 19.3.0 takes (`scripts/automate-helpers.d/backlog.sh`, `meta.sh`). Anything else is named by its script and
// subcommand, never guessed. The kernel's own reason (that it sends data off this Mac) is always shown.
import { countText } from "../../components/format";
import type { Approval } from "../../api/contract";
import { payloadTool } from "./kernel-mirror";
import { printable } from "./printable";

export interface StepWords {
  readonly title: string;
  /** What the title leaves out, one line each: the files and pull requests it names, and why it is held. */
  readonly lines: readonly string[];
}

const ACTION = /^loomwright_step ([A-Za-z0-9._/-]+\.sh)(?: ([^\s:]+))?: (\S[^\n]*)$/;
const PUBLISHED = "publish that to the shared requirements branch";

/** The words of one plain command, or `undefined` when a shell would read any of it as more than a literal word. */
export function literalWords(command: string): readonly string[] | undefined {
  // `--root "$(git rev-parse --show-toplevel)"` is the one substitution Loomwright tells a session to write: this project.
  const text = command.trim().replace(/ --root "\$\(git rev-parse --show-toplevel\)"(?= |$)/, " --root .");
  const words: string[] = [];
  let rest = text;
  while (rest !== "") {
    const word = /^(?:[A-Za-z0-9_@%+=:,./-]|'[^'\p{Cc}]*'|"[^"$`\\!\p{Cc}]*")+/u.exec(rest)?.[0];
    if (word === undefined) return undefined;
    words.push(word.replace(/'([^']*)'|"([^"]*)"/g, (_, single: string | undefined, double: string | undefined) => single ?? double ?? ""));
    const after = rest.slice(word.length);
    if (after !== "" && !/^[ \t]/.test(after)) return undefined;
    rest = after.replace(/^[ \t]+/, "");
  }
  return words;
}

/** `--name value` options and the other words, or `undefined` for an option not in `takes`, a missing value, or a repeat of one that isn't `many`. */
function optionsOf(words: readonly string[], takes: readonly string[], flags: readonly string[], many: readonly string[] = []): { readonly rest: readonly string[]; readonly all: ReadonlyMap<string, readonly string[]> } | undefined {
  const rest: string[] = [];
  const all = new Map<string, readonly string[]>();
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i] as string;
    if (!w.startsWith("-")) {
      rest.push(w);
      continue;
    }
    const had = all.get(w);
    if (had !== undefined && !many.includes(w)) return undefined;
    if (flags.includes(w)) {
      all.set(w, []);
      continue;
    }
    const value = words[i + 1];
    if (!takes.includes(w) || value === undefined || value === "" || value.startsWith("-")) return undefined;
    all.set(w, [...(had ?? []), value]);
    i += 1;
  }
  return { rest, all };
}

/** "requirement 41" for a numbered file, else the file's own name. */
function requirementName(item: string): string {
  const base = (item.split("/").at(-1) ?? item).replace(/\.md$/, "").replace(/^\d{4}-\d{2}-\d{2}-\d{6}-/, "");
  const number = /^(\d{1,4}[a-z]?)(?:-(?!\d{2}-\d{2})|$)/.exec(base)?.[1];
  return number === undefined ? `requirement "${base}"` : `requirement ${number}`;
}

const andList = (words: readonly string[]): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`);

/** Where the step works: the folder its command names, else the one it runs in (`cwd`; the kernel records `/` when it was not told). */
function folderLine(root: string | undefined, cwd: string | undefined): readonly string[] {
  const named = root === "." ? undefined : root;
  if (named === undefined) return cwd === undefined ? [] : [`Project folder: ${cwd}`];
  return [`Project folder: ${named}${named.startsWith("/") || cwd === undefined ? "" : `, in ${cwd}`}`];
}

/** A step read with certainty; `root` is its command's `--root`. */
type KnownStep = StepWords & { readonly root: string | undefined };

function stampWords(words: readonly string[]): KnownStep | undefined {
  const read = optionsOf(words, ["--pr", "--owed", "--reason", "--supersedes", "--date", "--root"], ["--confirm"], ["--pr"]);
  if (read === undefined || read.rest.length !== 2 || !read.all.has("--confirm")) return undefined;
  const [item, mode] = read.rest as [string, string];
  const one = (name: string): string | undefined => read.all.get(name)?.[0];
  const only = (...names: readonly string[]): boolean => [...read.all.keys()].every((k) => k === "--confirm" || k === "--root" || names.includes(k));
  const prs = read.all.get("--pr") ?? [];
  const numbers = prs.map((url) => /^https:\/\/\S+\/pull\/(\d+)$/.exec(url)?.[1]);
  if (numbers.includes(undefined)) return undefined;
  const name = requirementName(item);
  const withPrs = `with PR ${andList(numbers as string[])}`;
  const owed = one("--owed");
  const reason = one("--reason");
  const run = one("--supersedes");
  const date = one("--date");
  const root = one("--root");
  let title: string;
  if (mode === "done" && prs.length > 0 && only("--pr")) title = `Mark ${name} as done ${withPrs}, and ${PUBLISHED}`;
  else if (mode === "done_with_escalation" && prs.length > 0 && owed !== undefined && only("--pr", "--owed")) title = `Mark ${name} as done ${withPrs} but with something still owed, and ${PUBLISHED}`;
  else if (mode === "abandoned" && reason !== undefined && only("--reason")) title = `Mark ${name} as abandoned, and ${PUBLISHED}`;
  else if (mode === "kept-open" && run !== undefined && only("--supersedes", "--date")) title = `Keep ${name} open, and ${PUBLISHED}`;
  else return undefined;
  return {
    title,
    lines: [
      `Requirement: ${item}`,
      ...prs.map((url) => `Pull request: ${url}`),
      ...(owed === undefined ? [] : [`Still owed: ${owed}`]),
      ...(reason === undefined ? [] : [`Reason: ${reason}`]),
      ...(run === undefined ? [] : [`In place of run: ${run}`]),
      ...(date === undefined ? [] : [`Dated: ${date}`]),
    ],
    root,
  };
}

function publishWords(words: readonly string[]): KnownStep | undefined {
  const read = optionsOf(words, ["--paths-from", "--root"], []);
  const list = read?.all.get("--paths-from")?.[0];
  if (read === undefined || read.rest.length > 0 || list === undefined) return undefined;
  const root = read.all.get("--root")?.[0];
  return {
    title: "Publish requirement files to the shared requirements branch",
    lines: [`The files are the ones listed in ${list}. This card can't show that list.`],
    root,
  };
}

/** D327: work that waits at five times its number of tokens. Only the kernel files such a card, with no session. */
function limitStopWords(a: Pick<Approval, "action" | "payload"> & Partial<Pick<Approval, "requesting_session">>): StepWords | undefined {
  const p = a.payload as { readonly source?: unknown; readonly scope?: unknown; readonly name?: unknown; readonly limit?: unknown; readonly used?: unknown } | null;
  if (a.requesting_session !== null || typeof p !== "object" || p === null || p.source !== "limit-stop" || typeof p.name !== "string" || typeof p.limit !== "number" || typeof p.used !== "number") return undefined;
  const task = p.scope === "browser";
  return {
    title: `${printable(p.name)} used five times its number of tokens`,
    lines: [
      `It used ${countText(p.used)}${task ? " for this task" : ""}. Its number is ${countText(p.limit)}.`,
      "The work waits where it is, and nothing is lost.",
      `Go on: it asks again after ${countText(p.limit * 5)} more.`,
      task ? "Stop it: this task ends." : "Stop it: what is running ends, and nothing of it starts again today unless you press Start now on Budget & audit.",
    ],
  };
}

/** The kernel asks this itself, for no session and in no folder, so the card names neither. */
export const isLimitStop = (a: Parameters<typeof limitStopWords>[0]): boolean => limitStopWords(a) !== undefined;

/** A held Loomwright step's card, or a stop at a token limit, in plain words; `undefined` for every other approval. Every string is made inert. */
export function loomwrightStepWords(a: Pick<Approval, "action" | "payload"> & Partial<Pick<Approval, "requesting_session">>): StepWords | undefined {
  const stop = limitStopWords(a);
  if (stop !== undefined) return stop;
  const action = ACTION.exec(a.action);
  if (action === null || payloadTool(a.payload) !== "Bash") return undefined;
  const [, script, subcommand, why] = action as unknown as [string, string, string | undefined, string];
  // What the kernel's rail stores for every held Bash call (`classifyBashWords`): `{tool, command, cwd}`, never an `input`.
  const { command, cwd } = a.payload as { readonly command?: unknown; readonly cwd?: unknown };
  const words = typeof command === "string" ? literalWords(command) : undefined;
  // The kernel admits only `bash <the install's own script path>`; the words must be the step its action names.
  const same = words !== undefined && words[0] === "bash" && words[1]?.endsWith(`/scripts/${script}`) === true && words[2] === subcommand;
  const known = !same || script !== "automate-helpers.sh" ? undefined : subcommand === "backlog-stamp" ? stampWords(words.slice(3)) : subcommand === "meta-publish" ? publishWords(words.slice(3)) : undefined;
  const reason = `Why it asks: ${why}`;
  const folder = folderLine(known?.root, typeof cwd === "string" && cwd !== "/" ? cwd : undefined);
  const said: StepWords =
    known === undefined
      ? { title: subcommand === undefined ? `Run Loomwright's script ${script}` : `Run Loomwright's step "${subcommand}" (${script})`, lines: [...folder, reason, "Full payload has the exact command."] }
      : { title: known.title, lines: [...known.lines, ...folder, reason] };
  return { title: printable(said.title), lines: said.lines.map((l) => printable(l)) };
}

/** What a card is called: a held Loomwright step in plain words, any other by its action. */
export const actionTitle = (a: Pick<Approval, "action" | "payload"> & Partial<Pick<Approval, "requesting_session">>): string => loomwrightStepWords(a)?.title ?? printable(a.action);
