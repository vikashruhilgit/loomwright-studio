// The console feature's foundation (phase 5 item 01): one `console`
// contribution built from eight sub-file parts (`events`, `output`, `control`,
// `pause`, `threads`, filled by items 02-06, `workspaces`, phase 8 item
// 18c, `away`, D51, and `loomwright`, lc-1's cockpit routes built by lc-2;
// all eight are filled now), registered
// eighth in `SHIPPED_CONTRIBUTIONS`, after `agents`; the part merge
// (subcommands included) and its refusal; the closed `session_output` kind
// set; and the session output observer the kernel wires
// (`recordSessionOutput`, item 03's recorder; its behaviour is pinned in
// `console-output.test.ts`). A temp data dir, an in-memory Keychain, the fake
// spawner/query and stub auth: never the real SDK, a model or the Keychain.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentsContribution } from "../src/agents/index.js";
import { startApiServer } from "../src/api/server.js";
import type { ApiServer } from "../src/api/server.js";
import type { AuthProvider, KeychainReader, KeychainWriter } from "../src/auth/index.js";
import {
  CONSOLE_PARTS,
  consoleContribution,
  consoleContributionOf,
  emptyConsolePart,
  isSessionOutputKind,
  mergeConsoleParts,
} from "../src/console/index.js";
import type { ConsolePart } from "../src/console/index.js";
import { AWAY_DUE_WORK, awayPart } from "../src/console/away.js";
import { controlPart } from "../src/console/control.js";
import { eventsPart } from "../src/console/events.js";
import { LOOMWRIGHT_COCKPIT_ROUTES, LOOMWRIGHT_DUE_WORK, loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { SESSION_OUTPUT_KINDS, outputPart, recordSessionOutput } from "../src/console/output.js";
import { fencePart } from "../src/console/fence.js";
import { voiceApprovalPart } from "../src/console/voice-approval.js";
import { pausePart } from "../src/console/pause.js";
import { threadsPart } from "../src/console/threads.js";
import { usagePart } from "../src/console/usage.js";
import { healthPart } from "../src/console/health.js";
import { diskPart } from "../src/console/disk.js";
import { powerPart } from "../src/console/power.js";
import { setupReviewPart } from "../src/console/setup-review.js";
import { projectCopiesPart } from "../src/console/project-copies.js";
import { appFailuresPart } from "../src/console/app-failures.js";
import { appWatchPart } from "../src/console/app-watch.js";
import { REQUIREMENTS_ROUTES, requirementsPart } from "../src/console/requirements.js";
import { workspacesPart } from "../src/console/workspaces.js";
import { ContributionConflictError, PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import type { ContributedRoute, ContributedSubcommand, DueWorkFn } from "../src/features/index.js";
import { startKernel } from "../src/kernel.js";
import type { Kernel } from "../src/kernel.js";
import type { EventHandler } from "../src/loop/types.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, startParams, stubProvider, unexpectedAbandon } from "./session-fakes.js";

// Every call the kernel makes to the console's output observer, recorded on
// the way through to the real function.
const observed = vi.hoisted(() => ({ calls: [] as { store: unknown; sessionId: number; type: string }[] }));
vi.mock("../src/console/output.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/console/output.js")>();
  return {
    ...actual,
    recordSessionOutput: (store: Store, sessionId: number, message: SDKMessage): void => {
      observed.calls.push({ store, sessionId, type: message.type });
      actual.recordSessionOutput(store, sessionId, message);
    },
  };
});

let tmp: string;
const stores: Store[] = [];
const kernels: Kernel[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-console-"));
  observed.calls.length = 0;
});

