// D147 step 3: the owner's writes to a project's AI routing (`src/loomwright/ai-routing-write.ts`, `PUT` and `POST …/grants`
// on `/loomwright/workspaces/:id/ai-routing`, and the grant hold in `startCockpitAction`). Every write is one of
// Loomwright's own guarded routing actions; the declarations below are Loomwright's own (loomwright#1241 and #1243's
// `loomwright/capabilities.json`), parsed by Studio's real parser. A fake `setup-routing.sh` keeps the routing in memory
// and answers `status --json` from it, the way the real script does on a scratch repo: a real `Store`, a temp git
// checkout, never a real Loomwright install, a provider, a session or a model.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvalView, decideApproval, getApproval } from "../src/approvals/store.js";
import { LOOMWRIGHT_DUE_WORK, loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { getCockpitRun } from "../src/loomwright/actions.js";
import type { CockpitActionDef } from "../src/loomwright/actions.js";
import type { AiRoutingView, RoutingStatus } from "../src/loomwright/ai-routing.js";
import {
  grantCardLines,
  grantConfirmed,
  grantWriteOf,
  isAiRoutingWrite,
  packWords,
  routingWritesOf,
  saveUnconfirmed,
  saveWriteOf,
  SEATS_WORD_MAX,
} from "../src/loomwright/ai-routing-write.js";
import { parseCockpitSections } from "../src/loomwright/cockpit-contract.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import type { ReportInstall } from "../src/loomwright/reports.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-18T10:00:00.000Z");
const HOST = { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "host mode" };

const ROUTING_REPORT_DECL = { name: "routing-status", script: "scripts/setup-routing.sh", args: ["status", "--json"], schema_version: 1, host_mode_safe: true, scope: "checkout", typical_seconds: 3 };

/** Loomwright's own routing actions (loomwright#1241 + #1243 capabilities.json), verbatim. */
const ROUTING_ACTIONS: readonly Record<string, unknown>[] = [
  {
    "args": [
      "apply",
      "--seat",
      "<route>"
    ],
    "effect": "outward",
    "manual_only": true,
    "name": "routing.set-seat",
    "needs_input": [
      "route"
    ],
    "never_from_host": false,
    "refuses": "refuses a route not <seat>=<provider>[:<model>], an unknown seat, a bad provider or model name, a provider the check does not grade usable for that seat and a write seat in a repo that refuses routed edits (one REFUSED line, exit 0, nothing written); re-runs setup-providers.sh check when it names a non-Claude provider, which sends one fixed prompt (no repo content) to each installed provider CLI",
    "report": null,
    "script": "scripts/setup-routing.sh"
  },
  {
    "args": [
      "apply",
      "--seats",
      "<routes>"
    ],
    "effect": "outward",
    "manual_only": true,
    "name": "routing.set-seats",
    "needs_input": [
      "routes"
    ],
    "never_from_host": false,
    "refuses": "refuses a list holding an empty item or any route not <seat>=<provider>[:<model>], an unknown seat, a bad provider or model name, a provider the check does not grade usable for that seat and a write seat in a repo that refuses routed edits; one bad item refuses the whole list (one REFUSED line, exit 0, nothing written); routes every listed seat in one write and runs setup-providers.sh check at most once for the whole list when it names a non-Claude provider, which sends one fixed prompt (no repo content) to each installed provider CLI",
    "report": null,
    "script": "scripts/setup-routing.sh"
  },
  {
    "args": [
      "apply",
      "--on-unavailable",
      "<mode>"
    ],
    "effect": "local-write",
    "manual_only": true,
    "name": "routing.set-on-unavailable",
    "needs_input": [
      "mode"
    ],
    "never_from_host": false,
    "refuses": "refuses a mode other than fallback_to_default or strict, and an unparseable or symlinked repo config (one REFUSED or ABORTED line, exit 0, nothing written)",
    "report": null,
    "script": "scripts/setup-routing.sh"
  },
  {
    "args": [
      "apply",
      "--grant",
      "<provider>"
    ],
    "effect": "outward",
    "manual_only": true,
    "name": "routing.grant",
    "needs_input": [
      "provider"
    ],
    "never_from_host": false,
    "refuses": "refuses claude, a bad provider name, a provider the check does not grade usable and a repo with no slug (one REFUSED line, exit 0, nothing written); the grant lets read seats send this repo's prompts to the provider; re-runs setup-providers.sh check when it names a non-Claude provider, which sends one fixed prompt (no repo content) to each installed provider CLI",
    "report": null,
    "script": "scripts/setup-routing.sh"
  },
  {
    "args": [
      "apply",
      "--grant-write",
      "<write_grant>"
    ],
    "effect": "outward",
    "manual_only": true,
    "name": "routing.grant-write",
    "needs_input": [
      "write_grant"
    ],
    "never_from_host": false,
    "refuses": "refuses a value not <write-seat>=<provider>, claude, a provider the check does not grade usable for write seats and a repo that refuses routed edits (one REFUSED line, exit 0, nothing written); the write grant lets that write seat send the files it reads to the provider and apply its edits here; re-runs setup-providers.sh check when it names a non-Claude provider, which sends one fixed prompt (no repo content) to each installed provider CLI",
    "report": null,
    "script": "scripts/setup-routing.sh"
  },
  {
    "args": [
      "revoke",
      "--seat",
      "<seat>"
    ],
    "effect": "local-write",
    "manual_only": true,
    "name": "routing.unset-seat",
    "needs_input": [
      "seat"
    ],
    "never_from_host": false,
    "refuses": "refuses an unknown seat and an unparseable or symlinked repo config (one REFUSED or ABORTED line, exit 0, nothing written); a seat with no route is a no-op",
    "report": null,
    "script": "scripts/setup-routing.sh"
  },
  {
    "args": [
      "revoke",
      "--seats",
      "<seats>"
    ],
    "effect": "local-write",
    "manual_only": true,
    "name": "routing.unset-seats",
    "needs_input": [
      "seats"
    ],
    "never_from_host": false,
    "refuses": "refuses a list holding an empty item or an unknown seat, and an unparseable or symlinked repo config; one bad item refuses the whole list (one REFUSED or ABORTED line, exit 0, nothing written); a listed seat with no route is skipped; calls no provider",
    "report": null,
    "script": "scripts/setup-routing.sh"
  },
  {
    "args": [
      "revoke",
      "--grant",
      "<provider>"
    ],
    "effect": "local-write",
    "manual_only": true,
    "name": "routing.revoke-grant",
    "needs_input": [
      "provider"
    ],
    "never_from_host": false,
    "refuses": "refuses claude, a bad provider name and a repo with no slug (one REFUSED line, exit 0, nothing written); takes the provider out of this repo's grant and every write grant, so nothing of this repo is sent to it; calls no provider",
    "report": null,
    "script": "scripts/setup-routing.sh"
  },
  {
    "args": [
      "revoke",
      "--grant-write",
      "<write_grant>"
    ],
    "effect": "local-write",
    "manual_only": true,
    "name": "routing.revoke-write-grant",
    "needs_input": [
      "write_grant"
    ],
    "never_from_host": false,
    "refuses": "refuses a value not <write-seat>=<provider>, an unknown write seat and a bad provider name (one REFUSED line, exit 0, nothing written); takes back that one write seat's grant only; calls no provider",
    "report": null,
    "script": "scripts/setup-routing.sh"
  }
];

const READ_SEATS = ["plan_reviewer", "orchestrator", "rubric_grader", "heal_voter", "refute", "drain_reviewer", "fallback_reviewer", "evaluate_reviewer", "postmortem_classifier", "dreaming_analysis", "capability_check", "red_team", "code_reviewer", "product_owner"];
const WRITE_SEATS = ["worker", "heal_fix", "drain_fix"];

/** The fake setup-routing's state: what `.supervisor/config.json` and the egress file would hold. */
interface Lw {
  version: string;
  actions: readonly Record<string, unknown>[];
  seats: Record<string, string>;
  onUnavailable: string | null;
  grants: string[];
  writeGrants: Record<string, string[]>;
  /** Providers the check grades not usable: apply refuses them, as the real script does (exit 0). */
  unusable: string[];
  calls: string[][];
  checks: number;
}

const lwOf = (over: Partial<Lw> = {}): Lw => ({ version: "18.29.0", actions: ROUTING_ACTIONS, seats: {}, onUnavailable: null, grants: [], writeGrants: {}, unusable: [], calls: [], checks: 0, ...over });

function body(lw: Lw): string {
  const seat = (id: string, kind: string) => {
    const cell = lw.seats[id] ?? null;
    const p = cell === null ? "claude" : (cell.split(":")[0] as string);
    const granted = p === "claude" || (kind === "write" ? (lw.writeGrants[id] ?? []).includes(p) : lw.grants.includes(p));
    return {
      id,
      kind,
      provider: granted ? p : "claude",
      model: granted && cell?.includes(":") ? cell.slice(cell.indexOf(":") + 1) : null,
      source: cell === null ? "default" : "config",
      reason: granted ? null : kind === "write" ? "write_not_granted" : "provider_not_granted",
      on_unavailable: lw.onUnavailable ?? "fallback_to_default",
      configured: cell,
    };
  };
  return JSON.stringify({
    schema_version: 1,
    repo: "acme/widgets",
    routing_state: Object.keys(lw.seats).length > 0 || lw.onUnavailable !== null ? "present" : "absent",
    routing: Object.keys(lw.seats).length > 0 || lw.onUnavailable !== null ? { seats: lw.seats, ...(lw.onUnavailable === null ? {} : { on_unavailable: lw.onUnavailable }) } : null,
    grants: lw.grants,
    write_grants: lw.writeGrants,
    requested: [],
    seats: [...READ_SEATS.map((s) => seat(s, "read")), ...WRITE_SEATS.map((s) => seat(s, "write"))],
  });
}

/** The fake `setup-routing.sh apply|revoke`: what the real one writes for each flag, REFUSED (exit 0) on an unusable provider. */
function setupRouting(lw: Lw, args: readonly string[]): string {
  lw.calls.push([...args]);
  const [sub, flag, value] = args as [string, string, string];
  const probe = (p: string): string | null => {
    if (p === "claude") return null;
    lw.checks += 1;
    return lw.unusable.includes(p) ? `${sub} routing: REFUSED (provider_not_usable) — \`setup-providers.sh check\` reports '${p}' as: not usable; nothing was written.` : null;
  };
  if (sub === "apply" && flag === "--seats") {
    const items = value.split(",").map((r) => r.split("=") as [string, string]);
    const providers = [...new Set(items.map(([, c]) => c.split(":")[0] as string))].filter((p) => p !== "claude");
    if (providers.length > 0) {
      lw.checks += 1; // one check for the whole list
      const bad = providers.find((p) => lw.unusable.includes(p));
      if (bad !== undefined) return `apply routing: REFUSED (provider_not_usable) — '${bad}' is not usable; nothing was written.`;
    }
    for (const [s, c] of items) lw.seats[s] = c;
    return "apply routing: applied";
  }
  if (sub === "revoke" && flag === "--seats") {
    for (const s of value.split(",")) delete lw.seats[s];
    return "revoke routing: revoked";
  }
  if (sub === "apply" && flag === "--on-unavailable") {
    lw.onUnavailable = value;
    return "apply routing: applied";
  }
  if (sub === "apply" && flag === "--grant") {
    const refused = probe(value);
    if (refused !== null) return refused.replace("routing", "grant");
    if (!lw.grants.includes(value)) lw.grants.push(value);
    return "apply grant: applied";
  }
  if (sub === "apply" && flag === "--grant-write") {
    const [s, p] = value.split("=") as [string, string];
    const refused = probe(p);
    if (refused !== null) return refused.replace("routing", "write grant");
    (lw.writeGrants[s] ??= []).push(p);
    return "apply write grant: applied";
  }
  if (sub === "revoke" && flag === "--grant") {
    lw.grants = lw.grants.filter((p) => p !== value);
    for (const k of Object.keys(lw.writeGrants)) lw.writeGrants[k] = (lw.writeGrants[k] ?? []).filter((p) => p !== value);
    return "revoke grant: revoked";
  }
  if (sub === "revoke" && flag === "--grant-write") {
    const [s, p] = value.split("=") as [string, string];
    lw.writeGrants[s] = (lw.writeGrants[s] ?? []).filter((x) => x !== p);
    return "revoke grant: revoked";
  }
  throw new Error(`the fake setup-routing doesn't know ${args.join(" ")}`);
}

let tmp: string;
let install: string;
let store: Store;
const unregister: (() => void)[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d147w-"));
  install = join(tmp, "loomwright");
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "setup-routing.sh"), "#!/bin/bash\n");
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  for (const u of unregister.splice(0)) u();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function contract(lw: Lw): LoomwrightContract {
  const dropped: string[] = [];
  const sections = parseCockpitSections({ reports: [ROUTING_REPORT_DECL], actions: lw.actions }, install, (n) => dropped.push(n));
  expect(dropped).toEqual([]);
  return {
    plugin_name: "loomwright",
    plugin_version: lw.version,
    contract_schema_version: 1,
    agents: [],
    commands: [],
    skills: [],
    result_schemas: [],
    hooks: [],
    host_switch: HOST,
    cockpit: { ...sections, dropped: [] },
  } as unknown as LoomwrightContract;
}

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-C", cwd, ...args], { encoding: "utf8" });

