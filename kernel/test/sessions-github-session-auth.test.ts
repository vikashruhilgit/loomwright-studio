// Phase 8 item 04: the GitHub token a live, write-granted session holds. Driven
// through the real `SessionManager` over the fake spawner/query in
// session-fakes.ts: no network, no real `gh`, never the real SDK. The token
// lives in a 0600 file in a 0700 per-session directory (`GH_CONFIG_DIR/hosts.yml`
// for `gh`, an env-scoped credential helper for git), never in `GH_TOKEN`; a
// re-mint rewrites both before the token expires; the directory goes with the
// session; a mint that cannot happen refuses the session `github_token_unavailable`.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engageKillSwitch } from "../src/api/kill-switch.js";
import { decideApproval } from "../src/approvals/index.js";
import { stripCredentialEnv } from "../src/auth/credential-env.js";
import { agentSettingsPath } from "../src/agents/index.js";
import type { ConnectorKind } from "../src/integrations/index.js";
import { githubWriteFor } from "../src/kernel.js";
import { GITHUB_TOKEN_HOLDER_RECHECK_MS, GITHUB_TOKEN_REMINT_MARGIN_MS, GITHUB_TOKEN_REMINT_RETRY_MS, GithubTokenUnavailableError, githubSessionEnv } from "../src/sessions/github-session-auth.js";
import type { SessionTokenMint, SessionTokenMintResult } from "../src/sessions/github-session-auth.js";
import { GITHUB_SESSION_ENV_NAMES, isKernelSessionEnvVar } from "../src/sessions/kernel-env.js";
import { GITHUB_CLI_DENY_REASON } from "../src/sessions/draft-mode.js";
import { SessionError, SessionManager, envTailHolds, envTailsFromPs, pidsHoldingEnv } from "../src/sessions/index.js";
import type { AdmissionDecision, AdmissionRequest, ProcessTable, ToolPolicy } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { count, events } from "./loop-helpers.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

type Decision = { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };

const NOW0 = new Date("2026-11-03T10:00:00.000Z");
const HOUR = 3_600_000;
const REPOS = ["vikashruhilgit/studio-sandbox", "vikashruhilgit/other"];
const LIVE_POLICY: ToolPolicy = { allowedTools: [], allowedBashPrefixes: ["gh", "git push"] };

let tmp: string;
let pluginDir: string;
let home: string;
const stores: Store[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-ghsession-"));
  pluginDir = makePluginDir(tmp);
  home = join(tmp, "home");
  mkdirSync(home);
});

afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** A minter that answers from `script(n)` (n counts calls) and remembers the repos it was asked for. */
function minter(script?: (n: number, now: Date) => SessionTokenMintResult | Promise<SessionTokenMintResult>, clock?: { at: Date }) {
  const asked: (readonly string[])[] = [];
  const fn: SessionTokenMint = (repos) => {
    const n = asked.length;
    asked.push([...repos]);
    const at = clock?.at ?? NOW0;
    return script !== undefined ? script(n, at) : { ok: true, token: `ghs_token${n}abcdefgh`, expires_at: new Date(at.getTime() + HOUR).toISOString() };
  };
  return { fn, asked };
}

interface Options {
  readonly mint?: SessionTokenMint | null;
  readonly write?: boolean;
  readonly connectors?: readonly ConnectorKind[];
  readonly baseEnv?: Record<string, string>;
  /** The manager's clock; share it with the minter so an expiry is measured on the same one. */
  readonly clock?: { at: Date };
  /** The manager's admission check. */
  readonly admission?: (request: AdmissionRequest) => AdmissionDecision;
  /** D88: the holder probe (none: an ended session's directory goes at once). */
  readonly holders?: (ghDir: string) => Promise<readonly number[]>;
  /** D88: the manager's process snapshot (none: no tool-group tracking). */
  readonly snapshot?: () => Promise<ProcessTable>;
  /** The data dir, to stand up a second manager on the first one's data (a kernel restart). */
  readonly dataDir?: string;
}

function setup(o: Options = {}) {
  const store = new Store({ dataDir: o.dataDir ?? join(tmp, `data-${stores.length}`) });
  stores.push(store);
  const fakes = fakeSessions();
  const clock = o.clock ?? { at: NOW0 };
  /** The re-mint timers: a callback and the delay it was armed with, run by the test (`fired` once it ran). */
  const timers: { fn: () => void; ms: number; cancelled: boolean; fired: boolean }[] = [];
  const schedule = (fn: () => void, ms: number) => {
    if (ms < 10_000) {
      const t = setImmediate(fn);
      return () => clearImmediate(t);
    }
    const timer = {
      fn: () => {
        timer.fired = true;
        fn();
      },
      ms,
      cancelled: false,
      fired: false,
    };
    timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  const mint = o.mint === undefined ? minter(undefined, clock).fn : (o.mint ?? undefined);
  const manager = new SessionManager(
    {
      store,
      authProvider: stubProvider({ buildEnv: (base) => stripCredentialEnv(base) }),
      loomwrightPath: pluginDir,
      stopGraceMs: 10,
      baseEnv: o.baseEnv ?? { PATH: "/usr/bin", GH_TOKEN: "gho_ownerstoredlogin", GITHUB_TOKEN: "gho_ownerother" },
      connectorsFor: () => o.connectors ?? ["github"],
      githubWriteFor: () => o.write ?? true,
      ...(o.admission === undefined ? {} : { admission: o.admission }),
      ...(mint === undefined ? {} : { sessionTokenMint: mint }),
    },
    { ...fakes.deps, homeDir: home, now: () => clock.at, schedule, ...(o.holders === undefined ? {} : { githubTokenHolders: o.holders }), ...(o.snapshot === undefined ? {} : { snapshotProcesses: o.snapshot }) },
  );
  /** A playbook of agent wright (live by default), with a poll trigger naming `repos` unless `repos` is null. */
  const playbook = (mode: "draft" | "live" = "live", repos: readonly string[] | null = REPOS): number => {
    const slug = `pb${count(store, "SELECT count(*) FROM playbooks")}`;
    const id = Number(
      store.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, version, mode) VALUES (?, ?, 'wright', 'Ship', 1, ?)").run(slug, slug, mode).lastInsertRowid,
    );
    if (repos !== null) {
      const spec = JSON.stringify({ source: "github.pulls", repos, filters: {}, interval_seconds: 300 });
      store
        .prepare("INSERT INTO triggers (owning_agent, playbook, kind, spec_json, action, action_payload, created_by) VALUES ('wright', ?, 'poll', ?, 'wake_agent', '{}', 'owner')")
        .run(slug, spec);
    }
    return id;
  };
  const start = (pb: number | undefined, extra: { dryRun?: boolean; agent?: string; policy?: ToolPolicy } = {}) =>
    manager.startSession(
      startParams(tmp, { policy: { ...(extra.policy ?? LIVE_POLICY), ownerGrants: true }, ...(extra.dryRun === undefined ? {} : { dryRun: extra.dryRun }), ...(extra.agent === undefined ? {} : { agent: extra.agent }), ...(pb === undefined ? {} : { playbook: pb, playbookVersion: 1 }) }),
    );
  const envOf = (n = fakes.calls.length - 1): Record<string, string | undefined> => fakes.calls[n]?.options.env ?? {};
  const gateOf = (n = fakes.calls.length - 1) => {
    const hook = fakes.calls[n]?.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
    return async (command: string): Promise<Decision> => {
      const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput;
      return ((await hook(input, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: Decision }).hookSpecificOutput;
    };
  };
  const dirOf = (id: number) => join(store.dataDir, "session-github", `session-${id}`);
  const decisions = () => events(store, "tool_decision").map((e) => e.payload);
  const refusals = () => events(store, "session_refused");
  return { store, manager, fakes, clock, timers, playbook, start, envOf, gateOf, dirOf, decisions, refusals };
}

const flushAll = async () => {
  for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r));
};

/** A stand-in CLI's successful result; pushed after the default `system/init`, then the stream ends and the row completes. */
const success = (text: string): SDKMessage => ({ type: "result", subtype: "success", is_error: false, result: text, modelUsage: {} }) as unknown as SDKMessage;

const tokenOf = (dir: string) => readFileSync(join(dir, "token"), "utf8");
const hostsOf = (dir: string) => readFileSync(join(dir, "gh", "hosts.yml"), "utf8");
const mode = (path: string) => statSync(path).mode & 0o777;

