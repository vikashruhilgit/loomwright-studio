// D202: a project's one Settings tab. Its five sections were four tabs (Run settings, AI routing, Cleanup, Setup), and
// each keeps the address its tab had, so an old link, a kernel link and Back need no mapping; Manager and questions is
// new. The side list is plain navigation, as the strip is. Only the open section is mounted, so only it reads.
//
// A count that isn't known is said in words ("Not checked", "Not read"), never left blank or shown as nothing to do.
import { useId } from "react";
import type { ComponentType, ReactNode } from "react";
import type { LoomwrightWorkspaceResponse } from "../../api/contract";
import { AiRoutingTab } from "./AiRoutingTab";
import { CleanupTab } from "./CleanupTab";
import { ManagerQuestionsTab, ProjectSettingsTab } from "./ProjectSettings";
import type { TabProps } from "./ProjectTabs";
import { useAnyDraft } from "../../shell/navigation";
import { SetupTab } from "./SetupTab";
import { setupFailure } from "./upkeep-model";
import { readJanitor, reportFailed, reportNamed, setupCount } from "./model";
import { SETTINGS_TABS, workspaceLink } from "./route";
import type { LoomwrightTab, SettingsTabId } from "./route";
import { WORDS } from "../../platform/words";

export interface SettingsSection {
  readonly id: SettingsTabId;
  readonly label: string;
  /** One line under the section's heading: what it holds. */
  readonly about: string;
  readonly group: "Settings" | "Upkeep";
  readonly Component: ComponentType<TabProps>;
  readonly noSearch?: true;
}

const SECTIONS: Readonly<Record<SettingsTabId, Omit<SettingsSection, "id">>> = {
  "run-settings": { label: "Merging and lanes", about: "Who merges this project's PRs, and how lanes work side by side.", group: "Settings", Component: ProjectSettingsTab, noSearch: true },
  manager: { label: "Manager and questions", about: "Who runs this project's automation, and who answers when a run asks something.", group: "Settings", Component: ManagerQuestionsTab, noSearch: true },
  "ai-routing": { label: "AI for each step", about: "Which AI runs each step of this project's runs, and why, and what this repo may send to it.", group: "Settings", Component: AiRoutingTab, noSearch: true },
  setup: { label: "Setup checks", about: "What this project needs before runs work well.", group: "Upkeep", Component: SetupTab },
  cleanup: { label: "Cleanup", about: `What earlier runs left behind on this ${WORDS.computer}.`, group: "Upkeep", Component: CleanupTab },
};

export const SETTINGS_SECTIONS: readonly SettingsSection[] = Object.freeze(SETTINGS_TABS.map((id) => ({ id, ...SECTIONS[id] })));

export const settingsSection = (tab: LoomwrightTab): SettingsSection | undefined => SETTINGS_SECTIONS.find((s) => s.id === tab);

/** The Settings entry's mark on the strip: checks to fix, or that Setup was never checked or its check failed. */
export function settingsMark(data: LoomwrightWorkspaceResponse): ReactNode {
  const count = setupCount(data.readiness);
  const failed = setupFailure(data.readiness) !== null;
  const unknown = failed ? "Setup check failed" : "Setup not checked";
  if (count === null || failed)
    return (
      <span className="badge" data-tone="neutral" role="img" aria-label={unknown} title={unknown}>
        ?
      </span>
    );
  if (count.toFix === 0) return null;
  return (
    <span className="badge" data-tone="attention" aria-label={`${count.toFix} to fix in Setup checks`}>
      {count.toFix}
    </span>
  );
}

const quiet = (words: string): ReactNode => <span className="loomwright-side-note">{words}</span>;

function setupMark(data: LoomwrightWorkspaceResponse): ReactNode {
  const count = setupCount(data.readiness);
  if (setupFailure(data.readiness) !== null) return quiet("Check failed");
  if (count === null) return quiet(data.readiness.running ? "Checking" : "Not checked");
  if (count.toFix === 0) return null;
  return (
    <span className="badge" data-tone="attention" aria-label={`${count.toFix} to fix`}>
      {count.toFix}
    </span>
  );
}

function cleanupMark(data: LoomwrightWorkspaceResponse): ReactNode {
  const report = reportNamed(data.reports, "janitor");
  if (report === undefined || !report.declared) return quiet("Not reported");
  if (!report.has_result || data.bodies.janitor == null) return quiet("Not read");
  // A failed refresh keeps the last good list: its count is not today's.
  if (report.stale || reportFailed(report)) return quiet("Not current");
  const view = readJanitor(data.bodies.janitor);
  if (view.kind !== "ok" || view.actionable === null) return quiet("Not known");
  return view.actionable === 0 ? null : quiet(String(view.actionable));
}

function sectionMark(id: SettingsTabId, data: LoomwrightWorkspaceResponse | undefined, loading: boolean): ReactNode {
  if (id !== "setup" && id !== "cleanup") return null;
  if (data === undefined) return loading ? null : quiet("Not read");
  return id === "setup" ? setupMark(data) : cleanupMark(data);
}

/** D203: what the owner can leave unsaved in a section, by the draft each setting keeps (`useOwnerDraft`, `useDraft`). */
const DRAFTS: Readonly<Partial<Record<SettingsTabId, (workspace: number) => readonly string[]>>> = {
  "run-settings": (id) => ["settings-merge", "settings-risk_paths", "settings-cleanup", "settings-merge-overlap", "settings-wave", "settings-lane-default", "settings-append_files", "settings-item-refresh"].map((key) => `unsaved:${key}:${id}`),
  manager: (id) => [`settings-manager:${id}:picked`, `unsaved:settings-questions:${id}`],
  "ai-routing": (id) => [`ai-routing:${id}:edits`],
};

function SectionLink({ workspace, section, current, mark }: { readonly workspace: number; readonly section: SettingsSection; readonly current: boolean; readonly mark: ReactNode }) {
  const unsaved = useAnyDraft(DRAFTS[section.id]?.(workspace) ?? []);
  const shown = unsaved ? quiet("Unsaved") : mark;
  return (
    <a href={workspaceLink(workspace, section.id)} aria-current={current ? "page" : undefined}>
      <span>{section.label}</span>
      {shown === null ? null : <> {shown}</>}
    </a>
  );
}

export interface SettingsAreaProps {
  readonly workspace: number;
  readonly section: SettingsSection;
  readonly data: LoomwrightWorkspaceResponse | undefined;
  /** The project's first read is still on its way. */
  readonly loading: boolean;
  /** The section's content, and above it the search box where the section has a list. */
  readonly children: ReactNode;
}

export function SettingsArea({ workspace, section, data, loading, children }: SettingsAreaProps) {
  const base = useId();
  return (
    <div className="loomwright-settings-frame">
      <div className="loomwright-settings-area" data-testid="loomwright-settings-area">
        <nav className="loomwright-side" aria-label="Settings">
          {(["Settings", "Upkeep"] as const).map((group) => (
            <div key={group} className="loomwright-side-group">
              <p id={`${base}${group}`} className="loomwright-side-title">
                {group}
              </p>
              <ul aria-labelledby={`${base}${group}`}>
                {SETTINGS_SECTIONS.filter((s) => s.group === group).map((s) => {
                  return (
                    <li key={s.id}>
                      <SectionLink workspace={workspace} section={s} current={s.id === section.id} mark={sectionMark(s.id, data, loading)} />
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <div className="loomwright-settings-section">
          <header>
            <h2 className="loomwright-section-title">{section.label}</h2>
            <p className="loomwright-quiet">{section.about}</p>
          </header>
          {children}
        </div>
      </div>
    </div>
  );
}
