// @vitest-environment jsdom
// One list of words for both computers. The Mac's own wording is pinned by every screen's tests, which are unchanged; here:
// the Mac's list word for word, some screens read on Windows, the last part of a path, and a guard that no screen names
// the Keychain, Finder, macOS, System Settings or the Mac by hand.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioPlatform } from "../api/contract";
import { lastPart } from "./paths";
import { WORDS_FOR } from "./words";

/** The words are read when a module loads, as in the window: load `path` afresh on that computer. */
async function on<T>(name: StudioPlatform, load: () => Promise<T>): Promise<T> {
  vi.stubGlobal("api", { platform: name });
  vi.resetModules();
  return load();
}

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("the word list", () => {
  it("the Mac's words are the ones its screens always had", async () => {
    expect(WORDS_FOR.mac).toEqual({
      computer: "Mac",
      system: "macOS",
      keyStore: "Keychain",
      files: "Finder",
      settingsApp: "System Settings",
      loginItems: "General, Login Items",
      statusArea: "Menu bar",
      talkNeeds: "It needs a Mac with Apple silicon and macOS 26 or later, which turn speech into words on the Mac itself.",
      memoryNote: " On macOS, free memory is misleading: the OS's pressure level is the measure.",
    });
    expect((await import("./words")).WORDS).toEqual(WORDS_FOR.mac);
  });

  it("Windows names nothing that is only on a Mac", () => {
    expect(Object.values(WORDS_FOR.windows).join("\n")).not.toMatch(/Mac|macOS|Keychain|Finder|System Settings|Apple/);
  });

  it("the same sentences on each computer", async () => {
    const read = async (): Promise<readonly (string | undefined)[]> => {
      const settings = await import("../screens/settings/model");
      const { placeName } = await import("../shell/place-name");
      return [
        settings.LOGIN_DESCRIPTION,
        settings.loginNote({ enabled: false, status: "requires-approval" }, false),
        settings.healthView({ status: "missing" } as never).note,
        placeName("#/settings/mac"),
      ];
    };
    expect(await on("mac", read)).toEqual([
      "Open Studio when you log in to this Mac.",
      "Needs your approval: allow Loomwright Studio in System Settings, General, Login Items.",
      "no token in the Keychain item",
      "This Mac settings",
    ]);
    expect(await on("windows", read)).toEqual([
      "Open Studio when you log in to this PC.",
      "Needs your approval: allow Loomwright Studio in Windows Settings, Apps, Startup.",
      "no token in the key store item",
      "This PC settings",
    ]);
  });
});

describe("the last part of a path", () => {
  it("divides at / on the Mac, where a folder's name may hold a \\", () => {
    vi.stubGlobal("api", { platform: "mac" });
    expect(["/work/shop", "/work/shop/", "acme/shop", "shop", "/work/a\\b", "/", ""].map(lastPart)).toEqual(["shop", "shop", "shop", "shop", "a\\b", undefined, undefined]);
  });

  it("divides at / and \\ on Windows", () => {
    vi.stubGlobal("api", { platform: "windows" });
    expect(["C:\\work\\shop", "C:\\work\\shop\\", "/home/studio/shop", "acme/shop"].map(lastPart)).toEqual(["shop", "shop", "shop", "shop"]);
  });
});

describe("every screen takes these words from the list", () => {
  const SRC = join(import.meta.dirname, "..");
  /** The first start on a Mac (D344), which no other computer has. */
  const MAC_ONLY = join(SRC, "screens", "mac-setup");
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return path === import.meta.dirname || path === MAC_ONLY ? [] : sources(path);
      return /\.tsx?$/.test(e.name) && !/\.(test|states)\.tsx?$|gallery\.tsx$|fixtures?\.tsx?$/.test(e.name) ? [path] : [];
    });
  const BY_HAND = /\b(?:Keychain|Finder|macOS|System Settings|Mac)\b/;
  /** The code without its comments, line for line. */
  const code = (text: string): string[] => text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, "")).replace(/(^|\s)\/\/.*$/gm, "$1").split("\n");

  it("no screen says Keychain, Finder, macOS, System Settings or Mac by hand", () => {
    const found = sources(SRC).flatMap((f) => code(readFileSync(f, "utf8")).flatMap((line, i) => (BY_HAND.test(line) ? [`${relative(SRC, f)}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])));
    expect(found).toEqual([]);
  });

  it("the guard sees a word in a sentence, and not a comment or a name in the code", () => {
    expect(code("Reveal in Finder").some((l) => BY_HAND.test(l))).toBe(true);
    expect(code("note: \"kept in this Mac's Keychain\"").some((l) => BY_HAND.test(l))).toBe(true);
    expect(code("  // kept in the Keychain\n/* on macOS */ mcpKeychainItem(kind)").some((l) => BY_HAND.test(l))).toBe(false);
  });
});