/** Run the session's git credential helper the way git does, for `host`. */
function helperPrints(env: Record<string, string | undefined>, host: string): string {
  const value = env["GIT_CONFIG_VALUE_1"] as string;
  expect(value.startsWith("!")).toBe(true);
  return execFileSync("sh", ["-c", `${value.slice(1)} get`], { input: `protocol=https\nhost=${host}\n\n`, encoding: "utf8" });
}

describe("a live, write-granted session's token (AC2)", () => {
  it("gets GH_CONFIG_DIR, an env-scoped git credential helper and no terminal prompt, and never GH_TOKEN", async () => {
    const m = minter();
    const t = setup({ mint: m.fn });
    const h = await t.start(t.playbook());
    const env = t.envOf();
    const dir = t.dirOf(h.id);
    expect(m.asked).toEqual([REPOS]);
    expect(env["GH_CONFIG_DIR"]).toBe(join(dir, "gh"));
    expect(env["GIT_TERMINAL_PROMPT"]).toBe("0");
    expect(env["GIT_CONFIG_COUNT"]).toBe("2");
    expect([env["GIT_CONFIG_KEY_0"], env["GIT_CONFIG_VALUE_0"], env["GIT_CONFIG_KEY_1"]]).toEqual(["credential.helper", "", "credential.helper"]);
    // The owner's stored logins and inherited tokens never reach it.
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]) expect(env, name).not.toHaveProperty(name);
    // The kernel's tool deferral switch is still the last word.
    expect(env["ENABLE_TOOL_SEARCH"]).toBe("false");
    // The session's directory: 0700, the token and hosts.yml 0600.
    expect(tokenOf(dir)).toBe("ghs_token0abcdefgh");
    expect(hostsOf(dir)).toBe("github.com:\n    oauth_token: ghs_token0abcdefgh\n    user: x-access-token\n    git_protocol: https\n");
    expect([mode(dir), mode(join(dir, "gh")), mode(join(dir, "token")), mode(join(dir, "gh", "hosts.yml"))]).toEqual([0o700, 0o700, 0o600, 0o600]);
    expect(dir.startsWith(join(t.store.dataDir, "session-github"))).toBe(true);
    // The helper prints the token for github.com only.
    expect(helperPrints(env, "github.com")).toBe("username=x-access-token\npassword=ghs_token0abcdefgh\n");
    expect(helperPrints(env, "example.com")).toBe("");
    // Every name the kernel sets here is one a Loomwright host switch may never name.
    for (const name of Object.keys(githubSessionEnv(dir))) expect(isKernelSessionEnvVar(name), name).toBe(true);
  });

  it("a draft playbook, a dry run, a chat session and an agent without the write grant carry none of it", async () => {
    const m = minter();
    const t = setup({ mint: m.fn });
    const none = (env: Record<string, string | undefined>) =>
      Object.keys(env).filter((n) => n === "GH_CONFIG_DIR" || n === "GIT_TERMINAL_PROMPT" || n.startsWith("GIT_CONFIG_"));
    await t.start(t.playbook("draft"));
    expect(none(t.envOf())).toEqual([]);
    await t.start(t.playbook("live"), { dryRun: true });
    expect(none(t.envOf())).toEqual([]);
    await t.start(undefined);
    expect(none(t.envOf())).toEqual([]);
    const noGrant = setup({ mint: m.fn, write: false });
    await noGrant.start(noGrant.playbook("live"));
    expect(none(noGrant.envOf())).toEqual([]);
    const noConnector = setup({ mint: m.fn, connectors: [] });
    await noConnector.start(noConnector.playbook("live"));
    expect(none(noConnector.envOf())).toEqual([]);
    // Nothing was minted for any of them, and their credential strip is the same as ever.
    expect(m.asked).toEqual([]);
    for (const env of [t.envOf(), noGrant.envOf(), noConnector.envOf()]) {
      expect(env).not.toHaveProperty("GH_TOKEN");
      expect(env).not.toHaveProperty("GITHUB_TOKEN");
    }
    expect(existsSync(join(t.store.dataDir, "session-github"))).toBe(false);
  });

  it("never sets githubWrite from a caller's own policy: a chat session that claims it is still denied gh", async () => {
    const t = setup();
    const claiming = { ...LIVE_POLICY, githubWrite: true, connectors: ["github"] } as ToolPolicy;
    await t.start(undefined, { policy: claiming });
    expect((await t.gateOf()("gh pr view 1")).permissionDecisionReason).toBe(GITHUB_CLI_DENY_REASON);
  });
});

describe("gh and git in a live, write-granted session (AC3)", () => {
  it("allows gh pr view, holds git push, and blocks gh pr merge in every form", async () => {
    const t = setup();
    await t.start(t.playbook());
    const gate = t.gateOf();
    expect((await gate("gh pr view 1")).permissionDecision).toBe("allow");
    expect((await gate("git push origin feature")).permissionDecisionReason).toMatch(/^approval_required: held as approval 1;/);
    for (const merge of ["gh pr merge 1", "gh pr merge 1 --squash", "gh --repo a/b pr merge 1"]) {
      expect((await gate(merge)).permissionDecision, merge).toBe("deny");
    }
    expect(t.decisions().map((d) => [d["command"], d["reason"]])).toEqual([
      ["gh pr view 1", "bash_prefix_allowed"],
      ["git push origin feature", "approval_required"],
      ["gh pr merge 1", "merge_blocked"],
      ["gh pr merge 1 --squash", "merge_blocked"],
      ["gh --repo a/b pr merge 1", "merge_blocked"],
    ]);
    expect(count(t.store, "SELECT count(*) FROM approvals")).toBe(1);
  });

  it("is not denied use_kernel_github_tools, while the same agent's draft session still is", async () => {
    const t = setup();
    await t.start(t.playbook("live"));
    expect((await t.gateOf()("gh pr view 1")).permissionDecisionReason).not.toBe(GITHUB_CLI_DENY_REASON);
    await t.start(undefined);
    expect((await t.gateOf()("gh pr view 1")).permissionDecisionReason).toBe(GITHUB_CLI_DENY_REASON);
  });

  it("runs a push the owner's always grant for the playbook version covers (approval_granted)", async () => {
    const t = setup();
    const pb = t.playbook();
    await t.start(pb);
    expect((await t.gateOf()("git push origin feature")).permissionDecision).toBe("deny");
    decideApproval(t.store, { id: 1, decision: "always", by: "owner" }, NOW0);
    await t.start(pb);
    expect(await t.gateOf()("git push origin feature")).toMatchObject({ permissionDecision: "allow", permissionDecisionReason: "approval_granted" });
    expect(t.decisions().at(-1)).toMatchObject({ reason: "approval_granted" });
  });

  it("keeps the agent's never boundary ahead of everything (agent_boundary)", async () => {
    const t = setup();
    await t.start(t.playbook(), { policy: { ...LIVE_POLICY, never: ["git_push"] } });
    expect((await t.gateOf()("git push origin feature")).permissionDecision).toBe("deny");
    expect(t.decisions()).toEqual([expect.objectContaining({ reason: "agent_boundary", category: "git_push" })]);
    expect(count(t.store, "SELECT count(*) FROM approvals")).toBe(0);
  });
});

