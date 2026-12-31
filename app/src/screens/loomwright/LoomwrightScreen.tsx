// The Loomwright screen (lc-3): the overview at `#/loomwright`, and one saved workspace's page at
// `#/loomwright/<workspace id>[/<tab>][?action=<name>…]` (`./route.ts`): its facts, then its project tabs. It reads
// the hash itself, so a deep link (`actionLink`) opens the right tab and card.
//
// D286: `#/loomwright/doing` is "How Loomwright is doing" (`./Doing.tsx`), over every project.
//
// Data comes from lc-2's routes only (`./cockpit-api.ts`): the overview (`GET /loomwright/overview`) or the workspace
// read (`GET /loomwright/workspaces/:id`), each read again every `pollMs` while a report or a readiness run is running.
// Refresh sends `POST /loomwright/workspaces/:id/refresh` (Refresh all: once per saved workspace). The four palette
// commands (`./commands.ts`) are registered while the screen is mounted and call the same handlers as the controls.
import { useCallback, useEffect, useRef, useState } from "react";
import type { LoomwrightOverviewResponse, LoomwrightWorkspaceResponse, StudioBridge } from "../../api/contract";
import { commandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Button } from "../../components/Button/Button";
import { replyFailed } from "../schedules/model";
import { catchUpDoneText } from "./model";
import { POLL_MS, anyRunning, catchUpWorkspace, readOverview, readWorkspace, refreshWorkspace, usePolledRead } from "./cockpit-api";
import { useLoomwrightCommands } from "./commands";
import { Overview, WorkspaceSummary, workspaceName } from "./Overview";
import { ProjectTabs } from "./ProjectTabs";
import { Doing } from "./Doing";
import { ApprovedSetupPage, ApprovedSetupRow, useApprovedSetup } from "./ApprovedSetup";
import { APPROVED_SETUP_LINK, doingLink, parseLoomwrightHash, workspaceLink } from "./route";
import { MachineWatch } from "./MachineWatch";
import { LaneWatchdog } from "./LaneWatchdog";
import { LaneLimit } from "./LaneLimit";
import { RunLimit } from "./RunLimit";
import { SettingList } from "./parts";
import { UpdateLoomwright } from "./UpdateLoomwright";
import { EarlierReading, LastReadsProvider } from "./last-reads";
import { navigation, useGoneAfterReturn, usePlaceName } from "../../shell/navigation";
import { FailureLine } from "../../components/Failure/Failure";
import type { Told } from "../../components/Failure/failure-model";
import { ReadOf } from "../../components/Failure/ReadFailure";

/** `window.location.hash`, kept current. */
function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = (): void => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash;
}

