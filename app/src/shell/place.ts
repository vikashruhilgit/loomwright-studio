// Where the owner was when they wrote to Wright (D216): the last screen before Chat and what was selected on it, as
// `POST /ask`'s `place`. Built from the window's own history (`navigation.ts`), as names and ids only, never page text.
//
// The kernel refuses a whole message whose place is outside its grammar, so anything that does not fit is left out
// here instead: a message is never held up by where it was written.
import { LOOMWRIGHT_TABS, automateRunLink, lanesLink, laneLink, parseLoomwrightHash, workspaceLink } from "../screens/loomwright/route";
import type { LoomwrightTab } from "../screens/loomwright/route";
import type { AskPlace } from "../api/contract";
import { TAB_NAMES, placeName } from "./place-name";

// ---- place grammar: the same text in kernel/src/brain/place.ts and app/src/shell/place.ts (a test compares them) ----
/** The screens a place can name: every one but Chat (where the message is written) and the keyboard map. */
export const PLACE_SCREENS = ["team", "approvals", "sessions", "integrations", "tasks", "loomwright", "frame", "automations", "playbooks", "schedules", "memory", "budget", "settings", "health"] as const;
export type PlaceScreen = (typeof PLACE_SCREENS)[number];

/** The kinds of thing that can be selected. */
export const PLACE_ITEM_KINDS = ["agent", "approval", "session", "task", "playbook_run", "lane", "conversation", "playbook", "trigger", "memory_file"] as const;
export type PlaceItemKind = (typeof PLACE_ITEM_KINDS)[number];

/** What each screen can have selected. A screen not listed has nothing to select. */
export const PLACE_SCREEN_ITEMS: Readonly<Partial<Record<PlaceScreen, readonly PlaceItemKind[]>>> = {
  team: ["agent"],
  approvals: ["approval"],
  sessions: ["session"],
  tasks: ["task", "playbook_run", "session"],
  loomwright: ["lane", "conversation"],
  // Automations replaced the two below it (D326); a message sent before that still names them.
  automations: ["playbook", "trigger"],
  playbooks: ["playbook"],
  schedules: ["trigger"],
  memory: ["memory_file"],
};

const PLACE_NUMBER = /^[1-9][0-9]{0,15}$/;
/** A lane's or a run's id as Loomwright writes one, and a crew member's. */
const PLACE_WORD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** A path under `memory/`: one line, no control or invisible formatting character. */
const PLACE_PATH = /^[^\p{C}\p{Zl}\p{Zp}]{1,300}$/u;
const PLACE_ID: Readonly<Record<PlaceItemKind, RegExp>> = {
  agent: PLACE_WORD,
  approval: PLACE_NUMBER,
  session: PLACE_NUMBER,
  task: PLACE_NUMBER,
  playbook_run: PLACE_NUMBER,
  lane: PLACE_WORD,
  conversation: PLACE_NUMBER,
  playbook: PLACE_NUMBER,
  trigger: PLACE_NUMBER,
  memory_file: PLACE_PATH,
};

export function isPlaceItem(screen: PlaceScreen, kind: string, id: string): kind is PlaceItemKind {
  return (PLACE_SCREEN_ITEMS[screen] as readonly string[] | undefined)?.includes(kind) === true && PLACE_ID[kind as PlaceItemKind].test(id);
}

