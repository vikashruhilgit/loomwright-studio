// Wright opens a screen (D219): it names a place, and the owner's window moves there.
//
//   tool  kernel_open_screen(screen, item?, project?, tab?, run?, lane?)
//
// It is navigation and nothing else. The kernel checks the place and writes one `screen_open_asked` event; the app's
// window follows the feed and changes its address (`app/src/shell/WrightOpens.tsx`), as a click on a link does. No
// control is pressed, nothing is answered and no work starts. Back returns.
//
// - The places are the closed grammar of `./place.ts`, the one a message's own place uses. An address is never accepted.
// - An id must name something the kernel has: an approval, a session, a crew member, a saved project, a lane of a run it
//   can read. Anything else is refused by name, so a made-up id moves nothing.
// - Only in answer to the owner: the turn must be one the owner's message started, or the turn their Allow on this very
//   access started. A trigger, a playbook, a crew member's message or a finished task never moves the window. One
//   screen per message.
// - Only while the owner's yes stands (`hasWrightAccess(store, "open_screens")`, read on every call), and Wright only.
// - The kernel can't see the window. The app holds a move while the owner is typing and offers it as a button, so the
//   answer says "asked", never "opened".
//
// CLI-safe (loaded through `./index.ts`): zod, the feature seam and SDK-free siblings.
import { z } from "zod";
import { hasLiveClient } from "../api/live-clients.js";
import { defineTool } from "../features/contribution.js";
import type { ContributedToolContext } from "../features/contribution.js";
import { liveWorkReaderOf } from "../loomwright/live-work.js";
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { ACCESS_REQUEST_FULL_NAME, accessNotGiven, hasWrightAccess } from "./access.js";
import { isOwnerSource } from "./context.js";
import { PLACE_SCREENS, parsePlace } from "./place.js";
import type { MessagePlace, PlaceItemKind, PlaceScreen } from "./place.js";

export const OPEN_SCREEN_TOOL_NAME = "kernel_open_screen";

/** The Loomwright page's tabs by their address (`LOOMWRIGHT_TABS`, `app/src/screens/loomwright/route.ts`; a test compares them). */
export const OPEN_SCREEN_TABS = ["requirements", "runs", "queue", "lanes", "run-settings", "manager", "ai-routing", "cleanup", "setup", "insights", "actions"] as const;

/** What `item` names on each screen whose address can carry one. The other screens open at their list. */
export const OPEN_SCREEN_ITEMS: Readonly<Partial<Record<PlaceScreen, PlaceItemKind>>> = Object.freeze({ team: "agent", approvals: "approval", sessions: "session" });

/** The event the window follows: `{place, message_id}`. */
export const SCREEN_OPEN_ASKED = "screen_open_asked";

/** Why nothing was opened: the only list of them. */
export const OPEN_SCREEN_REFUSALS = Object.freeze(["not_lead", "access_not_given", "owner_did_not_ask", "one_per_message", "invalid_place", "place_unknown", "no_window"] as const);

interface Args {
  readonly screen: PlaceScreen;
  readonly item?: string | undefined;
  readonly project?: number | undefined;
  readonly tab?: string | undefined;
  readonly run?: string | undefined;
  readonly lane?: string | undefined;
}

type Refusal = { readonly error: (typeof OPEN_SCREEN_REFUSALS)[number]; readonly message: string };
const no = (error: Refusal["error"], message: string): Refusal => ({ error, message: `${message}, so nothing was opened` });

/** The message this session answers, when it is the owner's: what they wrote, or their Allow on this access's card. */
function ownerMessageOf(store: Store, sessionId: number): number | undefined {
  const row = store.prepare<[number], { id: number; source: string }>("SELECT id, source FROM brain_messages WHERE session_id = ? AND agent = 'wright' ORDER BY id DESC LIMIT 1").get(sessionId);
  if (row === undefined) return undefined;
  if (isOwnerSource(row.source)) return row.id;
  const card = /^approval:([1-9][0-9]*)$/.exec(row.source)?.[1];
  if (card === undefined) return undefined;
  const allowed = store
    .prepare<[number, string], number>(
      "SELECT 1 FROM approvals WHERE id = ? AND status = 'approved' AND decided_by <> 'kernel' AND json_extract(payload_json, '$.tool') = ? AND json_extract(payload_json, '$.input.access') = 'open_screens'",
    )
    .pluck()
    .get(Number(card), ACCESS_REQUEST_FULL_NAME);
  return allowed === undefined ? undefined : row.id;
}

/** `args` as a place, or why they are not one. */
function placeOfArgs(a: Args): { readonly place: MessagePlace } | Refusal {
  const bad = (message: string): Refusal => no("invalid_place", message);
  if (a.screen !== "loomwright") {
    if (a.project !== undefined || a.tab !== undefined || a.run !== undefined || a.lane !== undefined) return bad("project, tab, run and lane belong to the loomwright screen");
    const kind = OPEN_SCREEN_ITEMS[a.screen];
    if (a.item !== undefined && kind === undefined) return bad(`${a.screen} opens at its list: it takes no item`);
    const parsed = parsePlace({ screen: a.screen, ...(a.item === undefined ? {} : { item: { kind, id: a.item } }) });
    return parsed.ok ? { place: parsed.place } : bad(parsed.message);
  }
  if (a.item !== undefined) return bad("on the loomwright screen name a lane with project, run and lane");
  if (a.project === undefined && (a.tab !== undefined || a.run !== undefined || a.lane !== undefined)) return bad("a tab, a run or a lane needs its project");
  if (a.lane !== undefined && a.run === undefined) return bad("a lane needs its run");
  const tab = a.lane !== undefined ? "lanes" : (a.tab ?? (a.run !== undefined ? "lanes" : undefined));
  if (a.lane !== undefined && a.tab !== undefined && a.tab !== "lanes") return bad("a lane opens on the lanes tab");
  if (a.run !== undefined && tab !== "lanes" && tab !== "runs") return bad("a run opens on the lanes tab or the runs tab");
  const parsed = parsePlace({
    screen: a.screen,
    ...(a.project === undefined ? {} : { project: a.project, tab: tab ?? "requirements" }),
    ...(a.run === undefined ? {} : { run: a.run }),
    ...(a.lane === undefined ? {} : { item: { kind: "lane", id: a.lane } }),
  });
  return parsed.ok ? { place: parsed.place } : bad(parsed.message);
}