describe("github_token_unavailable (AC4)", () => {
  async function refused(t: ReturnType<typeof setup>, pb: number): Promise<SessionError> {
    const err: unknown = await t.start(pb).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SessionError);
    expect((err as SessionError).code).toBe("github_token_unavailable");
    return err as SessionError;
  }

  it("refuses with no minter wired: one session_refused event, no row, no spawn, no directory, no token env", async () => {
    const t = setup({ mint: null });
    await refused(t, t.playbook());
    expect(t.refusals().map((e) => [e.session_id, e.payload])).toEqual([[null, { reason: "github_token_unavailable", detail: "no_minter" }]]);
    expect(count(t.store, "SELECT count(*) FROM sessions")).toBe(0);
    expect(t.fakes.calls).toHaveLength(0);
    expect(existsSync(join(t.store.dataDir, "session-github"))).toBe(false);
  });

  it("refuses when the mint fails, throws, or answers a token or expiry it cannot use, naming the reason and never the token", async () => {
    const cases: [string, SessionTokenMint, RegExp][] = [
      ["failed", () => ({ ok: false, error: "repo_not_reached", message: "vikashruhilgit/other is not reached" }), /^mint_failed: repo_not_reached: vikashruhilgit\/other is not reached$/],
      ["threw", () => Promise.reject(new Error("network down")), /^mint_failed: network down$/],
      ["malformed", () => ({ ok: true, token: "ghs_bad token\nwith newline", expires_at: new Date(NOW0.getTime() + HOUR).toISOString() }), /^malformed_token$/],
      ["expiry", () => ({ ok: true, token: "ghs_validtoken1234", expires_at: "tomorrow-ish" }), /^bad_expiry$/],
    ];
    for (const [name, fn, detail] of cases) {
      const t = setup({ mint: fn });
      const err = await refused(t, t.playbook());
      const events1 = t.refusals();
      expect(events1, name).toHaveLength(1);
      expect(events1[0]?.payload["reason"], name).toBe("github_token_unavailable");
      expect(String(events1[0]?.payload["detail"]), name).toMatch(detail);
      expect(err).toBeInstanceOf(GithubTokenUnavailableError);
      expect(JSON.stringify(events(t.store))).not.toContain("ghs_validtoken1234");
      expect(count(t.store, "SELECT count(*) FROM sessions"), name).toBe(0);
      expect(t.fakes.calls, name).toHaveLength(0);
      expect(existsSync(join(t.store.dataDir, "session-github")), name).toBe(false);
    }
  });

  it("refuses a playbook whose poll trigger names no repos, or that has no poll trigger, without calling the minter", async () => {
    const m = minter();
    const t = setup({ mint: m.fn });
    await refused(t, t.playbook("live", []));
    await refused(t, t.playbook("live", null));
    expect(t.refusals().map((e) => e.payload["detail"])).toEqual(["no_repos", "no_repos"]);
    expect(m.asked).toEqual([]);
  });

  it("refuses a resume whose mint fails on the session's id, with the row unchanged; a working mint resumes it", async () => {
    let fail = false;
    const clock = { at: NOW0 };
    const m = minter((n, now) => (fail ? { ok: false, error: "needs_permissions", message: "App lacks them" } : { ok: true, token: `ghs_resume${n}abcdefgh`, expires_at: new Date(now.getTime() + HOUR).toISOString() }), clock);
    const t = setup({ mint: m.fn, clock });
    const pb = t.playbook();
    const h = await t.start(pb);
    expect(existsSync(t.dirOf(h.id))).toBe(true);
    await t.manager.stopAll({ mode: "shutdown" });
    expect(await h.done).toBe("interrupted");
    expect(existsSync(t.dirOf(h.id))).toBe(false);

    const before = t.manager.getSession(h.id);
    const callsBefore = t.fakes.calls.length;
    fail = true;
    const resume = () => t.manager.resumeSession(h.id, { permissionMode: "default", cwd: tmp, policy: LIVE_POLICY });
    await expect(resume()).rejects.toMatchObject({ code: "github_token_unavailable" });
    expect(t.manager.getSession(h.id)).toEqual(before);
    expect(t.refusals().filter((e) => e.session_id === h.id).map((e) => e.payload)).toEqual([
      { reason: "github_token_unavailable", detail: "mint_failed: needs_permissions: App lacks them" },
    ]);
    expect(t.fakes.calls).toHaveLength(callsBefore);
    expect(existsSync(t.dirOf(h.id))).toBe(false);

    fail = false;
    const resumed = await resume();
    expect(resumed.id).toBe(h.id);
    expect(t.fakes.calls).toHaveLength(callsBefore + 1);
    expect(t.envOf()["GH_CONFIG_DIR"]).toBe(join(t.dirOf(h.id), "gh"));
    expect(tokenOf(t.dirOf(h.id))).toBe("ghs_resume2abcdefgh");
    expect(t.gateOf()).toBeDefined();
    expect((await t.gateOf()("gh pr view 1")).permissionDecision).toBe("allow");
  });

  it("a second resume that raced the first one's mint is refused not_resumable, and the first one runs", async () => {
    const releases: ((r: SessionTokenMintResult) => void)[] = [];
    let first = true;
    const clock = { at: NOW0 };
    const m = minter((_n, now) => {
      if (first) {
        first = false;
        return { ok: true, token: "ghs_start0abcdefgh", expires_at: new Date(now.getTime() + HOUR).toISOString() };
      }
      return new Promise<SessionTokenMintResult>((resolve) => releases.push(resolve));
    }, clock);
    const t = setup({ mint: m.fn, clock });
    const h = await t.start(t.playbook());
    await t.manager.stopAll({ mode: "shutdown" });
    await h.done;
    const params = { permissionMode: "default", cwd: tmp, policy: LIVE_POLICY } as const;
    const a = t.manager.resumeSession(h.id, params);
    const b = t.manager.resumeSession(h.id, params);
    const settled = [a, b].map((p) => p.then(() => "resumed", (e: unknown) => (e as SessionError).code));
    await flushAll();
    expect(releases).toHaveLength(2);
    const ok = (n: number): SessionTokenMintResult => ({ ok: true, token: `ghs_resume${n}abcdefgh`, expires_at: new Date(NOW0.getTime() + HOUR).toISOString() });
    releases[0]?.(ok(1));
    await flushAll();
    releases[1]?.(ok(2));
    expect(await Promise.all(settled)).toEqual(["resumed", "not_resumable"]);
    expect(t.fakes.calls).toHaveLength(2);
    expect(tokenOf(t.dirOf(h.id))).toBe("ghs_resume1abcdefgh");
  });

  it("a token directory that cannot be written fails the start (the row ends failed, nothing is left) and a resume (still resumable)", async () => {
    const t = setup();
    const pb = t.playbook();
    // A file where the session-github directory should be: every install fails.
    writeFileSync(join(t.store.dataDir, "session-github"), "in the way");
    const failed: unknown = await t.start(pb).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(failed).toBeInstanceOf(Error);
    expect(failed).not.toBeInstanceOf(SessionError);
    expect(t.fakes.calls).toHaveLength(0);
    expect(t.manager.getSession(1)?.status).toBe("failed");
    rmSync(join(t.store.dataDir, "session-github"));

    const h = await t.start(pb);
    await t.manager.stopAll({ mode: "shutdown" });
    await h.done;
    rmSync(join(t.store.dataDir, "session-github"), { recursive: true, force: true });
    writeFileSync(join(t.store.dataDir, "session-github"), "in the way");
    await expect(t.manager.resumeSession(h.id, { permissionMode: "default", cwd: tmp, policy: LIVE_POLICY })).rejects.toThrow();
    expect(t.manager.getSession(h.id)?.status).toBe("interrupted");
    rmSync(join(t.store.dataDir, "session-github"));
    await t.manager.resumeSession(h.id, { permissionMode: "default", cwd: tmp, policy: LIVE_POLICY });
    expect(existsSync(t.dirOf(h.id))).toBe(true);
  });

  it("a resume of a draft playbook's session mints nothing and carries no token env", async () => {
    const m = minter();
    const t = setup({ mint: m.fn });
    const h = await t.start(t.playbook("draft"));
    await t.manager.stopAll({ mode: "shutdown" });
    await h.done;
    await t.manager.resumeSession(h.id, { permissionMode: "default", cwd: tmp, policy: LIVE_POLICY });
    expect(m.asked).toEqual([]);
    expect(t.envOf()).not.toHaveProperty("GH_CONFIG_DIR");
  });
});

