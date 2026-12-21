// D166: the owner's Read now of the usage limits: one tool-less turn on the run provider's login, owner only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engageKillSwitch } from "../src/api/kill-switch.js";
import { CAP_READ_MODEL, CAP_READ_PATH, CAP_READ_VIA, isCapReadWrite, readCapNow } from "../src/budget/cap-read.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import type { SessionManager } from "../src/sessions/manager.js";
import type { StartSessionParams } from "../src/sessions/types.js";
import { Store } from "../src/store/index.js";

let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d166-"));
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function fakeSessions(runProvider: string, starts: StartSessionParams[], fail?: Error, sessionProvider = "api-key"): SessionManager {
  return {
    runAuthProviderId: runProvider,
    authProviderId: sessionProvider,
    startSession: (p: StartSessionParams) => {
      starts.push(p);
      if (fail !== undefined) return Promise.reject(fail);
      return Promise.resolve({ id: 77, sdkSessionId: "s", pgid: undefined, done: Promise.resolve("completed") });
    },
  } as unknown as SessionManager;
}

const request = (sessions: SessionManager | undefined, provider: string | null = "cli-login"): ContributedRouteRequest =>
  ({ params: {}, query: {}, body: provider === null ? null : { provider }, store, now: () => new Date("2026-12-21T10:00:00.000Z"), ...(sessions === undefined ? {} : { sessions }) }) as unknown as ContributedRouteRequest;

describe("Read now (D166)", () => {
  it("starts one tool-less turn on the smallest model, on the run provider's login, as an `other` start", async () => {
    const starts: StartSessionParams[] = [];
    const res = await readCapNow(request(fakeSessions("cli-login", starts)));
    expect(res).toEqual({ status: 202, body: { session: 77 } });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ model: CAP_READ_MODEL, authUse: "run", closeInputOnResult: true, policy: { allowedTools: [], allowedBashPrefixes: [] }, startReason: { kind: "other", detail: { via: CAP_READ_VIA, provider: "cli-login" } } });
  });

  it("refuses with no Claude login in use (an API key has no usage limit to read)", async () => {
    const starts: StartSessionParams[] = [];
    const res = await readCapNow(request(fakeSessions("api-key", starts), "api-key"));
    expect(res.status).toBe(409);
    expect((res.body as { error: string }).error).toBe("no_login_in_use");
    expect(starts).toHaveLength(0);
  });

  it("refuses while the kill switch is engaged, and while a read is already running", async () => {
    const starts: StartSessionParams[] = [];
    store.prepare("INSERT INTO sessions (id, agent, status, start_reason, start_detail_json, started_at) VALUES (5, 'wright', 'running', 'other', ?, ?)").run(JSON.stringify({ via: CAP_READ_VIA, provider: "cli-login" }), "2026-12-21T09:59:00.000Z");
    const busy = await readCapNow(request(fakeSessions("cli-login", starts)));
    expect((busy.body as { error: string }).error).toBe("already_reading");
    // A read of the other login is not held by it.
    expect((await readCapNow(request(fakeSessions("cli-login", starts, undefined, "subscription-token"), "subscription-token"))).status).toBe(202);
    starts.length = 0;
    store.prepare("UPDATE sessions SET status = 'completed' WHERE id = 5").run();
    engageKillSwitch(store, "2026-12-21T10:00:00.000Z");
    const killed = await readCapNow(request(fakeSessions("cli-login", starts)));
    expect((killed.body as { error: string }).error).toBe("kill_switch");
    expect(starts).toHaveLength(0);
  });

  it("an admission refusal is the owner's answer, no throw; no session manager is a 503", async () => {
    const err = Object.assign(new Error("over the agent's limit"), { code: "budget_exceeded" });
    const res = await readCapNow(request(fakeSessions("cli-login", [], err)));
    expect(res).toEqual({ status: 409, body: { error: "budget_exceeded", message: "the read didn't start: over the agent's limit" } });
    expect((await readCapNow(request(undefined))).status).toBe(503);
  });

  it("reads the account it was pressed for: the session provider without authUse, never the other login; a provider not in use is refused", async () => {
    const starts: StartSessionParams[] = [];
    const sessions = fakeSessions("cli-login", starts, undefined, "subscription-token");
    expect((await readCapNow(request(sessions, "subscription-token"))).status).toBe(202);
    expect(starts[0]?.authUse).toBeUndefined();
    expect((await readCapNow(request(sessions, "cli-login"))).status).toBe(202);
    expect(starts[1]?.authUse).toBe("run");
    const other = await readCapNow(request(fakeSessions("cli-login", starts), "subscription-token"));
    expect((other.body as { error: string }).error).toBe("no_login_in_use");
    expect((await readCapNow(request(sessions, null))).status).toBe(400);
    expect(starts).toHaveLength(2);
  });

  it("is the owner's write: refused to a kernel-started session", () => {
    expect(isCapReadWrite("POST", CAP_READ_PATH)).toBe(true);
    expect(isCapReadWrite("GET", CAP_READ_PATH)).toBe(false);
  });
});