function checkout(): string {
  const path = join(tmp, "widgets");
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  git(path, "remote", "add", "origin", "https://github.com/acme/widgets.git");
  writeFileSync(join(path, "README.md"), "hi\n");
  git(path, "add", "README.md");
  git(path, "commit", "-q", "-m", "init");
  return path;
}

function saveRow(path: string): number {
  return store
    .prepare<[string, string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?) RETURNING id")
    .pluck()
    .get(path, "acme/widgets", T0.toISOString(), T0.toISOString()) as number;
}

function register(lw: Lw): void {
  const fake = fakeEventSessions({ firstId: 700 });
  unregister.push(
    registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: fake.sessions,
      wrightSettings: () => ({ model: "claude-test-model", permissionMode: "default" }),
      baseEnv: {},
      homeDir: () => tmp,
      resolveInstall: (): ReportInstall => ({ installPath: install, contract: contract(lw) }),
      reportRunner: async (_script, args) => {
        expect(args).toEqual(["status", "--json"]);
        return body(lw);
      },
      guardedRunner: async (script, args) => {
        expect(script).toBe(join(install, "scripts", "setup-routing.sh"));
        return setupRouting(lw, args);
      },
      setupRunner: async () => "",
      gh: async () => "{}",
      readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
      killSwitchEngaged: () => false,
    }),
  );
}

