// What the safety gate knows about Windows' names (D238). Sessions run bash, on the Mac or in Studio's own Linux, so the
// gate (`policy.ts`) reads bash and `/` paths. A Windows name can still reach it: a charter that lists the PowerShell
// tool or `gh.exe`, a path typed with `\`, a project on a Windows drive (`/mnt/c`). This module says what such a name is.
//
// It only ever adds a refusal or a hold: `decideToolUse` and `classifyToolCall` read a call as they always did, then once
// more through here, and the stricter answer wins (`sessions-policy-windows.test.ts`). It is not a full reader of
// Windows paths: what it can't read for certain is refused.
//
// Pure: string reading only, no I/O. Every text is untrusted data.
import { respeltWords } from "./respell.js";
import { parseBashCommand } from "./shell-words.js";

/** The endings Windows starts a file by. A name with one is read without it. */
const PROGRAM_ENDINGS: readonly string[] = [".exe", ".cmd", ".bat", ".com", ".ps1"];

/** A name as Windows reads it: no `:stream` after it, no dots or spaces at its end. */
function plainName(segment: string): string {
  if (segment === "." || segment === "..") return segment;
  const stream = segment.indexOf(":", 1);
  let end = stream === -1 ? segment.length : stream;
  while (end > 0 && (segment[end - 1] === "." || segment[end - 1] === " ")) end--;
  return segment.slice(0, end);
}

/**
 * A program word's name, the ONE reading every Windows check compares: the last part after `/` or `\` (and after a
 * drive, `C:gh.exe`), lower case, without a Windows ending. `C:\tools\GH.EXE`, `/usr/bin/gh` and `gh` are all `gh`.
 */
export function programName(word: string): string {
  let name = plainName((word.split(/[\\/]/).at(-1) ?? "").replace(/^[A-Za-z]:/, "")).toLowerCase();
  for (let cut = true; cut; ) {
    const ending = PROGRAM_ENDINGS.find((e) => name.length > e.length && name.endsWith(e));
    cut = ending !== undefined;
    if (ending !== undefined) name = plainName(name.slice(0, -ending.length));
  }
  return name;
}

/** Whether a program word is written as only Windows writes one: with `\`, a drive, or a Windows ending. */
export function isWindowsProgram(word: string): boolean {
  return word.includes("\\") || /^[A-Za-z]:/.test(word) || hasWindowsEnding(word);
}

/** Whether a word's last path part ends as a Windows program's name does. */
function hasWindowsEnding(word: string): boolean {
  const name = plainName(word.split("/").at(-1) ?? "").toLowerCase();
  return PROGRAM_ENDINGS.some((e) => name.length > e.length && name.endsWith(e));
}

/** Whether a tool name is the Claude tool that runs PowerShell, however it is spelt, with or without a rule after it (`PowerShell(ls:*)`). */
export function isPowerShellTool(toolName: string): boolean {
  return /^(powershell|pwsh)(\W|$)/i.test(toolName.trim());
}

/** The Claude tool's own name for it, turned off at every launch. */
export const POWERSHELL_TOOL = "PowerShell";

/** Programs that are a Windows shell, or start any command they are given. Refused as the program, whatever a charter allows. */
const WINDOWS_SHELLS: readonly string[] = [
  "powershell", "powershell_ise", "pwsh", "pwsh-preview", "wsl", "wscript", "cscript", "mshta", "rundll32", "regsvr32", "conhost", "forfiles", "schtasks", "wmic", "winrs", "pcalua", "msiexec",
];
/** Two more whose bare names are ordinary words: a project's own `bin/start` and `npm start` are not them. */
const ORDINARY_WORDS: readonly string[] = ["start", "cmd"];
/** More of them, whose bare name means something else on a Mac or in Linux: refused only with a Windows ending. */
const WITH_ENDING: readonly string[] = [...ORDINARY_WORDS, "bash", "sh", "zsh", "wt", "explorer", "git-bash", "git-cmd"];

