// A message the owner said out loud (D216): the app sends `spoken: true` with `POST /ask`, and it stays in the queued
// message's own payload, like `place`. Everything else is a normal message in Wright's chat.
//
// - "A talk only looks and opens screens. It starts no work and decides no card." So the session that answers one is
//   offered `LOOK_ONLY_TOOLS` and nothing else: no shell, no write tool, nothing the owner ticked for the chat. A voice is
//   not proof of who is speaking, and the words may be misheard or somebody else's.
// - It only ever narrows: a tool the owner took away from Wright stays away.
// - Decided here, from the row's own payload, so nothing Wright or a page says can widen it. The next typed message has
//   Wright's usual tools again.
//
// Imports only types and its siblings: the `studio` CLI loads this module.
import type { ToolPolicy } from "../sessions/types.js";
import type { Store } from "../store/store.js";
import { LIVE_WORK_FULL_NAME, OPEN_SCREEN_FULL_NAME } from "./access.js";
import type { BrainMessageRow } from "./messages.js";
import { ownPayloadOf } from "./place.js";

/** What a talk may use: reads, and opening a screen. The last two only when the owner has given them (D217, D219). */
export const LOOK_ONLY_TOOLS: readonly string[] = Object.freeze([
  "Read",
  "Glob",
  "Grep",
  "mcp__kernel__kernel_task_list",
  "mcp__kernel__kernel_task_get",
  "mcp__kernel__kernel_trigger_list",
  "mcp__kernel__kernel_playbook_list",
  "mcp__kernel__kernel_agent_list",
  "mcp__kernel__kernel_loomwright_capabilities",
  "mcp__kernel__kernel_loomwright_state",
  "mcp__kernel__kernel_session_list",
  "mcp__kernel__kernel_session_get",
  "mcp__kernel__kernel_event_list",
  "mcp__kernel__kernel_approval_list",
  "mcp__kernel__kernel_budget_usage",
  "mcp__kernel__kernel_settings_get",
  LIVE_WORK_FULL_NAME,
  OPEN_SCREEN_FULL_NAME,
]);

/** Wright's whole answer when words didn't sound meant for it. The app shows a line of its own instead (`app/src/shell/talk.ts`). */
export const NOT_FOR_WRIGHT = "[not for me]";

/** The kernel's lines for Wright, right before the message. */
export const SPOKEN_LINES =
  "The owner said this message out loud; this Mac turned it into words, which can be wrong, names most of all. Answer in one to three short sentences of plain talk: no lists, tables, code or links. " +
  "In a talk you can only look things up and open screens. If they ask for anything else, say it needs typing or a press, and offer to open the screen for it. If an important word looks misheard, ask. " +
  `The microphone also hears other people. If the words don't sound meant for you, answer exactly ${NOT_FOR_WRIGHT} and nothing else.`;

/** Whether the owner said `row` out loud. */
export function messageSpokenOf(store: Store, row: Pick<BrainMessageRow, "queue_id" | "source">): boolean {
  return ownPayloadOf(store, row)?.spoken === true;
}

/** `policy` for a talk: what it already allows, cut down to `LOOK_ONLY_TOOLS`. */
export function talkPolicy(policy: ToolPolicy): ToolPolicy {
  return { ...policy, allowedTools: policy.allowedTools.filter((t) => LOOK_ONLY_TOOLS.includes(t)), allowedBashPrefixes: [], onlyAllowedTools: true };
}
