// One saved workspace's cockpit: the tab strip (Requirements, Runs, Queue, Lanes, Insights, Settings) and the Actions area, each
// its own component, and the one on show below it. Each entry is a link to its own route (`workspaceLink`), so the
// strip is plain navigation: Tab moves between entries, Enter follows one, and the browser's Back returns to the last
// one. The marked entry carries `aria-current="page"`. Every entry takes the same props (`TabProps`): the workspace
// read (`GET /loomwright/workspaces/:id`), how to read it again, and the deep link's action and args.
import type { ComponentType, ReactNode } from "react";
import { TextField } from "../../components/Input/Input";
import type { LoomwrightWorkspaceResponse, StudioBridge } from "../../api/contract";
import { ActionsArea } from "./ActionsArea";
import { RequirementsTab } from "./RequirementsTab";
import { InsightsTab } from "./InsightsTab";
import { LanesTab } from "./LanesTab";
import { ManagerStatus } from "./ManagerStatus";
import { ProjectSettingsTab } from "./ProjectSettings";
import { ReadyCheck } from "./ReadyCheck";
import { RunQueueTab } from "./RunQueue";
import { laneOfRunId, runningView } from "./model";
import { Note } from "./parts";
import { RunsTab } from "./RunsTab";
import { SettingsArea, settingsMark, settingsSection } from "./SettingsArea";
import { workspaceLink } from "./route";
import type { LoomwrightTab } from "./route";
import { LargeLoader } from "../../components/Loader/Loader";
import { useKept } from "../../shell/navigation";
import type { FailedReply } from "../../components/Failure/ReadFailure";
import { Unreadable } from "./reads";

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
  /** The address the entry opens; Settings opens its first section, and stands for every section. */
  readonly id: LoomwrightTab;
  readonly label: string;
  readonly Component: ComponentType<TabProps>;
  /** lq5: the tab has no list to filter, so the search box is not shown (its text is kept for the other tabs). */
  readonly noSearch?: true;
}

/** D202: one entry for the project's settings and upkeep; its sections are `SETTINGS_SECTIONS`. */
const SETTINGS: TabEntry = { id: "run-settings", label: "Settings", Component: ProjectSettingsTab, noSearch: true };

/** The project tabs, then the Actions area: the strip's entries, in order. */
export const PROJECT_TABS: readonly TabEntry[] = Object.freeze([
  { id: "requirements", label: "Requirements", Component: RequirementsTab },
  { id: "runs", label: "Runs", Component: RunsTab },
  { id: "queue", label: "Queue", Component: RunQueueTab, noSearch: true },
  { id: "lanes", label: "Lanes", Component: LanesTab, noSearch: true },
  { id: "insights", label: "Insights", Component: InsightsTab },
  SETTINGS,
  { id: "actions", label: "Actions", Component: ActionsArea },
]);

export interface ProjectTabsProps extends Omit<TabProps, "data" | "query"> {
  /** The entry on show. */
  readonly tab: LoomwrightTab;
  /** The workspace read so far; undefined until one lands. */
  readonly data: LoomwrightWorkspaceResponse | undefined;
  /** Why there is no read, in words; null while the first one is on its way (the whole panel then shows the large loader). */
  readonly state: string | FailedReply | null;
}

/** The strip's marks: live runs, and what Settings says about Setup. */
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
  if (id === SETTINGS.id) return settingsMark(data);
  return null;
}

export function ProjectTabs({ tab, data, state, ...props }: ProjectTabsProps) {
  const section = settingsSection(tab);
  // A Settings section shows its own component under its own name; on the strip it is Settings.
  const current: Pick<TabEntry, "id" | "label" | "Component" | "noSearch"> = section ?? PROJECT_TABS.find((t) => t.id === tab) ?? (PROJECT_TABS[0] as TabEntry);
  const marked = section === undefined ? current.id : SETTINGS.id;
  // lc-8: one search box for every tab; it keeps its text across tabs and starts empty on another workspace.
  const [query, setQuery] = useKept(`loomwright:${props.workspace}:search`, "");
  const content = (
    <>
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
        {data === undefined ? state === null ? <LargeLoader text="Reading this workspace…" testId="loomwright-panel-state" onRetry={props.reload} /> : typeof state === "string" ? <Note testId="loomwright-panel-state">{state}</Note> : <Unreadable latest={state} route="GET /loomwright/workspaces/:id">{(why) => <Note testId="loomwright-panel-state">{`This project can't be read: ${why}.`}</Note>}</Unreadable> : <current.Component {...props} data={data} query={query} />}
      </section>
    </>
  );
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
              aria-current={t.id !== marked ? undefined : section === undefined ? "page" : "true"}
            >
              {t.label}
              {mark === null ? null : <> {mark}</>}
            </a>
          );
        })}
      </nav>
      {section === undefined ? (
        content
      ) : (
        <SettingsArea workspace={props.workspace} section={section} data={data} loading={state === null}>
          {content}
        </SettingsArea>
      )}
    </div>
  );
}
