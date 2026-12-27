// macOS's own lines about what it refused, turned into plain words for the owner. Program names and paths come from
// the session's side: data, cut short and never obeyed.
import type { FenceRefusal } from "./types.js";

const MAX_REFUSALS = 20;
const MAX_WHAT = 160;

/** `Sandbox: cat(123) deny(1) file-read-data /path` with the tag on the next line. */
const LINE = /^Sandbox: (.+?)\(\d+\) deny\(\d+\) (\S+)(?: (.*))?$/;

/** What the CLI and every program do at their start and do without: not worth telling anyone. */
const ROUTINE: readonly RegExp[] = [
  /^file-write\S* .*\/\.claude(\/|\.json|$)/,
  /^file-write\S* .*\/(Library\/)?Caches(\/|$)/,
  /^file-write\S* .*\/xcrun_db-/,
  /^mach-lookup com\.apple\.(lsd|analyticsd|cfprefsd|CoreServices\.coreservicesd|distributed_notifications|DiskArbitration)/,
  /^(ipc-posix-shm|user-preference|iokit|sysctl)/,
];

function plain(program: string, operation: string, target: string): { readonly what: string; readonly serious: boolean } | undefined {
  const line = `${operation} ${target}`;
  if (ROUTINE.some((r) => r.test(line))) return undefined;
  // Node asks this at every start (its process title); `open` asks it to start an app.
  if (/^mach-lookup com\.apple\.coreservices\.launchservicesd/.test(line) && program !== "open") return undefined;
  if (/^mach-lookup com\.apple\.(SecurityServer|securityd|security\.)/.test(line)) {
    // The CLI looks for a sign-in of its own at every start, itself and through `security`, and the two can't be told
    // from a command that does the same. So it is written down, and the owner is not alarmed at every session.
    return program === "claude" ? undefined : { what: "asked the Mac's Keychain (Claude itself does this at every start)", serious: program !== "security" };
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

/** The refusals in `text` (`log stream --style ndjson`) that carry `tag`, the serious ones first. */
export function refusalsFrom(text: string, tag: string): FenceRefusal[] {
  const found = new Map<string, FenceRefusal>();
  for (const row of text.split("\n")) {
    let message: unknown;
    try {
      message = (JSON.parse(row) as { eventMessage?: unknown }).eventMessage;
    } catch {
      continue;
    }
    if (typeof message !== "string") continue;
    const [first = "", ...rest] = message.split("\n");
    if (!rest.some((l) => l.trim() === tag)) continue;
    const m = LINE.exec(first);
    if (m === null) continue;
    const program = (m[1] as string).replace(/[^\x20-\x7e]/g, "?").slice(0, 40);
    const said = plain(program, m[2] as string, (m[3] ?? "").replace(/[^\x20-\x7e]/g, "?"));
    if (said === undefined) continue;
    const what = said.what.slice(0, MAX_WHAT);
    const key = `${program}\n${what}`;
    found.set(key, { program, what, serious: said.serious, count: (found.get(key)?.count ?? 0) + 1 });
  }
  return [...found.values()].sort((a, b) => Number(b.serious) - Number(a.serious)).slice(0, MAX_REFUSALS);
}