type Handler = (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
function handler(method: string, path: string): Handler {
  const found = loomwrightPart.routes.find((r) => r.method === method && r.path === path);
  if (found === undefined) throw new Error(`no route ${method} ${path}`);
  return found.handler as Handler;
}
const READ = (): Handler => handler("GET", "/loomwright/workspaces/:id/ai-routing");
const SAVE = (): Handler => handler("PUT", "/loomwright/workspaces/:id/ai-routing");
const GRANT = (): Handler => handler("POST", "/loomwright/workspaces/:id/ai-routing/grants");

const req = (id: number, body?: unknown, caller?: { client: string }): ContributedRouteRequest =>
  ({ params: { id: String(id) }, query: {}, body, store, now: () => T0, ...(caller === undefined ? {} : { caller }) }) as unknown as ContributedRouteRequest;

async function readSettled(id: number): Promise<AiRoutingView> {
  for (let i = 0; i < 50; i++) {
    const got = (await READ()(req(id))).body as { routing: AiRoutingView };
    if (got.routing.state !== "reading") return got.routing;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("still reading");
}

const statusOf = (v: unknown): RoutingStatus => {
  const r = v as AiRoutingView;
  if (r.state !== "available") throw new Error(`not available: ${JSON.stringify(r)}`);
  return r.status;
};

async function ready(lw: Lw): Promise<number> {
  register(lw);
  const id = saveRow(checkout());
  await readSettled(id);
  return id;
}

// ---- Pure ------------------------------------------------------------------------------------------------------------

const defs = (names: readonly [string, string][]): CockpitActionDef[] => names.map(([name, input]) => ({ name, kind: "action", needs_input: [input] }) as unknown as CockpitActionDef);
const ALL: [string, string][] = [
  ["routing.set-seats", "routes"],
  ["routing.unset-seats", "seats"],
  ["routing.set-on-unavailable", "mode"],
  ["routing.grant", "provider"],
  ["routing.grant-write", "write_grant"],
  ["routing.revoke-grant", "provider"],
  ["routing.revoke-write-grant", "write_grant"],
];

function status(over: Partial<RoutingStatus> = {}, cells: Record<string, string | readonly string[]> = {}): RoutingStatus {
  const seat = (id: string, kind: "read" | "write") => ({ id, kind, provider: "claude", model: null, source: "default", reason: null, on_unavailable: "fallback_to_default", configured: cells[id] ?? null });
  return { repo: "acme/widgets", routing_state: "absent", on_unavailable: null, grants: [], write_grants: {}, requested: [], seats: [...READ_SEATS.map((s) => seat(s, "read")), ...WRITE_SEATS.map((s) => seat(s, "write"))], ...over };
}

describe("routingWritesOf: the tab changes only what the active install declares", () => {
  it("both parts on with every action and its input; each part off alone; a wrong input is not the action", () => {
    expect(routingWritesOf(defs(ALL), "18.29.0")).toEqual({ save: true, grants: true, why: null });
    expect(routingWritesOf(defs(ALL.filter(([n]) => n !== "routing.set-seats")), "18.29.0")).toMatchObject({ save: false, grants: true, why: expect.stringContaining("This Loomwright (18.29.0) can't change its AI routing") });
    expect(routingWritesOf(defs(ALL.filter(([n]) => n !== "routing.revoke-grant")), "18.29.0")).toMatchObject({ save: true, grants: false });
    expect(routingWritesOf(defs(ALL.map(([n, i]) => [n, n === "routing.grant" ? "name" : i])), "18.29.0").grants).toBe(false);
    // #1241 alone (one route per start) is not enough for Save: one start per seat would run the provider check per seat.
    expect(routingWritesOf(defs([["routing.set-seat", "route"], ...ALL.filter(([n]) => n !== "routing.set-seats")]), "18.29.0").save).toBe(false);
  });
});

describe("grantCardLines: an Allow's card says what is sent where", () => {
  it("a read grant names the provider, the project and what each routed step sends; a write grant names the step and that edits land here", () => {
    const read = grantCardLines("routing.grant", { provider: "grok" }, "widgets");
    expect(read?.[0]).toBe("Allow Grok to receive this project's prompts (widgets).");
    expect(read?.[1]).toContain("sends its prompt, which holds the plan, diff or review thread that step reads, to Grok");
    expect(read?.join(" ")).toContain("one short fixed prompt (no repo content)");
    const write = grantCardLines("routing.grant-write", { write_grant: "drain_fix=cursor" }, "widgets");
    expect(write?.[0]).toBe("Allow Cursor agent to edit code in widgets for one step: Fixes review findings (drain_fix).");
    expect(write?.[1]).toContain("sends the files it reads to Cursor agent");
    expect(write?.[1]).toContain("edits are applied to this project's checkout");
  });

  it("is null for any other action; a grant input it cannot read still gets a card that says so", () => {
    for (const a of ["routing.revoke-grant", "routing.set-seats", "janitor-act"]) expect(grantCardLines(a, { provider: "grok" }, "w")).toBeNull();
    for (const [a, input] of [["routing.grant", { provider: "a b" }], ["routing.grant", {}], ["routing.grant-write", { write_grant: "drain_fix" }], ["routing.grant-write", { write_grant: "drain_fix=cursor=anything" }]] as const) {
      expect(grantCardLines(a, input, "w")?.join("\n")).toContain("What is sent where: unknown");
    }
  });
});

describe("saveWriteOf: a Save is checked against the report and sent in as few starts as fit", () => {
  it("unsets, the mode, then the routes, each packed into one word; what is already set is left out", () => {
    const s = status({}, { refute: "grok", worker: "grok:m1" });
    const plan = saveWriteOf({ seats: { refute: null, worker: "grok:m1", heal_voter: "grok", drain_reviewer: "codex:gpt-5" }, on_unavailable: "strict" }, s);
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.set).toEqual({ heal_voter: "grok", drain_reviewer: "codex:gpt-5" });
    expect(plan.unset).toEqual(["refute"]);
    expect(plan.starts).toEqual([
      { action: "routing.unset-seats", input: { seats: "refute" } },
      { action: "routing.set-on-unavailable", input: { mode: "strict" } },
      { action: "routing.set-seats", input: { routes: "heal_voter=grok,drain_reviewer=codex:gpt-5" } },
    ]);
  });

  it("every seat on one provider is two starts at most, never one per seat; each word fits a cockpit input", () => {
    const all = Object.fromEntries([...READ_SEATS, ...WRITE_SEATS].map((id) => [id, "grok:grok-4.7-build"]));
    const plan = saveWriteOf({ seats: all }, status());
    if ("error" in plan) throw new Error(plan.error);
    const sets = plan.starts.filter((s) => s.action === "routing.set-seats");
    expect(sets.length).toBeLessThanOrEqual(4);
    expect(sets.length).toBeLessThan(17);
    for (const s of sets) expect((s.input.routes as string).length).toBeLessThanOrEqual(SEATS_WORD_MAX);
    expect(sets.flatMap((s) => (s.input.routes as string).split(",")).sort()).toEqual(Object.entries(all).map(([k, v]) => `${k}=${v}`).sort());
    expect(packWords(["a", "b", "c"], 3)).toEqual(["a,b", "c"]);
  });

  it("refuses a seat the report doesn't list, a bad cell, a bad mode, and a Save that changes nothing", () => {
    const s = status({ on_unavailable: "strict" });
    expect(saveWriteOf({ seats: { nosuch: "grok" } }, s)).toMatchObject({ error: expect.stringContaining("not a step") });
    expect(saveWriteOf({ seats: { refute: "grok;rm" } }, s)).toMatchObject({ error: expect.stringContaining("not provider[:model]") });
    expect(saveWriteOf({ seats: { refute: 3 } }, s)).toMatchObject({ error: expect.any(String) });
    expect(saveWriteOf({ on_unavailable: "maybe" }, s)).toMatchObject({ error: expect.stringContaining("on_unavailable") });
    expect(saveWriteOf({ seats: { refute: null }, on_unavailable: "strict" }, s)).toMatchObject({ error: expect.stringContaining("nothing to save") });
    expect(saveWriteOf({ seats: { postmortem_classifier: `${"p".repeat(64)}:${"m".repeat(128)}` } }, s)).toMatchObject({ error: expect.stringContaining("too long") });
    expect(saveWriteOf([], s)).toMatchObject({ error: expect.any(String) });
  });

  it("saveUnconfirmed names each part the fresh read doesn't show", () => {
    const plan = saveWriteOf({ seats: { refute: "grok", heal_voter: null }, on_unavailable: "strict" }, status({}, { heal_voter: "grok" }));
    if ("error" in plan) throw new Error(plan.error);
    expect(saveUnconfirmed(plan, status({ on_unavailable: "strict" }, { refute: "grok" }))).toEqual([]);
    expect(saveUnconfirmed(plan, status({}, { heal_voter: "grok" }))).toEqual(["heal_voter", "on_unavailable", "refute"]);
  });
});

describe("grantWriteOf / grantConfirmed", () => {
  it("allow and remove, for the repo or one write step; Claude and a read step are refused", () => {
    const s = status();
    expect(grantWriteOf({ op: "allow", provider: "grok" }, s)).toMatchObject({ start: { action: "routing.grant", input: { provider: "grok" } } });
    expect(grantWriteOf({ op: "remove", provider: "grok", seat: "drain_fix" }, s)).toMatchObject({ start: { action: "routing.revoke-write-grant", input: { write_grant: "drain_fix=grok" } } });
    expect(grantWriteOf({ op: "allow", provider: "claude" }, s)).toMatchObject({ error: expect.stringContaining("Claude") });
    expect(grantWriteOf({ op: "allow", provider: "grok", seat: "refute" }, s)).toMatchObject({ error: expect.stringContaining("write step") });
    expect(grantWriteOf({ op: "grant", provider: "grok" }, s)).toMatchObject({ error: expect.any(String) });
    const g = grantWriteOf({ op: "allow", provider: "grok" }, s);
    if ("error" in g) throw new Error(g.error);
    expect(grantConfirmed(g, status({ grants: ["grok"] }))).toBe(true);
    expect(grantConfirmed(g, s)).toBe(false);
  });

  it("isAiRoutingWrite matches the two writes only", () => {
    expect(isAiRoutingWrite("PUT", "/loomwright/workspaces/3/ai-routing")).toBe(true);
    expect(isAiRoutingWrite("POST", "/loomwright/workspaces/3/ai-routing/grants")).toBe(true);
    expect(isAiRoutingWrite("GET", "/loomwright/workspaces/3/ai-routing")).toBe(false);
    expect(isAiRoutingWrite("PUT", "/loomwright/workspaces/3/ai-routing/grants")).toBe(false);
  });
});

// ---- The routes ------------------------------------------------------------------------------------------------------

describe("PUT /loomwright/workspaces/:id/ai-routing (Save)", () => {
  it("writes through Loomwright's actions, runs the provider check once for the whole Save, and answers the fresh read", async () => {
    const lw = lwOf({ seats: { red_team: "grok" } });
    const id = await ready(lw);
    const res = await SAVE()(req(id, { seats: { refute: "grok", heal_voter: "grok", drain_reviewer: "grok:grok-4", red_team: null }, on_unavailable: "strict" }));
    expect(res.body).toMatchObject({ ok: true });
    expect(res.status).toBe(200);
    const b = res.body as { ok: boolean; runs: { action: string; status: string }[]; routing: AiRoutingView };
    expect(b.ok).toBe(true);
    expect(b.runs.map((r) => [r.action, r.status])).toEqual([
      ["routing.unset-seats", "done"],
      ["routing.set-on-unavailable", "done"],
      ["routing.set-seats", "done"],
    ]);
    expect(lw.calls).toEqual([
      ["revoke", "--seats", "red_team"],
      ["apply", "--on-unavailable", "strict"],
      ["apply", "--seats", "refute=grok,heal_voter=grok,drain_reviewer=grok:grok-4"],
    ]);
    expect(lw.checks).toBe(1);
    const st = statusOf(b.routing);
    expect(st.on_unavailable).toBe("strict");
    expect(st.seats.find((s) => s.id === "drain_reviewer")?.configured).toBe("grok:grok-4");
    expect(st.seats.find((s) => s.id === "red_team")?.configured).toBeNull();
  });

  it("a REFUSED run (exit 0) is not a save: the fresh read names what didn't change, in Loomwright's words", async () => {
    const lw = lwOf({ unusable: ["codex"] });
    const id = await ready(lw);
    const res = await SAVE()(req(id, { seats: { refute: "codex" } }));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: "refused", unsaved: ["refute"], message: expect.stringContaining("REFUSED (provider_not_usable)") });
    expect(lw.seats).toEqual({});
  });

  it("an install without the routing writes refuses with why and runs nothing", async () => {
    const lw = lwOf({ actions: ROUTING_ACTIONS.filter((a) => a.name !== "routing.set-seats") });
    const id = await ready(lw);
    const res = await SAVE()(req(id, { seats: { refute: "grok" } }));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: "unsupported", message: expect.stringContaining("can't change its AI routing") });
    expect(lw.calls).toEqual([]);
  });

  it("a bad body is a 400 and runs nothing; a session is refused", async () => {
    const lw = lwOf();
    const id = await ready(lw);
    expect((await SAVE()(req(id, { seats: { nosuch: "grok" } }))).status).toBe(400);
    expect((await SAVE()(req(id, { seats: { refute: "grok" } }, { client: "session" }))).status).toBe(403);
    expect(lw.calls).toEqual([]);
  });
});

