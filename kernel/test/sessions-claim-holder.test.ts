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
import { CLAIM_HOLDER_ENV, isClaimHolder, isKernelSessionEnvVar, studioClaimHolder } from "../src/sessions/kernel-env.js";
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