/** Programs that run the program named after their own options. */
const RUNNERS: readonly string[] = [
  "env", "nohup", "timeout", "gtimeout", "time", "nice", "ionice", "xargs", "gxargs", "command", "exec", "builtin", "sudo", "doas", "setsid", "stdbuf", "coproc", "caffeinate", "arch", "flock", "chroot", "unshare", "parallel", "busybox",
];
/** Shells, whose `-c` text is a command line of its own. */
const SHELLS: readonly string[] = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "rbash"];
/** Programs that run their words as a command line. */
const TEXT_RUNNERS: readonly string[] = ["eval", "watch", "su", "script"];

/** How the gate compares a brace-expanded shell word with a name (`policy.ts` `globCouldBe`: globs read as they could expand). */
export type CouldBe = (word: string, literal: string) => boolean;

/** Whether a word is a variable set before the program (`CI=1`, `a[0]=1`), or one of the shell's own words that a program follows. */
const isPrelude = (word: string): boolean => ["!", "time", "coproc"].includes(word) || /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\]|\?)?\+?=/.test(word);

/** A command's words from its program on: without the variables set before it, `!`, `time` and `coproc`. */
export function fromProgram(words: readonly string[]): readonly string[] {
  const at = words.findIndex((w, i) => !isPrelude(w) && !(words[i - 1] === "time" && w === "-p"));
  return at === -1 ? [] : words.slice(at);
}

/** Whether a program's name (`programName`; a glob, maybe) could be `name`, bare or with a Windows ending. */
export function couldBeProgram(form: string, name: string, couldBe: CouldBe): boolean {
  return form === name || (isGlob(form) && ["", ...PROGRAM_ENDINGS].some((ending) => couldBe(form, name + ending)));
}