describe("POST /loomwright/workspaces/:id/ai-routing/grants (Allow, Remove)", () => {
  it("Allow is held on a card that says what is sent where; nothing runs until the owner's once, then the grant lands", async () => {
    const lw = lwOf();
    const id = await ready(lw);
    const res = await GRANT()(req(id, { op: "allow", provider: "grok" }));
    expect(res.status).toBe(202);
    const b = res.body as { awaiting_approval: boolean; run: { id: number; approval_id: number; status: string } };
    expect(b).toMatchObject({ awaiting_approval: true, run: { status: "awaiting_approval" } });
    expect(lw.calls).toEqual([]);
    const row = getApproval(store, b.run.approval_id);
    if (row === undefined) throw new Error("no card");
    const card = approvalView(store, row);
    expect(row.status).toBe("pending");
    expect(card.display).toContain("Allow Grok to receive this project's prompts (widgets).");
    expect(card.display).toContain("What is sent where:");
    // The card's "What it changes" is the grant's, never the generic sentence about pushing to GitHub.
    expect(card.display).toContain("What it changes: It lets widgets's routed steps send to the provider named above");
    expect(card.display).not.toContain("open or update pull requests");
    expect(card.payload).toMatchObject({ source: "cockpit", action: "routing.grant", sends: expect.arrayContaining([expect.stringContaining("What is sent where")]) });

    decideApproval(store, { id: b.run.approval_id, decision: "once", by: "owner" }, T0);
    await LOOMWRIGHT_DUE_WORK({ store, now: () => T0 } as never);
    for (let i = 0; i < 50 && getCockpitRun(store, b.run.id)?.status !== "done"; i++) await new Promise((r) => setTimeout(r, 5));
    expect(getCockpitRun(store, b.run.id)).toMatchObject({ status: "done", outcome: expect.stringContaining("it said: apply grant: applied") });
    expect(lw.calls).toEqual([["apply", "--grant", "grok"]]);
    expect(lw.grants).toEqual(["grok"]);
  });

  it("an approved Allow that Loomwright refuses (exit 0) is not a grant: the run says REFUSED and a fresh read has no grant (review of #535)", async () => {
    const lw = lwOf({ unusable: ["grok"] });
    const id = await ready(lw);
    for (const body of [{ op: "allow", provider: "grok" }, { op: "allow", provider: "grok", seat: "drain_fix" }]) {
      const b = (await GRANT()(req(id, body))).body as { run: { id: number; approval_id: number } };
      decideApproval(store, { id: b.run.approval_id, decision: "once", by: "owner" }, T0);
      await LOOMWRIGHT_DUE_WORK({ store, now: () => T0 } as never);
      for (let i = 0; i < 50 && getCockpitRun(store, b.run.id)?.status !== "done"; i++) await new Promise((r) => setTimeout(r, 5));
      // The guarded run reads done (Loomwright's REFUSED exits 0); its outcome carries the refusal the app shows.
      expect(getCockpitRun(store, b.run.id), JSON.stringify(body)).toMatchObject({ status: "done", outcome: expect.stringContaining("REFUSED (provider_not_usable)") });
    }
    expect([lw.grants, lw.writeGrants]).toEqual([[], {}]);
    const after = (await READ()({ ...req(id), query: { fresh: "1" } } as unknown as ContributedRouteRequest)).body as { routing: AiRoutingView };
    const view = after.routing.state === "reading" ? await readSettled(id) : after.routing;
    if (view.state !== "available") throw new Error(`no fresh read: ${view.state}`);
    expect(view.status.grants).not.toContain("grok");
    expect(view.status.write_grants.drain_fix ?? []).not.toContain("grok");
  });

  it("the owner's generic Run of routing.grant is held the same way: no route grants without a card", async () => {
    const lw = lwOf();
    const id = await ready(lw);
    const start = handler("POST", "/loomwright/workspaces/:id/actions/:action/start");
    const res = await start({ params: { id: String(id), action: "routing.grant-write" }, query: {}, body: { input: { write_grant: "drain_fix=grok" } }, store, now: () => T0 } as unknown as ContributedRouteRequest);
    expect(res.body).toMatchObject({ mode: "ask", run: { status: "awaiting_approval" } });
    expect(lw.calls).toEqual([]);
  });

  it("a grant start whose input Studio cannot read is still held, never run: the hold keys on the action, not on parsing", async () => {
    const lw = lwOf();
    const id = await ready(lw);
    const start = handler("POST", "/loomwright/workspaces/:id/actions/:action/start");
    const cases: [string, Record<string, string>][] = [
      ["routing.grant", { provider: "foo.bar" }],
      ["routing.grant-write", { write_grant: "drain_fix" }],
      ["routing.grant-write", { write_grant: "drain_fix=a:b" }],
    ];
    for (const [action, input] of cases) {
      const res = await start({ params: { id: String(id), action }, query: {}, body: { input }, store, now: () => T0 } as unknown as ContributedRouteRequest);
      const b = res.body as { mode?: string; run?: { status: string; approval_id: number } };
      expect(b, `${action} ${JSON.stringify(input)}`).toMatchObject({ mode: "ask", run: { status: "awaiting_approval" } });
      const row = getApproval(store, b.run!.approval_id);
      if (row === undefined) throw new Error("no card");
      expect(approvalView(store, row).display).toContain("What is sent where: unknown");
    }
    // An input with no provider word at all is refused before any start.
    const none = await start({ params: { id: String(id), action: "routing.grant" }, query: {}, body: { input: {} }, store, now: () => T0 } as unknown as ContributedRouteRequest);
    expect(none.body).toMatchObject({ error: "invalid_input" });
    expect(lw.calls).toEqual([]);
  });

  it("a declined card grants nothing", async () => {
    const lw = lwOf();
    const id = await ready(lw);
    const b = (await GRANT()(req(id, { op: "allow", provider: "grok", seat: "drain_fix" }))).body as { run: { id: number; approval_id: number } };
    const row = getApproval(store, b.run.approval_id);
    if (row === undefined) throw new Error("no card");
    expect(approvalView(store, row).display).toContain("Allow Grok to edit code in widgets for one step: Fixes review findings (drain_fix).");
    decideApproval(store, { id: b.run.approval_id, decision: "deny", by: "owner" }, T0);
    await LOOMWRIGHT_DUE_WORK({ store, now: () => T0 } as never);
    expect(getCockpitRun(store, b.run.id)?.status).toBe("denied");
    expect(lw.calls).toEqual([]);
  });

  it("Remove runs at once (it narrows what is sent and calls no provider), confirmed by a fresh read", async () => {
    const lw = lwOf({ grants: ["grok"], writeGrants: { drain_fix: ["grok"] } });
    const id = await ready(lw);
    const res = await GRANT()(req(id, { op: "remove", provider: "grok" }));
    expect(res.status).toBe(200);
    expect(lw.calls).toEqual([["revoke", "--grant", "grok"]]);
    expect(lw.checks).toBe(0);
    const st = statusOf((res.body as { routing: unknown }).routing);
    expect(st.grants).toEqual([]);
    // Remove takes the provider out of every write grant too (Loomwright's revoke --grant).
    expect(Object.values(st.write_grants).flat()).not.toContain("grok");
  });

  it("a session is refused, and a bad body is a 400", async () => {
    const lw = lwOf();
    const id = await ready(lw);
    expect((await GRANT()(req(id, { op: "allow", provider: "grok" }, { client: "session" }))).status).toBe(403);
    expect((await GRANT()(req(id, { op: "allow", provider: "claude" }))).status).toBe(400);
    expect(lw.calls).toEqual([]);
  });
});
