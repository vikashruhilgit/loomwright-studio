// Phase 8 item 23c (D50): the owner picks Draft or Live on the one enable
// approval card. `POST /approvals/:id/approve` carries the owner's `mode`
// (`kernel/src/approvals/routes.ts`), `decideApproval` checks it before any
// write (`kernel/src/approvals/store.ts`), the enable's applier passes it from
// `AppliedApproval.ownerMode` (never the held input) to `enableApproved`
// (`kernel/src/playbooks/enable.ts`), and `enablePlaybook` sets `mode = 'live'`,
// `mode_set_by = 'owner'` in its one write, at the approved version, after every
// enable check (`kernel/src/playbooks/store.ts`). Draft (no `mode`, or `"draft"`)
// is today's enable, byte for byte.
//
// A temp data dir, a fixed clock and the real loopback API with the real
// approvals routes and the playbooks feature's real applier. The enable is held
// the way the gate holds it (`holdOrUseGrant` with the rail's `{tool, input, cwd}`
// payload and the version as `subject_version`). No daemon, model or network.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { ApprovalError, approvalsContribution, decideApproval, getApproval, holdOrUseGrant, requestApproval } from "../src/approvals/index.js";
import { OWNER_MODE_ACTIONS, KERNEL_APPLIED_ACTIONS } from "../src/approvals/store.js";
import { mergeContributions } from "../src/features/contribution.js";
import { appendEvent } from "../src/loop/internal.js";
import { playbooksContribution } from "../src/playbooks/index.js";
import { ENABLE_TOOL_NAME } from "../src/playbooks/enable.js";
import { PlaybookError, createPlaybook, disablePlaybook, getPlaybook, listPlaybookVersions, updatePlaybook } from "../src/playbooks/store.js";
import { ALWAYS_HELD_TOOLS } from "../src/sessions/policy.js";
import { Store } from "../src/store/index.js";
import { approvalApplierOf } from "../src/tools/server.js";
import { count, events } from "./loop-helpers.js";
import { stubProvider, unexpectedAbandon } from "./session-fakes.js";

const NOW = new Date("2026-12-01T10:00:00.000Z");
const TOKEN = "fedcba9876543210".repeat(4);
const ENABLE_FULL = `mcp__kernel__${ENABLE_TOOL_NAME}`;
const CRON = { kind: "cron" as const, spec: "0 9 * * 1-5", tz: "UTC" };

let tmp: string;
let store: Store;
let server: ApiServer;
let n = 0;

async function serve(withApplier: boolean): Promise<ApiServer> {
  return startApiServer(
    {
      store,
      sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon },
      loop: { start: () => {}, stop: async () => {} },
      authProviders: [stubProvider()],
      token: TOKEN,
      routes: mergeContributions([approvalsContribution]).routes,
      ...(withApplier ? { approvalApplier: approvalApplierOf(playbooksContribution.tools ?? []) } : {}),
    },
    { now: () => NOW },
  );
}

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), "studio-enable-live-"));
  store = new Store({ dataDir: tmp });
  server = await serve(true);
});

