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

/** Whether a tool name is the Claude tool that runs PowerShell, however it is spelt. */
export function isPowerShellTool(toolName: string): boolean {
  return /^(powershell|pwsh)$/i.test(toolName.trim());
}

/** The Claude tool's own name for it, turned off at every launch. */
export const POWERSHELL_TOOL = "PowerShell";

/** Programs that are a Windows shell, or start any command they are given. Refused as the program, whatever a charter allows. */
export const WINDOWS_SHELLS: readonly string[] = Object.freeze([
  "cmd", "powershell", "powershell_ise", "pwsh", "pwsh-preview", "wsl", "start", "wscript", "cscript", "mshta", "rundll32", "regsvr32", "conhost", "forfiles", "schtasks", "wmic", "winrs", "pcalua", "msiexec",
]);
/** More of them, whose bare name means something else on a Mac or in Linux: refused only with a Windows ending. */
const WINDOWS_SHELLS_WITH_ENDING: readonly string[] = ["bash", "sh", "wt", "explorer", "command"];
/** Bare names that are also ordinary words (`npm start`): behind another program they count only where they are surely the program. */
const ORDINARY_WORDS: readonly string[] = ["start", "cmd"];

/** Programs that run the program named after their own options. */
const RUNNERS: readonly string[] = ["env", "nohup", "timeout", "gtimeout", "time", "nice", "ionice", "xargs", "gxargs", "command", "exec", "builtin", "sudo", "doas", "setsid", "stdbuf", "caffeinate", "arch"];
/** Shells, whose `-c` text is a command line of its own. */
const SHELLS: readonly string[] = ["sh", "bash", "zsh", "dash", "ksh", "fish"];

/** How the gate compares a shell word with a name (`policy.ts` `wordCouldBe`: braces and globs read as they could expand). */
export type CouldBe = (word: string, literal: string) => boolean;

/** Whether program word `word` could be a Windows shell. */
function isWindowsShell(word: string, couldBe: CouldBe): boolean {
  const name = programName(word);
  if (WINDOWS_SHELLS.includes(name) || /^(powershell|pwsh)[-_.\d]/.test(name)) return true;
  if (isWindowsProgram(word) && WINDOWS_SHELLS_WITH_ENDING.includes(name)) return true;
  if (!/[*?[{]/.test(name)) return false;
  return (
    WINDOWS_SHELLS.some((s) => couldBe(name, s) || PROGRAM_ENDINGS.some((e) => couldBe(name, s + e))) ||
    WINDOWS_SHELLS_WITH_ENDING.some((s) => PROGRAM_ENDINGS.some((e) => couldBe(name, s + e)))
  );
}

/**
 * Whether a command's `words` (brace-expanded, none empty) start a Windows shell: as the program, or as the program a
 * runner (`env`, `timeout`, `xargs`, …), a shell's `-c` text or `find -exec` starts. Where a runner's option could take
 * the next word, both readings count. A script, or another program that starts programs, is not read (as for `git push`:
 * allowing it allows what it runs).
 */
export function startsWindowsShell(words: readonly string[], couldBe: CouldBe, depth = 0): boolean {
  const [program, ...rest] = words;
  if (program === undefined) return false;
  if (depth > 8) return true;
  if (isWindowsShell(program, couldBe)) return true;
  const name = programName(program);
  if (RUNNERS.includes(name)) {
    let sure = true;
    for (const [i, word] of rest.entries()) {
      const isValue = /^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || /^\d+(\.\d+)?[smhd]?$/.test(word);
      if (word.startsWith("-") || isValue) {
        // `env -S "<command line>"` is a command line in one word.
        if (/\s/.test(word) && textStartsWindowsShell(word.replace(/^-+[A-Za-z-]*=?/, ""), couldBe, depth)) return true;
        continue;
      }
      if (/\s/.test(word) && textStartsWindowsShell(word, couldBe, depth)) return true;
      const afterOption = i > 0 && (rest[i - 1] as string).startsWith("-") && !(rest[i - 1] as string).includes("=");
      sure &&= !afterOption;
      if ((sure || !ORDINARY_WORDS.includes(word.toLowerCase())) && startsWindowsShell(rest.slice(i), couldBe, depth + 1)) return true;
      if (!afterOption) break;
    }
    return false;
  }
  if (SHELLS.includes(name)) {
    const at = rest.findIndex((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w));
    // A script before any `-c` takes the rest as its own arguments.
    if (at === -1 || rest.slice(0, at).some((w) => /^[^-+]/.test(w) && w.includes("/"))) return false;
    return rest.slice(at + 1).some((w) => textStartsWindowsShell(w, couldBe, depth));
  }
  if (name === "find" || name === "gfind") {
    return rest.some((w, i) => /^-(exec|execdir|ok|okdir)$/.test(w) && startsWindowsShell(rest.slice(i + 1), couldBe, depth + 1));
  }
  return false;
}

/** Whether a command line inside one word starts a Windows shell in any of its parts. */
function textStartsWindowsShell(text: string, couldBe: CouldBe, depth: number): boolean {
  return text.split(/[;&|()\n`]+/).some((part) => {
    const words = part.split(/[\s"']+/).filter((w) => w !== "");
    const from = words.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
    return from !== -1 && startsWindowsShell(words.slice(from), couldBe, depth + 1);
  });
}

/** Whether a charter's Bash prefix names a Windows shell as its program. */
export function prefixStartsWindowsShell(prefix: string, couldBe: CouldBe): boolean {
  const parsed = parseBashCommand(prefix);
  const words = parsed.kind === "words" ? parsed.words : prefix.split(/\s+/);
  return startsWindowsShell(words.filter((w) => w !== ""), couldBe);
}

// ---- Paths ----

/** Whether an absolute, normalised path is in a Windows drive as Linux shows one: `/mnt/<letter>` or below. */
export function isOnWindowsDrive(path: string): boolean {
  return /^\/mnt\/[a-z](\/|$)/i.test(path);
}

/** Whether a literal path is written as Windows writes one: with `\`, or with a drive (`C:…`, `//?/C:/…`). */
export function isWindowsPath(path: string): boolean {
  return path.includes("\\") || /^[A-Za-z]:/.test(path) || /(^|\/)[A-Za-z]:(\/|$)/.test(path);
}

/** Why a session can't work with `folder`, or `undefined` for a plain `/…` path outside every Windows drive. */
export function unreadableFolder(folder: string): string | undefined {
  if (!folder.startsWith("/") || isWindowsPath(folder)) return "it is not a plain path that starts with /";
  return isOnWindowsDrive(folder.replace(/\/(\.?\/)+/g, "/")) ? "it is on a Windows drive" : undefined;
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
