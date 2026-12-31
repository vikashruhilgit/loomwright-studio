// D317: the owner's press on Update Loomwright as the yes to its own files. Loomwright's review and approve are stand-ins;
// the published version is read by the real git from a made-up repository in a throwaway folder. Nothing leaves this computer.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPluginUpdate, resetPluginUpdateForTests } from "../src/loomwright/plugin-update.js";
import type { PluginUpdateDeps, UpdateStartedBy } from "../src/loomwright/plugin-update.js";
import { LOOMWRIGHT_URL, PUBLISHED_DIR, publishedHash } from "../src/loomwright/published-release.js";
import { pastApprovals } from "../src/loomwright/setup-first.js";
import { APPROVED_SETUP_FILE, registerSetupReviews } from "../src/loomwright/setup-review.js";
import { approveUpdate } from "../src/loomwright/update-approval.js";
import type { UpdateYesDeps } from "../src/loomwright/update-approval.js";
import { PROTECTED_DATA_DIRS } from "../src/sessions/policy.js";
import { Store } from "../src/store/store.js";

const ID = "b".repeat(64);
const HASH = "d".repeat(64);
const COMMIT = "a".repeat(40);
const AT = new Date("2026-12-31T09:00:00.000Z");
const UPDATE = { started_at: AT.toISOString(), before: "19.5.2", after: "19.6.0" };

let tmp: string;
let store: Store;
let calls: string[];
let changes: Record<string, unknown>[];
let review: Record<string, unknown>;
let approve: { code: number; stdout: string } | { problem: "timeout" };
let unregister: () => void;

const line = (text: string) => ({ text, masked: [] });
const base = { cannot_approve: null, source: null, not_shown: null, refuses_run: true, added: null, removed: null, lines_added: 1, lines_removed: 0, lines_omitted: 0 };
const plugin = (over: Record<string, unknown> = {}) => ({ ...base, kind: "plugin", scope: "global", name: "loomwright@atelier", label: "loomwright@atelier", change: "changed", added: [line("version: 19.6.0"), line("install_path: /x"), line(`content_hash: ${HASH}`)], removed: [line("version: 19.5.2")], ...over });
const file = (scope = "plugin:loomwright@atelier", over: Record<string, unknown> = {}) => ({ ...base, kind: "instruction", scope, name: "commands/a.md", label: "commands/a.md", change: "changed", entry: "file", added: [line("x")], removed: [], ...over });