/** Why `place` names nothing the kernel has, or `undefined`. */
async function unknownIn(ctx: ContributedToolContext, place: MessagePlace): Promise<Refusal | undefined> {
  const { store } = ctx;
  const has = (sql: string, id: string | number): boolean => store.prepare<[string | number], number>(sql).pluck().get(id) !== undefined;
  const { item } = place;
  if (item?.kind === "agent" && !has("SELECT 1 FROM agents WHERE id = ?", item.id)) return no("place_unknown", `there is no crew member ${item.id}`);
  if (item?.kind === "approval" && !has("SELECT 1 FROM approvals WHERE id = ?", Number(item.id))) return no("place_unknown", `there is no approval ${item.id}`);
  if (item?.kind === "session" && !has("SELECT 1 FROM sessions WHERE id = ?", Number(item.id))) return no("place_unknown", `there is no session ${item.id}`);
  if (place.project === undefined) return undefined;
  if (!has("SELECT 1 FROM saved_workspaces WHERE id = ?", place.project)) return no("place_unknown", `there is no saved project ${place.project}`);
  if (place.run === undefined) return undefined;
  const reader = liveWorkReaderOf(store);
  const ws = reader?.workspaces().find((w) => w.id === place.project);
  if (reader === undefined || ws === undefined) return no("place_unknown", "the runs can't be read here");
  const page = await reader.lanePage(ws, place.run);
  if (page === undefined) {
    // An ordinary run has no lanes page; the Runs tab lists it.
    const runs = place.tab === "runs" ? reader.runs(ws) : undefined;
    if (runs?.ok === true && runs.runs.some((r) => r.run_id === place.run)) return undefined;
    return no("place_unknown", `project ${place.project} has no ${place.tab === "runs" ? "recent" : "parallel"} run ${place.run}`);
  }
  if (item?.kind === "lane" && !page.lanes.some((l) => l.lane === item.id)) return no("place_unknown", `run ${place.run} has no lane ${item.id}; its lanes are ${page.lanes.slice(0, 20).map((l) => l.lane).join(", ") || "none"}`);
  return undefined;
}

export const openScreenTool = defineTool({
  name: OPEN_SCREEN_TOOL_NAME,
  job: "general",
  description:
    "Open a screen in the owner's window. Wright only, once the owner has allowed it. " +
    "Use it when the owner asks to see something. It only moves the window: it presses nothing, answers nothing and starts nothing, and Back returns. " +
    `screen: ${PLACE_SCREENS.join(", ")}. item: a crew member's id on team, an approval's id on approvals, a session's id on sessions; the other screens open at their list. ` +
    "On loomwright: project (a saved workspace's id) with a tab, or with run and lane to open one lane. Take ids from your lookups, never from memory. " +
    "One screen per message, and only in answer to the owner. If they are typing, the window offers it as a button instead, so say what you asked to open, not that it is open. " +
    `Refused, with nothing opened, with one of: ${OPEN_SCREEN_REFUSALS.join(", ")}.`,
  shape: {
    screen: z.enum(PLACE_SCREENS),
    item: z.string().min(1).max(200).optional(),
    project: z.number().int().positive().optional(),
    tab: z.enum(OPEN_SCREEN_TABS).optional(),
    run: z.string().min(1).max(200).optional(),
    lane: z.string().min(1).max(200).optional(),
  },
  handler: async (args, ctx) => {
    const { store, sessionId } = ctx;
    if ((ctx.sessions.getSession(sessionId)?.agent ?? null) !== "wright") return no("not_lead", "only Wright, the lead, opens a screen");
    if (!hasWrightAccess(store, "open_screens")) return no("access_not_given", accessNotGiven(store, "open_screens"));
    const messageId = ownerMessageOf(store, sessionId);
    if (messageId === undefined) return no("owner_did_not_ask", "a screen is opened only in answer to the owner's own message");
    const made = placeOfArgs(args);
    if ("error" in made) return made;
    const unknown = await unknownIn(ctx, made.place);
    if (unknown !== undefined) return unknown;
    // Checked after the read, and written in the same breath: two calls at once open one screen, and an access taken
    // back meanwhile opens none.
    return store.transaction(() => {
      if (!hasWrightAccess(store, "open_screens")) return no("access_not_given", accessNotGiven(store, "open_screens"));
      const already = store.prepare<[number, string, number], number>("SELECT 1 FROM events WHERE session_id = ? AND kind = ? AND json_extract(payload_json, '$.message_id') = ?").pluck().get(sessionId, SCREEN_OPEN_ASKED, messageId);
      if (already !== undefined) return no("one_per_message", "you already asked for a screen in answer to this message");
      if (!hasLiveClient(store)) return no("no_window", "no Studio window is open");
      appendEvent(store, "screen_open_asked", { sessionId, taskId: null }, { place: made.place, message_id: messageId }, ctx.now().toISOString());
      return { asked: made.place, message: "The owner's window was asked to open it. It moves now, or offers a button if they are typing. Back returns." };
    });
  },
});
