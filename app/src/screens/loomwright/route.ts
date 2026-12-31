// The Loomwright screen's own routes (lc-1), read from `window.location.hash`. The shell's `screenForHash`
// (App.tsx) already sends every `#/loomwright…` hash here by its first segment; this module reads the rest:
//
//   #/loomwright                                         the overview
//   #/loomwright/doing[?project=<workspace id>]          D286: how Loomwright is doing, over every project or one
//   #/loomwright/approved-setup                          D317: the approved setup: the first approval and the past ones
//   #/loomwright/<workspace id>[/<tab>][?action=<name>[&<field>=<value>…]]
//                                                        one saved workspace's tab (default Requirements), and on the
//                                                        Actions area the action it opens with and its inputs
//   #/loomwright/<workspace id>/runs[?run=<run id>][&plan=<plan doc path>]
//                                                        D188: every /automate run and the plans to start, the run
//                                                        that opens expanded, and the plan doc the list narrows to
//   #/loomwright/<workspace id>/automate-runs[?…]        D188: the old Automate runs tab's link; opens Runs with the
//                                                        same query fields
//   #/loomwright/<workspace id>/lanes[?run=<parent run id>[&lane=<lane>]]
//                                                        one parallel run's Lanes page and the lane it opens on (no
//                                                        run: what runs now, then the finished runs)
//   #/loomwright/<workspace id>/queue                    lq5: the live or parked run's queue and the run queue
//   #/loomwright/<workspace id>/requirements[?thread=<id>]  D135, D187: every requirement item with its board state,
//                                                        run, PR and lane, the /product-owner conversations, and the
//                                                        conversation that opens
//   #/loomwright/<workspace id>/requirements?show=<group>|folder=<name>
//                                                        D193: the group it opens on (todo, drafts, parked, done,
//                                                        notes), or To do at one folder
//   #/loomwright/<workspace id>/run-settings | manager | ai-routing | setup | cleanup
//                                                        D202: the sections of the one Settings tab, each at the
//                                                        address its own tab had
//   #/loomwright/<workspace id>/settings                 D202: Settings at its first section
//   #/loomwright/<workspace id>/backlog[?…]              D187: the old Backlog tab's link; opens Requirements with the
//                                                        same query fields
//
// `<workspace id>` is a saved workspace's id (`SavedWorkspace.id`, a positive integer). Every segment and query
// value is URL-encoded by `actionLink` and decoded here. A hash this screen can't read is the overview, so a
// stale or hand-edited link never shows a broken page. Which action to open is only a name the Actions area
// looks up in the resolved contract; nothing here runs anything.

/** Every place a project page has by address: its tabs, the Settings tab's sections (`SETTINGS_TABS`) and the Actions area. */
export const LOOMWRIGHT_TABS = ["requirements", "runs", "queue", "lanes", "run-settings", "manager", "ai-routing", "cleanup", "setup", "insights", "actions"] as const;

export type LoomwrightTab = (typeof LOOMWRIGHT_TABS)[number];

/** D202: the Settings tab's sections, in the order its list shows them; the first is where Settings opens. */
export const SETTINGS_TABS = ["run-settings", "manager", "ai-routing", "setup", "cleanup"] as const satisfies readonly LoomwrightTab[];

export type SettingsTabId = (typeof SETTINGS_TABS)[number];

/** The tab a workspace route with no tab (or a tab this screen doesn't know) opens on. */
export const DEFAULT_LOOMWRIGHT_TAB: LoomwrightTab = "requirements";

/** Tabs that were merged into another, by their old route segment: an old link opens the tab that has their content. */
const MERGED_TABS: ReadonlyMap<string, LoomwrightTab> = new Map([
  ["backlog", "requirements"],
  ["automate-runs", "runs"],
  ["settings", "run-settings"],
]);

/** What a `#/loomwright…` hash names. */
export type LoomwrightRoute =
  | { readonly kind: "overview" }
  /** D317: the setup the owner approved. */
  | { readonly kind: "approved-setup" }
  /** D286: how Loomwright is doing; `project` null is every saved project. */
  | { readonly kind: "doing"; readonly project: number | null }
  | {
      readonly kind: "workspace";
      readonly workspace: number;
      readonly tab: LoomwrightTab;
      /** `?action=<name>`: the action the Actions area opens with, or null. */
      readonly action: string | null;
      /** Every other query field, decoded: the action's inputs by field name. */
      readonly args: Readonly<Record<string, string>>;
    };

const OVERVIEW: LoomwrightRoute = Object.freeze({ kind: "overview" });
/** D317: "Approved setup". */
export const APPROVED_SETUP_LINK = "#/loomwright/approved-setup";
const APPROVED_SETUP: LoomwrightRoute = Object.freeze({ kind: "approved-setup" });
const DOING = /^#\/loomwright\/doing\/?(?:\?(.*))?$/;
const ROUTE = /^#\/loomwright(?:\/([^/?#]*)(?:\/([^/?#]*))?)?\/?(?:\?([^#]*))?$/;
const POSITIVE_INT = /^[1-9][0-9]{0,15}$/;

const isTab = (value: string): value is LoomwrightTab => (LOOMWRIGHT_TABS as readonly string[]).includes(value);