describe("re-mint before expiry and cleanup (AC5)", () => {
  it("mints again GITHUB_TOKEN_REMINT_MARGIN_MS before expiry and rewrites the token file and hosts.yml in place, atomically", async () => {
    const clock = { at: NOW0 };
    const m = minter(undefined, clock);
    const t = setup({ mint: m.fn, clock });
    const h = await t.start(t.playbook());
    const dir = t.dirOf(h.id);
    expect(GITHUB_TOKEN_REMINT_MARGIN_MS).toBe(5 * 60_000);
    expect(t.timers.map((x) => x.ms)).toEqual([HOUR - 5 * 60_000]);
    expect(tokenOf(dir)).toBe("ghs_token0abcdefgh");

    clock.at = new Date(NOW0.getTime() + HOUR - 5 * 60_000);
    t.timers[0]?.fn();
    await flushAll();
    expect(m.asked).toEqual([REPOS, REPOS]);
    expect(tokenOf(dir)).toBe("ghs_token1abcdefgh");
    expect(hostsOf(dir)).toContain("oauth_token: ghs_token1abcdefgh\n");
    expect(readdirSync(dir).sort()).toEqual(["gh", "repos.json", "token"]);
    expect(readdirSync(join(dir, "gh"))).toEqual(["hosts.yml"]);
    expect([mode(join(dir, "token")), mode(join(dir, "gh", "hosts.yml"))]).toEqual([0o600, 0o600]);
    // The helper reads the new token without a restart, and the next re-mint is armed from the new expiry.
    expect(helperPrints(t.envOf(), "github.com")).toContain("password=ghs_token1abcdefgh");
    expect(t.timers.map((x) => x.ms)).toEqual([HOUR - 5 * 60_000, HOUR - 5 * 60_000]);
  });

  it("keeps the old token when a re-mint fails and tries again after the retry interval", async () => {
    const clock = { at: NOW0 };
    let failNext = false;
    const m = minter((n, now) => (failNext ? { ok: false, error: "rate_limited", message: "slow down" } : { ok: true, token: `ghs_token${n}abcdefgh`, expires_at: new Date(now.getTime() + HOUR).toISOString() }), clock);
    const t = setup({ mint: m.fn, clock });
    const h = await t.start(t.playbook());
    failNext = true;
    t.timers[0]?.fn();
    await flushAll();
    expect(tokenOf(t.dirOf(h.id))).toBe("ghs_token0abcdefgh");
    expect(t.timers.map((x) => x.ms)).toEqual([HOUR - 5 * 60_000, GITHUB_TOKEN_REMINT_RETRY_MS]);
    failNext = false;
    t.timers[1]?.fn();
    await flushAll();
    expect(tokenOf(t.dirOf(h.id))).toBe("ghs_token2abcdefgh");
    // A failed re-mint is not an event or a refusal: the session runs on.
    expect(t.refusals()).toEqual([]);
  });

  it("drops a token whose mint was still in flight when the session ended", async () => {
    let release: (r: SessionTokenMintResult) => void = () => {};
    const clock = { at: NOW0 };
    const m = minter((n, now) => (n === 0 ? { ok: true, token: "ghs_token0abcdefgh", expires_at: new Date(now.getTime() + HOUR).toISOString() } : new Promise<SessionTokenMintResult>((r) => (release = r))), clock);
    const t = setup({ mint: m.fn, clock });
    const h = await t.start(t.playbook());
    t.timers[0]?.fn();
    await flushAll();
    await t.manager.stopSession(h.id);
    expect(existsSync(t.dirOf(h.id))).toBe(false);
    release({ ok: true, token: "ghs_late0000abcdefgh", expires_at: new Date(NOW0.getTime() + 2 * HOUR).toISOString() });
    await flushAll();
    expect(existsSync(t.dirOf(h.id))).toBe(false);
    expect(t.timers.filter((x) => !x.cancelled && !x.fired)).toEqual([]);
  });

  it("clears the timer and removes the token directory when the session ends, whatever its terminal status", async () => {
    const t = setup();
    const pb = t.playbook();
    const stopped = await t.start(pb);
    const ended = await t.start(pb);
    expect(existsSync(t.dirOf(stopped.id))).toBe(true);
    expect(existsSync(t.dirOf(ended.id))).toBe(true);
    expect(await t.manager.stopSession(stopped.id)).toBe("stopped");
    expect(existsSync(t.dirOf(stopped.id))).toBe(false);
    expect(existsSync(t.dirOf(ended.id))).toBe(true);
    t.fakes.calls[1]?.stream.end();
    const status = await ended.done;
    expect(["completed", "failed"]).toContain(status);
    expect(existsSync(t.dirOf(ended.id))).toBe(false);
    expect(t.timers.map((x) => x.cancelled)).toEqual([true, true]);
  });

  it("removes a directory a dead kernel left when it reaps orphans, and keeps a live session's", async () => {
    const t = setup();
    const h = await t.start(t.playbook());
    const stale = join(t.store.dataDir, "session-github", "session-9999");
    mkdirSync(join(stale, "gh"), { recursive: true });
    writeFileSync(join(stale, "token"), "ghs_stale0000abcdef");
    await t.manager.reapOrphans();
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(t.dirOf(h.id))).toBe(true);
  });

  it("never puts the token in an event, a log line or a row", async () => {
    const t = setup();
    const h = await t.start(t.playbook());
    t.timers[0]?.fn();
    await flushAll();
    await t.gateOf()("git push origin feature");
    await t.manager.stopSession(h.id);
    const tables = t.store.prepare<[], string>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all();
    const dump = tables.map((name) => JSON.stringify(t.store.prepare(`SELECT * FROM "${name}"`).all())).join("\n");
    expect(dump.length).toBeGreaterThan(0);
    for (const secret of ["ghs_token0abcdefgh", "ghs_token1abcdefgh", "ghs_token", "oauth_token"]) expect(dump, secret).not.toContain(secret);
  });
});

describe("the kernel's names and the grant reader (AC2, AC5)", () => {
  it("refuses a Loomwright host switch that names a GitHub session variable", () => {
    for (const name of [...GITHUB_SESSION_ENV_NAMES, "GH_CONFIG_DIR", "GIT_TERMINAL_PROMPT", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_1"]) {
      expect(isKernelSessionEnvVar(name), name).toBe(true);
    }
    expect(isKernelSessionEnvVar("ENABLE_TOOL_SEARCH")).toBe(true);
    expect(isKernelSessionEnvVar("LOOMWRIGHT_HOST_MODE")).toBe(false);
    expect(isKernelSessionEnvVar("GIT_AUTHOR_NAME")).toBe(false);
  });

  it("githubWriteFor reads only the object form {github: write}, and any refusal grants no write", () => {
    const BASE = { model: "claude-haiku-4-5", permission_mode: "default", tool_policy: { allowedTools: [], allowedBashPrefixes: [] } };
    const write = (id: string, content: unknown): void => {
      const file = agentSettingsPath(tmp, id);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, JSON.stringify(content));
    };
    write("writer", { ...BASE, connectors: { github: "write" } });
    write("reader", { ...BASE, connectors: ["github"] });
    write("plain", BASE);
    // `{github: "read"}` is a valid read grant (phase 8 item 06): it reads ok and never grants write.
    write("objreader", { ...BASE, connectors: { github: "read" } });
    write("broken", { ...BASE, connectors: { github: "admin" } });
    const grant = githubWriteFor(tmp);
    expect([grant("writer"), grant("reader"), grant("objreader"), grant("plain"), grant("broken"), grant("nobody")]).toEqual([true, false, false, false, false, false]);
  });
});

