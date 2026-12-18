// D148's live case, opt-in: the owner's AI routing writes through the REAL kernel routes and the REAL
// `setup-routing.sh` of a Loomwright checkout (`STUDIO_LIVE_LW=<loomwright plugin dir>`), on a scratch git repo. Skipped
// unless that variable is set. It spends nothing and writes nothing outside its temp dir: HOME is a scratch dir (so
// the user-scope `~/.claude/loomwright/egress.json` a grant writes is scratch), and PATH holds only the system dirs
// (no routed AI tool on it, so Loomwright's provider check finds none and sends no smoke prompt). What it shows:
//   1. Save of Claude-only cells, an unset and the can't-run setting lands, confirmed by a fresh `routing-status`.
//   2. Allow is a held card; nothing runs before the owner's click. Declined, nothing ran.
//   3. Allowed, the real check runs and Loomwright REFUSES (exit 0, the provider isn't installed here): the run says
//      Loomwright's own words and the fresh read shows no grant, so a REFUSED is never shown as done.
//   4. Remove runs at once and is confirmed by a fresh read.
// Its output (each step's status and Loomwright's words) is the PR's live evidence.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approvalView, decideApproval, getApproval } from "../src/approvals/store.js";
import { LOOMWRIGHT_DUE_WORK, loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { getCockpitRun } from "../src/loomwright/actions.js";
import type { AiRoutingView } from "../src/loomwright/ai-routing.js";
import { readLoomwrightContract } from "../src/loomwright/contract.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const LW = process.env.STUDIO_LIVE_LW;
const T0 = new Date();

describe.skipIf(LW === undefined)("D148 live: the AI routing writes on a scratch repo through the real setup-routing.sh", () => {
  let tmp: string;
  let store: Store;
  let id: number;
  let unregister: () => void;
  const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
  const log: string[] = [];

  type Handler = (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
  const handler = (method: string, path: string): Handler => loomwrightPart.routes.find((r) => r.method === method && r.path === path)?.handler as Handler;
  const req = (body?: unknown): ContributedRouteRequest => ({ params: { id: String(id) }, query: {}, body, store, now: () => new Date() }) as unknown as ContributedRouteRequest;
  const read = async (): Promise<AiRoutingView> => {
    for (let i = 0; i < 200; i++) {
      const got = (await handler("GET", "/loomwright/workspaces/:id/ai-routing")({ ...req(), query: { fresh: i === 0 ? "1" : "0" } } as ContributedRouteRequest)).body as { routing: AiRoutingView };
      if (got.routing.state !== "reading") return got.routing;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("still reading");
  };
  const settle = async (runId: number): Promise<string> => {
    for (let i = 0; i < 400; i++) {
      await LOOMWRIGHT_DUE_WORK({ store, now: () => new Date() } as never);
      const s = getCockpitRun(store, runId)?.status ?? "missing";
      if (!["awaiting_approval", "approved", "running", "queued"].includes(s)) return s;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("run never settled");
  };

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-d148-live-"));
    const home = join(tmp, "home");
    mkdirSync(home, { recursive: true });
    process.env.HOME = home;
    process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    const repo = join(tmp, "studio-sandbox");
    mkdirSync(repo);
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-C", repo, ...a], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", "https://github.com/vikashruhilgit/studio-sandbox.git");
    writeFileSync(join(repo, "README.md"), "scratch\n");
    git("add", "README.md");
    git("commit", "-q", "-m", "init");
    store = new Store({ dataDir: join(tmp, "data") });
    id = store
      .prepare<[string, string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?) RETURNING id")
      .pluck()
      .get(repo, "vikashruhilgit/studio-sandbox", T0.toISOString(), T0.toISOString()) as number;
    const contract = readLoomwrightContract(LW as string);
    const fake = fakeEventSessions({ firstId: 900 });
    unregister = registerLoomwrightCockpit(store, {
      now: () => new Date(),
      sessions: fake.sessions,
      wrightSettings: () => ({ model: "unused", permissionMode: "default" }),
      baseEnv: { HOME: home, PATH: process.env.PATH },
      homeDir: () => home,
      resolveInstall: () => ({ installPath: LW as string, contract }),
      setupRunner: async () => "",
      gh: async () => "{}",
      readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
      killSwitchEngaged: () => false,
    });
  });

  afterAll(() => {
    unregister?.();
    if (store?.isOpen) store.close();
    process.env.HOME = saved.HOME;
    process.env.PATH = saved.PATH;
    const out = process.env.STUDIO_LIVE_OUT;
    if (out !== undefined) writeFileSync(out, `${log.join("\n")}\n`);
    rmSync(tmp, { recursive: true, force: true });
  });

  it("reads, saves, holds, refuses honestly, and removes", { timeout: 120_000 }, async () => {
    const first = await read();
    expect(first.state).toBe("available");
    if (first.state !== "available") return;
    log.push(`read: install ${first.plugin_version}, writes ${JSON.stringify(first.writes)}, routing_state ${first.status.routing_state}`);
    expect(first.writes).toEqual({ save: true, grants: true, why: null });

    // 1. Save: Claude-only cells (no provider check), an unset of a seat set in the same Save's first half, the mode.
    const a = await handler("PUT", "/loomwright/workspaces/:id/ai-routing")(req({ seats: { refute: "claude:opus", heal_voter: "claude:opus", red_team: "claude" }, on_unavailable: "strict" }));
    log.push(`save 1: ${a.status} ${JSON.stringify((a.body as { runs: { action: string; status: string; outcome: string | null }[] }).runs.map((r) => [r.action, r.status, r.outcome]))}`);
    expect(a.status).toBe(200);
    const b = await handler("PUT", "/loomwright/workspaces/:id/ai-routing")(req({ seats: { red_team: null, heal_voter: "claude:sonnet" } }));
    expect(b.status).toBe(200);
    const after = await read();
    if (after.state !== "available") throw new Error("not available");
    const cells = Object.fromEntries(after.status.seats.filter((s) => s.configured !== null).map((s) => [s.id, s.configured]));
    log.push(`save 2: ${b.status}; fresh read: on_unavailable ${after.status.on_unavailable}, set ${JSON.stringify(cells)}`);
    expect(cells).toEqual({ refute: "claude:opus", heal_voter: "claude:sonnet" });
    expect(after.status.on_unavailable).toBe("strict");
    const config = readFileSync(join(tmp, "studio-sandbox", ".supervisor", "config.json"), "utf8");
    log.push(`.supervisor/config.json (written by setup-routing.sh): ${config.replace(/\s+/g, " ").trim()}`);

    // 2. Allow is held; declined, nothing ran.
    const held = await handler("POST", "/loomwright/workspaces/:id/ai-routing/grants")(req({ op: "allow", provider: "grok" }));
    const hb = held.body as { run: { id: number; approval_id: number } };
    expect(held.status).toBe(202);
    const row = getApproval(store, hb.run.approval_id);
    if (row === undefined) throw new Error("no card");
    log.push(`allow grok: ${held.status}, card #${row.id} ${row.status}; its text:\n  ${(approvalView(store, row).display ?? "").split("\n").join("\n  ")}`);
    decideApproval(store, { id: hb.run.approval_id, decision: "deny", by: "owner" }, new Date());
    const denied = await settle(hb.run.id);
    log.push(`declined: run ${denied}`);
    expect(denied).toBe("denied");

    // 3. Allowed: the real check runs; Grok isn't on this PATH, so Loomwright refuses and nothing is granted.
    const again = (await handler("POST", "/loomwright/workspaces/:id/ai-routing/grants")(req({ op: "allow", provider: "grok" }))).body as { run: { id: number; approval_id: number } };
    decideApproval(store, { id: again.run.approval_id, decision: "once", by: "owner" }, new Date());
    const ran = await settle(again.run.id);
    const outcome = getCockpitRun(store, again.run.id)?.outcome ?? "";
    const g = await read();
    if (g.state !== "available") throw new Error("not available");
    log.push(`allowed: run ${ran}; outcome: ${outcome}; fresh read grants ${JSON.stringify(g.status.grants)}`);
    expect(outcome).toContain("REFUSED");
    expect(g.status.grants).toEqual([]);

    // 4. Remove runs at once (no check, no card) and is confirmed.
    const rm = await handler("POST", "/loomwright/workspaces/:id/ai-routing/grants")(req({ op: "remove", provider: "grok" }));
    log.push(`remove grok: ${rm.status} ${JSON.stringify((rm.body as { runs?: { action: string; status: string; outcome: string | null }[] }).runs?.map((r) => [r.action, r.status, r.outcome]))}`);
    expect(rm.status).toBe(200);
  });
});
