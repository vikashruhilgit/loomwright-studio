// Where the owner was when they wrote to Wright (D216): the last screen before Chat and what was selected on it, as
// `POST /ask`'s `place`. Built from the window's own history (`navigation.ts`), as names and ids only, never page text.
//
// The kernel refuses a whole message whose place is outside its grammar, so anything that does not fit is left out
// here instead: a message is never held up by where it was written.
import { parseLoomwrightHash } from "../screens/loomwright/route";
import type { AskPlace } from "../api/contract";
import { TAB_NAMES, placeName } from "./place-name";

// ---- place grammar: the same text in kernel/src/brain/place.ts and app/src/shell/place.ts (a test compares them) ----
/** The screens a place can name: every one but Chat (where the message is written) and the keyboard map. */
export const PLACE_SCREENS = ["team", "approvals", "sessions", "integrations", "tasks", "loomwright", "playbooks", "schedules", "memory", "budget", "settings", "health"] as const;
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
  if (route.kind === "overview") return { screen };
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