describe("admission is asked again after the mint (check-then-await-then-act)", () => {
  const ok = (n: number): SessionTokenMintResult => ({ ok: true, token: `ghs_tok${n}abcdefgh`, expires_at: new Date(NOW0.getTime() + HOUR).toISOString() });
  const dirs = (t: ReturnType<typeof setup>) => {
    try {
      return readdirSync(join(t.store.dataDir, "session-github"));
    } catch {
      return [];
    }
  };

  it("two concurrent starts under a cap of 1 with a deferred mint: one runs, the other is admission_refused with no token directory", async () => {
    const releases: ((r: SessionTokenMintResult) => void)[] = [];
    const m = minter(() => new Promise<SessionTokenMintResult>((resolve) => releases.push(resolve)));
    let t!: ReturnType<typeof setup>;
    t = setup({
      mint: m.fn,
      admission: () =>
        count(t.store, "SELECT count(*) FROM sessions") >= 1 ? { admitted: false, reason: "agent_sessions_at_once", retryAt: null } : { admitted: true },
    });
    const pb = t.playbook();
    const settled = [t.start(pb), t.start(pb)].map((p) => p.then(() => "ok", (e: unknown) => (e as SessionError).code));
    await flushAll();
    expect(releases).toHaveLength(2);
    releases[0]?.(ok(1));
    releases[1]?.(ok(2));
    expect((await Promise.all(settled)).sort()).toEqual(["admission_refused", "ok"]);
    expect(count(t.store, "SELECT count(*) FROM sessions")).toBe(1);
    expect(t.fakes.calls).toHaveLength(1);
    // Only the admitted session has a directory, and its token is its own.
    expect(dirs(t)).toEqual(["session-1"]);
    expect(t.refusals()).toHaveLength(0);
    expect(t.timers.filter((x) => !x.cancelled)).toHaveLength(1);
  });

  it("two concurrent continuations of one conversation with a deferred mint: one resumes it, the other is not_resumable (one CLI per conversation holds across the await)", async () => {
    const releases: ((r: SessionTokenMintResult) => void)[] = [];
    let first = true;
    const m = minter(() => {
      if (first) {
        first = false;
        return ok(0);
      }
      return new Promise<SessionTokenMintResult>((resolve) => releases.push(resolve));
    });
    const t = setup({ mint: m.fn });
    const pb = t.playbook();
    // An ended, continuable session of the live playbook.
    const h = await t.start(pb);
    t.fakes.calls[0]?.stream.push(success("done"));
    t.fakes.calls[0]?.stream.end();
    expect(await h.done).toBe("completed");
    const continuation = () => t.manager.startSession(startParams(tmp, { policy: LIVE_POLICY, playbook: pb, playbookVersion: 1, continueFrom: h.id, prompt: "again" }));
    const settled = [continuation(), continuation()].map((p) => p.then(() => "ok" as const, (e: unknown) => e as SessionError));
    await flushAll();
    // Both passed the continuation check before either had a row: two mints pending, nothing inserted.
    expect(releases).toHaveLength(2);
    expect(count(t.store, "SELECT count(*) FROM sessions")).toBe(1);
    releases[0]?.(ok(1));
    releases[1]?.(ok(2));
    const results = await Promise.all(settled);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    const refused = results.find((r) => r !== "ok") as SessionError;
    expect(refused).toMatchObject({ code: "not_resumable", message: expect.stringContaining(`session ${h.id} changed while its GitHub token was being minted`) });
    // Exactly one row resumes the conversation (the only new one), and it is the only CLI on it.
    const onConversation = t.store
      .prepare<[string], { id: number; status: string }>("SELECT id, status FROM sessions WHERE sdk_session_id = ? AND status NOT IN ('completed', 'failed', 'failed:auth', 'stopped') ORDER BY id")
      .all(h.sdkSessionId);
    expect(onConversation).toHaveLength(1);
    const winner = onConversation[0] as { id: number; status: string };
    expect(winner.id).not.toBe(h.id);
    expect(["starting", "running"]).toContain(winner.status);
    expect(count(t.store, "SELECT count(*) FROM sessions")).toBe(2);
    expect(t.fakes.calls).toHaveLength(2);
    expect(t.fakes.calls[1]?.options).toMatchObject({ resume: h.sdkSessionId });
    // Only the admitted continuation has a token directory; the refused one's in-memory token was dropped, nothing of it written.
    expect(dirs(t)).toEqual([`session-${winner.id}`]);
    expect(t.timers.filter((x) => !x.cancelled)).toHaveLength(1);
    expect(t.refusals()).toHaveLength(0);
    await t.manager.stopAll({ mode: "shutdown" });
  });

  it("a pause set during the mint refuses the start; nothing is written and no timer is armed", async () => {
    let release!: (r: SessionTokenMintResult) => void;
    const m = minter(() => new Promise<SessionTokenMintResult>((resolve) => (release = resolve)));
    let paused = false;
    const t = setup({ mint: m.fn, admission: () => (paused ? { admitted: false, reason: "paused", retryAt: null } : { admitted: true }) });
    const p = t.start(t.playbook()).then(() => "ok", (e: unknown) => e as SessionError);
    await flushAll();
    paused = true;
    release(ok(1));
    const err = await p;
    expect(err).toMatchObject({ code: "admission_refused", reason: "paused" });
    expect(count(t.store, "SELECT count(*) FROM sessions")).toBe(0);
    expect(dirs(t)).toEqual([]);
    expect(t.timers).toHaveLength(0);
    expect(t.fakes.calls).toHaveLength(0);
  });

  it("a write grant revoked during the mint starts the session without the token", async () => {
    let release!: (r: SessionTokenMintResult) => void;
    const m = minter(() => new Promise<SessionTokenMintResult>((resolve) => (release = resolve)));
    const t = setup({ mint: m.fn });
    const pb = t.playbook();
    const p = t.start(pb);
    await flushAll();
    t.store.prepare("UPDATE playbooks SET mode = 'draft' WHERE id = ?").run(pb);
    release(ok(1));
    await p;
    expect(t.envOf()).not.toHaveProperty("GH_CONFIG_DIR");
    expect(dirs(t)).toEqual([]);
    expect(t.timers).toHaveLength(0);
  });

  it("a pause set during a resume's mint refuses the resume; the row is unchanged and no token directory exists", async () => {
    const releases: ((r: SessionTokenMintResult) => void)[] = [];
    let first = true;
    const m = minter(() => {
      if (first) {
        first = false;
        return ok(0);
      }
      return new Promise<SessionTokenMintResult>((resolve) => releases.push(resolve));
    });
    let paused = false;
    const t = setup({ mint: m.fn, admission: () => (paused ? { admitted: false, reason: "paused", retryAt: null } : { admitted: true }) });
    const h = await t.start(t.playbook());
    await t.manager.stopAll({ mode: "shutdown" });
    await h.done;
    const before = t.manager.getSession(h.id);
    const callsBefore = t.fakes.calls.length;
    const events0 = count(t.store, "SELECT count(*) FROM events");
    const p = t.manager.resumeSession(h.id, { permissionMode: "default", cwd: tmp, policy: LIVE_POLICY }).then(() => "ok", (e: unknown) => e as SessionError);
    await flushAll();
    paused = true;
    releases[0]?.(ok(1));
    expect(await p).toMatchObject({ code: "admission_refused", reason: "paused" });
    expect(t.manager.getSession(h.id)).toEqual(before);
    expect(t.fakes.calls).toHaveLength(callsBefore);
    expect(count(t.store, "SELECT count(*) FROM events")).toBe(events0);
    expect(existsSync(t.dirOf(h.id))).toBe(false);
  });

  it("stopAll (the kill switch) during a start's mint refuses the start: no row, no spawn, no directory, no timer; a later start is fine", async () => {
    let release!: (r: SessionTokenMintResult) => void;
    let deferred = true;
    const m = minter(() => (deferred ? new Promise<SessionTokenMintResult>((resolve) => (release = resolve)) : ok(2)));
    const t = setup({ mint: m.fn });
    const pb = t.playbook();
    const p = t.start(pb).then(() => "ok", (e: unknown) => e as SessionError);
    await flushAll();
    expect(await t.manager.stopAll()).toEqual([]);
    release(ok(1));
    expect(await p).toMatchObject({ code: "stopped_while_starting" });
    expect(count(t.store, "SELECT count(*) FROM sessions")).toBe(0);
    expect(dirs(t)).toEqual([]);
    expect(t.timers).toHaveLength(0);
    expect(t.fakes.calls).toHaveLength(0);
    expect(t.refusals().map((e) => e.payload)).toEqual([{ reason: "stopped_while_starting" }]);
    // The stop does not refuse starts that begin after it.
    deferred = false;
    const later = await t.start(pb);
    expect(t.manager.getSession(later.id)).toBeDefined();
    expect(t.fakes.calls).toHaveLength(1);
    expect(dirs(t)).toEqual([`session-${later.id}`]);
    await t.manager.stopAll({ mode: "shutdown" });
  });

  it("stopAll in shutdown mode during a resume's mint refuses the resume; the row is unchanged and no directory or timer exists", async () => {
    const releases: ((r: SessionTokenMintResult) => void)[] = [];
    let first = true;
    const m = minter(() => {
      if (first) {
        first = false;
        return ok(0);
      }
      return new Promise<SessionTokenMintResult>((resolve) => releases.push(resolve));
    });
    const t = setup({ mint: m.fn });
    const h = await t.start(t.playbook());
    await t.manager.stopAll({ mode: "shutdown" });
    await h.done;
    const before = t.manager.getSession(h.id);
    const callsBefore = t.fakes.calls.length;
    const timersBefore = t.timers.length;
    const p = t.manager.resumeSession(h.id, { permissionMode: "default", cwd: tmp, policy: LIVE_POLICY }).then(() => "ok", (e: unknown) => e as SessionError);
    await flushAll();
    await t.manager.stopAll({ mode: "shutdown" });
    releases[0]?.(ok(1));
    expect(await p).toMatchObject({ code: "stopped_while_starting" });
    expect(t.manager.getSession(h.id)).toEqual(before);
    expect(t.fakes.calls).toHaveLength(callsBefore);
    expect(t.timers).toHaveLength(timersBefore);
    expect(existsSync(t.dirOf(h.id))).toBe(false);
    expect(t.refusals().filter((e) => e.session_id === h.id)).toHaveLength(1);
  });
});

describe("the re-mint timer is bounded", () => {
  it("arms at most 2^31-1 ms when the minter's expiry is a year out, and a re-mint re-arms the same way (no spin)", async () => {
    const MAX = 2 ** 31 - 1;
    const m = minter((n, now) => ({ ok: true, token: `ghs_token${n}abcdefgh`, expires_at: new Date(now.getTime() + 365 * 24 * HOUR).toISOString() }));
    const t = setup({ mint: m.fn });
    await t.start(t.playbook());
    expect(t.timers.map((x) => x.ms)).toEqual([MAX]);
    t.timers[0]?.fn();
    await flushAll();
    expect(t.timers.map((x) => x.ms)).toEqual([MAX, MAX]);
    expect(m.asked).toHaveLength(2);
  });
});

