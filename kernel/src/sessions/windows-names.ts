// What the safety gate knows about Windows' names (D238). Sessions run bash, on the Mac or in Studio's own Linux, so the
// gate (`policy.ts`) reads bash and `/` paths. A Windows name can still reach it: a charter that lists the PowerShell
// tool or `gh.exe`, a path typed with `\`, a project on a Windows drive (`/mnt/c`). This module says what such a name is.
//
// It only ever adds a refusal or a hold: `decideToolUse` and `classifyToolCall` read a call as they always did, then once
// more through here, and the stricter answer wins (`sessions-policy-windows.test.ts`). It is not a full reader of
// Windows paths: what it can't read for certain is refused.
//
// Pure: string reading only, no I/O. Every text is untrusted data.
import { parseBashCommand } from "./shell-words.js";

/** The endings Windows starts a file by. A name with one is read without it. */
const PROGRAM_ENDINGS: readonly string[] = [".exe", ".cmd", ".bat", ".com", ".ps1"];

/** A name as Windows reads it: no `:stream` after it, no dots or spaces at its end. */
function plainName(segment: string): string {
  if (segment === "." || segment === "..") return segment;
  return segment.replace(/(?!^):.*$/s, "").replace(/[. ]+$/, "");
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
  return word.includes("\\") || /^[A-Za-z]:/.test(word) || programName(word) !== (word.split("/").at(-1) ?? "").toLowerCase();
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
  "env", "nohup", "timeout", "gtimeout", "time", "nice", "ionice", "xargs", "gxargs", "command", "exec", "builtin", "sudo", "doas", "setsid", "stdbuf", "caffeinate", "arch", "flock", "chroot", "unshare", "parallel", "busybox",
];
/** Shells, whose `-c` text is a command line of its own. */
const SHELLS: readonly string[] = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "rbash"];
/** Programs that run their words as a command line. */
const TEXT_RUNNERS: readonly string[] = ["eval", "watch", "su", "script"];

/** How the gate compares a shell word with a name (`policy.ts` `wordCouldBe`: braces and globs read as they could expand). */
export type CouldBe = (word: string, literal: string) => boolean;

/** Whether a word is a variable set before the program (`CI=1 npm test`), or the `!` that turns its answer round. */
const isPrelude = (word: string): boolean => word === "!" || /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(word);

/** A command's words from its program on: without the variables set before it and `!`. */
export function fromProgram(words: readonly string[]): readonly string[] {
  const at = words.findIndex((w) => !isPrelude(w));
  return at === -1 ? [] : words.slice(at);
}

/** Every form of a program word a name is compared with: its name, and, since a glob class may hold `\` or `:`, the word as written. */
export function programForms(word: string): string[] {
  // zsh reads `=name` as the program `name`.
  const plain = word.replace(/^=/, "");
  const name = programName(plain);
  return plain.includes("[") ? [name, plain.slice(plain.lastIndexOf("/") + 1).toLowerCase()] : [name];
}

