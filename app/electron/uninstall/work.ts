// What the owner is told before Studio's Linux is deleted: how many projects are in it, and which have work that is
// nowhere else. The names come from projects, so they are only ever shown as text.

/** The two users of Studio's Linux. Each can only be asked about its own home. */
export const LINUX_USERS = ["studio", "studio-work"] as const;
export const unsavedArgs = (user: string): string[] => ["-u", "root", "--cd", "/", "--exec", "/opt/studio/closed", user, "/opt/studio/unsaved"];

interface Unsaved {
  readonly path: string;
  /** Undefined when git couldn't say. */
  readonly work?: { readonly changed: boolean; readonly commits: number; readonly stash: boolean; readonly tags: boolean; readonly hidden: boolean };
}
export interface Work {
  readonly projects: number;
  readonly unsaved: readonly Unsaved[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Reads what `/opt/studio/unsaved` prints. Anything unexpected is `undefined`: never "nothing is unsaved". */
export function readWork(text: string): Work | undefined {
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(answer) || !isCount(answer.projects) || !Array.isArray(answer.unsaved)) return undefined;
  const unsaved: Unsaved[] = [];
  for (const one of answer.unsaved as unknown[]) {
    if (!isRecord(one) || typeof one.path !== "string") return undefined;
    const { path, unknown, changed, commits, stash, tags, hidden } = one;
    if (unknown === true) unsaved.push({ path });
    else if (typeof changed === "boolean" && isCount(commits) && typeof stash === "boolean" && typeof tags === "boolean" && typeof hidden === "boolean") unsaved.push({ path, work: { changed, commits, stash, tags, hidden } });
    else return undefined;
  }
  return { projects: answer.projects, unsaved };
}

/** Both users' answers as one. One that is missing makes the whole not known. */
export function together(answers: readonly (Work | undefined)[]): Work | undefined {
  const known = answers.filter((a) => a !== undefined);
  if (known.length !== answers.length) return undefined;
  return { projects: known.reduce((sum, a) => sum + a.projects, 0), unsaved: known.flatMap((a) => a.unsaved) };
}

const NAMED = 10;
const NAME_LENGTH = 60;
const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
/** Without line breaks and signs that change how a line reads. */
const plain = (name: string): string => {
  const clean = name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "?");
  return clean.length > NAME_LENGTH ? `…${clean.slice(-NAME_LENGTH)}` : clean;
};

function line(one: Unsaved, all: readonly Unsaved[]): string {
  const last = (path: string): string => path.split("/").pop() ?? path;
  const alone = all.filter((other) => last(other.path) === last(one.path)).length === 1;
  const name = plain(alone ? last(one.path) : one.path);
  if (one.work === undefined) return `•  ${name}: couldn't be checked`;
  const { changed, commits, stash, tags, hidden } = one.work;
  const what = [changed && "changed files", commits > 0 && `${count(commits, "commit")} not pushed`, stash && "changes put aside (stash)", tags && "tags that may not be pushed", hidden && "files git was told not to watch"];
  return `•  ${name}: ${what.filter(Boolean).join(", ")}`;
}

/** Studio's Linux on this PC. `half`: a first start that broke off left it unfinished. */
export type LinuxHere = "none" | "half" | "whole";

/** The text of the last question, before everything is deleted. */
export function deleteDetail(linux: LinuxHere, work: Work | undefined): string {
  const end = "This can't be undone.";
  if (linux === "none") return `This deletes your settings and saved keys. There are no projects on this PC yet.\n\n${end}`;
  if (linux === "half") return `This deletes Studio's Linux, which isn't complete, with anything in it. Studio can't look inside. It also deletes your settings and saved keys.\n\n${end}`;
  const inside = work === undefined ? "all projects" : work.projects === 0 ? "no projects" : count(work.projects, "project");
  const all = `This deletes Studio's Linux with everything in it: ${inside}, Wright's memory and all history. It also deletes your settings and saved keys.`;
  const pushed = `What you already pushed, for example to GitHub, stays there. ${end}`;
  if (work === undefined) return `${all}\n\nStudio couldn't check for work that is only on this PC. There may be some.\n\n${pushed}`;
  if (work.unsaved.length === 0) return work.projects === 0 ? `${all}\n\n${end}` : `${all}\n\nAll work in the projects is also somewhere else, as far as git knows. Files that git ignores are only here.\n\n${pushed}`;
  const named = work.unsaved.slice(0, NAMED).map((one) => line(one, work.unsaved));
  const more = work.unsaved.length - named.length;
  if (more > 0) named.push(`•  and ${more} more`);
  return `${all}\n\nThese have work that is only on this PC:\n${named.join("\n")}\n\n${pushed}`;
}