// D88: a process a session started may outlive it (Loomwright's merge watcher waits for a parked PR). It inherited
// the session's GH_CONFIG_DIR, so the directory, still renewed, stays while some process carries it, and goes once
// none does, the probe fails, the session was stopped, or the kill switch is pulled.
describe("a token a detached process still carries outlives its session (D88)", () => {
  const children: ChildProcess[] = [];
  afterEach(() => {
    for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  });

  /**
   * A real process that idles, detached into its own process group the way a helper is, with `env`. Node, not
   * `/bin/sleep`: macOS hides an Apple platform binary's environment from `ps -E` (`docs/evidence/d88-ps-env-platform-binary-2026-12-13.md`), and Homebrew's
   * bash, which runs Loomwright's helpers here, is not one either.
   */
  const IDLE = "setTimeout(() => {}, 60000)";
  const detached = (env: Record<string, string | undefined>, extraArgs: readonly string[] = []): ChildProcess => {
    const child = spawn(process.execPath, ["-e", IDLE, ...extraArgs], { env: env as NodeJS.ProcessEnv, detached: true, stdio: "ignore" });
    child.unref();
    children.push(child);
    return child;
  };
  const exited = (child: ChildProcess) =>
    new Promise<void>((r) => (child.exitCode !== null || child.signalCode !== null ? r() : child.once("exit", () => r())));
  const realHolders = (ghDir: string) => pidsHoldingEnv("GH_CONFIG_DIR", ghDir);
  /** Whether this host lets the probe read a child's environment at all (Linux reads /proc; macOS `ps -E` reads a non-platform binary's). */
  let envVisible: boolean | undefined;
  const canSeeEnv = async (): Promise<boolean> => {
    if (envVisible !== undefined) return envVisible;
    const marker = join(tmp, "env-visibility-probe");
    const probe = detached({ PATH: "/usr/bin:/bin", GH_CONFIG_DIR: marker });
    const deadline = Date.now() + 2000;
    let seen = false;
    while (!seen && Date.now() < deadline) {
      seen = (await realHolders(marker)).includes(probe.pid as number);
      if (!seen) await new Promise((r) => setTimeout(r, 50));
    }
    probe.kill("SIGKILL");
    await exited(probe);
    envVisible = seen || process.platform === "linux";
    return envVisible;
  };
  const live = (t: ReturnType<typeof setup>) => t.timers.filter((x) => !x.cancelled && !x.fired);
  const rechecks = (t: ReturnType<typeof setup>) => live(t).filter((x) => x.ms === GITHUB_TOKEN_HOLDER_RECHECK_MS);

  it("the probe finds a detached child by its environment, never by an argument that only names the path, and not once it exits", async (ctx) => {
    if (!(await canSeeEnv())) ctx.skip();
    const ghDir = join(tmp, "session-github", "session-7", "gh");
    const otherDir = join(tmp, "session-github", "session-77", "gh");
    const holder = detached({ PATH: "/usr/bin:/bin", GH_CONFIG_DIR: ghDir });
    detached({ PATH: "/usr/bin:/bin" }, [`GH_CONFIG_DIR=${ghDir}`]);
    const sibling = detached({ PATH: "/usr/bin:/bin", GH_CONFIG_DIR: otherDir });
    await vi.waitFor(async () => expect(await realHolders(ghDir)).toEqual([holder.pid]), { timeout: 5000 });
    expect(await realHolders(otherDir)).toEqual([sibling.pid]);
    holder.kill("SIGKILL");
    await exited(holder);
    expect(await realHolders(ghDir)).toEqual([]);
  });

  it("reads the real ps lines captured for D88 (docs/evidence/d88-ps-env-platform-binary-2026-12-13.md): Homebrew bash shows its env, /bin/bash shows none", () => {
    // Verbatim from the evidence file (macOS 26.6.2), with the pid column padded the way a multi-row ps read pads it.
    const plain = ["39774 /opt/homebrew/bin/bash -c sleep 30; :", "  39775 /bin/bash -c sleep 30; :"].join("\n");
    const withEnv = ["39774 /opt/homebrew/bin/bash -c sleep 30; : PATH=/usr/bin:/bin GH_CONFIG_DIR=/tmp/d88-evidence/brew/gh", "39775\t/bin/bash -c sleep 30; :"].join("\n");
    const tails = envTailsFromPs(plain, withEnv);
    expect([...tails.keys()]).toEqual([39774, 39775]);
    expect(envTailHolds(tails.get(39774) as string, "GH_CONFIG_DIR=/tmp/d88-evidence/brew/gh")).toBe(true);
    expect(tails.get(39775)).toBe("");
    expect(envTailHolds(tails.get(39775) as string, "GH_CONFIG_DIR=/tmp/d88-evidence/platform/gh")).toBe(false);
    // Any whitespace separates entries, not only one space.
    expect(envTailHolds("\tA=1\t\tGH_CONFIG_DIR=/d/gh\n", "GH_CONFIG_DIR=/d/gh")).toBe(true);
    expect(envTailHolds("  GH_CONFIG_DIR=/d/gh", "GH_CONFIG_DIR=/d/gh")).toBe(true);
    expect(envTailHolds("GH_CONFIG_DIR=/d/gh", "GH_CONFIG_DIR=/d/gh")).toBe(false);
  });

  it("reads ps -E's environment tail only: an argument, a longer path, a newline in a value and a process that exec'd between the reads", () => {
    const plain = ["  10 /bin/sh -c x GH_CONFIG_DIR=/d/gh", "  11 /bin/sleep 60", "  12 bash w.sh", "  13 /bin/old"].join("\n");
    const withEnv = [
      "  10 /bin/sh -c x GH_CONFIG_DIR=/d/gh PATH=/bin",
      "  11 /bin/sleep 60 A=1 GH_CONFIG_DIR=/d/gh2 B=2",
      "  12 bash w.sh MULTI=line one",
      "line two GH_CONFIG_DIR=/d/gh HOME=/h",
      "  13 /bin/new GH_CONFIG_DIR=/d/gh",
      "  14 /bin/started GH_CONFIG_DIR=/d/gh",
    ].join("\n");
    const tails = envTailsFromPs(plain, withEnv);
    expect([...tails.keys()]).toEqual([10, 11, 12]);
    expect([...tails].filter(([, tail]) => envTailHolds(tail, "GH_CONFIG_DIR=/d/gh")).map(([pid]) => pid)).toEqual([12]);
    expect(envTailHolds(" A=1 GH_CONFIG_DIR=/d/gh", "GH_CONFIG_DIR=/d/gh")).toBe(true);
    expect(envTailHolds(" XGH_CONFIG_DIR=/d/gh", "GH_CONFIG_DIR=/d/gh")).toBe(false);
  });

  it("a completed session's directory stays and is re-minted while its detached child runs, and goes when the child exits", async (ctx) => {
    if (!(await canSeeEnv())) ctx.skip();
    const clock = { at: NOW0 };
    const m = minter(undefined, clock);
    const t = setup({ mint: m.fn, clock, holders: realHolders });
    const h = await t.start(t.playbook());
    const dir = t.dirOf(h.id);
    const env = t.envOf();
    const child = detached({ ...env, PATH: "/usr/bin:/bin" });
    t.fakes.calls[0]?.stream.end();
    expect(["completed", "failed"]).toContain(await h.done);
    // Retired, not removed: the holder recheck is armed and the re-mint timer still runs.
    await vi.waitFor(() => expect(rechecks(t)).toHaveLength(1), { timeout: 5000 });
    expect(existsSync(dir)).toBe(true);
    expect(live(t).map((x) => x.ms).sort((a, b) => a - b)).toEqual([GITHUB_TOKEN_HOLDER_RECHECK_MS, HOUR - 5 * 60_000]);
    // The token is renewed after the session ended, and the child's git helper reads the new one.
    clock.at = new Date(NOW0.getTime() + HOUR - 5 * 60_000);
    live(t).find((x) => x.ms === HOUR - 5 * 60_000)?.fn();
    await flushAll();
    expect(m.asked).toEqual([REPOS, REPOS]);
    expect(tokenOf(dir)).toBe("ghs_token1abcdefgh");
    expect(helperPrints(env, "github.com")).toContain("password=ghs_token1abcdefgh");
    // Still held at the recheck: checked again later.
    rechecks(t)[0]?.fn();
    await vi.waitFor(() => expect(rechecks(t)).toHaveLength(1), { timeout: 5000 });
    expect(existsSync(dir)).toBe(true);
    // The child exits: the next recheck removes the directory and every timer.
    child.kill("SIGKILL");
    await exited(child);
    rechecks(t)[0]?.fn();
    await vi.waitFor(() => expect(existsSync(dir)).toBe(false), { timeout: 5000 });
    expect(live(t)).toEqual([]);
  });

  it("goes at once with no holder, when the probe fails, and when the session was stopped even though a process holds it", async () => {
    const cases: [(ghDir: string) => Promise<readonly number[]>, "end" | "stop"][] = [
      [async () => [], "end"],
      [async () => Promise.reject(new Error("ps failed")), "end"],
      [async () => [4242], "stop"],
    ];
    for (const [holders, end] of cases) {
      const t = setup({ holders });
      const h = await t.start(t.playbook());
      if (end === "stop") expect(await t.manager.stopSession(h.id)).toBe("stopped");
      else {
        t.fakes.calls[0]?.stream.end();
        await h.done;
      }
      await vi.waitFor(() => expect(existsSync(t.dirOf(h.id))).toBe(false), { timeout: 2000 });
      expect(live(t)).toEqual([]);
    }
  });

  it("a process left running in a recorded tool group keeps it when its environment cannot be read (a platform bash on macOS), by pid and start time", async () => {
    const startedAtMs = Date.parse("2026-12-13T03:32:47.000Z");
    let table: ProcessTable = [];
    const t = setup({ holders: async () => [], snapshot: async () => table });
    const h = await t.start(t.playbook());
    // The poll recorded the Bash tool's group; its leader has exited (leader_gone), and the watcher in it runs on.
    t.store
      .prepare("INSERT INTO session_groups (session_id, pgid, leader_command, leader_started_at, first_seen, resolved_at, resolution) VALUES (?, 92031, '/bin/zsh', ?, ?, ?, 'leader_gone')")
      .run(h.id, NOW0.toISOString(), NOW0.toISOString(), NOW0.toISOString());
    table = [
      { pid: 95750, ppid: 1, pgid: 92031, startedAtMs: NOW0.getTime() + 5000, command: "/bin/bash" },
      { pid: 777, ppid: 1, pgid: 4444, startedAtMs: NOW0.getTime() + 5000, command: "/bin/bash" },
    ];
    t.fakes.calls[0]?.stream.end();
    await h.done;
    await vi.waitFor(() => expect(rechecks(t)).toHaveLength(1), { timeout: 2000 });
    expect(existsSync(t.dirOf(h.id))).toBe(true);
    // Its pid now names another process (a different start time): not a holder, so the next recheck removes it.
    table = [{ pid: 95750, ppid: 1, pgid: 92031, startedAtMs, command: "/bin/bash" }];
    rechecks(t)[0]?.fn();
    await vi.waitFor(() => expect(existsSync(t.dirOf(h.id))).toBe(false), { timeout: 2000 });
    expect(live(t)).toEqual([]);
  });

  it("D95: an open kernel run step whose leader's start time was never read keeps it, by the start time its pid has now; its end lets it go", async () => {
    let table: ProcessTable = [];
    const t = setup({ holders: async () => [], snapshot: async () => table });
    const h = await t.start(t.playbook());
    // `startRunStep` writes `leader_started_at: null` when it could not read the leader; the step's /bin/bash hides its env.
    const marker = { step: "s1", session: h.id, run_id: "automate-1", pid: 81234, pgid: 81234, leader_started_at: null };
    t.store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_step_started', 'kernel', ?, ?)").run(NOW0.toISOString(), h.id, JSON.stringify(marker));
    table = [{ pid: 81234, ppid: 1, pgid: 81234, startedAtMs: NOW0.getTime() + 1000, command: "/bin/bash" }];
    t.fakes.calls[0]?.stream.end();
    await h.done;
    await vi.waitFor(() => expect(rechecks(t)).toHaveLength(1), { timeout: 2000 });
    expect(existsSync(t.dirOf(h.id))).toBe(true);
    // Still running at the recheck: kept, and checked again later.
    const first = rechecks(t)[0];
    first?.fn();
    await vi.waitFor(() => expect(rechecks(t).filter((x) => x !== first)).toHaveLength(1), { timeout: 2000 });
    expect(existsSync(t.dirOf(h.id))).toBe(true);
    // The step's process is gone: the directory goes.
    table = [];
    rechecks(t).find((x) => x !== first)?.fn();
    await vi.waitFor(() => expect(existsSync(t.dirOf(h.id))).toBe(false), { timeout: 2000 });
  });

  it("D95: a kernel run step recorded ended is not tracked, whatever runs at its pid", async () => {
    const table: ProcessTable = [{ pid: 81235, ppid: 1, pgid: 81235, startedAtMs: NOW0.getTime() + 1000, command: "/bin/bash" }];
    const t = setup({ holders: async () => [], snapshot: async () => table });
    const h = await t.start(t.playbook());
    const ev = t.store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)");
    ev.run(NOW0.toISOString(), "run_step_started", h.id, JSON.stringify({ step: "s2", session: h.id, pid: 81235, pgid: 81235, leader_started_at: NOW0.toISOString() }));
    ev.run(NOW0.toISOString(), "run_step_ended", h.id, JSON.stringify({ step: "s2", outcome: "exited", code: 0 }));
    t.fakes.calls[0]?.stream.end();
    await h.done;
    await vi.waitFor(() => expect(existsSync(t.dirOf(h.id))).toBe(false), { timeout: 2000 });
  });

  it("a reused pgid tracks nothing: a new leader of that pgid, or a member that started before the recorded leader", async () => {
    const recordedLeaderMs = NOW0.getTime();
    for (const table of [
      // Another process leads pgid 92031 now (a different start time): the pgid was reused, so its members never count.
      [
        { pid: 92031, ppid: 1, pgid: 92031, startedAtMs: recordedLeaderMs + 60_000, command: "/bin/zsh" },
        { pid: 95750, ppid: 92031, pgid: 92031, startedAtMs: recordedLeaderMs + 61_000, command: "/bin/bash" },
      ],
      // No leader, and the only member started before the recorded leader did: it cannot descend from it.
      [{ pid: 95750, ppid: 1, pgid: 92031, startedAtMs: recordedLeaderMs - 5000, command: "/bin/bash" }],
    ] satisfies ProcessTable[]) {
      const t = setup({ holders: async () => [], snapshot: async () => table });
      const h = await t.start(t.playbook());
      t.store
        .prepare("INSERT INTO session_groups (session_id, pgid, leader_command, leader_started_at, first_seen) VALUES (?, 92031, '/bin/zsh', ?, ?)")
        .run(h.id, new Date(recordedLeaderMs).toISOString(), NOW0.toISOString());
      t.fakes.calls[0]?.stream.end();
      await h.done;
      await vi.waitFor(() => expect(existsSync(t.dirOf(h.id))).toBe(false), { timeout: 2000 });
      expect(live(t)).toEqual([]);
    }
  });

  it("a recorded leader still leading its group keeps its members tracked", async () => {
    const recordedLeaderMs = NOW0.getTime();
    const table: ProcessTable = [
      { pid: 92031, ppid: 1, pgid: 92031, startedAtMs: recordedLeaderMs, command: "/bin/zsh" },
      { pid: 95750, ppid: 92031, pgid: 92031, startedAtMs: recordedLeaderMs + 1000, command: "/bin/bash" },
    ];
    const t = setup({ holders: async () => [], snapshot: async () => table });
    const h = await t.start(t.playbook());
    t.store
      .prepare("INSERT INTO session_groups (session_id, pgid, leader_command, leader_started_at, first_seen) VALUES (?, 92031, '/bin/zsh', ?, ?)")
      .run(h.id, new Date(recordedLeaderMs).toISOString(), NOW0.toISOString());
    t.fakes.calls[0]?.stream.end();
    await h.done;
    await vi.waitFor(() => expect(rechecks(t)).toHaveLength(1), { timeout: 2000 });
    expect(existsSync(t.dirOf(h.id))).toBe(true);
  });

  it("a natural end with a failing process snapshot never leaves an unhandled rejection, with or without a token", async () => {
    const unhandled: unknown[] = [];
    const spy = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", spy);
    try {
      let snapshots = 0;
      const failing = async (): Promise<ProcessTable> => {
        snapshots++;
        throw new Error("ps -A failed");
      };
      // No GitHub entry (a draft playbook mints nothing), then a token session: both end on their own.
      const noToken = setup({ snapshot: failing });
      const draft = await noToken.start(noToken.playbook("draft"));
      expect(existsSync(noToken.dirOf(draft.id))).toBe(false);
      // It has a recorded tool group, so an eager snapshot at its end would reach `ps` and reject.
      noToken.store
        .prepare("INSERT INTO session_groups (session_id, pgid, leader_command, leader_started_at, first_seen) VALUES (?, 92031, '/bin/zsh', ?, ?)")
        .run(draft.id, NOW0.toISOString(), NOW0.toISOString());
      const before = snapshots;
      noToken.fakes.calls[0]?.stream.end();
      await draft.done;
      await flushAll();
      // A session with no token never takes a snapshot for D88.
      expect(snapshots).toBe(before);

      const withToken = setup({ holders: async () => [], snapshot: failing });
      const h = await withToken.start(withToken.playbook());
      withToken.store
        .prepare("INSERT INTO session_groups (session_id, pgid, leader_command, leader_started_at, first_seen) VALUES (?, 92031, '/bin/zsh', ?, ?)")
        .run(h.id, NOW0.toISOString(), NOW0.toISOString());
      withToken.fakes.calls[0]?.stream.end();
      await h.done;
      // The failed snapshot tracks nothing, so the directory goes (fail closed).
      await vi.waitFor(() => expect(existsSync(withToken.dirOf(h.id))).toBe(false), { timeout: 2000 });
      await flushAll();
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", spy);
    }
  });

  it("a resume never touches a retired directory a helper still holds: it gets its own, and the helper keeps its token", async () => {
    const clock = { at: NOW0 };
    const m = minter(undefined, clock);
    let heldGh = "";
    const t = setup({ mint: m.fn, clock, holders: async (ghDir) => (ghDir === heldGh ? [4242] : []) });
    const h = await t.start(t.playbook());
    heldGh = join(t.dirOf(h.id), "gh");
    await t.manager.stopAll({ mode: "shutdown" });
    expect(await h.done).toBe("interrupted");
    await vi.waitFor(() => expect(rechecks(t)).toHaveLength(1), { timeout: 2000 });
    expect(tokenOf(t.dirOf(h.id))).toBe("ghs_token0abcdefgh");

    await t.manager.resumeSession(h.id, { permissionMode: "default", cwd: tmp, policy: LIVE_POLICY });
    const resumedDir = `${t.dirOf(h.id)}-2`;
    expect(t.envOf()["GH_CONFIG_DIR"]).toBe(join(resumedDir, "gh"));
    expect(tokenOf(resumedDir)).toBe("ghs_token1abcdefgh");
    // The helper's directory, token and recheck are untouched.
    expect(tokenOf(t.dirOf(h.id))).toBe("ghs_token0abcdefgh");
    expect(rechecks(t)).toHaveLength(1);
    // The helper exits: its directory goes; the resumed session's stays.
    heldGh = "";
    rechecks(t)[0]?.fn();
    await vi.waitFor(() => expect(existsSync(t.dirOf(h.id))).toBe(false), { timeout: 2000 });
    expect(existsSync(resumedDir)).toBe(true);
  });

  it("with the kill switch engaged nothing is kept: a session ending after it, a retired directory's next check, and its next renewal", async () => {
    const t = setup({ holders: async () => [4242] });
    const pb = t.playbook();
    const retiredFirst = await t.start(pb);
    const renewed = await t.start(pb);
    const endsLater = await t.start(pb);
    for (const n of [0, 1]) t.fakes.calls[n]?.stream.end();
    await retiredFirst.done;
    await renewed.done;
    await vi.waitFor(() => expect(rechecks(t)).toHaveLength(2), { timeout: 2000 });

    // Engaged the way POST /stop-all does, before any session is stopped.
    engageKillSwitch(t.store, NOW0.toISOString());
    // A session that ends now (as one whose kill was not confirmed ends `failed` during a stop-all) keeps nothing.
    t.fakes.calls[2]?.stream.end();
    await endsLater.done;
    expect(existsSync(t.dirOf(endsLater.id))).toBe(false);
    // A retired directory goes at its next check, and another at its next renewal.
    rechecks(t)[0]?.fn();
    live(t).find((x) => x.ms === HOUR - 5 * 60_000)?.fn();
    await vi.waitFor(() => expect([existsSync(t.dirOf(retiredFirst.id)), existsSync(t.dirOf(renewed.id))]).toEqual([false, false]), { timeout: 2000 });
    expect(live(t)).toEqual([]);
  });

  it("a retired directory goes once its session would no longer get a token (the playbook left live)", async () => {
    const t = setup({ holders: async () => [4242] });
    const pb = t.playbook();
    const h = await t.start(pb);
    t.fakes.calls[0]?.stream.end();
    await h.done;
    await vi.waitFor(() => expect(rechecks(t)).toHaveLength(1), { timeout: 2000 });
    t.store.prepare("UPDATE playbooks SET mode = 'draft' WHERE id = ?").run(pb);
    rechecks(t)[0]?.fn();
    await vi.waitFor(() => expect(existsSync(t.dirOf(h.id))).toBe(false), { timeout: 2000 });
    expect(live(t)).toEqual([]);
  });

  it("abandoning a session removes a directory a restarted kernel adopted for it", async () => {
    const dataDir = join(tmp, "data-abandon");
    const first = setup({ dataDir, holders: async () => [4242] });
    const h = await first.start(first.playbook());
    first.store.close();
    stores.splice(stores.indexOf(first.store), 1);
    const second = setup({ dataDir, holders: async () => [4242] });
    await second.manager.reapOrphans();
    await flushAll();
    expect(existsSync(first.dirOf(h.id))).toBe(true);
    second.store.prepare("UPDATE sessions SET status = 'orphaned' WHERE id = ?").run(h.id);
    second.store
      .prepare("INSERT INTO events (at, kind, session_id, actor, payload_json) VALUES (?, 'session_reap_deferred', ?, 'kernel', ?)")
      .run(NOW0.toISOString(), h.id, JSON.stringify({ reason: "leader_unverified" }));
    expect(second.manager.abandonSession(h.id, { via: "api" })).toBe("abandoned");
    expect(existsSync(first.dirOf(h.id))).toBe(false);
    expect(live(second)).toEqual([]);
  });

  it("the kill switch (stopAll) removes a retired directory a process still holds", async () => {
    const t = setup({ holders: async () => [4242] });
    const h = await t.start(t.playbook());
    t.fakes.calls[0]?.stream.end();
    await h.done;
    await vi.waitFor(() => expect(rechecks(t)).toHaveLength(1), { timeout: 2000 });
    expect(existsSync(t.dirOf(h.id))).toBe(true);
    await t.manager.stopAll();
    expect(existsSync(t.dirOf(h.id))).toBe(false);
    expect(live(t)).toEqual([]);
  });

  it("a restarted kernel adopts a directory a live process holds (re-minted at once), and removes one nobody holds or with no repos record", async () => {
    const dataDir = join(tmp, "data-shared");
    const first = setup({ dataDir, holders: async () => [4242] });
    const held = await first.start(first.playbook());
    const idle = await first.start(first.playbook());
    const noRecord = join(dataDir, "session-github", "session-9999");
    mkdirSync(join(noRecord, "gh"), { recursive: true });
    writeFileSync(join(noRecord, "token"), "ghs_stale0000abcdef");
    // The kernel dies without settling either session: its directories are left behind (and its data-dir lock freed).
    first.store.close();
    stores.splice(stores.indexOf(first.store), 1);
    const m = minter((n, now) => ({ ok: true, token: `ghs_adopt${n}abcdefgh`, expires_at: new Date(now.getTime() + HOUR).toISOString() }));
    const heldGh = join(first.dirOf(held.id), "gh");
    const second = setup({ dataDir, mint: m.fn, holders: async (ghDir) => (ghDir === heldGh ? [4242] : []) });
    await second.manager.reapOrphans();
    await flushAll();
    expect(existsSync(first.dirOf(held.id))).toBe(true);
    expect(m.asked).toEqual([REPOS]);
    expect(tokenOf(first.dirOf(held.id))).toBe("ghs_adopt0abcdefgh");
    expect(existsSync(first.dirOf(idle.id))).toBe(false);
    expect(existsSync(noRecord)).toBe(false);
    expect(rechecks(second)).toHaveLength(1);
  });
});
