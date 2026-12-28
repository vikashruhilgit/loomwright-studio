// The kernel's sentences name the computer the owner sits at. The Mac's own wording is pinned by every other test, which
// run on a Mac stand-in and are unchanged; here: some sentences on Windows, the rules that are the Mac's only, and a
// guard that no sentence names the Keychain, macOS or the Mac by hand.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workspaceProblem } from "../src/agents/settings.js";
import { createApiKeyProvider } from "../src/auth/api-key.js";
import { createCliLoginProvider } from "../src/auth/cli-login.js";
import { readMachine } from "../src/detect/machine.js";
import { storeBotToken } from "../src/gateway/telegram/token.js";
import { powerAlertText } from "../src/health/power-watch.js";
import { useHost } from "../src/host/current.js";
import type { Computer, Host } from "../src/host/types.js";
import { WORDS_FOR, words } from "../src/host/words.js";
import { notifyTool } from "../src/notifications/tool.js";
import { isProtectedPath } from "../src/protected-paths.js";
import { standInHost } from "./host-stand-in.js";

let before: Host | undefined;
beforeEach(() => {
  before = useHost(undefined);
});
afterEach(() => {
  useHost(before);
});
const on = (computer: Computer): void => void useHost({ ...standInHost(), computer });

/** The message `run` throws. */
function thrown(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    return (err as Error).message;
  }
  return "";
}

describe("the word list", () => {
  it("the Mac's words are the ones its sentences always had, also before a host is picked", () => {
    expect(WORDS_FOR.mac).toEqual({ computer: "Mac", system: "macOS", keyStore: "Keychain" });
    expect(words()).toBe(WORDS_FOR.mac);
  });

  it("says the same words as the app's list", () => {
    const app = readFileSync(join(import.meta.dirname, "../../app/src/platform/words.ts"), "utf8");
    const saidByApp = (computer: Computer): string => app.slice(app.indexOf(`  ${computer}: {`)).split("\n  },")[0] ?? "";
    for (const computer of ["mac", "windows"] as const) {
      for (const [name, word] of Object.entries(WORDS_FOR[computer])) expect(saidByApp(computer)).toContain(`${name}: "${word}"`);
    }
  });

  it("the same sentences on each computer", () => {
    const nothing = { read: () => undefined };
    const forgets = { reader: nothing, writer: { add: () => undefined }, deleter: { delete: () => false } };
    const battery = { plugged_in: false, battery_percent: 35, minutes_left: null, lid_closed: false } as Parameters<typeof powerAlertText>[1];
    const read = (): string[] => [
      createCliLoginProvider().account,
      thrown(() => createApiKeyProvider({ keychain: nothing }).buildEnv({})).replace(/item ".*"/, "item"),
      thrown(() => storeBotToken(forgets, `123456789:${"A".repeat(35)}`)),
      powerAlertText("unplugged", battery, null).title,
      powerAlertText("slept", battery, null).title,
      /a native \w+ notification/.exec(notifyTool.description)?.[0] ?? "",
    ];
    on("mac");
    expect(read()).toEqual([
      "CLI login on this Mac",
      'auth provider "api-key": Keychain item not found',
      "the Keychain did not keep the token",
      "Plug in the Mac",
      "Plug in the Mac and keep the lid open",
      "a native macOS notification",
    ]);
    on("windows");
    expect(read()).toEqual([
      "CLI login on this PC",
      'auth provider "api-key": key store item not found',
      "the key store did not keep the token",
      "Plug in the PC",
      "Plug in the PC and keep the lid open",
      "a native Windows notification",
    ]);
  });
});

describe("the Mac's own rules", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "studio-words-"));
    mkdirSync(join(home, "Documents", "shop"), { recursive: true });
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("a repo in ~/Documents is refused on the Mac and accepted on Windows, where nothing closes that folder", () => {
    const repo = join(home, "Documents", "shop");
    const data = join(home, "data");
    on("mac");
    expect(isProtectedPath(repo, home)).toBe(true);
    expect(workspaceProblem(repo, data, home)).toContain("is inside a macOS-protected folder (~/Documents, ");
    on("windows");
    expect(isProtectedPath(repo, home)).toBe(false);
    expect(workspaceProblem(repo, data, home)).toBeUndefined();
    // The data folder stays closed on every computer.
    expect(workspaceProblem(data, data, home)).toContain("is the data dir or inside it");
  });

  it("the machine's reading looks for Mac apps on the Mac only, and doesn't call them missing on Windows", async () => {
    const asked: string[] = [];
    const read = () =>
      readMachine({ home, baseEnv: { HOME: home }, shell: "/bin/sh", run: async () => ({ code: 0, stdout: "", timedOut: false }), fs: { exists: (p) => (asked.push(p), false), readText: () => undefined } });
    on("mac");
    const mac = await read();
    expect(mac.apps.map((a) => a.id)).toContain("slack");
    expect(mac.mcp_servers.map((m) => m.source)).toContain("claude-desktop");
    expect(asked).toContain("/Applications/Slack.app");
    asked.length = 0;
    on("windows");
    const windows = await read();
    expect(windows.apps).toEqual([]);
    expect(windows.mcp_servers.map((m) => m.source)).toEqual(["claude-cli", "cursor", "gemini"]);
    expect(windows.clis).toEqual(mac.clis);
    expect(asked.filter((p) => p.startsWith("/Applications"))).toEqual([]);
  });
});

describe("every sentence takes these words from the list", () => {
  const SRC = join(import.meta.dirname, "../src");
  /** Files whose sentences are read on the Mac only, or that another change owns. */
  const NOT_HERE: readonly string[] = [
    "host/words.ts",
    // The Mac's own programs, started by no other host.
    "auth/keychain.ts",
    "notifications/notifier.ts",
    "service/",
    // The `studio` command has a host on the Mac only, and voice is on the Mac only (D238).
    "cli/",
    "brain/spoken.ts",
    // Sessions and the fence get theirs with Windows' second user.
    "sessions/",
    "fence/",
    // Its sentences with these words are about the Trash, Xcode and the Mac's own folders: offered on the Mac only.
    "health/disk/caches.ts",
  ];
  const BY_HAND = /\b(?:Keychain|Finder|macOS|System Settings|Mac)\b/;
  /** The protected folders are the Mac's, so their refusals are never said elsewhere. */
  const PROTECTED = /macOS-protected|macOS protects|macOS blocks/;
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
  /** The code without its comments, line for line. */
  const code = (text: string): string[] => text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, "")).replace(/(^|\s)\/\/.*$/gm, "$1").split("\n");
  const byHand = (line: string): boolean => BY_HAND.test(line) && !PROTECTED.test(line);

  it("no sentence says Keychain, Finder, macOS, System Settings or Mac by hand", () => {
    const found = sources(SRC).flatMap((f) => {
      const name = relative(SRC, f);
      if (NOT_HERE.some((x) => name.startsWith(x))) return [];
      return code(readFileSync(f, "utf8")).flatMap((line, i) => (byHand(line) ? [`${name}:${i + 1}: ${line.trim().slice(0, 140)}`] : []));
    });
    expect(found).toEqual([]);
  });

  it("the guard sees a word in a sentence, and not a comment or a name in the code", () => {
    expect(code("message: `kept in this Mac's Keychain`").some(byHand)).toBe(true);
    expect(code("  // kept in the Keychain\n/* on macOS */ throw new KeychainError(service)").some(byHand)).toBe(false);
  });
});