/** A saved project's id. */
export function isPlaceProject(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** A Loomwright tab's id, or a run's. */
export function isPlaceWord(value: unknown): value is string {
  return typeof value === "string" && PLACE_WORD.test(value);
}
// ---- end of the place grammar ----

/** What a screen says is selected (`usePlaceName`'s third argument). */
export interface PlaceItem {
  readonly kind: PlaceItemKind;
  readonly id: string | number;
}

/** The place at `hash` with `item` selected, or undefined for Chat, the keyboard map and an address this file can't read. */
export function placeOf(hash: string, item: PlaceItem | undefined): AskPlace | undefined {
  const screen = /^#\/([a-z][a-z0-9-]*)/.exec(hash)?.[1] as PlaceScreen | undefined;
  if (screen === undefined || !PLACE_SCREENS.includes(screen)) return undefined;
  if (screen !== "loomwright") {
    const id = String(item?.id ?? "");
    return item !== undefined && isPlaceItem(screen, item.kind, id) ? { screen, item: { kind: item.kind, id } } : { screen };
  }
  // The Loomwright page keeps what is open in its address.
  const route = parseLoomwrightHash(hash);
  if (route.kind !== "workspace") return { screen };
  const { run, lane, thread } = route.args;
  const open: PlaceItem | undefined =
    route.tab === "lanes" && lane !== undefined ? { kind: "lane", id: lane } : route.tab === "requirements" && thread !== undefined ? { kind: "conversation", id: thread } : undefined;
  return {
    screen,
    tab: route.tab,
    project: route.workspace,
    ...((route.tab === "lanes" || route.tab === "runs") && isPlaceWord(run) ? { run } : {}),
    ...(open !== undefined && isPlaceItem(screen, open.kind, String(open.id)) ? { item: { kind: open.kind, id: String(open.id) } } : {}),
  };
}

/**
 * The address of a place Wright asked to show (D219): `placeOf` the other way round. `raw` is an event's payload, so it is
 * checked again here against the same closed grammar and rebuilt; undefined when it is no place this window has an
 * address for. The address is made here, from names and ids: none ever travels.
 */
export function placeHash(raw: unknown): { readonly place: AskPlace; readonly hash: string } | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { screen: on, tab, project, run, item } = raw as { readonly [K in keyof AskPlace]?: unknown };
  if (!(PLACE_SCREENS as readonly unknown[]).includes(on)) return undefined;
  const screen = on as PlaceScreen;
  let picked: AskPlace["item"];
  if (item !== undefined) {
    const { kind, id } = (item ?? {}) as { readonly kind?: unknown; readonly id?: unknown };
    if (typeof kind !== "string" || typeof id !== "string" || !isPlaceItem(screen, kind, id)) return undefined;
    picked = { kind, id };
  }
  if (screen !== "loomwright") {
    if (picked === undefined) return { place: { screen }, hash: `#/${screen}` };
    if (screen === "automations") return { place: { screen, item: picked }, hash: `#/automations/${picked.kind === "playbook" ? "playbook" : "schedule"}/${picked.id}` };
    const addressed = screen === "team" || screen === "approvals" || screen === "sessions" ? picked.kind === PLACE_SCREEN_ITEMS[screen]?.[0] : false;
    return addressed ? { place: { screen, item: picked }, hash: `#/${screen}/${encodeURIComponent(picked.id)}` } : undefined;
  }
  if (project === undefined) return tab === undefined && run === undefined && picked === undefined ? { place: { screen }, hash: "#/loomwright" } : undefined;
  if (!isPlaceProject(project) || !(LOOMWRIGHT_TABS as readonly unknown[]).includes(tab) || (run !== undefined && !isPlaceWord(run))) return undefined;
  const page = tab as LoomwrightTab;
  if (picked !== undefined && (picked.kind !== "lane" || page !== "lanes" || run === undefined)) return undefined;
  if (run !== undefined && page !== "lanes" && page !== "runs") return undefined;
  const hash = run === undefined ? workspaceLink(project, page) : picked !== undefined ? laneLink(project, run, picked.id) : page === "lanes" ? lanesLink(project, run) : automateRunLink(project, run);
  return { place: { screen, tab: page, project, ...(run === undefined ? {} : { run }), ...(picked === undefined ? {} : { item: picked }) }, hash };
}

const ITEM_WORDS: Readonly<Record<PlaceItemKind, string>> = {
  agent: "",
  approval: "Approval",
  session: "Session",
  task: "Task",
  playbook_run: "Playbook run",
  lane: "Lane",
  conversation: "Requirement conversation",
  playbook: "Playbook",
  trigger: "Trigger",
  memory_file: "memory/",
};

/** The place in the owner's words: "Approval #12", "Lane L31", "Budget & audit". The words the Back control uses. */
export function placeText(place: AskPlace): string {
  const { item } = place;
  if (item === undefined) {
    const tab = place.tab === undefined ? undefined : (TAB_NAMES as Readonly<Record<string, string>>)[place.tab];
    return tab === undefined ? placeName(`#/${place.screen}`) : `Loomwright, ${tab}`;
  }
  const words = ITEM_WORDS[item.kind];
  if (item.kind === "agent") return `${item.id} in Team`;
  if (item.kind === "memory_file") return `${words}${item.id}`;
  return `${words} ${item.kind === "lane" ? "" : "#"}${item.id}`;
}