afterEach(async () => {
  await server.close();
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** Wright's draft at version 1, with a `done` dry run of that version unless `dryRun` is false. */
function draft(dryRun = true): number {
  const { playbook } = createPlaybook(store, { agent: "wright", name: `Daily ${++n}`, intent: "Summarise what changed in the repo.", trigger: CRON }, NOW);
  if (dryRun) {
    store
      .prepare("INSERT INTO playbook_runs (playbook, version, kind, status, result_json, ended_at) VALUES (?, ?, 'dry_run', 'done', '{}', ?)")
      .run(playbook.id, playbook.version, NOW.toISOString());
  }
  return playbook.id;
}

/** The enable held the way the gate holds it: from `agent`'s session, the rail's payload, the current version as `subject_version`. */
function heldEnable(playbookId: number, input: Record<string, unknown> = {}, agent = "wright"): number {
  const sessionId = Number(store.prepare("INSERT INTO sessions (agent, status) VALUES (?, 'running')").run(agent).lastInsertRowid);
  const version = getPlaybook(store, playbookId)?.version as number;
  const outcome = holdOrUseGrant(
    store,
    {
      agent,
      sessionId,
      action: ENABLE_TOOL_NAME,
      payload: { tool: ENABLE_FULL, input: { id: playbookId, idempotency_key: `e${++n}`, ...input }, cwd: "/" },
      tool: ENABLE_FULL,
      display: `Enable playbook #${playbookId} at version ${version}`,
      subjectVersion: version,
    },
    NOW,
  );
  expect(outcome.kind).toBe("held");
  return outcome.id;
}

async function approve(id: number, body: unknown, on: ApiServer = server): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${on.port}/approvals/${id}/approve`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** The row's status, version, mode and setter. */
function modeOf(id: number) {
  const row = getPlaybook(store, id);
  return { status: row?.status, version: row?.version, mode: row?.mode, mode_set_by: row?.mode_set_by };
}

/** Everything a decision could write: events, queued events, versions, approvals decided. */
function written(): number[] {
  return [
    count(store, "SELECT count(*) FROM events"),
    count(store, "SELECT count(*) FROM event_queue"),
    count(store, "SELECT count(*) FROM playbook_versions"),
    count(store, "SELECT count(*) FROM approvals WHERE status <> 'pending'"),
  ];
}

const payloadsOf = (kind: string) => events(store, kind).map((e) => e.payload as Record<string, unknown>);
const messageText = (approvalId: number): string =>
  (JSON.parse(store.prepare<[string], string>("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`approval:${approvalId}`) ?? "{}") as { text?: string }).text ?? "";

describe("Allow once with Live enables it live at the approved version (AC2)", () => {
  it("one transaction: enabled, mode live, mode_set_by owner, version unchanged, no new version or playbook_updated; the events carry mode live and the sentence says live", async () => {
    const id = draft();
    const approvalId = heldEnable(id);
    const slug = getPlaybook(store, id)?.slug as string;
    const versionsBefore = listPlaybookVersions(store, id);
    const updatedBefore = payloadsOf("playbook_updated").length;

    const res = await approve(approvalId, { decision: "once", mode: "live" });

    expect(res.status).toBe(200);
    expect(modeOf(id)).toEqual({ status: "enabled", version: 1, mode: "live", mode_set_by: "owner" });
    expect(listPlaybookVersions(store, id)).toEqual(versionsBefore);
    expect(payloadsOf("playbook_updated")).toHaveLength(updatedBefore);
    expect(payloadsOf("playbook_enabled")).toEqual([{ playbook_id: id, version: 1, approval_id: approvalId, by: "owner", mode: "live" }]);
    const applied = `The kernel enabled playbook ${slug} (#${id}) at version 1 on approval ${approvalId}, in live mode: the owner chose Live, so its outward calls now go through the approval gate.`;
    expect(payloadsOf("approval_decided")).toEqual([{ id: approvalId, decision: "once", by: "owner", client: "app", action: ENABLE_TOOL_NAME, applied, mode: "live" }]);
    expect((res.body.approval as Record<string, unknown>).applied).toBe(applied);
    expect(messageText(approvalId)).toBe(`approved approval ${approvalId}: ${ENABLE_TOOL_NAME}. ${applied} Nothing to repeat.`);
  });
});

describe("Allow once with Draft is today's enable, byte for byte (AC2)", () => {
  it.each([
    ["no mode", { decision: "once" }],
    ['mode "draft"', { decision: "once", mode: "draft" }],
  ])("%s: enabled at version 1, mode draft with no setter, and the events and sentence are exactly as before (no mode key anywhere)", async (_name, body) => {
    const id = draft();
    const approvalId = heldEnable(id);
    const slug = getPlaybook(store, id)?.slug as string;

    expect((await approve(approvalId, body)).status).toBe(200);

    expect(modeOf(id)).toEqual({ status: "enabled", version: 1, mode: "draft", mode_set_by: null });
    const applied = `The kernel enabled playbook ${slug} (#${id}) at version 1 on approval ${approvalId}.`;
    expect(JSON.stringify(payloadsOf("playbook_enabled"))).toBe(JSON.stringify([{ playbook_id: id, version: 1, approval_id: approvalId, by: "owner" }]));
    expect(JSON.stringify(payloadsOf("approval_decided"))).toBe(JSON.stringify([{ id: approvalId, decision: "once", by: "owner", client: "app", action: ENABLE_TOOL_NAME, applied }]));
    expect(messageText(approvalId)).toBe(`approved approval ${approvalId}: ${ENABLE_TOOL_NAME}. ${applied} Nothing to repeat.`);
  });
});