const isGlob = (word: string): boolean => /[*?[{]/.test(word);

/** Whether program word `word` is, or could be, a Windows shell: no ordinary word. */
function isWindowsShell(word: string, couldBe: CouldBe): boolean {
  // zsh reads `=name` as the program `name`.
  const name = programName(word.replace(/^=/, ""));
  if (/^(powershell|pwsh)[-_.\d]/.test(name) || WINDOWS_SHELLS.some((shell) => couldBeProgram(name, shell, couldBe))) return true;
  if (WITH_ENDING.includes(name) && isWindowsProgram(word)) return true;
  return isGlob(name) && WITH_ENDING.some((shell) => PROGRAM_ENDINGS.some((ending) => couldBe(name, shell + ending)));
}

/** The names a command line inside a word could hold, whatever its quotes and backslashes are for. */
function namesIn(text: string): string[] {
  const read = [text.replace(/["'\\]/g, ""), text.replace(/["']/g, "").replace(/\\/g, "/")];
  return read.flatMap((t) => t.split(/[^A-Za-z0-9_.:/*?[\]-]+/)).filter((w) => w !== "");
}

/** The most text, and the most different globs, a program that runs others is read for; past either it is refused. */
const MAX_RUN_TEXT = 262144;
const MAX_RUN_GLOBS = 200;

/**
 * Whether a command's `words` (brace-expanded, none empty) start a Windows shell: as the program, or behind a program
 * that runs another (`env`, `timeout`, `xargs`, `find -exec`, a shell's `-c` text). Behind one, which word is the program
 * can't be read for certain, so any word that is surely a Windows shell's name counts (`env grep powershell x` too). A
 * script, or another program that starts programs, is not read: allowing it allows what it runs. One pass, no recursion.
 */
export function startsWindowsShell(all: readonly string[], couldBe: CouldBe): boolean {
  const [program, ...rest] = fromProgram(all);
  if (program === undefined) return false;
  const name = programName(program);
  if (isWindowsShell(program, couldBe) || (!program.includes("/") && ORDINARY_WORDS.some((w) => couldBeProgram(name, w, couldBe)))) return true;
  const could = (list: readonly string[], word: string): boolean => {
    const own = programName(word);
    return list.includes(own) || (isGlob(own) && own.replace(/[^a-z]/g, "").length > 0 && list.some((p) => couldBe(own, p)));
  };
  // `command -v pwsh` only asks where a program is.
  if (name === "command" && /^-[pvV]*[vV]/.test(rest[0] ?? "")) return false;
  const isExec = (w: string | undefined): boolean => w !== undefined && /^-(exec|execdir|ok|okdir)$/.test(w);
  const exec = could(["find", "gfind"], program) ? rest.findIndex(isExec) : -1;
  const takesText = (w: string): boolean => /^(-[A-Za-z]*[cC]|--command)/.test(w);
  // `bash script.sh -c x`: the script takes the rest.
  const shellText = could(SHELLS, program) && /^[-+]/.test(rest[0] ?? "") && rest.some(takesText);
  if (!could([...RUNNERS, ...TEXT_RUNNERS], program) && !shellText && exec === -1) return false;
  let ran = exec === -1 ? rest : rest.slice(exec + 1);
  if (exec !== -1 && !ran.some((w) => could([...RUNNERS, ...SHELLS, ...TEXT_RUNNERS], w))) {
    // `find … -exec grep powershell {} +`: the word after each `-exec` is surely the program.
    ran = ran.filter((_, i) => i === 0 || isExec(ran[i - 1]));
  }
  const text = shellText || could(TEXT_RUNNERS, program) || ran.some((w) => /^(-[A-Za-z0-9]*S|--split)/.test(w) || takesText(w) || could([...SHELLS, ...TEXT_RUNNERS], w));
  // What the variables before it hold may be the program its text names.
  const set = all.slice(0, all.length - rest.length - 1).flatMap((w) => (w.includes("=") ? [w.slice(w.indexOf("=") + 1)] : []));
  const read = [...set, ...ran];
  if (read.reduce((n, w) => n + w.length, 0) > MAX_RUN_TEXT) return true;
  // Without a command line inside a word, one with a space in it is a message, or a path whose last part names the program.
  const names = text ? read.flatMap((w) => [w, w.replace(/^-+[A-Za-z]*?S/, "")]).flatMap(namesIn) : read.filter((w) => !/\s/.test(w) || /[/\\]/.test(w));
  if (names.some((w, i) => w.toLowerCase() === "cmd" && /^\/[a-z]/i.test(names[i + 1] ?? ""))) return true;
  const different = [...new Set(names)];
  // A glob that is mostly wildcard (`*.ts`, `a?`) says nothing about its program.
  const globs = different.filter((w) => isGlob(w) && w.replace(/\[.*?\]|[^A-Za-z]/g, "").length > 2);
  if (globs.length > MAX_RUN_GLOBS) return true;
  return globs.some((w) => isWindowsShell(w, couldBe)) || different.some((w) => !isGlob(w) && isWindowsShell(w, couldBe));
}

/**
 * Whether a command's `words` (as `startsWindowsShell` takes them) start a program written as Windows writes it
 * (`git.exe`): as the program, or, behind one that runs another (`env git.exe`), as any word with a Windows ending.
 */
export function startsWindowsProgram(all: readonly string[]): boolean {
  const [program, ...rest] = fromProgram(all);
  if (program === undefined) return false;
  if (isWindowsProgram(program)) return true;
  if (![...RUNNERS, ...TEXT_RUNNERS, "find", "gfind"].includes(programName(program))) return false;
  return rest.flatMap(namesIn).some((w) => hasWindowsEnding(w));
}

/** Whether a charter's Bash prefix names a Windows shell as its program. */
export function prefixStartsWindowsShell(prefix: string, couldBe: CouldBe, expand: (word: string) => string[]): boolean {
  const spellings = [...respeltWords(prefix), ...(parseBashCommand(prefix).kind === "words" ? [] : [prefix.split(/\s+/)])];
  return spellings.some((words) => startsWindowsShell(words.flatMap(expand).filter((w) => w !== ""), couldBe));
}

// ---- Paths ----

/** `path` (normalised) without a leading `/proc/<process>/root`, which is `/` again. */
export function withoutProcRoot(path: string): string {
  const cut = path.replace(/^(\/proc\/[^/]+(\/task\/[^/]+)?\/root)+(?=\/|$)/, "");
  return cut === "" ? "/" : cut;
}

/** Whether an absolute, normalised path is in a Windows drive as Linux shows one: `/mnt/<letter>` or below. */
export function isOnWindowsDrive(path: string): boolean {
  return /^\/mnt\/[a-z](\/|$)/i.test(withoutProcRoot(path));
}

/** Whether a literal path is written as Windows writes one: with `\`, or with a drive (`C:…`, `//?/C:/…`). */
export function isWindowsPath(path: string): boolean {
  return path.includes("\\") || /^[A-Za-z]:/.test(path) || /(^|\/)[A-Za-z]:(\/|$)/.test(path);
}

/** Why a session can't work with `folder`, or `undefined` for a plain `/…` path outside every Windows drive. */
export function unreadableFolder(folder: string): string | undefined {
  if (!folder.startsWith("/") || isWindowsPath(folder)) return "it is not a plain path that starts with /";
  const path = folder.replace(/\/(\.?\/)+/g, "/");
  return isOnWindowsDrive(path) || /^\/mnt\/?$/i.test(path) ? "it is on a Windows drive" : undefined;
}

/** Windows' short names for the folders the gate looks for. */
const SHORT_NAMES: readonly (readonly [RegExp, string])[] = [
  [/^git~\d+$/i, ".git"],
  [/^claude~\d+$/i, ".claude"],
  [/^superv~\d+$/i, ".supervisor"],
  [/^settin~\d+\.jso$/i, "settings.json"],
  [/^automa~\d+$/i, "automate"],
];

/** `path` with `\` as `/`, and each part as Windows reads it (`.git.`, `.git::$DATA` and `GIT~1` are `.git`). */
export function asSlashPath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .split("/")
    .map((part) => {
      const name = plainName(part);
      return SHORT_NAMES.find(([short]) => short.test(name))?.[1] ?? name;
    })
    .join("/");
}

// ---- Which words of a command are text, not a path ----

/** Programs whose first operand is what to search for. */
const SEARCHERS: readonly string[] = ["grep", "egrep", "fgrep", "ggrep", "rg", "ag", "ack"];
/** The git commands whose `-m` is a message. */
const GIT_MESSAGES: readonly string[] = ["commit", "tag", "merge", "stash", "notes"];

/**
 * The indices of `words` (from the program on) that are text, never a path here: what `echo` and `printf` print, what
 * `ssh` runs on another computer, the text `grep` and its like (`git grep` too) search for, and a git message.
 */
export function textWords(words: readonly string[]): ReadonlySet<number> {
  const text = new Set<number>();
  const name = programName(words[0] ?? "");
  const all = (from: number): void => words.forEach((_, i) => i >= from && text.add(i));
  if (name === "echo" || name === "printf") all(1);
  // From the word after the host on. An option's value may be taken for the host, so options end the reading.
  if (name === "ssh" && !(words[1] ?? "-").startsWith("-")) all(2);
  if (name === "git" && GIT_MESSAGES.includes(words[1] ?? "")) {
    words.forEach((w, i) => (w.startsWith("--message=") || (i > 2 && /^(-[a-z]*m|--message)$/.test(words[i - 1] as string))) && text.add(i));
  }
  const from = SEARCHERS.includes(name) ? 1 : name === "git" && words[1] === "grep" ? 2 : -1;
  if (from !== -1) {
    // With the text given by an option, or no text at all (`rg --files`), the operands are all files.
    const given = words.some((w, i) => i >= from && (/^-[A-Za-z]*[ef]/.test(w) || /^--(regexp|file)/.test(w)));
    words.forEach((_, i) => i > from && /^(-[A-Za-z]*e|--regexp)$/.test(words[i - 1] as string) && text.add(i));
    const operand = given ? -1 : words.findIndex((w, i) => i >= from && !w.startsWith("-"));
    if (operand !== -1) text.add(operand);
  }
  return text;
}