afterEach(async () => {
  for (const k of kernels.splice(0)) await k.stop();
  for (const s of stores.splice(0)) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

const noRoute: ContributedRoute["handler"] = async () => ({ status: 200, body: null });
const noHandler: EventHandler = () => {};
const noDueWork: DueWorkFn = () => {};
const noSubcommand = (name: string): ContributedSubcommand => ({ name, help: `studio ${name}`, run: async () => 0 });

describe("the console contribution", () => {
  it("is registered eighth, after agents (phase 6's integrations follows it)", () => {
    expect(SHIPPED_CONTRIBUTIONS[6]).toBe(agentsContribution);
    expect(SHIPPED_CONTRIBUTIONS[7]).toBe(consoleContribution);
    expect(SHIPPED_CONTRIBUTIONS[8]?.name).toBe("integrations");
    expect(consoleContribution.name).toBe("console");
  });

  it("is its name, the events, output, control, pause, threads, workspaces, away, loomwright, usage, health, disk and app-watch parts' routes, the output, pause, away and usage parts' subcommands and the away, loomwright, health, disk and app-watch parts' due work: no tools or handlers", () => {
    expect(Object.keys(consoleContribution)).toEqual(["name", "routes", "subcommands", "dueWork"]);
    expect(Object.isFrozen(consoleContribution)).toBe(true);
    expect(consoleContribution.routes).toEqual([
      ...eventsPart.routes,
      ...outputPart.routes,
      ...controlPart.routes,
      ...pausePart.routes,
      ...threadsPart.routes,
      ...workspacesPart.routes,
      ...awayPart.routes,
      ...loomwrightPart.routes,
      ...usagePart.routes,
      ...healthPart.routes,
      ...diskPart.routes,
      ...appWatchPart.routes,
      ...requirementsPart.routes,
      ...powerPart.routes,
      ...setupReviewPart.routes,
      ...fencePart.routes,
        ...appFailuresPart.routes,
        ...voiceApprovalPart.routes,
        ...projectCopiesPart.routes,
    ]);
    expect(consoleContribution.subcommands).toEqual([...(outputPart.subcommands ?? []), ...(pausePart.subcommands ?? []), ...(awayPart.subcommands ?? []), ...(usagePart.subcommands ?? []), ...(fencePart.subcommands ?? [])]);
    expect(consoleContribution.dueWork).toEqual([AWAY_DUE_WORK, LOOMWRIGHT_DUE_WORK, ...(healthPart.dueWork ?? []), ...(diskPart.dueWork ?? []), ...(appWatchPart.dueWork ?? []), ...(powerPart.dueWork ?? []), ...(projectCopiesPart.dueWork ?? [])]);
    const merged = mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED);
    expect(merged.contributors[7]).toBe("console");
    expect(merged.routes.filter((r) => r.owner === "console").map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /events",
      "GET /events/tail",
      "GET /sessions",
      "GET /sessions/:id/output",
      "POST /sessions/:id/stop",
      "POST /sessions/:id/kill",
      "POST /pause",
      "POST /unpause",
      "GET /threads/:agent",
      "POST /threads/:agent/:thread/summarize",
      "GET /threads/:agent/:thread/summary",
      "POST /threads/:agent/:thread/start-fresh",
      "POST /threads/:agent/:thread/rename",
      "GET /workspaces",
      "POST /workspaces",
      "POST /workspaces/:id/remove",
      "POST /workspaces/:id/restore",
      "GET /away",
      "PUT /away",
      "POST /away/off",
      "POST /away/keep",
      "GET /loomwright/overview",
      "GET /loomwright/workspaces/:id",
      "POST /loomwright/workspaces/:id/refresh",
      "GET /loomwright/workspaces/:id/modes",
      "PUT /loomwright/workspaces/:id/modes",
      "POST /loomwright/workspaces/:id/actions/:action/start",
      "GET /loomwright/action-runs/:id",
      "PUT /loomwright/workspaces/:id/schedule",
      "POST /loomwright/workspaces/:id/readiness",
      "POST /loomwright/workspaces/:id/catch-up",
      "POST /loomwright/action-runs/:id/stop",
      "POST /loomwright/action-runs/:id/kill",
      "GET /loomwright/workspaces/:id/automate-runs",
      "GET /loomwright/workspaces/:id/automate-runs/:run_id",
      "GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics",
      "GET /loomwright/workspaces/:id/manager",
      "PUT /loomwright/workspaces/:id/manager",
      "POST /loomwright/workspaces/:id/manager/offer",
      "GET /loomwright/workspaces/:id/manager/questions",
      "PUT /loomwright/workspaces/:id/manager/questions",
      "PUT /loomwright/workspaces/:id/manager/help-hold",
      "GET /loomwright/workspaces/:id/manager/answers",
      "GET /loomwright/machine-watch",
      "PUT /loomwright/machine-watch",
      "GET /loomwright/workspaces/:id/lanes",
      "POST /loomwright/workspaces/:id/lanes/answer",
      "GET /loomwright/workspaces/:id/lanes/:run_id",
      "POST /loomwright/workspaces/:id/lanes/stop",
      "POST /loomwright/workspaces/:id/lanes/continue",
      "POST /loomwright/workspaces/:id/lanes/tell",
      "GET /loomwright/workspaces/:id/lanes/tell/:note",
      "POST /loomwright/workspaces/:id/lanes/guard-off-relaunch",
      "POST /loomwright/workspaces/:id/lanes/network-retry",
      "POST /loomwright/workspaces/:id/lanes/recheck",
      "POST /loomwright/workspaces/:id/lanes/parallel",
      "GET /loomwright/lane-sessions",
      "GET /loomwright/lane-sessions/:session/log",
      "GET /loomwright/workspaces/:id/ready-check",
      "POST /loomwright/workspaces/:id/ready-check",
      "POST /loomwright/workspaces/:id/ready-check/pull",
      "GET /loomwright/plugin-update",
      "POST /loomwright/plugin-update",
      "PUT /loomwright/plugin-update/unattended",
      "POST /loomwright/plugin-update/hold",
      "POST /loomwright/plugin-update/hold/cancel",
      "POST /loomwright/plugin-update/hold/stop",
      "GET /loomwright/workspaces/:id/merge-overlap",
      "GET /loomwright/workspaces/:id/merge-overlap/policy",
      "PUT /loomwright/workspaces/:id/merge-overlap/policy",
      "GET /loomwright/merge-overlap/pr",
      "GET /loomwright/workspaces/:id/wave-mode",
      "PUT /loomwright/workspaces/:id/wave-mode",
      "GET /loomwright/workspaces/:id/merge-mode",
      "PUT /loomwright/workspaces/:id/merge-mode",
      "GET /loomwright/workspaces/:id/cleanup-mode",
      "PUT /loomwright/workspaces/:id/cleanup-mode",
      "GET /loomwright/workspaces/:id/risk-paths",
      "PUT /loomwright/workspaces/:id/risk-paths",
      "GET /loomwright/workspaces/:id/append-files",
      "PUT /loomwright/workspaces/:id/append-files",
      "GET /loomwright/workspaces/:id/lane-default",
      "PUT /loomwright/workspaces/:id/lane-default",
      "GET /loomwright/workspaces/:id/item-refresh",
      "PUT /loomwright/workspaces/:id/item-refresh",
      "GET /loomwright/workspaces/:id/parallel-resolve",
      "GET /loomwright/workspaces/:id/ai-routing",
      "PUT /loomwright/workspaces/:id/ai-routing",
      "POST /loomwright/workspaces/:id/ai-routing/grants",
      "GET /loomwright/workspaces/:id/pr-reviewers",
      "GET /loomwright/doing",
      "GET /loomwright/doing/step",
      "GET /loomwright/doing/ask",
      "POST /loomwright/doing/ask",
      "POST /loomwright/doing/ask/stop",
      "GET /usage-window",
      "PUT /usage-window",
      "GET /health",
      "GET /health/summary",
      "GET /health/groups",
      "GET /health/stuck",
      "PUT /health/stuck",
      "POST /health/kill",
      "GET /health/storage",
      "POST /health/hold",
      "GET /health/disk",
      "POST /health/disk/measure",
      "POST /health/disk/clean",
      "POST /app/heartbeat",
      ...REQUIREMENTS_ROUTES.map((r) => `${r.method} ${r.path}`),
      "GET /power",
      "PUT /power/alerts",
      "PUT /power/keep-awake",
      "GET /loomwright/setup-review",
      "POST /loomwright/setup-review/read",
      "POST /loomwright/setup-review/lines",
      "POST /loomwright/setup-cards/:id/open",
      "POST /loomwright/setup-cards/:id/approve",
      "POST /loomwright/setup-cards/:id/later",
      "GET /loomwright/approved-setup",
      "POST /loomwright/approved-setup/open",
      "POST /loomwright/approved-setup/approve",
      "POST /loomwright/approved-setup/turn-off",
      "GET /fence",
      "PUT /fence",
      "POST /app/failures",
      ...voiceApprovalPart.routes.map((r) => `${r.method} ${r.path}`),
      "GET /workspaces/copies",
      "POST /workspaces/copies",
      "POST /workspaces/copies/stop",
    ]);
    expect(merged.subcommands.filter((s) => consoleContribution.subcommands?.includes(s)).map((s) => s.name)).toEqual(["sessions", "pause", "unpause", "away", "usage-window", "fence"]);
    expect(merged.dueWork.filter((d) => d.owner === "console")).toEqual([
      { owner: "console", run: AWAY_DUE_WORK },
      { owner: "console", run: LOOMWRIGHT_DUE_WORK },
      ...(healthPart.dueWork ?? []).map((run) => ({ owner: "console", run })),
      ...(diskPart.dueWork ?? []).map((run) => ({ owner: "console", run })),
      ...(appWatchPart.dueWork ?? []).map((run) => ({ owner: "console", run })),
      ...(powerPart.dueWork ?? []).map((run) => ({ owner: "console", run })),
      ...(projectCopiesPart.dueWork ?? []).map((run) => ({ owner: "console", run })),
    ]);
  });

  it("merges one part per sub-file, in order: events, output, control, pause, threads, workspaces, away, loomwright, usage; events carries GET /events, output has routes and subcommands, control has stop and kill, pause has pause and unpause, threads has GET /threads/:agent, workspaces has the three saved-workspaces routes, away has its four routes, the away verb and one due work, loomwright has the sixteen cockpit routes (lq2 added the Manager's three) and one due work, usage has its two window routes and its verb (hk-1), health has D70's five routes and D227's groups route, D303's two stuck routes and its one due work (settling kill cards), disk has D133's three routes and its one due work (settling clean cards), app-watch has D112's heartbeat and its one due work", () => {
    expect(healthPart.routes.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /health", "GET /health/summary", "GET /health/groups", "GET /health/stuck", "PUT /health/stuck", "POST /health/kill", "GET /health/storage", "POST /health/hold"]);
    expect(healthPart.dueWork).toHaveLength(1);
    expect(CONSOLE_PARTS).toEqual([eventsPart, outputPart, controlPart, pausePart, threadsPart, workspacesPart, awayPart, loomwrightPart, usagePart, healthPart, diskPart, appWatchPart, requirementsPart, powerPart, setupReviewPart, fencePart, appFailuresPart, voiceApprovalPart, projectCopiesPart]);
    expect(CONSOLE_PARTS[13]).toBe(powerPart);
    expect(CONSOLE_PARTS[12]).toBe(requirementsPart);
    expect(CONSOLE_PARTS[11]).toBe(appWatchPart);
    expect(CONSOLE_PARTS[10]).toBe(diskPart);
    expect(diskPart.routes.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /health/disk", "POST /health/disk/measure", "POST /health/disk/clean"]);
    expect(diskPart.dueWork).toHaveLength(1);
    expect(appWatchPart.routes.map((r) => `${r.method} ${r.path}`)).toEqual(["POST /app/heartbeat"]);
    expect(appWatchPart.dueWork).toHaveLength(1);
    expect(CONSOLE_PARTS[8]).toBe(usagePart);
    expect(CONSOLE_PARTS[9]).toBe(healthPart);
    expect(usagePart.routes.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /usage-window", "PUT /usage-window"]);
    expect(CONSOLE_PARTS[0]).toBe(eventsPart);
    expect(CONSOLE_PARTS[1]).toBe(outputPart);
    expect(CONSOLE_PARTS[2]).toBe(controlPart);
    expect(CONSOLE_PARTS[3]).toBe(pausePart);
    expect(CONSOLE_PARTS[4]).toBe(threadsPart);
    expect(CONSOLE_PARTS[5]).toBe(workspacesPart);
    expect(CONSOLE_PARTS[6]).toBe(awayPart);
    expect(CONSOLE_PARTS[7]).toBe(loomwrightPart);
    expect(CONSOLE_PARTS.map((p) => p.name)).toEqual(["events", "output", "control", "pause", "threads", "workspaces", "away", "loomwright", "usage", "health", "disk", "app-watch", "requirements", "power", "setup-review", "fence", "app-failures", "voice-approval", "project-copies"]);
    // Item 02's part: the one `GET /events` route, nothing else.
    expect(eventsPart).toEqual({
      name: "events",
      tools: [],
      routes: [
        { method: "GET", path: "/events", handler: expect.any(Function) },
        { method: "GET", path: "/events/tail", handler: expect.any(Function) },
      ],
      handlers: {},
    });
    // Item 03's part: its routes and the `sessions` verb, nothing else.
    expect(Object.keys(outputPart)).toEqual(["name", "tools", "routes", "handlers", "subcommands"]);
    expect(outputPart.tools).toEqual([]);
    expect(outputPart.handlers).toEqual({});
    expect(outputPart.dueWork).toBeUndefined();
    expect(outputPart.routes.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /sessions", "GET /sessions/:id/output"]);
    expect(outputPart.subcommands?.map((s) => s.name)).toEqual(["sessions"]);
    // Item 04's part: exactly the two routes, and nothing else: no tools, handlers or due work.
    expect(Object.keys(controlPart).sort()).toEqual(["handlers", "name", "routes", "tools"]);
    expect(controlPart.name).toBe("control");
    expect(controlPart.tools).toEqual([]);
    expect(controlPart.handlers).toEqual({});
    expect(controlPart.routes.map((r) => ({ method: r.method, path: r.path }))).toEqual([
      { method: "POST", path: "/sessions/:id/stop" },
      { method: "POST", path: "/sessions/:id/kill" },
    ]);
    // Item 05's part: exactly the two routes and the two verbs, and nothing else: no tools, handlers or due work.
    expect(Object.keys(pausePart).sort()).toEqual(["handlers", "name", "routes", "subcommands", "tools"]);
    expect(pausePart.name).toBe("pause");
    expect(pausePart.tools).toEqual([]);
    expect(pausePart.handlers).toEqual({});
    expect(pausePart.dueWork).toBeUndefined();
    expect(pausePart.routes.map((r) => ({ method: r.method, path: r.path }))).toEqual([
      { method: "POST", path: "/pause" },
      { method: "POST", path: "/unpause" },
    ]);
    expect(pausePart.subcommands?.map((s) => s.name)).toEqual(["pause", "unpause"]);
    // Item 06's part: exactly the one route, and nothing else: no tools, handlers or due work.
    expect(Object.keys(threadsPart).sort()).toEqual(["handlers", "name", "routes", "tools"]);
    expect(threadsPart.name).toBe("threads");
    expect(threadsPart.tools).toEqual([]);
    expect(threadsPart.handlers).toEqual({});
    expect(threadsPart.routes.map((r) => ({ method: r.method, path: r.path }))).toEqual([
      { method: "GET", path: "/threads/:agent" },
      { method: "POST", path: "/threads/:agent/:thread/summarize" },
      { method: "GET", path: "/threads/:agent/:thread/summary" },
      { method: "POST", path: "/threads/:agent/:thread/start-fresh" },
      { method: "POST", path: "/threads/:agent/:thread/rename" },
    ]);
    // Phase 8 item 18c's part: exactly the three saved-workspaces routes, and nothing else: no tools, handlers, subcommands or due work.
    expect(Object.keys(workspacesPart).sort()).toEqual(["handlers", "name", "routes", "tools"]);
    expect(workspacesPart.name).toBe("workspaces");
    expect(workspacesPart.tools).toEqual([]);
    expect(workspacesPart.handlers).toEqual({});
    expect(workspacesPart.routes.map((r) => ({ method: r.method, path: r.path }))).toEqual([
      { method: "GET", path: "/workspaces" },
      { method: "POST", path: "/workspaces" },
      { method: "POST", path: "/workspaces/:id/remove" },
      { method: "POST", path: "/workspaces/:id/restore" },
    ]);
    // D51's part: exactly the four away routes, the one verb and the one due work, and nothing else: no tools or handlers.
    expect(Object.keys(awayPart).sort()).toEqual(["dueWork", "handlers", "name", "routes", "subcommands", "tools"]);
    expect(awayPart.name).toBe("away");
    expect(awayPart.tools).toEqual([]);
    expect(awayPart.handlers).toEqual({});
    expect(awayPart.routes.map((r) => ({ method: r.method, path: r.path }))).toEqual([
      { method: "GET", path: "/away" },
      { method: "PUT", path: "/away" },
      { method: "POST", path: "/away/off" },
      { method: "POST", path: "/away/keep" },
    ]);
    expect(awayPart.subcommands?.map((s) => s.name)).toEqual(["away"]);
    expect(awayPart.dueWork).toEqual([AWAY_DUE_WORK]);
    // lc-1's part, built by lc-2: exactly the sixteen cockpit routes and one due work, and nothing else: no tools, handlers or subcommands.
    expect(Object.keys(loomwrightPart).sort()).toEqual(["dueWork", "handlers", "name", "routes", "tools"]);
    expect(loomwrightPart.dueWork).toEqual([LOOMWRIGHT_DUE_WORK]);
    expect(loomwrightPart.subcommands).toBeUndefined();
    expect(loomwrightPart.name).toBe("loomwright");
    expect(loomwrightPart.tools).toEqual([]);
    expect(loomwrightPart.handlers).toEqual({});
    expect(loomwrightPart.routes.map((r) => ({ method: r.method, path: r.path }))).toEqual([...LOOMWRIGHT_COCKPIT_ROUTES]);
    expect(mergeConsoleParts(CONSOLE_PARTS)).toEqual({
      tools: [],
      routes: [
        ...eventsPart.routes,
        ...outputPart.routes,
        ...controlPart.routes,
        ...pausePart.routes,
        ...threadsPart.routes,
        ...workspacesPart.routes,
        ...awayPart.routes,
        ...loomwrightPart.routes,
        ...usagePart.routes,
        ...healthPart.routes,
        ...diskPart.routes,
        ...appWatchPart.routes,
        ...requirementsPart.routes,
        ...powerPart.routes,
        ...setupReviewPart.routes,
        ...fencePart.routes,
        ...appFailuresPart.routes,
        ...voiceApprovalPart.routes,
        ...projectCopiesPart.routes,
      ],
      subcommands: [...(outputPart.subcommands ?? []), ...(pausePart.subcommands ?? []), ...(awayPart.subcommands ?? []), ...(usagePart.subcommands ?? []), ...(fencePart.subcommands ?? [])],
      handlers: {},
      dueWork: [AWAY_DUE_WORK, LOOMWRIGHT_DUE_WORK, ...(healthPart.dueWork ?? []), ...(diskPart.dueWork ?? []), ...(appWatchPart.dueWork ?? []), ...(powerPart.dueWork ?? []), ...(projectCopiesPart.dueWork ?? [])],
    });
  });

  it("a filled part's routes, handlers and due work reach the contribution in part order; with no part's subcommands it gets no subcommands key", () => {
    const first: ConsolePart = { ...emptyConsolePart("first"), routes: [{ method: "GET", path: "/probe/a", handler: noRoute }], dueWork: [noDueWork] };
    const second: ConsolePart = { ...emptyConsolePart("second"), routes: [{ method: "GET", path: "/probe/b", handler: noRoute }], handlers: { message: noHandler } };
    const contribution = consoleContributionOf([first, second]);
    expect(Object.keys(contribution)).toEqual(["name", "routes", "handlers", "dueWork"]);
    expect(contribution.routes?.map((r) => r.path)).toEqual(["/probe/a", "/probe/b"]);
    expect(contribution.handlers).toEqual({ message: noHandler });
    expect(contribution.dueWork).toEqual([noDueWork]);
    // An empty subcommands list is not a key either.
    expect(Object.keys(consoleContributionOf([{ ...emptyConsolePart("third"), subcommands: [] }]))).toEqual(["name"]);
  });

  it("a part's subcommands reach the contribution in part order, and mergeContributions checks their names", () => {
    const a = noSubcommand("probe-a");
    const b = noSubcommand("probe-b");
    const c = noSubcommand("probe-c");
    const first: ConsolePart = { ...emptyConsolePart("first"), subcommands: [a, b] };
    const second: ConsolePart = { ...emptyConsolePart("second"), routes: [{ method: "GET", path: "/probe/a", handler: noRoute }], subcommands: [c] };
    expect(mergeConsoleParts([first, emptyConsolePart("empty"), second]).subcommands).toEqual([a, b, c]);
    const contribution = consoleContributionOf([first, second]);
    expect(Object.keys(contribution)).toEqual(["name", "routes", "subcommands"]);
    expect(contribution.subcommands).toEqual([a, b, c]);
    expect(mergeContributions([contribution], PHASE1_RESERVED).subcommands.map((s) => s.name)).toEqual(["probe-a", "probe-b", "probe-c"]);
    // A collision is mergeContributions' refusal, as for tools and routes: two parts, or a phase 1 word.
    const twice = consoleContributionOf([first, { ...emptyConsolePart("again"), subcommands: [noSubcommand("probe-a")] }]);
    expect(() => mergeContributions([twice], PHASE1_RESERVED)).toThrow(ContributionConflictError);
    const reserved = consoleContributionOf([{ ...emptyConsolePart("word"), subcommands: [noSubcommand("status")] }]);
    expect(() => mergeContributions([reserved], PHASE1_RESERVED)).toThrow(ContributionConflictError);
  });

  it("refuses two parts that claim one handler kind, naming both", () => {
    const a: ConsolePart = { ...emptyConsolePart("events"), handlers: { message: noHandler } };
    const b: ConsolePart = { ...emptyConsolePart("threads"), handlers: { message: noHandler } };
    let err: unknown;
    try {
      mergeConsoleParts([a, b]);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ContributionConflictError);
    expect(err).toMatchObject({ part: "handler", conflictName: "message", owners: ["events", "threads"] });
  });
});

describe("the loomwright part's cockpit routes (lc-1 declared, lc-2 built)", () => {
  const TOKEN = "0123456789abcdef".repeat(4);
  const servers: ApiServer[] = [];
  const unregister: (() => void)[] = [];
  afterEach(async () => {
    for (const u of unregister.splice(0)) u();
    for (const s of servers.splice(0)) await s.close();
  });

  /** `path` with each `:param` filled in, as the app would call it. */
  const concrete = (path: string, id: number): string => path.replace(":id", String(id)).replace(":action", "janitor-act");

  async function serve(store: Store): Promise<(method: string, path: string, auth: boolean) => Promise<{ status: number; text: string }>> {
    const merged = mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED);
    expect(merged.routes.filter((r) => r.path.startsWith("/loomwright/")).map((r) => [r.owner, r.method, r.path, r.unauthenticated])).toEqual(
      [...LOOMWRIGHT_COCKPIT_ROUTES, ...REQUIREMENTS_ROUTES, ...setupReviewPart.routes].map((r) => ["console", r.method, r.path, undefined]),
    );
    const server = await startApiServer({
      store,
      sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon },
      loop: { start: () => undefined, stop: async () => undefined },
      authProviders: [stubProvider()],
      token: TOKEN,
      port: 0,
      routes: merged.routes,
    });
    servers.push(server);
    return (method, path, auth) =>
      new Promise((resolve, reject) => {
        const body = method === "GET" ? "" : method === "PUT" && path.endsWith("/schedule") ? '{"interval_minutes":null}' : "{}";
        const headers: Record<string, string> = method === "GET" ? {} : { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)) };
        if (auth) headers["Authorization"] = `Bearer ${TOKEN}`;
        const req = request({ host: "127.0.0.1", port: server.port, method, path, headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
        });
        req.on("error", reject);
        req.end(body);
      });
  }

  it("with no engine registered (the studio CLI) each of the sixteen routes answers 503 {error: cockpit_unavailable, message} with the bearer token, and 401 without it, writing nothing", async () => {
    const store = new Store({ dataDir: join(tmp, "data") });
    stores.push(store);
    const call = await serve(store);
    const eventsBefore = store.prepare("SELECT count(*) FROM events").pluck().get();
    for (const { method, path } of LOOMWRIGHT_COCKPIT_ROUTES) {
      expect((await call(method, concrete(path, 7), false)).status, `${method} ${path} without the token`).toBe(401);
      const answer = await call(method, concrete(path, 7), true);
      expect(answer.status, `${method} ${path}`).toBe(503);
      expect(JSON.parse(answer.text), `${method} ${path}`).toEqual({ error: "cockpit_unavailable", message: "the Loomwright cockpit runs only inside the kernel daemon" });
    }
    for (const table of ["loomwright_report_results", "loomwright_action_modes", "loomwright_action_runs"]) {
      expect(store.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), table).toBe(0);
    }
    expect(store.prepare("SELECT count(*) FROM events").pluck().get()).toBe(eventsBefore);
  });

  it("with the engine registered each of the sixteen routes answers its built shape: never 501 not_built, never 503", async () => {
    // Pin: restoring `notBuilt` as any one route's handler in kernel/src/console/loomwright.ts fails here.
    const store = new Store({ dataDir: join(tmp, "data") });
    stores.push(store);
    const ws = join(tmp, "ws");
    mkdirSync(ws);
    const id = store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, 't', 't') RETURNING id").pluck().get(ws) as number;
    const updateCalls: string[] = [];
    const contract = { plugin_name: "loomwright", plugin_version: "18.3.0", contract_schema_version: 1, agents: [], commands: [{ name: "backlog", description: "b" }], skills: [], result_schemas: [], hooks: [], host_switch: { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "e" } };
    unregister.push(
      registerLoomwrightCockpit(store, {
        now: () => new Date("2026-12-03T10:00:00.000Z"),
        sessions: { resumeSession: () => Promise.reject(new Error("never")), startSession: async () => Promise.reject(new Error("no session in this test")), getSession: () => undefined },
        wrightSettings: () => undefined,
        baseEnv: {},
        resolveInstall: () => ({ installPath: join(tmp, "install"), contract: contract as never }),
        reportRunner: async () => "{}",
        setupRunner: async () => "",
        gh: async () => "{}",
        readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
        killSwitchEngaged: () => false,
        // lq8: the lane answer route needs the manager's lane env and stop; never called here (no linked run).
        lanes: { laneCommandEnv: () => ({}), stopSession: async () => undefined },
        // D62: `POST /loomwright/plugin-update` runs Claude Code's plugin commands. Without these seams it resolved the
        // machine's real `claude` (from the real home's fallback dirs) and ran `claude plugin marketplace update` over
        // the network, a child that could outlive the test. A temp home, a binary that "exists" and a stub runner make
        // the route answer the same everywhere and spawn nothing.
        homeDir: () => tmp,
        isExecutable: () => true,
        updateRunner: async (file, args) => {
          updateCalls.push([file, ...args].join(" "));
          return { exit: 0, signal: null, timed_out: false, spawn_error: null, output: "" };
        },
      }),
    );
    const call = await serve(store);
    const answers: Record<string, { status: number; body: Record<string, unknown> }> = {};
    for (const { method, path } of LOOMWRIGHT_COCKPIT_ROUTES) {
      const answer = await call(method, concrete(path, id).replace("/action-runs/" + String(id), "/action-runs/1"), true);
      answers[`${method} ${path}`] = { status: answer.status, body: JSON.parse(answer.text) as Record<string, unknown> };
      expect(answer.status, `${method} ${path}`).not.toBe(501);
      expect(answer.status, `${method} ${path}`).not.toBe(503);
      expect(answer.text, `${method} ${path}`).not.toContain("not_built");
    }
    expect(answers["GET /loomwright/overview"]).toMatchObject({ status: 200, body: { workspaces: [{ workspace_id: id, path: ws }] } });
    expect(answers["GET /loomwright/workspaces/:id"]).toMatchObject({ status: 200, body: { workspace_id: id, bodies: {} } });
    // The folder is no git checkout, so it reads `missing` and a refresh is refused, not run.
    expect(answers["POST /loomwright/workspaces/:id/refresh"]).toMatchObject({ status: 409, body: { error: "workspace_unavailable" } });
    expect(answers["GET /loomwright/workspaces/:id/modes"]).toMatchObject({ status: 409, body: { error: "workspace_unavailable" } });
    expect(answers["PUT /loomwright/workspaces/:id/modes"]).toMatchObject({ status: 409, body: { error: "workspace_unavailable" } });
    expect(answers["POST /loomwright/workspaces/:id/actions/:action/start"]).toMatchObject({ status: 409, body: { error: "workspace_unavailable" } });
    expect(answers["GET /loomwright/action-runs/:id"]).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(answers["PUT /loomwright/workspaces/:id/schedule"]).toEqual({ status: 200, body: { workspace_id: id, schedule: null } });
    expect(answers["POST /loomwright/workspaces/:id/readiness"]).toMatchObject({ status: 200, body: { workspace_id: id, joined: false } });
    expect(answers["POST /loomwright/action-runs/:id/stop"]).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(answers["POST /loomwright/action-runs/:id/kill"]).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(answers["GET /loomwright/workspaces/:id/automate-runs"]).toMatchObject({ status: 409, body: { error: "workspace_unavailable" } });
    expect(answers["GET /loomwright/workspaces/:id/automate-runs/:run_id"]).toMatchObject({ status: 409, body: { error: "workspace_unavailable" } });
    expect(answers["GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics"]).toMatchObject({ status: 409, body: { error: "workspace_unavailable" } });
    // The update started and its first command went to the stub runner, not to a real `claude`.
    expect(answers["POST /loomwright/plugin-update"]).toMatchObject({ status: 200 });
    await vi.waitFor(() => expect(updateCalls[0]).toMatch(/\/claude plugin marketplace update atelier$/));
  });
});

