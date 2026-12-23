// Phase 8 item 28g: Loomwright's PR claim holder in an /automate run session's env.
//
// Loomwright 18.2.0 stops an `/automate --inline-phases` run at PICK with
// `claim_holder_not_in_session` unless the session's own environment carries
// LOOMWRIGHT_CLAIM_HOLDER (seen live 2026-12-03, run 20261203-163153, session 281).
// The kernel starts the session, so it sets the holder: only when a caller passes
// one, on a start and on every resume attempt, never an inherited one otherwise.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../src/sessions/index.js";
import type { ResumeSessionParams } from "../src/sessions/index.js";
import { CLAIM_HOLDER_ENV, CLAIM_OFF_OWNERS, CLAIM_OWNERS_ENV, claimOwnersFor, isClaimHolder, isClaimOwnersValue, isKernelSessionEnvVar, studioClaimHolder } from "../src/sessions/kernel-env.js";
import { enqueueEvent } from "../src/loop/queue.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

/** Loomwright 18.3.0's own rule (`scripts/adapters/orca/pr-claim.sh` HOLDER_RE, plus the `loomwright@` start). */
const LOOMWRIGHT_HOLDER_RE = /^[A-Za-z0-9._:@/+-]{1,100}$/;

let tmp: string;
const stores: Store[] = [];
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "claim-holder-"));
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("studioClaimHolder", () => {
  it("is loomwright@<short host>/studio-<owner>-<repo>, a holder Loomwright accepts", () => {
    const h = studioClaimHolder("vikashruhilgit/studio-sandbox", "MacBook-Pro.local");
    expect(h).toBe("loomwright@MacBook-Pro/studio-vikashruhilgit-studio-sandbox");
    expect(isClaimHolder(h)).toBe(true);
    expect(LOOMWRIGHT_HOLDER_RE.test(h)).toBe(true);
  });

  it("stays a valid holder for an odd host name, an empty one and a long repo name", () => {
    for (const h of [
      studioClaimHolder("o/r", "my host (1)"),
      studioClaimHolder("o/r", ""),
      studioClaimHolder(`${"o".repeat(39)}/${"r".repeat(100)}`, "h".repeat(80)),
    ]) {
      expect(isClaimHolder(h)).toBe(true);
      expect(LOOMWRIGHT_HOLDER_RE.test(h)).toBe(true);
    }
    expect(studioClaimHolder("o/r", "")).toBe("loomwright@localhost/studio-o-r");
  });

  it("isClaimHolder refuses what Loomwright refuses", () => {
    for (const bad of ["", "someone@h/x", "loomwright@", "loomwright@h x", `loomwright@${"a".repeat(90)}`, 7, undefined]) expect(isClaimHolder(bad)).toBe(false);
  });

  it("is a kernel-owned session env name, so no Loomwright host switch may name it", () => {
    expect(CLAIM_HOLDER_ENV).toBe("LOOMWRIGHT_CLAIM_HOLDER");
    expect(isKernelSessionEnvVar(CLAIM_HOLDER_ENV)).toBe(true);
  });
});

