// One saved workspace's cockpit: the tab strip (Requirements, Runs, Queue, Lanes, Run settings, AI routing, Cleanup, Setup, Insights) and the Actions area, each
// its own component, and the one on show below it. Each entry is a link to its own route (`workspaceLink`), so the
// strip is plain navigation: Tab moves between entries, Enter follows one, and the browser's Back returns to the last
// one. The marked entry carries `aria-current="page"`. Every entry takes the same props (`TabProps`): the workspace
// read (`GET /loomwright/workspaces/:id`), how to read it again, and the deep link's action and args.
import { useEffect, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import { TextField } from "../../components/Input/Input";
import type { LoomwrightWorkspaceResponse, StudioBridge } from "../../api/contract";
import { ActionsArea } from "./ActionsArea";
import { AiRoutingTab } from "./AiRoutingTab";
import { RequirementsTab } from "./RequirementsTab";
import { CleanupTab } from "./CleanupTab";
import { InsightsTab } from "./InsightsTab";
import { LanesTab } from "./LanesTab";
import { ManagerStatus } from "./ManagerStatus";
import { ProjectSettingsTab } from "./ProjectSettings";
import { ReadyCheck } from "./ReadyCheck";
import { RunQueueTab } from "./RunQueue";
import { laneOfRunId, readinessCount, runningView } from "./model";
import { Note } from "./parts";
import { RunsTab } from "./RunsTab";
import { SetupTab } from "./SetupTab";
import { workspaceLink } from "./route";
import type { LoomwrightTab } from "./route";
import { LargeLoader } from "../../components/Loader/Loader";

/** What every tab and the Actions area are given. */
export interface TabProps {
  readonly api: StudioBridge;
  /** The saved workspace's id. */
  readonly workspace: number;
  /** The workspace read (never undefined: `ProjectTabs` shows the read's state until there is one). */
  readonly data: LoomwrightWorkspaceResponse;
  /** Read the workspace again (after a mode change or a run's end). */
  readonly reload: () => void;
  /** The deep link's `?action=` (Actions area). */
  readonly action: string | null;
  /** The deep link's other fields. */
  readonly args: Readonly<Record<string, string>>;
  readonly pollMs: number;
  /** lc-8: the search box's text; each tab filters its own list by it (`matchesSearch`). Absent: no search. */
  readonly query?: string;
}

interface TabEntry {
  readonly id: LoomwrightTab;
  readonly label: string;
  readonly Component: ComponentType<TabProps>;
  /** lq5: the tab has no list to filter, so the search box is not shown (its text is kept for the other tabs). */
  readonly noSearch?: true;
}

/** The project tabs (lq5 adds Queue and Run settings), then the Actions area: the strip's entries, in order. */
export const PROJECT_TABS: readonly TabEntry[] = Object.freeze([
  { id: "requirements", label: "Requirements", Component: RequirementsTab },
  { id: "runs", label: "Runs", Component: RunsTab },
  { id: "queue", label: "Queue", Component: RunQueueTab, noSearch: true },
  { id: "lanes", label: "Lanes", Component: LanesTab, noSearch: true },
  { id: "run-settings", label: "Run settings", Component: ProjectSettingsTab, noSearch: true },
  { id: "ai-routing", label: "AI routing", Component: AiRoutingTab, noSearch: true },
  { id: "cleanup", label: "Cleanup", Component: CleanupTab },
  { id: "setup", label: "Setup", Component: SetupTab },
  { id: "insights", label: "Insights", Component: InsightsTab },
  { id: "actions", label: "Actions", Component: ActionsArea },
]);

export interface ProjectTabsProps extends Omit<TabProps, "data" | "query"> {
  /** The entry on show. */
  readonly tab: LoomwrightTab;
  /** The workspace read so far; undefined until one lands. */
  readonly data: LoomwrightWorkspaceResponse | undefined;
  /** Why there is no read, in words; null while the first one is on its way (the whole panel then shows the large loader). */
  readonly state: string | null;
}

/** The mockup's tab marks: live runs, and readiness checks still not ready. */
function tabMark(id: LoomwrightTab, data: LoomwrightWorkspaceResponse | undefined): ReactNode {
  if (data === undefined) return null;
  if (id === "runs") {
    // D188: runs, not runs plus their lanes and sessions: one run on three lanes is one.
    const view = runningView(data.running);
    const live = new Set([...view.runs, ...view.lanes.map((id) => laneOfRunId(id)?.runId ?? id)]).size;
    if (live === 0) return null;
    return (
      <span className="badge" data-tone="accent" aria-label={`${live} ${live === 1 ? "run" : "runs"} live`}>
        {live}
      </span>
    );
  }
  if (id === "setup") {
    const count = readinessCount(data.readiness);
    if (count === null || count.ready >= count.total) return null;
    const left = count.total - count.ready;
    return (
      <span className="badge" data-tone="attention" aria-label={`${left} not ready`}>
        {left}
      </span>
    );
  }
  return null;
}

export function ProjectTabs({ tab, data, state, ...props }: ProjectTabsProps) {
  const current = PROJECT_TABS.find((t) => t.id === tab) ?? (PROJECT_TABS[0] as TabEntry);
  // lc-8: one search box for every tab; it keeps its text across tabs and starts empty on another workspace.
  const [query, setQuery] = useState("");
  useEffect(() => setQuery(""), [props.workspace]);
  return (
    <div className="loomwright-project" data-testid="loomwright-project">
      <ManagerStatus api={props.api} workspace={props.workspace} pollMs={props.pollMs} />
      <ReadyCheck api={props.api} workspace={props.workspace} pollMs={props.pollMs} />
      <nav className="loomwright-tabs" aria-label="Project">
        {PROJECT_TABS.map((t) => {
          const mark = tabMark(t.id, data);
          return (
            <a
              key={t.id}
              href={workspaceLink(props.workspace, t.id)}
              className={t.id === "actions" ? "loomwright-tab loomwright-tab-actions" : "loomwright-tab"}
              aria-current={t.id === current.id ? "page" : undefined}
            >
              {t.label}
              {mark === null ? null : <> {mark}</>}
            </a>
          );
        })}
      </nav>
      <div className="loomwright-search" data-testid="loomwright-search" hidden={current.noSearch === true}>
        <TextField
          variant="search"
          label="Search this tab"
          placeholder={`Search ${current.label.toLowerCase()}`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQuery("");
          }}
          maxLength={200}
          data-testid="loomwright-search-input"
        />
      </div>
      <section className="loomwright-panel" aria-label={current.label} data-testid={`loomwright-panel-${current.id}`}>
        {data === undefined ? state === null ? <LargeLoader text="Reading this workspace…" testId="loomwright-panel-state" onRetry={props.reload} /> : <Note testId="loomwright-panel-state">{state}</Note> : <current.Component {...props} data={data} query={query} />}
      </section>
    </div>
  );
}