/** Whether a program word's form (`programForms`) could be `name`, bare or with a Windows ending. */
export function couldBeProgram(form: string, name: string, couldBe: CouldBe): boolean {
  return form === name || (/[*?[{]/.test(form) && ["", ...PROGRAM_ENDINGS].some((ending) => couldBe(form, name + ending)));
}

/** Whether `word` is a Windows shell wherever it stands: no ordinary word, and no glob that is mostly wildcard. */
function isSurelyWindowsShell(word: string, couldBe: CouldBe): boolean {
  if (/[*?[{]/.test(word) && word.replace(/\[.*?\]|[^A-Za-z]/g, "").length < 3) return false;
  return programForms(word).some(
    (form) =>
      /^(powershell|pwsh)[-_.\d]/.test(form) ||
      WINDOWS_SHELLS.some((shell) => couldBeProgram(form, shell, couldBe)) ||
      (WITH_ENDING.includes(form) && isWindowsProgram(word)) ||
      (/[*?[{]/.test(form) && WITH_ENDING.some((shell) => PROGRAM_ENDINGS.some((ending) => couldBe(form, shell + ending)))),
  );
}

/** The names a command line inside a word could hold, whatever its quotes and backslashes are for. */
function namesIn(text: string): string[] {
  const read = [text.replace(/["'\\]/g, ""), text.replace(/["']/g, "").replace(/\\/g, "/")];
  return read.flatMap((t) => t.split(/[^A-Za-z0-9_.:/*?[\]-]+/)).filter((w) => w !== "");
}

/**
 * Whether a command's `words` (brace-expanded, none empty) start a Windows shell: as the program, or behind a program
 * that runs another (`env`, `timeout`, `xargs`, `find -exec`, a shell's `-c` text). Behind one, which word is the program
 * can't be read for certain, so any word that is surely a Windows shell's name counts (`env grep powershell x` too). A
 * script, or another program that starts programs, is not read: allowing it allows what it runs. One pass, no recursion.
 */
export function startsWindowsShell(all: readonly string[], couldBe: CouldBe): boolean {
  const words = fromProgram(all);
  const [program, ...rest] = words;
  if (program === undefined) return false;
  if (isSurelyWindowsShell(program, couldBe) || (!program.includes("/") && programForms(program).some((form) => ORDINARY_WORDS.some((w) => couldBeProgram(form, w, couldBe))))) return true;
  const name = programName(program);
  // `command -v pwsh` only asks where a program is.
  if (name === "command" && /^-[pvV]*[vV]/.test(rest[0] ?? "")) return false;
  const execs = name === "find" || name === "gfind" ? rest.findIndex((w) => /^-(exec|execdir|ok|okdir)$/.test(w)) : -1;
  // `bash script.sh -c x`: the script takes the rest.
  const shellText = SHELLS.includes(name) && /^[-+]/.test(rest[0] ?? "") && rest.some((w) => /^-[A-Za-z]*[cC]/.test(w));
  if (!RUNNERS.includes(name) && !TEXT_RUNNERS.includes(name) && !shellText && execs === -1) return false;
  let ran = execs === -1 ? rest : rest.slice(execs + 1);
  if (execs !== -1 && !ran.some((w) => [...RUNNERS, ...SHELLS, ...TEXT_RUNNERS].includes(programName(w)))) {
    // `find … -exec grep powershell {} +`: the word after each `-exec` is surely the program.
    ran = ran.filter((_, i) => i === 0 || /^-(exec|execdir|ok|okdir)$/.test(ran[i - 1] as string));
  }
  const text = shellText || TEXT_RUNNERS.includes(name) || ran.some((w) => /^(-[A-Za-z0-9]*S|--split|-[A-Za-z]*c)/.test(w) || SHELLS.includes(programName(w)) || TEXT_RUNNERS.includes(programName(w)));
  // Without a command line inside a word, one with a space in it is a message or a file name.
  const names = text ? ran.flatMap((w) => [w, w.replace(/^-+[A-Za-z]*?S/, "")]).flatMap(namesIn) : ran.filter((w) => !/\s/.test(w));
  return names.some((w, i) => isSurelyWindowsShell(w, couldBe) || (w.toLowerCase() === "cmd" && /^\/[a-z]/i.test(names[i + 1] ?? "")));
}

/** Whether a charter's Bash prefix names a Windows shell as its program. */
export function prefixStartsWindowsShell(prefix: string, couldBe: CouldBe): boolean {
  const parsed = parseBashCommand(prefix);
  const words = parsed.kind === "words" ? parsed.words : prefix.split(/\s+/);
  return startsWindowsShell(words.filter((w) => w !== ""), couldBe);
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
/** Programs none of whose words names a file here: they print them, or pass them to another computer. */
const SAYERS: readonly string[] = ["echo", "printf", "ssh"];

/**
 * The indices of `words` that are text: all of `echo`'s, `printf`'s and `ssh`'s, the text `grep` and its like (`git grep`
 * too) search for, and a git message or `--grep` value. They are never a path, so they are not read as a Windows one.
 */
export function textWords(words: readonly string[]): ReadonlySet<number> {
  const text = new Set<number>();
  const name = programName(words[0] ?? "");
  if (SAYERS.includes(name)) words.forEach((_, i) => i > 0 && text.add(i));
  const git = name === "git";
  if (git) {
    words.forEach((w, i) => {
      if (/^(--message|--grep)=/.test(w) || (i > 1 && /^(-[a-z]*m|--message|--grep)$/.test(words[i - 1] as string))) text.add(i);
    });
  }
  const from = SEARCHERS.includes(name) ? 1 : git && words[1] === "grep" ? 2 : -1;
  if (from !== -1) {
    // With the text given by an option, the operands are all files.
    const given = words.findIndex((w, i) => i >= from && (/^-[A-Za-z]*[ef]/.test(w) || /^--(regexp|file)(=|$)/.test(w)));
    if (given !== -1) {
      if (/^(-[A-Za-z]*e|--regexp)$/.test(words[given] as string)) text.add(given + 1);
    } else {
      const operand = words.findIndex((w, i) => i >= from && !w.startsWith("-"));
      if (operand !== -1) text.add(operand);
    }
  }
  return text;
}