describe("the session manager sets the holder", () => {
  function managerWith(inherited: string | undefined) {
    const store = new Store({ dataDir: join(tmp, "data") });
    stores.push(store);
    const fakes = fakeSessions();
    const provider = stubProvider({
      buildEnv: () => ({ PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-ant-test", ...(inherited === undefined ? {} : { [CLAIM_HOLDER_ENV]: inherited }) }),
    });
    const manager = new SessionManager({ store, authProvider: provider, loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } }, fakes.deps);
    return { manager, fakes, store };
  }
  const resume = (claimHolder?: string): ResumeSessionParams => ({
    permissionMode: "default",
    cwd: tmp,
    policy: { allowedTools: ["Read"], allowedBashPrefixes: [] },
    ...(claimHolder === undefined ? {} : { claimHolder }),
  });

  it("a start and its resume carry the holder given, over an inherited one", async () => {
    const { manager, fakes } = managerWith("loomwright@other/inherited");
    const holder = "loomwright@host/studio-o-r";
    const handle = await manager.startSession(startParams(tmp, { claimHolder: holder }));
    await vi.waitFor(() => expect(manager.getSession(handle.id)?.status).toBe("running"));
    await manager.stopAll({ mode: "shutdown" });
    expect(await handle.done).toBe("interrupted");
    await manager.resumeSession(handle.id, resume(holder));
    await manager.stopAll();
    expect(fakes.calls.map((c) => c.options.env?.[CLAIM_HOLDER_ENV])).toEqual([holder, holder]);
  });

  it("a session given none has none, an inherited one dropped, on a start and a resume", async () => {
    const { manager, fakes } = managerWith("loomwright@other/inherited");
    const handle = await manager.startSession(startParams(tmp));
    await vi.waitFor(() => expect(manager.getSession(handle.id)?.status).toBe("running"));
    await manager.stopAll({ mode: "shutdown" });
    await handle.done;
    await manager.resumeSession(handle.id, resume());
    await manager.stopAll();
    expect(fakes.calls).toHaveLength(2);
    for (const c of fakes.calls) expect(c.options.env).not.toHaveProperty(CLAIM_HOLDER_ENV);
  });

  it("refuses a holder Loomwright would refuse, before any row", async () => {
    const { manager, fakes, store } = managerWith(undefined);
    await expect(manager.startSession(startParams(tmp, { claimHolder: "someone@h/x" }))).rejects.toMatchObject({ code: "invalid_params" });
    await expect(manager.resumeSession(1, resume("loomwright@bad holder"))).rejects.toMatchObject({ code: "invalid_params" });
    expect(fakes.calls).toHaveLength(0);
    expect(store.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });
});

// Phase 8 item 28l: Loomwright's PR claim scope. A playbook whose pr_claim is off runs out of the claim's scope:
// `LOOMWRIGHT_CLAIM_OWNERS=studio.claim-off` (Loomwright's `pr-claim.sh scope` answers out_of_scope for a repo whose
// owner the list does not name). On, it names the run's repo owner: Loomwright 19.0.0 has no default scope, so unset is
// out of scope too. The launch passes it as `claimOwners`; the manager carries it like the holder.
describe("the claim scope name (28l)", () => {
  it("is LOOMWRIGHT_CLAIM_OWNERS, a kernel-owned session env name, and its values are studio.claim-off or one GitHub login", () => {
    expect(CLAIM_OWNERS_ENV).toBe("LOOMWRIGHT_CLAIM_OWNERS");
    expect(isKernelSessionEnvVar(CLAIM_OWNERS_ENV)).toBe(true);
    expect(CLAIM_OFF_OWNERS).toBe("studio.claim-off");
    // No GitHub login has a `.`, so the value can never name a repo's owner.
    expect(CLAIM_OFF_OWNERS).toContain(".");
    expect(isClaimOwnersValue(CLAIM_OFF_OWNERS)).toBe(true);
    for (const login of ["vikashruhilgit", "o", "Some-Org9", "a".repeat(39)]) expect(isClaimOwnersValue(login)).toBe(true);
    // Never a list, a glob, a blank, a padded value or anything a login can't be: one token, the run's own owner.
    for (const bad of ["", " ", "studio.claim-off ", "studio.claim-off,vikashruhilgit", "a,b", "a b", "*", "-a", "a-", "a--b", "a_b", "a".repeat(40), undefined, 1]) {
      expect(isClaimOwnersValue(bad)).toBe(false);
    }
  });

  it("claimOwnersFor: off is studio.claim-off whatever the repo; on is the repo's owner, or none when the repo names no login owner", () => {
    expect(claimOwnersFor("off", "vikashruhilgit/studio-sandbox")).toBe(CLAIM_OFF_OWNERS);
    expect(claimOwnersFor("off", null)).toBe(CLAIM_OFF_OWNERS);
    expect(claimOwnersFor("on", "vikashruhilgit/studio-sandbox")).toBe("vikashruhilgit");
    expect(claimOwnersFor("on", "Some-Org/repo.js")).toBe("Some-Org");
    for (const repo of [null, undefined, "", "noslash", "o/", "/r", "a/b/c", "my_org/r", "o.x/r"]) expect(claimOwnersFor("on", repo)).toBeUndefined();
  });
});

describe("the session manager sets the claim scope (28l)", () => {
  const holder = "loomwright@host/studio-o-r";
  function managerWith(inherited: Record<string, string> = {}) {
    const store = new Store({ dataDir: join(tmp, "data") });
    stores.push(store);
    const fakes = fakeSessions();
    const provider = stubProvider({ buildEnv: () => ({ PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-ant-test", ...inherited }) });
    const manager = new SessionManager({ store, authProvider: provider, loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } }, fakes.deps);
    return { manager, fakes, store };
  }
  const resume = (o: { claimHolder?: string; claimOwners?: string } = {}): ResumeSessionParams => ({
    permissionMode: "default",
    cwd: tmp,
    policy: { allowedTools: ["Read"], allowedBashPrefixes: [] },
    ...o,
  });
  const owners = (fakes: ReturnType<typeof fakeSessions>) => fakes.calls.map((c) => c.options.env?.[CLAIM_OWNERS_ENV] ?? "unset");

  it("off: a start and its resume attempt carry studio.claim-off, over an inherited value", async () => {
    const { manager, fakes } = managerWith({ [CLAIM_OWNERS_ENV]: "vikashruhilgit" });
    const handle = await manager.startSession(startParams(tmp, { claimHolder: holder, claimOwners: CLAIM_OFF_OWNERS }));
    await vi.waitFor(() => expect(manager.getSession(handle.id)?.status).toBe("running"));
    await manager.stopAll({ mode: "shutdown" });
    expect(await handle.done).toBe("interrupted");
    await manager.resumeSession(handle.id, resume({ claimHolder: holder, claimOwners: CLAIM_OFF_OWNERS }));
    await manager.stopAll();
    expect(owners(fakes)).toEqual([CLAIM_OFF_OWNERS, CLAIM_OFF_OWNERS]);
    // The holder rides beside it, unchanged.
    expect(fakes.calls.map((c) => c.options.env?.[CLAIM_HOLDER_ENV])).toEqual([holder, holder]);
  });

  it("on: a start and its resume attempt carry the repo owner the launch passes, over an inherited value", async () => {
    const { manager, fakes } = managerWith({ [CLAIM_OWNERS_ENV]: "studio.claim-off,someone-else" });
    const handle = await manager.startSession(startParams(tmp, { claimHolder: holder, claimOwners: "vikashruhilgit" }));
    await vi.waitFor(() => expect(manager.getSession(handle.id)?.status).toBe("running"));
    await manager.stopAll({ mode: "shutdown" });
    expect(await handle.done).toBe("interrupted");
    await manager.resumeSession(handle.id, resume({ claimHolder: holder, claimOwners: "vikashruhilgit" }));
    await manager.stopAll();
    expect(owners(fakes)).toEqual(["vikashruhilgit", "vikashruhilgit"]);
  });

  it("no claimOwners (a page run) and a session with no holder: the name is unset, an inherited value dropped, on a start and a resume", async () => {
    const { manager, fakes } = managerWith({ [CLAIM_OWNERS_ENV]: "studio.claim-off" });
    const run = await manager.startSession(startParams(tmp, { claimHolder: holder }));
    await vi.waitFor(() => expect(manager.getSession(run.id)?.status).toBe("running"));
    await manager.stopAll({ mode: "shutdown" });
    await run.done;
    await manager.resumeSession(run.id, resume({ claimHolder: holder }));
    await manager.stopAll();
    const chat = await manager.startSession(startParams(tmp));
    await vi.waitFor(() => expect(manager.getSession(chat.id)?.status).toBe("running"));
    await manager.stopAll();
    expect(owners(fakes)).toEqual(["unset", "unset", "unset"]);
  });

  it("refuses a list, a blank or a non-login, and a scope on a session with no holder, before any row", async () => {
    const { manager, fakes, store } = managerWith();
    await expect(manager.startSession(startParams(tmp, { claimHolder: holder, claimOwners: "vikashruhilgit,other" }))).rejects.toMatchObject({ code: "invalid_params" });
    await expect(manager.startSession(startParams(tmp, { claimHolder: holder, claimOwners: "" }))).rejects.toMatchObject({ code: "invalid_params" });
    await expect(manager.startSession(startParams(tmp, { claimOwners: CLAIM_OFF_OWNERS }))).rejects.toMatchObject({ code: "invalid_params" });
    await expect(manager.startSession(startParams(tmp, { claimOwners: "vikashruhilgit" }))).rejects.toMatchObject({ code: "invalid_params" });
    await expect(manager.resumeSession(1, resume({ claimHolder: holder, claimOwners: "studio.claim-on" }))).rejects.toMatchObject({ code: "invalid_params" });
    expect(fakes.calls).toHaveLength(0);
    expect(store.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("a lane command of a run session reads its playbook's pr_claim now: off (or unset) sets studio.claim-off, on its launch's repo owner, no playbook none, an inherited value dropped", async () => {
    const { manager, store } = managerWith({ [CLAIM_OWNERS_ENV]: "someone-else" });
    store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent) VALUES (1, 'pb', 'pb', 'wright', 'x')").run();
    const played = await manager.startSession(startParams(tmp, { playbook: 1, claimHolder: holder, claimOwners: CLAIM_OFF_OWNERS }));
    expect(manager.laneCommandEnv(played.id)[CLAIM_OWNERS_ENV]).toBe(CLAIM_OFF_OWNERS);
    store.prepare("UPDATE playbooks SET pr_claim = 'off', pr_claim_set_by = 'owner' WHERE id = 1").run();
    expect(manager.laneCommandEnv(played.id)[CLAIM_OWNERS_ENV]).toBe(CLAIM_OFF_OWNERS);
    store.prepare("UPDATE playbooks SET pr_claim = 'on' WHERE id = 1").run();
    // On with no launch record naming the session's repo: none (Loomwright 19 reads that as out of scope), never a guess.
    expect(manager.laneCommandEnv(played.id)).not.toHaveProperty(CLAIM_OWNERS_ENV);
    // The kernel run step that started the session names its repo: the lanes run in that owner's scope, as the coordinator.
    const q = enqueueEvent(store, { kind: "message", payload: { agent: "a", [AUTOMATE_RUN_KEY]: { repo: "vikashruhilgit/studio-sandbox", checkout: tmp, playbook: 1 } } }).id;
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: played.id }));
    expect(manager.laneCommandEnv(played.id)[CLAIM_OWNERS_ENV]).toBe("vikashruhilgit");
    store.prepare("UPDATE playbooks SET pr_claim = 'off' WHERE id = 1").run();
    expect(manager.laneCommandEnv(played.id)[CLAIM_OWNERS_ENV]).toBe(CLAIM_OFF_OWNERS);
    const page = await manager.startSession(startParams(tmp, { claimHolder: holder }));
    expect(manager.laneCommandEnv(page.id)).not.toHaveProperty(CLAIM_OWNERS_ENV);
    await manager.stopAll();
  });
});