/** `text` URL-decoded, or null when it is not valid percent-encoding. */
function decoded(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/** The route `hash` names; the overview for anything this screen can't read. */
export function parseLoomwrightHash(hash: string): LoomwrightRoute {
  if (hash === APPROVED_SETUP_LINK) return APPROVED_SETUP;
  const doing = DOING.exec(hash);
  if (doing !== null) {
    const project = new URLSearchParams(doing[1] ?? "").get("project") ?? "";
    return Object.freeze({ kind: "doing", project: /^[1-9][0-9]{0,14}$/.test(project) ? Number(project) : null });
  }
  const match = ROUTE.exec(hash);
  if (match === null) return OVERVIEW;
  const [, rawWorkspace, rawTab, rawQuery] = match;
  if (rawWorkspace === undefined || rawWorkspace === "") return OVERVIEW;
  const workspaceText = decoded(rawWorkspace);
  if (workspaceText === null || !POSITIVE_INT.test(workspaceText)) return OVERVIEW;
  const workspace = Number(workspaceText);
  if (!Number.isSafeInteger(workspace)) return OVERVIEW;
  const tabText = rawTab === undefined ? null : decoded(rawTab);
  const tab = tabText === null ? DEFAULT_LOOMWRIGHT_TAB : isTab(tabText) ? tabText : (MERGED_TABS.get(tabText) ?? DEFAULT_LOOMWRIGHT_TAB);
  let action: string | null = null;
  // Collected as entries and built with `Object.fromEntries`, which defines each field as its own property, so a
  // hand-made link's `__proto__=…` is a field named `__proto__`, never the object's prototype.
  const args: [string, string][] = [];
  for (const pair of (rawQuery ?? "").split("&")) {
    if (pair === "") continue;
    const at = pair.indexOf("=");
    const key = decoded(at === -1 ? pair : pair.slice(0, at));
    const value = decoded(at === -1 ? "" : pair.slice(at + 1));
    if (key === null || value === null || key === "") continue;
    if (key === "action") action = value === "" ? null : value;
    else args.push([key, value]);
  }
  return Object.freeze({ kind: "workspace", workspace, tab, action, args: Object.freeze(Object.fromEntries(args)) });
}

/** D286: "How Loomwright is doing", over every project or one. */
export function doingLink(project: number | null = null): string {
  return `#/loomwright/doing${project === null ? "" : `?project=${project}`}`;
}

/** The hash of `workspace`'s `tab` (default Requirements): `#/loomwright/<id>/<tab>`. */
export function workspaceLink(workspace: number, tab: LoomwrightTab = DEFAULT_LOOMWRIGHT_TAB): string {
  return `#/loomwright/${encodeURIComponent(String(workspace))}/${tab}`;
}

/** One requirement conversation: `#/loomwright/<id>/requirements?thread=<id>`. */
export function threadLink(workspace: number, thread: number): string {
  return `${workspaceLink(workspace, "requirements")}?thread=${thread}`;
}

/** D287: the Requirements tab's new-requirement form, filled in with a finding: `#/loomwright/<id>/requirements?finding=<name>`. */
export function findingLink(workspace: number, finding: string): string {
  return `${workspaceLink(workspace, "requirements")}?finding=${encodeURIComponent(finding)}`;
}

/** D193: the Requirements tab's To do list, at `folder`'s items: `#/loomwright/<id>/requirements?folder=<name>`. */
export function requirementsFolderLink(workspace: number, folder: string): string {
  return `${workspaceLink(workspace, "requirements")}?${folder === "" ? "show=todo" : `folder=${encodeURIComponent(folder)}`}`;
}

/** 2026-12-19: one /automate run's page, the Runs tab with that run open: `#/loomwright/<id>/runs?run=<run id>`. */
export function automateRunLink(workspace: number, runId: string): string {
  return `${workspaceLink(workspace, "runs")}?run=${encodeURIComponent(runId)}`;
}

/** The Lanes page of parallel run `runId` in `workspace`: `#/loomwright/<id>/lanes?run=<run id>`. */
export function lanesLink(workspace: number, runId: string): string {
  return `${workspaceLink(workspace, "lanes")}?run=${encodeURIComponent(runId)}`;
}

/** 2026-12-11: one lane of a run on the Lanes page (`?run=<id>&lane=<lane>`): the page opens that lane's block and scrolls to it. */
export function laneLink(workspace: number, runId: string, lane: string): string {
  return `${lanesLink(workspace, runId)}&lane=${encodeURIComponent(lane)}`;
}

/**
 * The deep link that opens `workspace`'s Actions area on `action`, with `args` as its inputs:
 * `#/loomwright/<id>/actions?action=<name>[&<field>=<value>…]`, every name and value URL-encoded. `args` may not
 * hold `action` (it is the action's own field), and `workspace` must be a saved workspace's id: either throws
 * a `RangeError`.
 */
export function actionLink(workspace: number, action: string, args: Readonly<Record<string, string>> = {}): string {
  if (!Number.isSafeInteger(workspace) || workspace < 1) throw new RangeError(`workspace must be a positive integer id, not ${String(workspace)}`);
  if (Object.prototype.hasOwnProperty.call(args, "action")) throw new RangeError("args may not hold `action`: it is the action's own field");
  const query = [`action=${encodeURIComponent(action)}`, ...Object.entries(args).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)];
  return `${workspaceLink(workspace, "actions")}?${query.join("&")}`;
}