const yes = (over: Partial<UpdateYesDeps> = {}): UpdateYesDeps => ({ store, now: () => AT, installedPluginsPath: join(tmp, "installed_plugins.json"), knownMarketplacesPath: join(tmp, "known_marketplaces.json"), published: async () => HASH, ...over });
const approves = (): string[] => calls.filter((c) => c.startsWith("approve"));

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-d317-up-")));
  mkdirSync(join(tmp, "home", dirname(APPROVED_SETUP_FILE)), { recursive: true });
  writeFileSync(join(tmp, "home", APPROVED_SETUP_FILE), "{}");
  mkdirSync(join(tmp, "loomwright", "scripts"), { recursive: true });
  writeFileSync(join(tmp, "loomwright", "scripts", "config-integrity.sh"), "");
  writeFileSync(join(tmp, "known_marketplaces.json"), JSON.stringify({ atelier: { source: { source: "git", url: LOOMWRIGHT_URL } } }));
  writeFileSync(join(tmp, "installed_plugins.json"), JSON.stringify({ plugins: { "loomwright@atelier": [{ scope: "user", version: "19.6.0", installPath: "/x", gitCommitSha: COMMIT }] } }));
  store = new Store({ dataDir: join(tmp, "data") });
  calls = [];
  changes = [plugin(), file()];
  review = {};
  approve = { code: 0, stdout: JSON.stringify({ schema_version: 1, status: "approved", review_id: ID, cannot_approve: [] }) };
  unregister = registerSetupReviews({
    store,
    now: () => AT,
    installOf: () => join(tmp, "loomwright"),
    projects: () => [],
    platform: "darwin",
    baseEnv: { HOME: join(tmp, "home") },
    run: async (_s, args) => {
      calls.push(args.join(" "));
      if (args[0] === "approve") return approve;
      const doc = { schema_version: 1, status: changes.length > 0 ? "changes" : "none", review_id: ID, can_approve: changes.length > 0, lines: "shown", approved_file: "present", changes, counts: { changes: changes.length, cannot_approve: changes.filter((c) => c.cannot_approve !== null).length, first_approval: 0, via_git: 0 }, unreadable: [], ...review };
      return { code: 0, stdout: JSON.stringify(doc) };
    },
  });
});
afterEach(() => {
  unregister();
  resetPluginUpdateForTests(store);
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("an update's own files", () => {
  it("are approved at the fingerprint they were checked in, and the list says so", async () => {
    expect(await approveUpdate(yes(), UPDATE)).toEqual({ outcome: "recorded" });
    expect(approves()).toEqual([expect.stringContaining(`--expect ${ID} --project ${join(store.dataDir, "loomwright-state", "setup-review")}`)]);
    expect(pastApprovals(store)).toEqual([{ at: AT.toISOString(), how: "update", version: "19.6.0", places: [{ workspace_id: null, project: null, lane: null, changes: 2, partly: false }] }]);
  });

  it("nothing is read while the check is off, and nothing is approved when nothing differs", async () => {
    changes = [];
    expect(await approveUpdate(yes(), UPDATE)).toBeNull();
    rmSync(join(tmp, "home", APPROVED_SETUP_FILE));
    calls = [];
    expect(await approveUpdate(yes(), UPDATE)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("turned off while the update was looked at: nothing is approved and nothing asks (D334)", async () => {
    const off = (): void => rmSync(join(tmp, "home", APPROVED_SETUP_FILE), { force: true });
    expect(await approveUpdate(yes({ published: async () => (off(), HASH) }), UPDATE)).toBeNull();
    writeFileSync(join(tmp, "home", APPROVED_SETUP_FILE), "{}");
    review = { approved_file: "absent" };
    expect(await approveUpdate(yes(), UPDATE)).toBeNull();
    expect(approves()).toEqual([]);
    expect(pastApprovals(store)).toEqual([]);
  });

  it("anything else that changed asks for all of it", async () => {
    const others: Record<string, unknown>[][] = [
      [plugin(), file("user:claude")],
      [plugin(), file("plugin:other@atelier")],
      [plugin(), plugin({ name: "other@atelier" })],
      [plugin(), { ...file(), kind: "hook", scope: "global" }],
      [plugin(), { ...file(), kind: "marketplace", scope: "global", name: "atelier" }],
      [file()],
      [plugin({ change: "new" })],
      [plugin({ scope: "repo" })],
      [plugin({ added: [line("version: 19.6.0")] })],
      [plugin({ added: [line(`content_hash: ${HASH}`), line(`content_hash: ${"e".repeat(64)}`)] })],
      [plugin(), file("plugin:loomwright@atelier", { cannot_approve: "link" })],
    ];
    for (const c of others) {
      changes = c;
      expect(await approveUpdate(yes(), UPDATE), JSON.stringify(c.map((x) => [x.kind, x.scope, x.name, x.change]))).toEqual({ outcome: "asks", why: "other" });
    }
    expect(approves()).toEqual([]);
    expect(pastApprovals(store)).toEqual([]);
  });

  it("files that are not proven to be the published ones ask", async () => {
    const unproven = { outcome: "asks", why: "unproven" };
    expect(await approveUpdate(yes({ published: async () => "e".repeat(64) }), UPDATE)).toEqual(unproven);
    expect(await approveUpdate(yes({ published: () => Promise.reject(new Error("offline")) }), UPDATE)).toEqual(unproven);
    for (const before of ["19.6.0", "20.0.0", null]) expect(await approveUpdate(yes(), { ...UPDATE, before }), String(before)).toEqual(unproven);
    writeFileSync(join(tmp, "known_marketplaces.json"), JSON.stringify({ atelier: { source: { source: "git", url: "https://github.com/someone/loomwright.git" } } }));
    expect(await approveUpdate(yes(), UPDATE)).toEqual(unproven);
    writeFileSync(join(tmp, "known_marketplaces.json"), JSON.stringify({ atelier: { source: { source: "github", repo: "vikashruhilgit/loomwright" } } }));
    expect(await approveUpdate(yes(), UPDATE)).toEqual({ outcome: "recorded" });
  });

  it("a refused or unanswered approve, an unreadable setup or plugin list, asks, and is not in the list", async () => {
    approve = { code: 1, stdout: JSON.stringify({ schema_version: 1, status: "refused", why: "review_moved", review_id: ID, cannot_approve: [] }) };
    expect(await approveUpdate(yes(), UPDATE)).toEqual({ outcome: "asks", why: "not_recorded" });
    approve = { problem: "timeout" };
    expect(await approveUpdate(yes(), UPDATE)).toEqual({ outcome: "asks", why: "not_recorded" });
    const asked = approves().length;
    review = { schema_version: 2 };
    expect(await approveUpdate(yes(), UPDATE)).toEqual({ outcome: "asks", why: "not_recorded" });
    review = {};
    writeFileSync(join(tmp, "installed_plugins.json"), "not json");
    expect(await approveUpdate(yes(), UPDATE)).toEqual({ outcome: "asks", why: "unproven" });
    expect(approves()).toHaveLength(asked);
    expect(pastApprovals(store)).toEqual([]);
  });
});

describe("the update itself", () => {
  const update = async (by: UpdateStartedBy, approveIt: PluginUpdateDeps["approveUpdate"]) => {
    const installed = join(tmp, "i.json");
    const market = join(tmp, "m.json");
    const write = (v: string): void => writeFileSync(installed, JSON.stringify({ plugins: { "loomwright@atelier": [{ scope: "user", version: v }] } }));
    write("19.5.2");
    writeFileSync(market, JSON.stringify({ plugins: [{ name: "loomwright", version: "19.6.0" }] }));
    const started = startPluginUpdate(
      { store, now: () => AT, workspaces: () => [], env: { PATH: "/b" }, isExecutable: () => true, killSwitchEngaged: () => false, installedPluginsPath: installed, marketplacePath: market, runner: async (_f, args) => (args.includes("marketplace") || write("19.6.0"), { exit: 0, signal: null, timed_out: false, spawn_error: null, output: "" }), ...(approveIt === undefined ? {} : { approveUpdate: approveIt }) },
      { by },
    );
    if (!started.ok) throw new Error(started.error);
    return started;
  };

  it("asks for the yes after the install and before it ends, for the owner's own presses only", async () => {
    for (const by of ["owner", "hold", "unattended"] as const) {
      const seen: unknown[] = [];
      const run = await (await update(by, async (u) => (seen.push(u), { outcome: "recorded" }))).done;
      expect(run, by).toMatchObject({ state: "updated", approval: by === "unattended" ? null : { outcome: "recorded" } });
      expect(seen).toHaveLength(by === "unattended" ? 0 : 1);
      if (by !== "unattended") expect(seen[0]).toMatchObject({ before: "19.5.2", after: "19.6.0" });
    }
  });
});

describe("the published version", () => {
  let repo: string;
  const git = (...args: string[]): string => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const put = (path: string, text: string): void => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const commit = (): string => (git("add", "-A"), git("commit", "-qm", "x"), git("rev-parse", "HEAD"));
  const hash = (sha: string, version = "19.6.0"): Promise<string> => publishedHash({ dataDir: store.dataDir, commit: sha, version, url: `file://${repo}`, allowProtocol: "file" });
  beforeEach(() => {
    repo = join(tmp, "repo");
    mkdirSync(repo);
    git("init", "-q", "-b", "main");
    put("README.md", "outside the plugin");
    put("loomwright/.claude-plugin/plugin.json", '{"version":"19.6.0"}');
    put("loomwright/b/é.md", "two\n");
    put("loomwright/B.md", "one\n");
  });

  it("is hashed as Loomwright hashes an installed folder, and leaves nothing behind", async () => {
    const sha = commit();
    const h = (t: string): string => createHash("sha256").update(t).digest("hex");
    const lines = [`${h('{"version":"19.6.0"}')}  .claude-plugin/plugin.json\n`, `${h("two\n")}  b/é.md\n`, `${h("one\n")}  B.md\n`].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    expect(await hash(sha)).toBe(h(lines.join("")));
    expect(readdirSync(join(store.dataDir, PUBLISHED_DIR))).toEqual([]);
  });

  it("is fetched into a folder that no session can write", () => {
    const [top] = PUBLISHED_DIR.split("/") as [string];
    expect(PROTECTED_DATA_DIRS).toContain(top);
    const shared = /^SHARED="([^"]+)"$/m.exec(readFileSync(new URL("../../windows/linux/files/opt/studio/views", import.meta.url), "utf8"))?.[1]?.split(" ");
    expect(shared).toContain("loomwright-state");
    expect(shared).not.toContain(top);
  });

  it("ends the whole fetch at the time limit, and clears what a stopped kernel left", async () => {
    const open = new Set<Socket>();
    const server = createServer((s) => void (open.add(s), s.resume(), s.on("close", () => open.delete(s)), s.on("error", () => undefined)));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const old = join(store.dataDir, PUBLISHED_DIR, "published-old");
    mkdirSync(old, { recursive: true });
    utimesSync(old, 1, 1);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.git`;
    await expect(publishedHash({ dataDir: store.dataDir, commit: COMMIT, version: "19.6.0", url, allowProtocol: "http", fetchTimeoutMs: 1_500 })).rejects.toThrow("git_failed");
    await vi.waitFor(() => expect(open.size).toBe(0), 5_000);
    expect(readdirSync(join(store.dataDir, PUBLISHED_DIR))).toEqual([]);
    await new Promise((r) => server.close(r));
  });

  it("isn't there for a commit off main, another version, or anything but plain files", async () => {
    const sha = commit();
    await expect(hash(sha, "19.7.0")).rejects.toThrow("other_version");
    await expect(hash("--upload-pack=x")).rejects.toThrow("no_commit");
    git("checkout", "-qb", "side");
    put("loomwright/B.md", "other\n");
    const side = commit();
    git("checkout", "-q", "main");
    await expect(hash(side)).rejects.toThrow();
    symlinkSync("B.md", join(repo, "loomwright", "link"));
    await expect(hash(commit())).rejects.toThrow("not_plain_files");
    expect(readdirSync(join(store.dataDir, PUBLISHED_DIR))).toEqual([]);
  });
});
