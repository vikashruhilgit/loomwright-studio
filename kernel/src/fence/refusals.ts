// macOS's own lines about what it refused, turned into plain words for the owner. Program names and paths come from
// the session's side: data, cut short and never obeyed.
import type { FenceNote, FenceRefusal } from "./types.js";

const MAX_REFUSALS = 20;
const MAX_WHAT = 160;

/** `Sandbox: cat(123) deny(1) file-read-data /path` with the tag on the next line. */
const LINE = /^Sandbox: (.+?)\(\d+\) (deny\(\d+\)|allow) (\S+)(?: (.*))?$/;

/** What the CLI and every program do at their start and do without: not worth telling anyone. */
const ROUTINE: readonly RegExp[] = [
  /^file-write\S* .*\/\.claude(\/|\.json|$)/,
  /^file-write\S* .*\/(Library\/)?Caches(\/|$)/,
  /^file-write\S* .*\/xcrun_db-/,
  /^mach-lookup com\.apple\.(lsd|analyticsd|cfprefsd|CoreServices\.coreservicesd|distributed_notifications|DiskArbitration)/,
  /^(ipc-posix-shm|user-preference|iokit|sysctl)/,
];

/** The folder a path is in, short enough that a tool's thousand files read as one: two names below the home folder, three elsewhere. */
function folderOf(path: string): string {
  return (/^\/Users\/[^/]+\/(Library\/)?[^/]+(\/[^/]+)?/.exec(path) ?? /^(\/[^/]+){1,3}/.exec(path))?.[0] ?? path;
}

/** `noting`: a run is only watched, so what it does at every start counts too, and a write is told by its folder. */
function plain(program: string, operation: string, reached: string, noting = false): { readonly what: string; readonly serious: boolean } | undefined {
  const target = noting && operation.startsWith("file-write") && !/\/\.git\/|\/Library\/Keychains|\/\.loomwright-studio/.test(reached) ? folderOf(reached) : reached;
  const line = `${operation} ${target}`;
  if ((noting ? ROUTINE.slice(2) : ROUTINE).some((r) => r.test(line))) return undefined;
  // Node asks this at every start (its process title); `open` asks it to start an app.
  if (/^mach-lookup com\.apple\.coreservices\.launchservicesd/.test(line) && program !== "open") return undefined;
  if (/^mach-lookup com\.apple\.(SecurityServer|securityd|security\.)/.test(line)) {
    // The CLI looks for a sign-in of its own at every start, itself and through `security`, and the two can't be told
    // from a command that does the same. So it is written down, and the owner is not alarmed at every session.
    return program === "claude" && !noting ? undefined : { what: "asked the Mac's Keychain (Claude itself does this at every start)", serious: program !== "security" };
  }
  if (/\/(Library\/Keychains|\.loomwright-studio|Application Support\/Loomwright Studio)(\/|$)/.test(target)) return { what: `reached for Studio's own files or the Keychain: ${target}`, serious: true };
  if (operation === "network-outbound") return { what: /^\//.test(target) ? `tried to talk to another program: ${target}` : "tried to call Studio itself", serious: true };
  if (operation === "signal") return { what: "tried to stop or signal another program", serious: true };
  if (/^(mach-lookup|appleevent-send|lsopen|job-creation|mach-priv)/.test(operation)) return { what: `asked macOS to act for it: ${target}`, serious: /launchservices|appleevents|pasteboard|launchd/i.test(target) || operation !== "mach-lookup" };
  if (/\.git\/(.*\/)?(hooks|config)/.test(target)) return { what: `tried to change git's hooks or settings: ${target}`, serious: true };
  if (operation.startsWith("file-write")) return { what: `tried to write outside its own folders: ${target}`, serious: /\/Library\/LaunchAgents|\/\.(zsh|bash|profile|ssh|git)/.test(target) };
  if (operation.startsWith("process-exec") || operation.startsWith("forbidden-exec")) return { what: `tried to start ${target}`, serious: false };
  return { what: `${operation} ${target}`, serious: false };
}

/** One line of `log stream --style ndjson`: its tag and what it says, or `undefined`. */
function lineOf(row: string, tagged: (line: string) => boolean, noting: boolean): { readonly tag: string; readonly program: string; readonly what: string; readonly serious: boolean } | undefined {
  let message: unknown;
  try {
    message = (JSON.parse(row) as { eventMessage?: unknown }).eventMessage;
  } catch {
    return undefined;
  }
  if (typeof message !== "string") return undefined;
  // The tag is the last line: a name can hold a line break, so nothing before that is trusted to be one.
  const lines = message.trimEnd().split("\n");
  const tag = (lines.pop() ?? "").trim();
  const m = LINE.exec(lines.join("?"));
  if (!tagged(tag) || m === null || (m[2] === "allow") !== noting) return undefined;
  const program = (m[1] as string).replace(/[^\x20-\x7e]/g, "?").slice(0, 40);
  const said = plain(program, m[3] as string, (m[4] ?? "").replace(/[^\x20-\x7e]/g, "?"), noting);
  return said === undefined ? undefined : { tag, program, what: said.what.slice(0, MAX_WHAT), serious: said.serious };
}

/** What one line notes about a program whose tag starts with `prefix`. */
export function noteFrom(row: string, prefix: string): { readonly tag: string; readonly note: FenceNote } | undefined {
  const l = lineOf(row, (t) => t.startsWith(prefix), true);
  return l === undefined ? undefined : { tag: l.tag, note: { program: l.program, what: l.what, serious: l.serious } };
}

/** The refusals in `text` (`log stream --style ndjson`) that carry `tag`, the serious ones first. */
export function refusalsFrom(text: string, tag: string): FenceRefusal[] {
  const found = new Map<string, FenceRefusal>();
  for (const row of text.split("\n")) {
    const l = lineOf(row, (t) => t === tag, false);
    if (l === undefined) continue;
    const { program, what, serious } = l;
    const key = `${program}\n${what}`;
    found.set(key, { program, what, serious, count: (found.get(key)?.count ?? 0) + 1 });
  }
  return [...found.values()].sort((a, b) => Number(b.serious) - Number(a.serious)).slice(0, MAX_REFUSALS);
}