describe("a refused enable sets no mode, Live or not (AC3)", () => {
  /** Approve with Live and expect the apply refused `reason`: the approval is decided, the playbook keeps its status and mode, and nothing records live. */
  async function refusedLive(id: number, approvalId: number, reason: string, status: string): Promise<void> {
    const res = await approve(approvalId, { decision: "once", mode: "live" });
    expect(res.status).toBe(200);
    expect(res.body.approval).toMatchObject({ status: "approved", apply_refused: reason });
    expect(modeOf(id)).toMatchObject({ status, mode: "draft", mode_set_by: null });
    expect(payloadsOf("playbook_enabled")).toEqual([]);
    const decided = payloadsOf("approval_decided");
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ apply_refused: reason });
    expect("mode" in (decided[0] as object)).toBe(false);
  }

  it("no done dry run of the current version: refused no_dry_run, and mode stays draft", async () => {
    const id = draft();
    const approvalId = heldEnable(id);
    store.prepare("DELETE FROM playbook_runs WHERE playbook = ?").run(id);
    await refusedLive(id, approvalId, "no_dry_run", "draft");
  });

  it("an edit after the hold (a new version): refused version_changed, and mode stays draft", async () => {
    const id = draft();
    const approvalId = heldEnable(id);
    updatePlaybook(store, { id, agent: "wright", changes: { intent: "Summarise the repo, now with links." } }, NOW);
    await refusedLive(id, approvalId, "version_changed", "draft");
    expect(getPlaybook(store, id)?.version).toBe(2);
  });

  it("a playbook_updated after the hold at the same version: refused version_changed, and mode stays draft", async () => {
    const id = draft();
    const approvalId = heldEnable(id);
    appendEvent(store, "playbook_updated", { sessionId: null, taskId: null }, { playbook_id: id, version: 1, by: "wright", fields: ["intent"] }, NOW.toISOString());
    await refusedLive(id, approvalId, "version_changed", "draft");
  });

  it("the owner turned it off after the hold: refused turned_off_by_owner, it stays off and draft", async () => {
    const id = draft();
    const approvalId = heldEnable(id);
    disablePlaybook(store, { id, by: "owner" }, NOW);
    await refusedLive(id, approvalId, "turned_off_by_owner", "disabled");
  });

  it("an enable another agent asked for: refused not_owner, and mode stays draft", async () => {
    const id = draft();
    const approvalId = heldEnable(id, {}, "ada");
    await refusedLive(id, approvalId, "not_owner", "draft");
  });
});

describe("an agent never sets Live (AC4, AC5)", () => {
  it("Wright's create or update with mode live is refused live_mode_owner_only, nothing written, and the message names no studio command but the enable card's Live and the playbook page's Draft/Live control", () => {
    const id = draft();
    const before = written();
    const refusals: unknown[] = [];
    for (const attempt of [
      () => createPlaybook(store, { agent: "wright", name: "Live one", intent: "x", trigger: CRON, mode: "live" }, NOW),
      () => updatePlaybook(store, { id, agent: "wright", changes: { mode: "live" } }, NOW),
    ]) {
      try {
        attempt();
      } catch (err) {
        refusals.push(err);
      }
    }
    expect(refusals).toHaveLength(2);
    for (const err of refusals) {
      expect(err).toBeInstanceOf(PlaybookError);
      expect((err as PlaybookError).code).toBe("live_mode_owner_only");
      const message = (err as PlaybookError).message;
      expect(message).toMatch(/^live_mode_owner_only: only the owner can set mode live/);
      expect(message).not.toMatch(/studio/);
      expect(message).toContain("Live on the playbook's enable approval card");
      expect(message).toContain("Draft/Live control on its playbook page");
    }
    expect(written()).toEqual(before);
    expect(modeOf(id)).toMatchObject({ mode: "draft", mode_set_by: null });
  });

  it("kernel_playbook_enable's description names no studio command and points to the enable card's Live choice; its shape has no mode", () => {
    const tool = (playbooksContribution.tools ?? []).find((t) => t.name === ENABLE_TOOL_NAME);
    expect(tool).toBeDefined();
    expect(tool?.description).not.toMatch(/studio/);
    expect(tool?.description).toContain("choose Live on the enable card");
    expect(Object.keys(tool?.shape ?? {})).toEqual(["id", "idempotency_key", "enable_anyway"]);
  });

  it("a mode key in the held input is dropped by the applier's parse: Allow once with no mode enables it as a draft", async () => {
    const id = draft();
    const approvalId = heldEnable(id, { mode: "live" });
    expect((await approve(approvalId, { decision: "once" })).status).toBe(200);
    expect(modeOf(id)).toEqual({ status: "enabled", version: 1, mode: "draft", mode_set_by: null });
    expect(payloadsOf("playbook_enabled")[0]).not.toHaveProperty("mode");
  });

  it("the enable is the one held action a mode rides on, kernel-applied and always held", () => {
    expect([...OWNER_MODE_ACTIONS]).toEqual([ENABLE_FULL]);
    for (const tool of OWNER_MODE_ACTIONS) {
      expect(KERNEL_APPLIED_ACTIONS).toContain(tool);
      expect(ALWAYS_HELD_TOOLS).toContain(tool);
    }
  });
});