describe("the session output kinds", () => {
  it("are exactly the six closed values, frozen", () => {
    expect(SESSION_OUTPUT_KINDS).toEqual(["assistant_text", "tool_call", "tool_decision", "tool_result", "result", "system"]);
    expect(Object.isFrozen(SESSION_OUTPUT_KINDS)).toBe(true);
    for (const kind of SESSION_OUTPUT_KINDS) expect(isSessionOutputKind(kind)).toBe(true);
    for (const other of ["assistant", "", "SYSTEM", 1, null, undefined]) expect(isSessionOutputKind(other)).toBe(false);
  });
});

describe("recordSessionOutput", () => {
  it("records the message into the session's output log and announces it: one row, one session_output_appended event, nothing returned", () => {
    const store = new Store({ dataDir: join(tmp, "data") });
    stores.push(store);
    store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run();
    const message = { type: "assistant", message: { content: [{ type: "text", text: "hi" }] } } as unknown as SDKMessage;
    expect(recordSessionOutput(store, 1, message)).toBeUndefined();
    expect(store.prepare("SELECT session_id, seq, kind, payload_json FROM session_output").all()).toEqual([
      { session_id: 1, seq: 1, kind: "assistant_text", payload_json: '{"text":"hi"}' },
    ]);
    expect(store.prepare("SELECT kind, actor, session_id, payload_json FROM events").all()).toEqual([
      { kind: "session_output_appended", actor: "kernel", session_id: 1, payload_json: '{"from_seq":1,"to_seq":1}' },
    ]);
  });

  it("is the kernel's onOutput observer: startKernel calls it with its own store for every SDK message of a session", async () => {
    const items = new Map<string, string>();
    const keychain: KeychainReader = { read: (service) => items.get(service) };
    const writer: KeychainWriter = {
      add(service, _account, secret) {
        items.set(service, secret);
      },
    };
    const fakes = fakeSessions();
    const kernel = await startKernel(
      { dataDir: join(tmp, "data"), env: { PATH: "/usr/bin" }, sessions: { loomwrightPath: makePluginDir(tmp), stopGraceMs: 10 } },
      {
        keychain,
        keychainWriter: writer,
        sessionDeps: fakes.deps,
        selectAuthProvider: async (): Promise<AuthProvider> => stubProvider(),
        availableProviderIds: async () => ["api-key"],
      },
    );
    kernels.push(kernel);
    const handle = await kernel.sessions.startSession(startParams(tmp));
    // The fake CLI's first message is its system/init.
    await vi.waitFor(() => expect(observed.calls).toHaveLength(1));
    expect(observed.calls[0]).toEqual({ store: kernel.store, sessionId: handle.id, type: "system" });
    expect(observed.calls[0]?.store).toBe(kernel.store);
    // The real recorder ran on the kernel's store: the init is the session's first row.
    expect(kernel.store.prepare("SELECT seq, kind, json_extract(payload_json, '$.subtype') AS subtype FROM session_output WHERE session_id = ?").all(handle.id)).toEqual([
      { seq: 1, kind: "system", subtype: "init" },
    ]);
    expect(kernel.store.prepare("SELECT count(*) FROM events WHERE kind = 'observer_error'").pluck().get()).toBe(0);
  });
});