/** Navigate to `hash`, and tell the screen at once (a test's or the palette's navigation fires no event in some hosts). */
function go(hash: string): void {
  if (window.location.hash !== hash) window.location.hash = hash;
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

export interface LoomwrightScreenProps {
  readonly api: StudioBridge;
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
  /** How often a read repeats while something on it runs (ms). */
  readonly pollMs?: number;
}

export function LoomwrightScreen(props: LoomwrightScreenProps) {
  return (
    <LastReadsProvider>
      <Cockpit {...props} />
    </LastReadsProvider>
  );
}

function Cockpit({ api, registry = commandRegistry, pollMs = POLL_MS }: LoomwrightScreenProps) {
  const route = parseLoomwrightHash(useHash());
  const workspace = route.kind === "workspace" ? route.workspace : null;
  const overview = usePolledRead<LoomwrightOverviewResponse>(route.kind === "overview" ? "overview" : "", () => readOverview(api), anyOverviewRunning, pollMs);
  const page = usePolledRead<LoomwrightWorkspaceResponse>(workspace === null ? "" : `workspace:${workspace}`, () => readWorkspace(api, workspace ?? 0), anyRunning, pollMs);
  const setup = useApprovedSetup(api, route.kind === "overview" || route.kind === "approved-setup", pollMs);
  const [refreshing, setRefreshing] = useState<ReadonlySet<number>>(new Set());
  const [catching, setCatching] = useState<ReadonlySet<number>>(new Set());
  // What a Refresh or a Catch up said belongs to the page it was pressed on, also when it is answered after the owner left.
  const [said, setSaid] = useState<{ readonly on: number | null; readonly notice: Told | undefined; readonly tone: "problem" | "note" } | undefined>(undefined);
  const notice = said?.on === workspace ? said.notice : undefined;
  const noticeTone = said?.tone ?? "problem";
  const root = useRef<HTMLElement>(null);
  const focusNext = useRef<string | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  usePlaceName(undefined, workspace === null || page.read.lastOk === undefined ? undefined : workspaceName(page.read.lastOk));
  // D191: Back or Forward to a project that is no longer saved lands on the list of projects, and says so.
  const missing = page.read.latest?.kind === "refused" && page.read.latest.status === 404;
  useGoneAfterReturn(workspace === null || page.read.lastOk !== undefined ? "here" : missing ? "gone" : "reading", () => navigation.fallBack("#/loomwright", "That project is no longer saved in Studio, so this is the list of projects."));

  const doingRefresh = useRef<(() => void) | null>(null);
  const [doingOffline, setDoingOffline] = useState(false);
  const offline = route.kind === "doing" ? doingOffline : (workspace === null ? overview.read.latest : page.read.latest)?.kind === "unreachable";

  const refresh = useCallback(
    async (ids: readonly number[]): Promise<void> => {
      const fresh = ids.filter((id) => !refreshing.has(id));
      if (fresh.length === 0) return;
      setRefreshing((prev) => new Set([...prev, ...fresh]));
      const replies = await Promise.all(fresh.map(async (id) => ({ id, reply: await refreshWorkspace(api, id) })));
      if (!mounted.current) return;
      setRefreshing((prev) => new Set([...prev].filter((id) => !fresh.includes(id))));
      const failed = replies.flatMap(({ reply }) => (reply.kind === "ok" ? [] : [replyFailed(reply, { action: "Read a project again", request: "POST /loomwright/workspaces/:id/refresh", undone: "nothing was read", check: "Look at when it was last read before you press it again." })]));
      const first = failed[0];
      setSaid({ on: workspace, tone: "problem", notice: first === undefined || failed.length === 1 ? first : { text: `For ${failed.length} projects: ${first.text}`, report: first.report } });
      overview.reload();
      page.reload();
    },
    [api, refreshing, overview, page, workspace],
  );

  const catchUp = useCallback(
    async (id: number): Promise<void> => {
      if (catching.has(id) || refreshing.has(id)) return;
      setCatching((prev) => new Set([...prev, id]));
      const reply = await catchUpWorkspace(api, id);
      if (!mounted.current) return;
      setCatching((prev) => new Set([...prev].filter((n) => n !== id)));
      const failed = reply.kind !== "ok" || reply.body.projects.some((project) => project.refresh_error !== null);
      const told = reply.kind === "ok" ? { text: catchUpDoneText(reply.body) } : replyFailed(reply, { action: "Catch up a project", request: "POST /loomwright/workspaces/:id/catch-up", undone: "nothing was read", check: "Look at when it was last read before you press it again." });
      setSaid({ on: workspace, tone: failed ? "problem" : "note", notice: told });
      overview.reload();
      page.reload();
    },
    [api, catching, refreshing, overview, page, workspace],
  );

  const refreshAll = (): void => void refresh((overview.read.lastOk?.workspaces ?? []).map((w) => w.workspace_id));
  const refreshHere = (): void => {
    if (route.kind === "doing") doingRefresh.current?.();
    else if (workspace === null) refreshAll();
    else void refresh([workspace]);
  };
  const openActions = (focus: "run" | "mode"): void => {
    if (workspace === null) return;
    focusNext.current = focus === "run" ? '[data-role="run"]:not(:disabled)' : '[data-role="mode"]:not(:disabled)';
    go(workspaceLink(workspace, "actions"));
  };

  useLoomwrightCommands(
    registry,
    { workspace, offline },
    { open: () => go("#/loomwright"), refresh: refreshHere, runAction: () => openActions("run"), setMode: () => openActions("mode") },
  );

  // The palette's Run and Set mode land on the Actions tab with focus on the first card's control, once it renders.
  useEffect(() => {
    const target = focusNext.current;
    if (target === undefined) return;
    const el = root.current?.querySelector<HTMLElement>(target);
    if (el !== null && el !== undefined) {
      el.focus();
      focusNext.current = undefined;
    }
  });

  const afterUpdate = (): void => {
    overview.reload();
    page.reload();
  };
  const update = <UpdateLoomwright api={api} pollMs={pollMs} onUpdated={afterUpdate} />;

  let content;
  if (route.kind === "doing") {
    content = <Doing api={api} project={route.project} pollMs={pollMs} onProject={(id) => go(doingLink(id))} refreshRef={doingRefresh} onOffline={setDoingOffline} />;
  } else if (route.kind === "approved-setup") {
    content = <ApprovedSetupPage api={api} polled={setup} />;
  } else if (route.kind === "overview") {
    content = (
      <>
        <div className="loomwright-doing-link">
          <Button onClick={() => go(doingLink())} data-testid="loomwright-doing-open">
            How Loomwright is doing
          </Button>
        </div>
        {update}
        <Overview read={overview.read} refreshing={refreshing} catching={catching} offline={offline} onRefresh={(id) => void refresh([id])} onCatchUp={(id) => void catchUp(id)} onRefreshAll={refreshAll} notice={notice} noticeTone={noticeTone} api={api} pollMs={pollMs} />
        {/* D130, D139: the machine-wide settings, one list of rows under the workspaces: each its title, its state and
            its control in one column, its explanation behind About. They apply to every project, so none sits in a
            project's Settings. */}
        <SettingList title="This machine" note="Applies to every project" testId="loomwright-machine">
          <RunLimit api={api} pollMs={pollMs} />
          <LaneLimit api={api} pollMs={pollMs} />
          <MachineWatch api={api} pollMs={pollMs} />
          <LaneWatchdog api={api} pollMs={pollMs} />
          <ApprovedSetupRow polled={setup} onOpen={() => go(APPROVED_SETUP_LINK)} />
        </SettingList>
      </>
    );
  } else {
    const data = page.read.lastOk;
    const latest = page.read.latest;
    const state =
      latest === undefined
        ? null
        : latest.kind === "ok"
          ? ""
          : latest.kind === "refused" && latest.status === 404
            ? "No saved workspace has this id. It may have been removed in Settings → Workspaces."
            : latest;
    content = (
      <>
        <nav className="loomwright-crumbs" aria-label="Loomwright">
          <a className="loomwright-link" href="#/loomwright">
            All workspaces
          </a>
          {data === undefined ? null : <span className="loomwright-quiet">{` / ${workspaceName(data)}`}</span>}
        </nav>
        {data === undefined ? null : (
          <div className="loomwright-row" data-testid="loomwright-page-head">
            <WorkspaceSummary row={data} refreshing={refreshing.has(route.workspace)} catching={catching.has(route.workspace)} offline={offline} onRefresh={() => void refresh([route.workspace])} onCatchUp={() => void catchUp(route.workspace)} linked={false} showCatchUpNote />
          </div>
        )}
        {update}
        {notice === undefined ? null : (
          <FailureLine report={notice.report}>
            <p className={noticeTone === "note" ? "loomwright-note" : "loomwright-problem"} role="alert" data-testid="loomwright-notice">
              {notice.text}
            </p>
          </FailureLine>
        )}
        <ProjectTabs api={api} workspace={route.workspace} tab={route.tab} data={data} state={state} reload={page.reload} action={route.action} args={route.args} pollMs={pollMs} />
      </>
    );
  }

  return (
    <section ref={root} className="loomwright" data-testid="screen-loomwright" data-route={route.kind} aria-label="Loomwright">
      <EarlierReading />
      <ReadOf.Provider value={workspace === null ? "" : String(workspace)}>
        <div className="loomwright-pad" data-wide={route.kind === "doing" ? "true" : route.kind === "workspace" && route.tab === "requirements" && route.args.thread !== undefined ? "chat" : undefined}>{content}</div>
      </ReadOf.Provider>
    </section>
  );
}

function anyOverviewRunning(body: LoomwrightOverviewResponse): boolean {
  return body.workspaces.some(anyRunning);
}
