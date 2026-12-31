// D326: what the Automations page asks the kernel for. An idea is the app's text until the owner presses; the press
// makes an ordinary draft of Wright's that says exactly what the card said, runs nothing and turns nothing on.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/index.js";
import { automationRoutes } from "../src/gui/automations.js";
import { getPlaybook, linkedTriggerOf, listPlaybookVersions, listPlaybooks, updatePlaybook } from "../src/playbooks/store.js";
import { POLL_SOURCES } from "../src/triggers/index.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

const NOW = "2026-12-31T10:00:00.000Z";
const BODY = { name: "Evening wrap-up", intent: "Tell the owner what got done today.", cron: "0 18 * * 1-5", tz: "Europe/Berlin", model: "claude-sonnet-5-6", token_limit: 200_000 };

let env: LoopEnv;
beforeEach(() => {
  env = loopEnv(NOW);
});
afterEach(() => env.cleanup());

function call(method: string, path: string, body?: unknown, client: "app" | "session" = "app"): Promise<ContributedRouteResponse> {
  const route = automationRoutes.find((r) => r.method === method && r.path === path);
  if (route === undefined) throw new Error(`no route ${path}`);
  const req: ContributedRouteRequest = { params: {}, query: {}, body, store: env.store, now: env.now, caller: { client } };
  return route.handler(req);
}
const press = (body: unknown, client?: "app" | "session") => call("POST", "/automations/drafts", body, client);
const count = (table: string): number => env.store.prepare<[], number>(`SELECT COUNT(*) FROM ${table}`).pluck().get() ?? -1;

describe("GET /automations/starts", () => {
  it("names what this kernel can start a playbook on, and writes nothing", async () => {
    expect(await call("GET", "/automations/starts")).toEqual({ status: 200, body: { sources: [...POLL_SOURCES] } });
    expect([count("playbooks"), count("triggers")]).toEqual([0, 0]);
  });
});

describe("POST /automations/drafts", () => {
  it("makes one ordinary draft with the card's values, each set by the owner, and starts nothing", async () => {
    const res = await press(BODY);
    expect(res.status).toBe(201);
    const { playbook } = res.body as { playbook: { id: number } };
    const row = getPlaybook(env.store, playbook.id);
    expect(row).toMatchObject({
      name: BODY.name,
      slug: "evening-wrap-up",
      intent: BODY.intent,
      owning_agent: "wright",
      status: "draft",
      version: 1,
      mode: "draft",
      model: BODY.model,
      token_limit_per_day: BODY.token_limit,
      dedupe_key_spec: '["playbook.id","trigger.scheduled_at"]',
      model_set_by: "owner",
      token_limit_set_by: "owner",
      mode_set_by: "owner",
      dedupe_key_set_by: "owner",
    });
    expect(linkedTriggerOf(env.store, row!)).toMatchObject({ kind: "cron", spec: { cron: BODY.cron, tz: BODY.tz } });
    expect(listPlaybookVersions(env.store, playbook.id)).toHaveLength(1);
    expect([count("playbook_runs"), count("sessions"), count("approvals"), count("event_queue")]).toEqual([0, 0, 0, 0]);
    const event = env.store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'playbook_created'").pluck().get();
    expect(JSON.parse(event ?? "{}")).toMatchObject({ playbook_id: playbook.id, by: "owner" });
  });

  it("a press sent again, its answer lost, makes no second one; another idea does", async () => {
    const first = (await press(BODY)).body as { playbook: { id: number } };
    expect(await press(BODY)).toMatchObject({ status: 200, body: { created: false, playbook: { id: first.playbook.id } } });
    expect((await press({ ...BODY, intent: "Tell the owner something else." })).status).toBe(201);
    expect(listPlaybooks(env.store, { all: true })).toHaveLength(2);
  });

  it("Wright can still reword it when asked, and can't raise the limit the owner saw", async () => {
    const { playbook } = (await press(BODY)).body as { playbook: { id: number } };
    expect(updatePlaybook(env.store, { agent: "wright", id: playbook.id, changes: { intent: "Shorter." } }, env.now()).playbook.intent).toBe("Shorter.");
    expect(() => updatePlaybook(env.store, { agent: "wright", id: playbook.id, changes: { token_limit: 9_000_000 } }, env.now())).toThrow(/the owner set this value/);
  });

  it("refuses a session, and changes nothing", async () => {
    expect(await press(BODY, "session")).toMatchObject({ status: 403, body: { error: "session_refused" } });
    expect(count("playbooks")).toBe(0);
  });

  it.each([
    ["nothing", undefined],
    ["a list", []],
    ["a missing field", { ...BODY, tz: undefined }],
    ["a field it doesn't know", { ...BODY, mode: "live" }],
    ["a limit that is a word", { ...BODY, token_limit: "lots" }],
    ["no limit", { ...BODY, token_limit: 0 }],
    ["a time that is none", { ...BODY, cron: "at six" }],
    ["a zone that is none", { ...BODY, tz: "Nowhere/Land" }],
    ["an empty name", { ...BODY, name: " " }],
    ["no model", { ...BODY, model: "" }],
  ])("refuses %s, and leaves no playbook and no trigger", async (_what, body) => {
    expect((await press(body)).status).toBe(400);
    expect([count("playbooks"), count("triggers"), count("playbook_versions")]).toEqual([0, 0, 0]);
  });
});
