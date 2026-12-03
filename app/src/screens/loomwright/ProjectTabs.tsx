// One saved workspace's cockpit (lc-1 skeleton): the tab strip (Backlog, Runs, Cleanup, Setup, Insights) and the
// Actions area, each its own component, and the one on show below it. Each entry is a link to its own route
// (`workspaceLink`), so the strip is plain navigation: Tab moves between entries, Enter follows one, and the
// browser's Back returns to the last one. The marked entry carries `aria-current="page"`.
import type { ComponentType } from "react";
import { ActionsArea } from "./ActionsArea";
import { BacklogTab } from "./BacklogTab";
import { CleanupTab } from "./CleanupTab";
import { InsightsTab } from "./InsightsTab";
import { RunsTab } from "./RunsTab";
import { SetupTab } from "./SetupTab";
import { workspaceLink } from "./route";
import type { LoomwrightTab } from "./route";

interface TabEntry {
  readonly id: LoomwrightTab;
  readonly label: string;
  readonly Component: ComponentType;
}

/** The five project tabs, then the Actions area: the strip's entries, in order. */
export const PROJECT_TABS: readonly TabEntry[] = Object.freeze([
  { id: "backlog", label: "Backlog", Component: BacklogTab },
  { id: "runs", label: "Runs", Component: RunsTab },
  { id: "cleanup", label: "Cleanup", Component: CleanupTab },
  { id: "setup", label: "Setup", Component: SetupTab },
  { id: "insights", label: "Insights", Component: InsightsTab },
  { id: "actions", label: "Actions", Component: ActionsArea },
]);

export interface ProjectTabsProps {
  /** The saved workspace's id. */
  readonly workspace: number;
  /** The entry on show. */
  readonly tab: LoomwrightTab;
}

export function ProjectTabs({ workspace, tab }: ProjectTabsProps) {
  const current = PROJECT_TABS.find((t) => t.id === tab) ?? (PROJECT_TABS[0] as TabEntry);
  return (
    <div className="loomwright-project" data-testid="loomwright-project">
      <nav className="loomwright-tabs" aria-label="Project">
        {PROJECT_TABS.map((t) => (
          <a
            key={t.id}
            href={workspaceLink(workspace, t.id)}
            className={t.id === "actions" ? "loomwright-tab loomwright-tab-actions" : "loomwright-tab"}
            aria-current={t.id === current.id ? "page" : undefined}
          >
            {t.label}
          </a>
        ))}
      </nav>
      <section className="loomwright-panel" aria-label={current.label} data-testid={`loomwright-panel-${current.id}`}>
        <current.Component />
      </section>
    </div>
  );
}
