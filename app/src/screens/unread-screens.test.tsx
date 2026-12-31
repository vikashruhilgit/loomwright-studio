// @vitest-environment jsdom
// What each screen says when the kernel's answer didn't come (D240): why in plain words, never a request, a status or a
// code in the sentence, the actual error behind the info icon, and one record of it. Loomwright's pages have their own
// (`./loomwright/unreadable.test.tsx`).
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiResult, LaneSessionRow, RosterEntry, StudioBridge } from "../api/contract";
import { createCommandRegistry } from "../commands/registry";
import { installFailureLog } from "../components/Failure/failure-log";
import type { FailureReport } from "../components/Failure/failure-model";
import { fakeBridge } from "../store/fake-bridge";
import { ApprovalsScreen } from "./approvals/ApprovalsScreen";
import { SkillProposalCard } from "./approvals/SkillProposalCard";
import { BudgetScreen } from "./budget/BudgetScreen";
import { LimitMessages } from "./budget/LimitMessages";
import { UnusualUse } from "./budget/UnusualUse";
import { ChatScreen } from "./chat/Thread";
import { DiskScreen } from "./health/DiskScreen";
import { HealthScreen } from "./health/HealthScreen";
import { IntegrationsView } from "./integrations/IntegrationsView";
import { MemoryScreen } from "./memory/MemoryScreen";
import { PlaybooksScreen } from "./playbooks/PlaybooksScreen";
import { SchedulesScreen } from "./schedules/SchedulesScreen";
import { LaneSessionDetail } from "./sessions/LaneSessions";
import { SessionsScreen } from "./sessions/SessionsScreen";
import { AwaySection } from "./settings/AwaySection";
import { FenceSection } from "./settings/FenceSection";
import { SettingsScreen } from "./settings/SettingsScreen";
import { ThreadsSection } from "./settings/ThreadsSection";
import { WorkspacesSection } from "./settings/WorkspacesSection";
import { WrightAccessSection } from "./settings/WrightAccessSection";
import { TasksScreen } from "./tasks/TasksScreen";
import { EditCrewMember } from "./team/EditCrewMember";
import { TeamView } from "./team/TeamView";

afterEach(() => {
  cleanup();
  installFailureLog(undefined);
  window.location.hash = "";
  delete (window as unknown as { api?: StudioBridge }).api;
});

const registry = createCommandRegistry();
const lane: LaneSessionRow = { claude_session: "s-1", coordinator_session: 4, lane_run: 1, parent_run_id: "automate-1", lane: "L1", source: "lane", api_key_source: null, seen_at: "2026-12-28T04:00:00Z", workspace_id: null };

const MEMBER = { id: "mason", display_name: "Mason", avatar: { shape: "fish", hue: "crew-teal" }, archived: false, sessions_running: 0 } as unknown as RosterEntry;

/** Each screen, or a part of one, and the read it stands on. */
const SCREENS: readonly (readonly [string, string, (api: StudioBridge) => ReactElement])[] = [
  ["Settings", "GET /settings", (api) => <SettingsScreen api={api} registry={registry} />],
  ["the away setting", "GET /away", (api) => <AwaySection api={api} offline={false} />],
  ["the saved workspaces", "GET /workspaces", (api) => <WorkspacesSection api={api} offline={false} />],
  ["the saved keys", "GET /fence", (api) => <FenceSection api={api} offline={false} />],
  ["what Wright may do", "GET /wright/access", (api) => <WrightAccessSection api={api} offline={false} />],
  ["the size hints", "GET /agents", (api) => <ThreadsSection api={api} offline={false} />],
  ["Schedules", "GET /schedule", (api) => <SchedulesScreen api={api} registry={registry} />],
  ["Budget", "GET /budget/usage", (api) => <BudgetScreen api={api} registry={registry} />],
  ["the token limits", "GET /budget/limits", (api) => <LimitMessages api={api} refreshKey={0} />],
  ["the unusual use alerts", "GET /budget/alerts", (api) => <UnusualUse api={api} refreshKey={0} />],
  ["System health", "GET /health", (api) => <HealthScreen api={api} />],
  ["the disk page", "GET /health/disk", (api) => <DiskScreen api={api} />],
  ["Tasks", "GET /tasks", (api) => <TasksScreen api={api} registry={registry} />],
  ["Sessions", "GET /sessions", () => <SessionsScreen registry={registry} />],
  ["a lane's session", "GET /loomwright/lane-sessions/:session/log", (api) => <LaneSessionDetail api={api} row={lane} />],
  ["Approvals", "GET /approvals", () => <ApprovalsScreen registry={registry} />],
  ["a skill's file", "GET /memory/file", (api) => <SkillProposalCard api={api} live proposal={{ name: "a", file: "wright/skills/a.md", path: "memory/wright/skills/a.md", body: "b", evidence: "c" }} />],
  ["Team", "GET /agents", (api) => <TeamView api={api} registry={registry} />],
  ["a crew member's settings", "GET /agents/:id/edit", (api) => <EditCrewMember api={api} agent={MEMBER} crew={[]} onCancel={() => undefined} onSaved={() => undefined} />],
  ["a thread", "GET /threads/:agent", (api) => <ChatScreen api={api} />],
  ["Memory", "GET /memory", (api) => <MemoryScreen api={api} registry={registry} />],
  ["Playbooks", "GET /playbooks", (api) => <PlaybooksScreen api={api} registry={registry} />],
  ["Integrations", "GET /connectors", (api) => <IntegrationsView api={api} registry={registry} />],
];

let nth = 0;
describe.each(SCREENS)("%s can't be read", (_what, route, view) => {
  it.each([
    ["took too long", { ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } }, /the kernel took too long to answer/i],
    ["is there, and one read's connection dropped", { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_dropped" } }, /the connection to the kernel broke off/i],
    ["failed inside", { ok: false, status: 500, body: { message: "db locked at /Users/someone/secret" } }, /something failed inside the kernel/i],
    ["refused", { ok: false, status: 409, body: { message: "Another check is still running." } }, /Another check is still running/],
  ] as const)("the kernel %s", async (_how, answer, words) => {
    const kept: FailureReport[] = [];
    installFailureLog({ keep: (r) => void kept.push(r), flush: async () => undefined });
    nth += 1;
    // A code of its own, so an earlier case's failure is never the one already told.
    const code = `boom_${String.fromCharCode(97 + Math.floor(nth / 26))}${String.fromCharCode(97 + (nth % 26))}`;
    const result = "body" in answer ? { ...answer, body: { error: code, ...answer.body } } : answer;
    const fake = fakeBridge();
    fake.route(route, () => result as ApiResult<never>);
    (window as unknown as { api?: StudioBridge }).api = fake.bridge;
    const { container } = render(view(fake.bridge));
    await waitFor(() => expect(container.textContent).toMatch(words));
    expect(container.textContent).not.toMatch(/GET \/|\b(500|409)\b|boom_|secret|couldn't reach|isn't answering|could not be reached/i);
    // A deadline has one code everywhere, so its record may be an earlier case's: the record is checked for the other two.
    if ("body" in answer) await waitFor(() => expect(kept.filter((r) => r.code === code)).toEqual([expect.objectContaining({ request: route, happened: "no", result: "Nothing was read" })]));
    const icon = screen.getAllByTestId("failure-info").find((el) => el.closest(".failure-line")?.textContent?.match(words));
    expect(icon).toBeDefined();
    act(() => icon?.click());
    expect(icon?.closest(".failure-line")?.textContent).toContain(route);
  });
});