describe("the approve route refuses a mode it can't apply, deciding nothing (AC4, AC6)", () => {
  it.each([["LIVE"], ["Live"], [""], [1], [null], [true], [{ mode: "live" }], [["live"]]])("mode %j is 400 invalid_body and nothing is decided or enabled", async (mode) => {
    const id = draft();
    const approvalId = heldEnable(id);
    const before = written();
    const res = await approve(approvalId, { decision: "once", mode });
    expect(res).toEqual({ status: 400, body: { error: "invalid_body", message: 'mode must be "draft" or "live"' } });
    expect(getApproval(store, approvalId)?.status).toBe("pending");
    expect(written()).toEqual(before);
    expect(modeOf(id)).toEqual({ status: "draft", version: 1, mode: "draft", mode_set_by: null });
  });

  it.each([["live"], ["draft"]])('mode "%s" with decision always is 400 invalid_approval, never 409 always_not_supported; nothing decided', async (mode) => {
    const id = draft();
    const approvalId = heldEnable(id);
    const before = written();
    const res = await approve(approvalId, { decision: "always", mode });
    expect(res).toEqual({ status: 400, body: { error: "invalid_approval", message: "a mode goes only with a once approval" } });
    expect(getApproval(store, approvalId)?.status).toBe("pending");
    expect(written()).toEqual(before);
    expect(modeOf(id).status).toBe("draft");
    // An always with no mode still gets the always refusal it always got.
    expect((await approve(approvalId, { decision: "always" })).status).toBe(409);
  });

  it.each([["live"], ["draft"]])('mode "%s" on an approval that is not a held enable is 400 invalid_approval; nothing decided', async (mode) => {
    const sessionId = Number(store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
    const push = holdOrUseGrant(store, { agent: "wright", sessionId, action: "git push", payload: { tool: "Bash", command: "git push", cwd: "/" }, tool: "Bash" }, NOW).id;
    const create = holdOrUseGrant(
      store,
      { agent: "wright", sessionId, action: "kernel_agent_create", payload: { tool: "mcp__kernel__kernel_agent_create", input: { idempotency_key: "k" }, cwd: "/" }, tool: "mcp__kernel__kernel_agent_create" },
      NOW,
    ).id;
    // An enable an agent asked for with kernel_approval_request (source "tool") is never applied, so it takes no mode either.
    const id = draft();
    const asked = requestApproval(store, { agent: "wright", sessionId, action: ENABLE_TOOL_NAME, payload: { tool: ENABLE_FULL, input: { id, idempotency_key: "k" } }, source: "tool" }, NOW).id;
    const before = written();
    for (const target of [push, create, asked]) {
      const res = await approve(target, { decision: "once", mode });
      expect(res).toEqual({ status: 400, body: { error: "invalid_approval", message: "a mode is only for the approval of a held playbook enable" } });
      expect(getApproval(store, target)?.status).toBe("pending");
    }
    expect(written()).toEqual(before);
    expect(modeOf(id).status).toBe("draft");
  });

  it("with no kernel applier nothing would apply the mode, so it is refused rather than silently dropped", async () => {
    const bare = await serve(false);
    try {
      const id = draft();
      const approvalId = heldEnable(id);
      const before = written();
      const res = await approve(approvalId, { decision: "once", mode: "live" }, bare);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("invalid_approval");
      expect(getApproval(store, approvalId)?.status).toBe("pending");
      expect(written()).toEqual(before);
    } finally {
      await bare.close();
    }
  });

  it("decideApproval itself refuses a mode that is not draft or live (a caller other than the route), writing nothing", () => {
    const id = draft();
    const approvalId = heldEnable(id);
    const before = written();
    const apply = approvalApplierOf(playbooksContribution.tools ?? []);
    const attempt = () => decideApproval(store, { id: approvalId, decision: "once", by: "owner", ownerMode: "LIVE" as never }, NOW, apply);
    expect(attempt).toThrow(ApprovalError);
    expect(attempt).toThrow('mode must be "draft" or "live"');
    expect(getApproval(store, approvalId)?.status).toBe("pending");
    expect(written()).toEqual(before);
  });

  it("a deny reads no mode: it denies, and enables nothing", async () => {
    const id = draft();
    const approvalId = heldEnable(id);
    const res = await fetch(`http://127.0.0.1:${server.port}/approvals/${approvalId}/deny`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "live" }),
    });
    expect(res.status).toBe(200);
    expect(getApproval(store, approvalId)).toMatchObject({ status: "denied", decision: "deny" });
    expect(modeOf(id)).toEqual({ status: "draft", version: 1, mode: "draft", mode_set_by: null });
    expect("mode" in (payloadsOf("approval_decided")[0] ?? {})).toBe(false);
  });
});
