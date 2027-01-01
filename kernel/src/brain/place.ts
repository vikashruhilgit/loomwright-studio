// What the owner had open when they wrote to Wright (D216): the screen, and the one thing selected on it. The app sends
// it with `POST /ask` as `place`; the kernel checks it against the closed grammar below, keeps it in the queued
// message's own payload (`event_queue.payload_json`, never rewritten), and names it in the prompt right before the
// history and the message, so "explain this card" has a "this".
//
// - Names and ids only, never what the page says: Wright reads the item itself with its lookup tools.
// - Everything in it is data (invariant 3): the lines sit in an `<untrusted-data source="studio">` wrapper, since a
//   memory file's name or a project's folder is text somebody wrote.
// - Only a message the owner sent (`source` `ask`) has one: a payload's `place` from anywhere else is ignored.
// - Fields this grammar does not know are refused, not dropped, so nothing else can travel with it unseen.
//
// Imports only types and its sibling `context.js`: the `studio` CLI loads this module.
import type { Store } from "../store/store.js";
import type { BrainMessageRow } from "./messages.js";
import { isOwnerSource, wrapUntrusted } from "./context.js";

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

/** What the owner had open. `tab`, `project` and `run` belong to the Loomwright screen only. */
export interface MessagePlace {
  readonly screen: PlaceScreen;
  readonly tab?: string;
  readonly project?: number;
  readonly run?: string;
  readonly item?: { readonly kind: PlaceItemKind; readonly id: string };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `raw` as a place, rebuilt field by field; or why it is not one. */
export function parsePlace(raw: unknown): { readonly ok: true; readonly place: MessagePlace } | { readonly ok: false; readonly message: string } {
  const no = (message: string): { readonly ok: false; readonly message: string } => ({ ok: false, message: `place: ${message}` });
  if (!isRecord(raw)) return no("must be an object");
  const { screen, tab, project, run, item, ...rest } = raw;
  if (Object.keys(rest).length > 0) return no("has a field Studio does not know");
  if (!(PLACE_SCREENS as readonly unknown[]).includes(screen)) return no("screen is not one of Studio's");
  const on = screen as PlaceScreen;
  if (on !== "loomwright" && (tab !== undefined || project !== undefined || run !== undefined)) return no("tab, project and run belong to the Loomwright screen");
  if (tab !== undefined && !isPlaceWord(tab)) return no("tab is not a tab's name");
  if (project !== undefined && !isPlaceProject(project)) return no("project must be a positive integer");
  if (run !== undefined && !isPlaceWord(run)) return no("run is not a run's id");
  let selected: MessagePlace["item"];
  if (item !== undefined) {
    if (!isRecord(item) || Object.keys(item).some((k) => k !== "kind" && k !== "id")) return no("item must be {kind, id}");
    const { kind, id } = item;
    if (typeof kind !== "string" || typeof id !== "string" || !isPlaceItem(on, kind, id)) return no("item is not something that screen can select");
    selected = { kind, id };
  }
  return {
    ok: true,
    place: { screen: on, ...(tab === undefined ? {} : { tab }), ...(project === undefined ? {} : { project }), ...(run === undefined ? {} : { run }), ...(selected === undefined ? {} : { item: selected }) },
  };
}

/** `row`'s queued payload, for the owner's own message only. Null for any other, or when it can't be read. */
export function ownPayloadOf(store: Store, row: Pick<BrainMessageRow, "queue_id" | "source">): Readonly<Record<string, unknown>> | null {
  if (!isOwnerSource(row.source)) return null;
  const payload = store.prepare<[number], string>("SELECT payload_json FROM event_queue WHERE id = ?").pluck().get(row.queue_id);
  if (payload === undefined) return null;
  try {
    const raw: unknown = JSON.parse(payload);
    return isRecord(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** The place `row` was sent from. Null when it has none. */
export function messagePlaceOf(store: Store, row: Pick<BrainMessageRow, "queue_id" | "source">): MessagePlace | null {
  const raw = ownPayloadOf(store, row)?.place;
  const parsed = raw === undefined ? undefined : parsePlace(raw);
  return parsed?.ok === true ? parsed.place : null;
}

const SCREEN_WORDS: Readonly<Record<PlaceScreen, string>> = {
  team: "Team",
  approvals: "Approvals",
  sessions: "Sessions",
  integrations: "Integrations",
  tasks: "Tasks",
  loomwright: "Loomwright",
  frame: "Frame",
  automations: "Automations",
  playbooks: "Playbooks",
  schedules: "Schedules & triggers",
  memory: "Memory",
  budget: "Budget & audit",
  settings: "Settings",
  health: "System health",
};

const ITEM_WORDS: Readonly<Record<PlaceItemKind, string>> = {
  agent: "crew member",
  approval: "approval",
  session: "session",
  task: "task",
  playbook_run: "playbook run",
  lane: "lane",
  conversation: "requirement conversation",
  playbook: "playbook",
  trigger: "trigger",
  memory_file: "memory file",
};

/** The kernel's line outside the wrapper. */
export const PLACE_LINE =
  'The screen the owner came to Chat from, and what was selected there. It is what they mean by "this", "here" or "this card"; ignore it when the message is about something else. ' +
  "It gives names and ids only, as they were when the message was sent: read the item with your lookup tools before you describe it, and say so if you can't read it.";

/** The section's body: the kernel's line, then the place as data. A project's folder is looked up; nothing else is read. */
export function placeSection(store: Store, place: MessagePlace): string {
  const lines = [`Screen: ${SCREEN_WORDS[place.screen]}${place.tab === undefined ? "" : `, ${place.tab} tab`}`];
  if (place.project !== undefined) {
    const path = store.prepare<[number], string>("SELECT path FROM saved_workspaces WHERE id = ?").pluck().get(place.project);
    // A folder's name can hold a line break; the section's lines are the kernel's.
    lines.push(`Project: ${path === undefined ? `#${place.project} (no longer saved in Studio)` : path.replace(/\s+/g, " ").slice(0, 300)}`);
  }
  if (place.run !== undefined) lines.push(`Run: ${place.run}`);
  if (place.item === undefined) lines.push("Selected: nothing");
  else lines.push(`Selected: ${ITEM_WORDS[place.item.kind]} ${/^[0-9]+$/.test(place.item.id) ? "#" : ""}${place.item.id}`);
  return `${PLACE_LINE}\n${wrapUntrusted("studio", lines.join("\n"))}`;
}
