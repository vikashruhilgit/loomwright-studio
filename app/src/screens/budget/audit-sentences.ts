// The audit log's Detail column as sentences (phase 7 item 17): one table, one entry per event kind the
// kernel writes, each a function `(payload, refs) => string`. `audit-sentences.test.ts` scans `kernel/src`
// for every kind the kernel writes and fails when one has no entry here.
//
// A payload is untrusted data (invariant 3). Every field is read defensively (a missing or odd field
// drops its phrase, it never throws and never shows `undefined`), and every value is made inert text
// by `safe` and clipped: nothing here builds markup, and no JSON object is ever rendered. An unknown kind
// reads as its name, a middle dot and the words in `NO_DESCRIPTION`.
//
// The sentences state what the event records and nothing the kernel does not know. Policy is the
// owner's per playbook (invariant 1), so no sentence says what a playbook "usually" does, and no
// sentence carries a dollar figure (D24).
import { placeHash, placeText } from "../../shell/place";
import { namesOf, notStopped } from "../menubar/not-stopped";
import { safe } from "../schedules/model";
import { WORDS } from "../../platform/words";

/** What a sentence may need beyond its payload: the event's own refs and the screen's name lookups. */
export interface SentenceRefs {
  readonly taskId: number | null;
  readonly sessionId: number | null;
  /** A playbook's name for a slug or a numeric id, when the screen knows it. */
  readonly playbook: (value: unknown) => string | undefined;
  /** An agent's display name for its id (the id itself when the roster has none). */
  readonly agent: (id: string) => string;
  /** An ISO instant as the screen writes times ("today 17:00"). */
  readonly time: (iso: string) => string;
}

export type Sentence = (payload: unknown, refs: SentenceRefs) => string;

const MAX_TEXT = 100;
const TOKENS = new Intl.NumberFormat("en-US");

function fields(payload: unknown): Readonly<Record<string, unknown>> {
  return typeof payload === "object" && payload !== null && !Array.isArray(payload) ? (payload as Readonly<Record<string, unknown>>) : {};
}

/** `4 pictures`, and no number where the kernel gave none. */
const picturesIn = (n: unknown): string => (n === 1 ? "1 picture" : typeof n === "number" ? `${n} pictures` : "pictures");

function clip(text: string, max: number = MAX_TEXT): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A string or a number as inert text; anything else (null, an object, an array, a boolean) is `undefined`. */
function plain(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() === "" ? undefined : clip(safe(value));
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/** A code as words: `agent_sessions_at_once` reads "agent sessions at once". */
function words(value: string | undefined): string | undefined {
  return value === undefined ? undefined : value.replaceAll("_", " ");
}

/** A list of plain values as "a, b, c" (at most five), or `undefined`. */
function listed(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = (value as unknown[]).map(plain).filter((s): s is string => s !== undefined);
  if (items.length === 0) return undefined;
  return items.length > 5 ? `${items.slice(0, 5).join(", ")} and ${items.length - 5} more` : items.join(", ");
}

/** A whole number with thousands separators, or `undefined`. */
function amount(value: unknown): string | undefined {
  return typeof value === "number" && Number.isFinite(value) ? TOKENS.format(value) : undefined;
}

/** A field reader for one payload. */
function reader(payload: unknown): (key: string) => string | undefined {
  const f = fields(payload);
  return (key) => plain(f[key]);
}

/** D318: a process that looks stuck, not a leftover. */
const isStuck = (payload: unknown): boolean => fields(payload).stuck === true;
const stuckName = (payload: unknown): string => `a process that looks stuck${withText(reader(payload)("pid"), ", ID ")}`;

const sessionNo = (r: SentenceRefs): string => (r.sessionId === null ? "A session" : `Session ${r.sessionId}`);
const taskNo = (r: SentenceRefs): string => (r.taskId === null ? "A task" : `Task ${r.taskId}`);
const withText = (text: string | undefined, lead: string): string => (text === undefined ? "" : `${lead}${text}`);
const forOf = (name: string | undefined): string => (name === undefined ? "" : ` for ${name}`);
const paren = (text: string | undefined): string => (text === undefined ? "" : ` (${text})`);
const forAgent = (r: SentenceRefs, id: string | undefined): string => (id === undefined ? "" : ` for ${r.agent(id)}`);
/** "Approval 7" when the payload names its id, else "An approval" / "A standing approval". */
const numbered = (noun: string, id: string | undefined): string =>
  id === undefined ? `${/^[aeiou]/.test(noun) ? "An" : "A"} ${noun}` : `${noun.charAt(0).toUpperCase()}${noun.slice(1)} ${id}`;
/** A card for changed setup (D304), as a sentence starts with it unless `first` is false. */
const setupCard = (payload: unknown, first = true): string => {
  const id = reader(payload)("approval_id");
  const name = id === undefined ? "a setup card" : `setup card ${id}`;
  return first ? `${name.charAt(0).toUpperCase()}${name.slice(1)}` : name;
};
const agentOf = (r: SentenceRefs, id: string | undefined, fallback: string): string => (id === undefined ? fallback : r.agent(id));

/** The playbook an event names, by `playbook` (a slug) or `playbook_id` (a number), else its slug field. */
function playbookOf(payload: unknown, r: SentenceRefs): string | undefined {
  const f = fields(payload);
  const named = r.playbook(f.playbook) ?? r.playbook(f.playbook_id);
  if (named !== undefined) return clip(safe(named));
  return plain(f.slug) ?? plain(f.playbook) ?? (typeof f.playbook_id === "number" ? `#${f.playbook_id}` : undefined);
}

function timeOf(value: unknown, r: SentenceRefs): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? clip(safe(r.time(value))) : undefined;
}

/** A utilization the kernel reports as a fraction (0.83) or a percent (83), as "83%". */
function percentOf(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return `${Math.round(value <= 1 ? value * 100 : value)}%`;
}

const NO_DESCRIPTION = "no description yet";
// D180/D181: Loomwright's resumer lines in a deferred `coordinator_wake` that mean no one took the merge over. Copied
// from `kernel/src/loomwright/held-merge.ts` (`QUESTION_HOLD`, `LANE_ONLY_CLAIM`); the app does not import the kernel.
const QUESTION_HOLD_LINE = "auto-resume: held — a question to the owner is open";
const LANE_ONLY_CLAIM_LINE = /^auto-resume: held — claimed by pid \d+ \((install|answer|load_cleared|checks_settled|network_back), since /;

/**
 * What failed, for each step a kernel upgrade of a Wright file can fail at: the tool list's (`ProposedToolsUpgradeStep`
 * in `kernel/src/agents/past-tool-lists.ts`) and `role.md`'s (`RoleUpgradeStep` in `kernel/src/brain/memory.ts`, every
 * one of which is also a tool-list step).
 */
const UPGRADE_STEPS: Readonly<Record<string, string>> = {
  size: "the new file would pass the size limit",
  backup: "writing the backup failed",
  write: "writing the new file failed",
  rename: "replacing the file failed",
  record: "recording the change failed",
};

/** D217, D219: an access in the owner's words, after "You let Wright". */
function accessWords(access: string | undefined): string {
  if (access === "open_screens") return "open screens";
  return `see ${access === "live_work" || access === undefined ? "live work" : access}`;
}

/** A failed upgrade step in words: its `UPGRADE_STEPS` text, "the <step> step failed" for one it does not know, else "a step failed". */
function stepFailed(step: string | undefined): string {
  if (step === undefined) return "a step failed";
  const known = Object.hasOwn(UPGRADE_STEPS, step) ? UPGRADE_STEPS[step] : undefined;
  return known ?? `the ${words(step) ?? step} step failed`;
}

/** The last segment of a path as inert text (a backup sits beside its file, so its name is enough), or `undefined`. */
function fileName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return plain(value.slice(value.lastIndexOf("/") + 1));
}

/** The table: one entry per kind the kernel writes. */

/** D90: who chose an answer, as the kernel recorded it (`answered_by`); undefined when the event has none. */
function answeredByClause(value: unknown): string | undefined {
  const b = reader(value);
  const role = b("role");
  if (role === undefined) return undefined;
  const mode = b("mode") === "auto" ? " (auto mode)" : b("mode") === "allowed_kinds" ? " (allowed kinds)" : "";
  const agent = withText(b("agent"), ", ");
  switch (role) {
    case "owner":
      return "by you";
    case "manager":
      return `by the Manager${mode}${agent}`;
    case "agent":
      return `by ${b("agent") ?? "a crew member"}`;
    case "loomwright_policy":
      return "by Loomwright's policy";
    default:
      return "outside Studio";
  }
}

/** Why a message between agents was refused, where the reason's own word doesn't say it (D273). */
const REQUEST_REFUSED: Readonly<Record<string, string>> = {
  delegation_depth: "more requests in a row than you allow",
  chain_too_long: "more requests in a row than Studio allows",
  no_such_chat: "there is no such chat that it may write in",
  still_open: "its last question there has no answer yet",
  chat_full: "too many questions already wait in that chat",
};

const nthTime = (p: unknown): string => {
  const n = fields(p).restarts;
  return typeof n === "number" && n > 1 ? `, for the ${n === 2 ? "second" : "third"} time` : "";
};

export const AUDIT_SENTENCES: Readonly<Record<string, Sentence>> = {
  admission_refused: (p, r) => {
    const g = reader(p);
    return `A session ${g("kind") ?? "start"}${forAgent(r, g("agent"))} was refused: ${words(g("reason")) ?? "no reason recorded"}${withText(timeOf(fields(p).retry_at, r), ". Retry ")}.`;
  },
  // hk-1: `{id, old_status, by}`; archive turns the member off and keeps every row and file.
  agent_archived: (p, r) => {
    const g = reader(p);
    return `${agentOf(r, g("id"), "An agent")} was archived${withText(g("by"), " by ")}: turned off, its history kept.`;
  },
  // hk-1: `{id, archived_at, by}`; it comes back off.
  agent_restored: (p, r) => {
    const g = reader(p);
    return `${agentOf(r, g("id"), "An agent")} was restored${withText(g("by"), " by ")}. It is still off.`;
  },
  agent_created: (p, r) => {
    const g = reader(p);
    return `${agentOf(r, g("id"), "An agent")} was created${withText(g("by"), " by ")}.`;
  },
  // D273: `{agent, limit, own}`; the same words as its line in Chat.
  agent_chain_stopped: (p, r) => {
    const g = reader(p);
    const n = g("limit");
    return `Studio stopped ${agentOf(r, g("agent"), "an agent")}: ${n === undefined ? "too many requests" : `${n} ${n === "1" ? "request" : "requests"}`} between agents in a row${fields(p).own === true ? ", the most you allow," : ","} with no word from you.`;
  },
  agent_message_queued: (p, r) => {
    const g = reader(p);
    return `${agentOf(r, g("from"), "An agent")} sent a message to ${agentOf(r, g("to"), "another agent")}${g("chat") === undefined ? "" : ", in a chat it already has"}.`;
  },
  agent_message_refused: (p, r) => {
    const g = reader(p);
    return `${agentOf(r, g("from"), "An agent")}'s message to ${agentOf(r, g("to"), "another agent")} was refused: ${REQUEST_REFUSED[g("reason") ?? ""] ?? words(g("reason")) ?? "no reason recorded"}.`;
  },
  agent_renamed: (p, r) => {
    const g = reader(p);
    return `${agentOf(r, g("id"), "An agent")} was renamed${withText(g("old"), " from ")}${withText(g("new"), " to ")}.`;
  },
  agent_settings_set: (p, r) => {
    const g = reader(p);
    return `${agentOf(r, g("id"), "An agent")}'s ${g("field") ?? "setting"} was changed${withText(g("old"), " from ")}${withText(g("new"), " to ")}${withText(g("by"), " by ")}.`;
  },
  agent_status_changed: (p, r) => {
    const g = reader(p);
    return `${agentOf(r, g("id"), "An agent")} went${withText(g("old"), " from ")}${withText(g("new"), " to ")}${withText(g("by"), " by ")}.`;
  },
  agent_updated: (p, r) => {
    const g = reader(p);
    const approval = g("approval_id");
    const confirmed = listed(fields(p).confirmed);
    const change = `${agentOf(r, g("id"), "An agent")} was updated${g("by") === "owner" ? " by the owner" : ""}${withText(listed(fields(p).fields), ": ")}${approval === undefined ? "" : ` (approval ${approval})`}.`;
    return confirmed === undefined ? change : `${change} The owner confirmed what it gains: ${confirmed}.`;
  },
  // D268: `{from, message_id, why, playbook?}`; the same words as its line in Chat (`kernel/src/console/threads.ts`).
  answer_new_conversation: (p, r) => {
    const g = reader(p);
    const why = g("why");
    const playbook = playbookOf(p, r);
    const because =
      why === "chat_not_continued"
        ? "the chat that asked is too long to read again"
        : why === "playbook_asked"
          ? `it was asked by a run of ${playbook === undefined ? "a playbook" : `the playbook ${playbook}`}, not in a chat`
          : why === "not_a_chat"
            ? "it was not asked in a chat"
            : undefined;
    return `${agentOf(r, g("from"), "An agent")}'s answer started a new conversation${withText(because, ": ")}.`;
  },
  api_key_ceiling_reached: (p, r) => `Playbook ${playbookOf(p, r) ?? "unknown"} reached its API-key fallback ceiling.`,
  api_key_fallback_admitted: (p, r) => {
    const g = reader(p);
    return `A session ${g("kind") ?? "start"}${forAgent(r, g("agent"))} was admitted on the API-key fallback.`;
  },
  approval_decided: (p) => {
    const g = reader(p);
    // Item 11: a lane question answered without its card (the kernel closed the card; the lane has its answer).
    // Every field goes through `reader` (escaped, clipped), as every payload string does.
    const e = reader(fields(p).answered_elsewhere);
    const label = e("label");
    if (g("withdrawn_question") === "lane_question_answered" && label !== undefined) {
      const by = e("studio_by");
      const chose = answeredByClause(fields(p).answered_by);
      const where = chose ?? (by !== undefined ? `in Studio by ${by}` : e("source") === "policy" ? "by Loomwright's policy" : "outside Studio");
      return `${numbered("approval", g("id"))} was answered ${where}: ${label}${withText(g("action"), " · ")}.`;
    }
    // D132: a run session's card withdrawn because the lane question it relayed was answered elsewhere, or is gone.
    const relayed = reader(fields(p).relayed_lane);
    if (g("withdrawn_question") === "relayed_lane_question_answered" || g("withdrawn_question") === "relayed_lane_question_gone") {
      const lane = relayed("lane") ?? "a lane";
      const why =
        g("withdrawn_question") === "relayed_lane_question_answered"
          ? `${lane}'s question it relayed was already answered${withText(relayed("label"), ": ")}${withText(relayed("by"), " by ")}`
          : `${lane} no longer asks the question it relayed`;
      return `The kernel withdrew ${g("id") === undefined ? "a question card" : `approval ${g("id")}`}: ${why}${withText(g("action"), " · ")}.`;
    }
    // D140: a run session's card withdrawn because every lane question it relayed was settled.
    if (g("withdrawn_question") === "relayed_lane_questions_settled") {
      const lanes = Array.isArray(fields(p).relayed_lanes) ? (fields(p).relayed_lanes as unknown[]) : [];
      const each = lanes
        .map((l) => {
          const x = reader(l);
          const lane = x("lane") ?? "a lane";
          return x("label") === undefined ? `${lane} no longer asks` : `${lane} answered ${x("label") ?? ""}${withText(x("by"), " by ")}`;
        })
        .join("; ");
      return `The kernel withdrew ${g("id") === undefined ? "a question card" : `approval ${g("id")}`}: every lane question it relayed is settled${each === "" ? "" : ` (${each})`}${withText(g("action"), " · ")}.`;
    }
    // D304: a setup card with nothing left to answer; `approval_setup_settled` says why.
    if (g("withdrawn_question")?.startsWith("setup_") === true) return `The kernel closed ${g("id") === undefined ? "a setup card" : `setup card ${g("id")}`} without an answer.`;
    // D217: the owner gave the access in Settings while its card still asked for it.
    if (fields(p).settled_elsewhere === true) return `The kernel withdrew ${g("id") === undefined ? "a card" : `approval ${g("id")}`}: you settled what it asked in Settings.`;
    const chose = answeredByClause(fields(p).answered_by);
    const by = chose !== undefined && !chose.startsWith("by you") ? ` ${chose}` : withText(g("by"), " by ");
    return `${numbered("approval", g("id"))} was ${g("decision") ?? "decided"}${by}${g("via") === "voice" ? ", by voice," : ""}${fields(p).gmail_always === true ? ", with a lasting yes for Gmail to its recipients," : ""}${withText(g("client"), " in ")}${withText(g("action"), " · ")}.`;
  },
  // D140: a question card held for the Manager in auto mode, still pending after its deferral (`kernel/src/approvals/store.ts`).
  approval_notice_released: (p) => {
    const g = reader(p);
    const card = g("id") === undefined ? "A question card" : `Question card ${g("id")}`;
    return g("skipped") === "escalated"
      ? `${card} was still waiting after the Manager's time to answer it; the Manager had already handed it back to you, so no second notice was sent.`
      : `${card} was still waiting after the Manager's time to answer it, so you were notified.`;
  },
  // D90: the owner's "Leave for me" on a question card, and its lift (`kernel/src/approvals/hold.ts`).
  approval_held: (p) => {
    const g = reader(p);
    // D92: the kernel holds a card when the Manager picks an option Loomwright's catalog marks owner-only.
    if (g("by") === "kernel") {
      const card = g("id") === undefined ? "a question card" : `question card ${g("id")}`;
      // D190: a lane question asked again because the answer Loomwright kept for it was lost.
      if (g("rule") === "held_answer_lost") {
        return `Studio asks you again on ${card}: the earlier answer${g("option") === undefined ? "" : ` "${g("option")}"`} never reached ${g("lane") === undefined ? "the lane" : `lane ${g("lane")}`}.`;
      }
      // D224: a question that asks for the owner's ruling, held before or instead of the Manager's pick.
      if (g("rule") === "owner_ruling") {
        return `Studio held ${card} for you: it asks for your ruling${g("option") === undefined ? "" : `, so ${g("proposed_by") ?? "the Manager"}'s pick "${g("option")}" was not applied`}.`;
      }
      // D105: an AUT-DISMISS answer that would leave a flagged finding unfixed.
      if (g("rule") === "dismiss_flagged_finding") {
        return `Studio held ${card} for you: ${g("proposed_by") ?? "the Manager"} picked ${g("option") === undefined ? "an option" : `"${g("option")}"`}${withText(g("kind"), " on ")}, which would leave a finding marked for your ruling, or introduced by the PR, unfixed, so it was not applied.`;
      }
      return `Studio held ${card} for you: ${g("proposed_by") ?? "the Manager"} picked ${g("option") === undefined ? "an option" : `"${g("option")}"`}${withText(g("kind"), " on ")}, which Loomwright marks owner-only, so it was not applied.`;
    }
    return `You held ${g("id") === undefined ? "a question card" : `question card ${g("id")}`} to answer it yourself: no automatic answer${withText(g("client"), " · in ")}.`;
  },
  // D206: "Help me decide": a read-only check the owner asked for, and until when the Manager waits (`kernel/src/approvals/help-hold.ts`).
  approval_help_started: (p) => {
    const g = reader(p);
    return `You asked for help with ${g("id") === undefined ? "a question card" : `question card ${g("id")}`}: a read-only check started${fields(p).manager_waits === true ? ", and the Manager waits while you read it" : ""}.`;
  },
  approval_help_ended: (p) => {
    const g = reader(p);
    const card = g("id") === undefined ? "a question card" : `question card ${g("id")}`;
    return g("status") === "done" ? `The check of ${card} is done.` : g("status") === "stopped" ? `The check of ${card} was stopped.` : `The check of ${card} ended without an answer.`;
  },
  approval_help_hold_ended: (p) => {
    const g = reader(p);
    const card = g("id") === undefined ? "a question card" : `question card ${g("id")}`;
    if (g("why") === "kept_for_owner") return `You kept ${card} for yourself after asking for help with it.`;
    const next = fields(p).manager_waits === true ? "the Manager may answer it again" : "it is still yours to answer";
    return g("why") === "let_manager_answer" ? `You ended the wait on ${card}: ${next}.` : `The time to read the help on ${card} ran out: ${next}.`;
  },
  // D206: how long the Manager waits after the help arrives, set by the owner for one project.
  help_hold_minutes_set: (p) => {
    const g = reader(p);
    return `You set the Manager to wait ${g("minutes") ?? "some"} minutes after "Help me decide" for one project.`;
  },
  // D190: an answer Loomwright keeps until it can start its lane again (`kernel/src/approvals/lane-delivery.ts`).
  approval_answer_held: (p) => {
    const g = reader(p);
    return `The answer${g("label") === undefined ? "" : ` "${g("label")}"`} to ${g("id") === undefined ? "a lane question" : `question card ${g("id")}`} is waiting to reach ${g("lane") === undefined ? "its lane" : `lane ${g("lane")}`}: Loomwright hands it over when it can start the lane again.`;
  },
  approval_answer_settled: (p) => {
    const g = reader(p);
    const answer = `The answer${g("label") === undefined ? "" : ` "${g("label")}"`} to ${g("id") === undefined ? "a lane question" : `question card ${g("id")}`}`;
    const lane = g("lane") === undefined ? "its lane" : `lane ${g("lane")}`;
    if (g("outcome") === "delivered") return `${answer} reached ${lane}.`;
    if (g("outcome") === "lost") return `${answer} never reached ${lane}${g("returned_as") === undefined ? "" : `, so card ${g("returned_as")} asks you again`}.`;
    return `${answer} wasn't needed: ${g("outcome") === "run_closed" ? "the run closed" : `${lane} stopped asking`} first.`;
  },
  approval_hold_lifted: (p) => {
    const g = reader(p);
    return `You let auto mode answer ${g("id") === undefined ? "a question card" : `question card ${g("id")}`} again${withText(g("client"), " · in ")}.`;
  },
  // D304: a card for changed setup or instruction files (`kernel/src/loomwright/setup-card.ts`). It never names a file, and
  // the live feed carries only the card's number, so each sentence is also true without the rest.
  approval_setup_updated: (p) => `${setupCard(p)} was updated.`,
  approval_setup_left: (p) => `You left ${setupCard(p, false)} for later.`,
  approval_setup_started: (p) => `You pressed Approve on ${setupCard(p, false)}. Loomwright checks everything again before it records that.`,
  approval_setup_tried: (p) => {
    const card = setupCard(p, false);
    const became: Readonly<Record<string, string>> = {
      recorded: `Loomwright recorded your approval of ${card}.`,
      partly: `Loomwright recorded only a part of ${card}, so it still waits for you and nothing started.`,
      moved: `Something changed again before your approval of ${card}, so nothing was approved.`,
      refused: `Loomwright refused the approval of ${card}, so nothing was approved.`,
      unknown: `Loomwright gave no clear answer to your approval of ${card}. Studio reads the setup again to find out.`,
    };
    const outcome = reader(p)("outcome");
    return outcome !== undefined && Object.hasOwn(became, outcome) ? (became[outcome] as string) : `Loomwright answered your approval of ${card}.`;
  },
  approval_setup_settled: (p) => {
    const card = setupCard(p);
    const became: Readonly<Record<string, string>> = {
      recorded: `${card} was approved by you.`,
      covered: `${card} closed: another approval of yours covered it.`,
      matches: `${card} closed: nothing is different any more. Nothing was approved.`,
      over: `${card} closed: nothing waits for it any more.`,
      off: `${card} closed: the approved setup was turned off. What had stopped stays stopped until you resume it.`,
    };
    const outcome = reader(p)("outcome");
    return outcome !== undefined && Object.hasOwn(became, outcome) ? (became[outcome] as string) : `${card} closed.`;
  },
  // D317: the approved setup (`kernel/src/loomwright/setup-first.ts`). A session and the live feed get the kind alone.
  approval_setup_recorded: (p) => {
    const g = reader(p);
    const where = g("project") === undefined ? "" : ` for ${g("project")}${g("lane") === undefined ? "" : `, lane ${g("lane")}`}`;
    return `Loomwright recorded your approval of the setup${where}${g("how") === "update" ? ", given with Update Loomwright" : ""}.`;
  },
  approval_setup_off: () => "You turned the approved setup off, for every project.",
  approval_setup_stays: () => "What had stopped for a changed setup when it was turned off stays stopped until you resume it.",
  approval_setup_matches: () => "A project's setup was read and is already approved.",
  approval_setup_sent: () => "Studio asked Loomwright to record your approval of a project's setup.",
  approval_setup_resumed: (p) => {
    const g = reader(p);
    const run = g("run_id") === undefined ? "a run" : `run ${g("run_id")}`;
    const what = g("lane") === undefined ? run : `lane ${g("lane")} of ${run}`;
    const became: Readonly<Record<string, string>> = {
      starting: `Studio is starting ${what} again`,
      held: `Loomwright held ${what} back for now, so Studio tries again`,
      started: `Studio started ${what} again`,
      moved_on: `Studio did not start ${what}, since it had already moved on`,
      not_started: `Studio did not start ${what} again. Resume it yourself`,
    };
    const outcome = g("outcome");
    return `For ${setupCard(p, false)}: ${outcome !== undefined && Object.hasOwn(became, outcome) ? became[outcome] : "Studio looked again at what waited for it"}.`;
  },
  approval_grant_revoked: (p) => {
    const g = reader(p);
    return `${numbered("standing approval", g("id"))} was revoked${withText(g("by"), " by ")}.`;
  },
  approval_grant_used: (p) => {
    const g = reader(p);
    return `${numbered("standing approval", g("id"))} was used${withText(g("tool"), " for ")}.`;
  },
  // D153: a pending lane card brought up to its lane question's current shape (`kernel/src/loomwright/lane-view.ts`).
  approval_refreshed: (p) => {
    const g = reader(p);
    const card = g("id") === undefined ? "A lane question card" : `Lane question card ${g("id")}`;
    return `${card} was updated to match ${g("lane") ?? "its lane"}'s question as asked now${withText(g("parent_run_id"), " in run ")}${withText(g("action"), " · ")}.`;
  },
  approval_requested: (p, r) => {
    const g = reader(p);
    const what = g("display") ?? g("action") ?? "an action";
    return `${agentOf(r, g("agent"), "An agent")} asked for approval to ${what}${paren(withText(g("id"), "approval "))}.`;
  },
  approval_used: (p) => {
    const g = reader(p);
    return `${numbered("approval", g("id"))} was used${withText(g("tool"), " for ")}.`;
  },
  away_ask_posted: (p, r) => {
    const f = fields(p);
    const seen = timeOf(f.seen_at, r);
    const pauseAt = timeOf(f.pause_at, r);
    return `The away setting asked whether you are there${withText(seen, ": last seen ")}. Scheduled work pauses${withText(pauseAt, " at ")} unless you act first.`;
  },
  away_setting_changed: (p) => {
    const f = fields(p);
    if (f.after_days === null && f.wait_hours === null) return "The away setting was turned off.";
    const days = amount(f.after_days);
    const hours = amount(f.wait_hours);
    if (days === undefined || hours === undefined) return "The away setting was changed.";
    return `The away setting was set: ask after ${days} ${days === "1" ? "day" : "days"} without you, then pause scheduled work ${hours} ${hours === "1" ? "hour" : "hours"} later.`;
  },
  browser_task_started: (p, r) => `${agentOf(r, reader(p)("agent"), "An agent")} started a task in Studio's browser.`,
  browser_task_ended: (p) => {
    const g = reader(p);
    const { pages: count, tokens: spent } = fields(p);
    const pages = amount(count);
    const tokens = amount(spent);
    const used = pages === undefined || tokens === undefined ? "" : `, after ${pages} ${count === 1 ? "page" : "pages"} and ${tokens} tokens`;
    if (g("status") === "done") return `A task in Studio's browser finished with a report${used}.`;
    return `A task in Studio's browser ended without a report${paren(words(g("outcome")))}${used}.`;
  },
  budget_baseline_reset: (p) => {
    const g = reader(p);
    return `The usage baseline${withText(g("model"), " for ")} was reset${paren(words(g("reason")))}.`;
  },
  budget_limit_reached: (p, r) => {
    const g = reader(p);
    const f = fields(p);
    const limit = amount(f.limit);
    return `${agentOf(r, g("agent"), "An agent")} reached its daily limit${limit === undefined ? "" : ` of ${limit} tokens`}${withText(timeOf(f.retry_at, r), ". New sessions wait until ")}.`;
  },
  // D327 (`kernel/src/budget/token-limits.ts`): what a token limit did, and the owner's answers.
  token_limit_told: (p) => {
    const f = fields(p);
    return `${reader(p)("name") ?? "Something"} reached its number of ${amount(f.limit) ?? "its"} tokens. You were told, and the work went on.`;
  },
  token_limit_stopped: (p) => {
    const f = fields(p);
    return `${reader(p)("name") ?? "Something"} used ${amount(f.counted_tokens) ?? "five times its number of"} tokens, five times its number, and waits for your answer.`;
  },
  token_limit_stop_closed: (p) => {
    const g = reader(p);
    const outcome = g("outcome");
    const what = outcome === "went_on" ? "you let it go on" : outcome === "ended" ? "you stopped it" : outcome === "changed" ? "you changed the limit" : "the task was over";
    return `${g("name") ?? "Something"} no longer waits at five times its number: ${what}.`;
  },
  token_limit_let_on: (p) => `You let ${reader(p)("name") ?? "it"} start again today, past its number.`,
  token_limit_choice_set: (p) => {
    const g = reader(p);
    return `You chose what ${g("name") ?? "it"} does at its number of tokens: ${g("choice") === "tell" ? "tell you and go on" : "finish, then wait"}.`;
  },
  budget_usage_ignored: (p) => `A usage report was ignored: ${words(reader(p)("reason")) ?? "no reason recorded"}.`,
  cap_allowed_while_parked: (p) => {
    const g = reader(p);
    return `The ${g("rate_limit_type") ?? "cap"} window reported ${words(g("status")) ?? "a status"} while a park stands, so the park stays.`;
  },
  cap_event_ignored: (p) => {
    const g = reader(p);
    return `A rate-limit event was ignored: ${words(g("reason")) ?? "no reason recorded"}${paren(g("status"))}.`;
  },
  cap_park_merged: (p) => `A ${reader(p)("rate_limit_type") ?? "rate-limit"} rejection was merged into the text-fallback park.`,
  cap_park_superseded: (p, r) => {
    const f = fields(p);
    return `A ${plain(f.rate_limit_type) ?? "rate-limit"} rejection replaced the text-fallback park${withText(timeOf(f.resets_at, r), "; it resets ")}.`;
  },
  cap_rejected: (p, r) => {
    const f = fields(p);
    return `The ${plain(f.rate_limit_type) ?? "cap"} window was rejected${withText(timeOf(f.resets_at, r), "; it resets ")}${f.extended_from === undefined ? "" : " (extended)"}.`;
  },
  cap_text_fallback: (p, r) => `The cap was reached (read from a session's text)${withText(timeOf(fields(p).resets_at, r), "; recheck ")}.`,
  cap_transient: (p) => {
    const g = reader(p);
    return `A rate limit hit${paren(withText(g("attempt"), "attempt "))}; the session retries after a backoff.`;
  },
  cap_warning: (p, r) => {
    const f = fields(p);
    return `The ${plain(f.rate_limit_type) ?? "cap"} window is near its cap${withText(percentOf(f.utilization), " at ")}${withText(timeOf(f.resets_at, r), " · resets ")}.`;
  },
  connector_status: (p) => {
    const g = reader(p);
    return `The ${g("kind") ?? "connector"} connector is ${g("status") ?? "unknown"}${paren(withText(words(g("refused")), "refused: "))}.`;
  },
  // D243: approving by voice. What was heard is never recorded.
  voice_approval_set: (p) => `Approving cards by voice was turned ${fields(p).on === true ? "on" : "off"}.`,
  voice_approval_wrong: (p) => `Something other than the approval phrase was said to card #${reader(p)("id") ?? "?"}, so it was not approved.`,
  // D240: a failed step the owner was shown in the app, kept so it can be found later. Codes and the app's own words only.
  app_failure: (p) => {
    const g = reader(p);
    const status = g("status");
    const error = `${g("code") ?? "no code"}${status === undefined ? "" : `, status ${status}`}${withText(g("request"), ", ")}`;
    return `“${g("action") ?? "Something"}” failed in the app; ${g("happened") === "no" ? "nothing was done" : "Studio can't tell if it was done"}. The error: ${error}.`;
  },
  email_send_settled: (p) => {
    const g = reader(p);
    const card = `card #${g("approval_id") ?? "?"}`;
    // D220: the card's own account of the email is on Approvals; this row names no recipient, subject or text.
    const mail = g("service") === "yahoo" ? "Yahoo Mail" : "Gmail";
    const became: Readonly<Record<string, string>> = {
      sent: "the email was sent",
      service_asks: "Gmail asked you a question of its own first; nothing was sent yet",
      unknown: "Studio can't tell if the email was sent, and asked you to look",
      changed: "the draft had changed, so nothing was sent and Studio asked you again",
      not_reached: "nothing was sent: Studio couldn't get as far as sending, and asked you again",
      asked_again: "you said it wasn't sent, so Studio asked you again",
      refused: `${mail} did not send the email`,
      denied: "you said no; nothing was sent",
      withdrawn: fields(p).unclear !== true ? "the mailbox was disconnected; nothing was sent" : "the card didn't say which connected mailbox it was for; nothing was sent",
      replaced: "a newer card took its place; nothing was sent",
      owner_says_sent: "you said the email was sent",
    };
    // D257: what became of the owner's "always" for Gmail, when they gave it.
    const lasting: Readonly<Record<string, string>> = {
      taken: " Gmail also took your lasting yes: it needn't ask about its recipients for 90 days. Studio still asks before every email.",
      unsure: " Studio can't tell whether Gmail saved your lasting yes for its recipients.",
      not_given: " Gmail didn't get your lasting yes, so it will ask again.",
    };
    const always = g("gmail_always") ?? "";
    const outcome = g("outcome") ?? "";
    const reason = reader(fields(p).reason);
    const status = reason("http_status");
    const error = reason("case") === undefined ? "" : ` The error: ${words(reason("case"))}${status === undefined ? "" : `, status ${status}`}.`;
    return `Email, ${card}: ${Object.hasOwn(became, outcome) ? became[outcome] : "it ended in a way this page doesn't know"}.${Object.hasOwn(lasting, always) ? lasting[always] : ""}${error}`;
  },
  email_send_started: (p) =>
    `On your yes to card #${reader(p)("approval_id") ?? "?"}, the kernel asked ${reader(p)("service") === "yahoo" ? "Yahoo Mail" : "Gmail"} to send the email.${fields(p).gmail_always === true ? " It carried your lasting yes for its recipients." : ""}`,
  draft_output_recorded: (p) => {
    const g = reader(p);
    const tool = g("tool");
    const summary = g("summary");
    // The kernel writes the summary as "<tool> <target>"; the target is what the draft was for.
    const target = summary === undefined ? undefined : tool !== undefined && summary.startsWith(tool) ? summary.slice(tool.length).trim() || undefined : summary;
    const noun = tool === undefined ? "output" : (words(tool.split(/\s+/).pop()) ?? tool);
    return `Draft ${noun} recorded${withText(target, " for ")}. Recorded, not sent.`;
  },
  due_work_failed: (p) => {
    const g = reader(p);
    return `Due work${withText(g("contributor"), " from ")} failed${withText(g("error"), ": ")}.`;
  },
  event_done: (p) => {
    const g = reader(p);
    return `The queued ${g("kind") ?? "event"}${withText(g("queue_id"), " #")} was handled.`;
  },
  event_enqueued: (p) => {
    const g = reader(p);
    return `A ${g("kind") ?? "new"} event was queued${paren(withText(g("queue_id"), "#"))}.`;
  },
  event_failed: (p) => {
    const g = reader(p);
    return `The queued ${g("kind") ?? "event"}${withText(g("queue_id"), " #")} failed${withText(g("error"), ": ")}.`;
  },
  event_parked: (p, r) => {
    const g = reader(p);
    // D223: one row however long the wait, so no retry time.
    if (g("reason") === "mac_short_wake") return `The queued ${g("kind") ?? "event"}${withText(g("queue_id"), " #")} waits until the ${WORDS.computer} is fully awake: it was only in a short background wake.`;
    return `The queued ${g("kind") ?? "event"}${withText(g("queue_id"), " #")} is parked${withText(words(g("reason")), ": ")}${withText(timeOf(fields(p).retry_at, r), ". Retry ")}.`;
  },
  event_unhandled: (p) => {
    const g = reader(p);
    return `The queued ${g("kind") ?? "event"}${withText(g("queue_id"), " #")} had no handler.`;
  },
  kill_switch_engaged: () => "The kill switch was engaged. No trigger fires while it is on.",
  kill_switch_released: () => "The kill switch was released.",
  loop_error: (p) => `The event loop hit an error${withText(reader(p)("error"), ": ")}.`,
  memory_updated: (p) => {
    const g = reader(p);
    // The owner's skill delete (D52) records `deleted: true` and the backup the kernel kept, so a wrong delete can be undone.
    if (fields(p).deleted === true) return `${g("path") ?? "A memory file"} was deleted${withText(g("by"), " by ")}${withText(g("backup"), "; a copy is kept at memory/")}.`;
    // D322: the owner put a deleted skill back; `backup` is the newer file they agreed to replace.
    if (fields(p).restored === true) return `${g("path") ?? "A memory file"} was restored${withText(g("by"), " by ")}${withText(g("backup"), "; the file it replaced is kept at memory/")}.`;
    return `${g("path") ?? "A memory file"} was updated${withText(g("by"), " by ")}.`;
  },
  notification_created: (p) => {
    const g = reader(p);
    return `Notification${withText(g("id"), " ")} was created${withText(g("source"), " by ")}.`;
  },
  notification_delivery_failed: (p) => {
    const g = reader(p);
    return `Notification${withText(g("id"), " ")} could not be delivered${withText(g("error"), ": ")}.`;
  },
  notify: (p) => `A notice was raised${withText(words(reader(p)("reason")), ": ")}.`,
  observer_error: (p) => `An observer failed${withText(reader(p)("error"), ": ")}.`,
  // D132: a run session's question card that relays a lane's question was given that lane question's labels.
  owner_question_relabeled: (p) => {
    const g = reader(p);
    const lanes = Array.isArray(fields(p).relabeled) ? (fields(p).relabeled as unknown[]).map((x) => reader(x)("lane")) : [];
    return `${numbered("approval", g("id") ?? g("approval_id"))} offers the labels of ${listed(lanes) ?? "a lane"}'s own question, which it relays, so Loomwright takes its answer.`;
  },
  // D140: which lane question each question of a run session's held card relays, recorded with the card.
  owner_question_relays: (p) => {
    const g = reader(p);
    const lanes = Array.isArray(fields(p).relays) ? (fields(p).relays as unknown[]).map((x) => reader(x)("lane")) : [];
    return `${numbered("approval", g("approval_id"))} relays the question${lanes.length === 1 ? "" : "s"} of ${listed(lanes) ?? "a lane"}; Studio withdraws it once ${lanes.length === 1 ? "that lane is" : "they are all"} settled.`;
  },
  pause_engaged: (p, r) => {
    const g = reader(p);
    // D51: the away setting's pause (`by: "away"`) says whose it is and what releases it; the owner's reads as before.
    if (g("by") === "away") return `New work was paused by your away setting: no owner action came after its ask${paren(withText(timeOf(fields(p).seen_at, r), "last seen ") || undefined)}. Only Unpause or Resume releases it.`;
    return `New work was paused${withText(g("by"), " by ")}${paren(g("via"))}.`;
  },
  pause_released: (p) => {
    const g = reader(p);
    return `New work was resumed${withText(g("by"), " by ")}${paren(g("via"))}.`;
  },
  frame_install_started: () => "You pressed Install Frame.",
  frame_install_ended: (p) => {
    const g = reader(p);
    return g("state") === "installed" ? "Frame was installed." : `Frame wasn't installed${withText(g("message"), ": ")}.`;
  },
  frame_approved: (p) => `You approved version${withText(reader(p)("version"), " ")} of${withText(reader(p)("name"), " ")} in Frame.`,
  frame_approve_pressed: (p) => `You pressed Approve for version${withText(reader(p)("version"), " ")} of${withText(reader(p)("name"), " ")} in Frame.`,
  frame_not_approved: (p) => `Frame didn't approve version${withText(reader(p)("version"), " ")} of${withText(reader(p)("name"), " ")}.`,
  frame_finished: (p) => (fields(p).ok === true ? `Frame made the finished file of${withText(reader(p)("name"), " ")}.` : `Frame couldn't make the finished file of${withText(reader(p)("name"), " ")}.`),
  frame_idea_pressed: () => "You gave Frame's page an idea for a picture.",
  frame_make_pressed: (p) => `You pressed Make for ${picturesIn(fields(p).count)}${withText(reader(p)("maker"), " with ")}.`,
  frame_make_ended: (p) => `Frame made ${typeof fields(p).made === "number" ? `${fields(p).made} of ` : ""}${picturesIn(fields(p).asked)}${withText(reader(p)("name"), " of ")}.${reader(p)("status") !== "done" && fields(p).may_count === true ? " What was sent may have counted against your plan." : ""}`,
  frame_look_pressed: (p) => `You had a fresh viewer look at${withText(reader(p)("name"), " ")} in Frame.`,
  frame_folder_created: (p) => `You made the folder${withText(reader(p)("name"), " ")} in Frame's Library.`,
  frame_folder_renamed: (p) => `You renamed the folder${withText(reader(p)("before"), " ")} in Frame's Library${withText(reader(p)("name"), " to ")}.`,
  frame_folder_removed: (p) => `You removed the folder${withText(reader(p)("name"), " ")} from Frame's Library. What was in it stayed.`,
  frame_project_created: (p) => `You named a ${reader(p)("kind") === "series" ? "series" : "film"} in Frame${withText(reader(p)("name"), ": ")}.`,
  frame_project_renamed: (p) => `You renamed the ${reader(p)("kind") === "series" ? "series" : "film"}${withText(reader(p)("before"), " ")} in Frame${withText(reader(p)("name"), " to ")}.`,
  frame_moved: (p) => {
    const g = reader(p);
    return g("folder") === undefined ? `You took${withText(g("name"), " ")} out of its folder in Frame's Library.` : `You moved${withText(g("name"), " ")} to the folder${withText(g("folder"), " ")} in Frame's Library.`;
  },
  frame_trash_started: (p) => `You deleted${withText(reader(p)("name"), " ")} in Frame's Library: Studio began to move it to the Trash.`,
  frame_trashed: (p) => `Studio moved${withText(reader(p)("name"), " ")} from Frame's Library to the Trash.`,
  frame_trash_failed: (p) => `${reader(p)("name") ?? "Something in Frame's Library"} wasn't moved to the Trash${withText(reader(p)("reason"), ": ")}.`,
  frame_project_unlisted: (p) => `You took the ${reader(p)("kind") === "series" ? "series" : "film"}${withText(reader(p)("name"), " ")} off Frame's list. Its folder was already missing.`,
  frame_project_returned: (p) => `The ${reader(p)("kind") === "series" ? "series" : "film"}${withText(reader(p)("name"), " ")} is in Frame's Library again, because its folder is back.`,
  plugin_update_started: (p) => {
    const g = reader(p);
    const who = g("by") === "unattended" ? "on its own (unattended updates are on)" : g("by") === "hold" ? "by you, once nothing was running (Update when ready)" : "by you";
    return `A Loomwright update started ${who}${withText(g("before"), " from ")}${withText(g("pending"), "; the marketplace offered ")}.`;
  },
  plugin_update_ended: (p) => {
    const g = reader(p);
    const who = g("by") === "unattended" ? "The unattended Loomwright update" : "Your Loomwright update";
    const state = g("state");
    if (state === "updated") return `${who} installed ${g("after") ?? "a new version"}${withText(g("before"), " over ")}.`;
    if (state === "up_to_date") return `${who} found Loomwright up to date${withText(g("after"), " at ")}.`;
    return `${who} ended ${words(state) ?? "without installing"}${withText(g("message"), ": ")}.`;
  },
  // D93: the owner's Update when ready.
  update_hold_started: () => "You asked Studio to update Loomwright when ready: new work in your projects waits until the update is in.",
  update_hold_stop: (p) => {
    const g = reader(p);
    return `You stopped this session for the Loomwright update; its run${withText(g("run_id"), " ")} resumes after it.`;
  },
  update_hold_install: (p) => `Nothing was running, so the held Loomwright update started${withText(reader(p)("before"), " from ")}.`,
  update_hold_ended: (p) => {
    const g = reader(p);
    return g("reason") === "cancelled" ? "You cancelled the Loomwright update hold: new work starts again." : `The Loomwright update hold ended${withText(g("message"), ": ")}`;
  },
  plugin_update_unattended_set: (p) => (fields(p).enabled === true ? "Unattended Loomwright updates were turned on." : "Unattended Loomwright updates were turned off."),
  // D72: the Ready check's Pull, by the owner's click; a refusal changed nothing.
  ready_pull: (p) => {
    const g = reader(p);
    const state = g("state");
    const branch = g("branch") ?? "the base branch";
    if (state === "pulled") return `You pulled ${branch} in workspace ${g("workspace_id") ?? "?"} to GitHub's${withText(g("to"), ": now at ")}.`;
    if (state === "level") return `You pulled ${branch} in workspace ${g("workspace_id") ?? "?"}: it already matched GitHub's.`;
    return `Your pull of ${branch} in workspace ${g("workspace_id") ?? "?"} was refused (${words(state) ?? "no reason"}) and changed nothing${withText(g("message"), ": ")}.`;
  },
  // D77: the messaging gateway. Channel names and reasons are kernel codes; the owner's text itself is never in a payload.
  gateway_away_kept: (p) => `You kept scheduled work running from ${reader(p)("channel") ?? "a paired channel"}.`,
  gateway_channel_paired: (p) => {
    const g = reader(p);
    return `A messaging channel was paired: ${g("channel") ?? "unknown"}${paren(withText(words(g("text_mode")), "text "))}.`;
  },
  gateway_inbound_failed: (p) => {
    const g = reader(p);
    return `A message from ${g("channel") ?? "a channel"} could not be handled${withText(g("error"), ": ")}. Nothing was decided.`;
  },
  gateway_inbound_refused: (p) => {
    const g = reader(p);
    return `A ${g("kind") === "press" ? "button press" : "message"} from ${g("channel") ?? "a channel"} was refused${paren(words(g("reason")))}. Nothing was decided.`;
  },
  gateway_channel_unpaired: (p) => {
    const g = reader(p);
    const f = fields(p);
    return `A messaging channel was ${f.disconnected === true ? "disconnected (its token deleted)" : "unpaired"}: ${g("channel") ?? "unknown"}. Nothing from its chat is accepted now.`;
  },
  gateway_pairing_started: (p) => `You asked to pair ${reader(p)("channel") ?? "a messaging channel"}: a one-time code, good for 10 minutes.`,
  gateway_text_mode_set: (p) => {
    const g = reader(p);
    return `The card text for ${g("channel") ?? "a messaging channel"} was set to ${words(g("text_mode")) ?? "unknown"}.`;
  },
  gateway_token_deleted: (p) => `The bot token for ${reader(p)("channel") ?? "a messaging channel"} was deleted from the ${WORDS.keyStore}.`,
  gateway_token_set: (p) => `A bot token for ${reader(p)("channel") ?? "a messaging channel"} was checked and kept in the ${WORDS.keyStore}.`,
  gateway_owner_text: (p) => {
    const f = fields(p);
    const chars = amount(f.chars);
    return `You sent a message${withText(reader(p)("channel"), " from ")}${chars === undefined ? "" : ` (${chars} characters)`}. Typed text decides no card.`;
  },
  gateway_remote_mode_set: (p) => {
    const f = fields(p);
    const via = withText(reader(p)("via"), " from ");
    if (f.on === true) return `Remote mode was turned on${via}: cards go to your paired channels.`;
    if (f.on === false) return `Remote mode was turned off${via}.`;
    return "Remote mode was changed.";
  },
  gateway_edit_refused: (p) => {
    const g = reader(p);
    return `${g("channel") ?? "A channel"} refused an edit to a message${withText(g("error"), ": ")}. It is not tried again; the decision itself is unchanged.`;
  },
  gateway_send_failed: (p) => {
    const g = reader(p);
    return `A card could not be sent to ${g("channel") ?? "a channel"}${withText(g("error"), ": ")}. It is still open in Studio.`;
  },
  gateway_settings_set: (p) => {
    const f = fields(p);
    const after = amount(f.send_after_minutes);
    const timer = after === undefined ? "no send timer" : `send after ${after} ${after === "1" ? "minute" : "minutes"} unanswered`;
    const outcomes = f.outcomes === true ? "outcome lines on" : f.outcomes === false ? "outcome lines off" : undefined;
    return `The messaging gateway settings were set: ${timer}${withText(outcomes, ", ")}${withText(reader(p)("via"), ", from ")}.`;
  },
  // D70: System health's guarded kill of a leftover process. The card is the approval; these say what the kernel did.
  health_kill_requested: (p) => {
    const g = reader(p);
    if (isStuck(p)) return `You asked to stop ${stuckName(p)} from System health${withText(g("approval_id"), "; card #")} waits for your answer.`;
    return `You asked to kill leftover process${withText(g("pid"), " ")} from System health${withText(g("approval_id"), "; card #")} holds it for your approval.`;
  },
  // D318: written right before the ask, so a kernel that ends there can't say later that nothing was done.
  health_kill_asking: (p) => {
    const g = reader(p);
    return `After looking again, Studio is about to ask a process that looks stuck to end${paren(withText(g("approval_id"), "card #") || undefined)}.`;
  },
  health_kill_signalled: (p) => {
    const g = reader(p);
    if (isStuck(p)) return `After looking again, Studio asked ${stuckName(p)} to end${paren(withText(g("approval_id"), "card #") || undefined)}.`;
    return `After its re-check, the kernel sent TERM to leftover process${withText(g("pid"), " ")}${paren(withText(g("approval_id"), "card #") || undefined)}.`;
  },
  health_kill_settled: (p) => {
    const g = reader(p);
    if (isStuck(p)) return `The stop of ${stuckName(p)} is settled${withText(g("text"), ": ")}`.replace(/([^.])$/, "$1.");
    return `Kill of leftover process${withText(g("pid"), " ")} ended ${words(g("outcome")) ?? "unrecorded"}${withText(g("text"), ": ")}`.replace(/([^.])$/, "$1.");
  },
  // D133: a cleanup from the disk page. The card is the approval; these say what the kernel did.
  disk_clean_requested: (p) => {
    const g = reader(p);
    return `You asked for a disk cleanup${withText(g("action_id"), " (")}${g("action_id") === undefined ? "" : ")"} from the disk page${withText(g("approval_id"), "; card #")} holds it for your approval.`;
  },
  disk_clean_started: (p) => {
    const g = reader(p);
    return `After its re-check, the kernel started the disk cleanup${withText(g("action_id"), " ")}${paren(withText(g("approval_id"), "card #") || undefined)}.`;
  },
  disk_clean_settled: (p) => {
    const g = reader(p);
    return `Disk cleanup${withText(g("action_id"), " ")} ended ${words(g("outcome")) ?? "unrecorded"}${withText(g("text"), ": ")}`.replace(/([^.])$/, "$1.");
  },
  playbook_created: (p, r) => {
    const g = reader(p);
    return `Playbook ${playbookOf(p, r) ?? "unknown"} was created${withText(g("by"), " by ")}.`;
  },
  playbook_disabled: (p, r) => {
    const g = reader(p);
    return `Playbook ${playbookOf(p, r) ?? "unknown"} was turned off${withText(g("by"), " by ")}.`;
  },
  playbook_dry_run: (p, r) => {
    const g = reader(p);
    return `Dry run of playbook ${playbookOf(p, r) ?? "unknown"}${withText(g("version"), " v")} ${g("status") ?? "was recorded"}.`;
  },
  // hk-1: `{playbook_id, old_status, by}`.
  playbook_archived: (p, r) => {
    const g = reader(p);
    return `Playbook ${playbookOf(p, r) ?? "unknown"} was archived${withText(g("by"), " by ")}: turned off, its versions and runs kept.`;
  },
  // hk-1: `{playbook_id, archived_at, by}`.
  playbook_restored: (p, r) => {
    const g = reader(p);
    return `Playbook ${playbookOf(p, r) ?? "unknown"} was restored${withText(g("by"), " by ")}. It is still off.`;
  },
  playbook_enabled: (p, r) => {
    const g = reader(p);
    return `Playbook ${playbookOf(p, r) ?? "unknown"}${withText(g("version"), " v")} was turned on${withText(g("by"), " by ")}.`;
  },
  playbook_limit_reached: (p, r) => {
    const limit = amount(fields(p).limit);
    return `Playbook ${playbookOf(p, r) ?? "unknown"} reached its daily limit${limit === undefined ? "" : ` of ${limit} tokens`}.`;
  },
  playbook_updated: (p, r) => {
    const g = reader(p);
    return `Playbook ${playbookOf(p, r) ?? "unknown"} was updated${withText(g("version"), " to v")}${withText(listed(fields(p).fields), ": ")}${withText(g("by"), " by ")}.`;
  },
  poll_item_queued: (p) => {
    const g = reader(p);
    const deferrals = g("deferrals");
    const deferred = deferrals === undefined ? "" : ` (deferred ${deferrals === "1" ? "once" : `${deferrals} times`} before)`;
    return `A poll found ${g("item_ref") ?? "an item"}${withText(g("revision"), " at ")} and queued a run for it${deferred}.`;
  },
  poll_item_skipped: (p) => {
    const g = reader(p);
    return `A poll item${withText(g("item_ref"), " ")} was skipped: its dedupe key was already seen.`;
  },
  pr_state_changed: (p) => {
    const g = reader(p);
    const repo = g("repo");
    const pr = g("pr");
    const name = repo !== undefined && pr !== undefined ? `Pull request ${repo}#${pr}` : "A tracked pull request";
    const from = g("from");
    return `${name} ${from === undefined ? "was first tracked as" : `went from ${words(from)} to`} ${words(g("to")) ?? "an unrecorded state"}${paren(words(g("reason")))}.`;
  },
  route_failed: (p) => {
    const g = reader(p);
    return `A route${withText(g("method"), " ")}${withText(g("path"), " ")}${withText(g("contributor"), " from ")} failed${withText(g("error"), ": ")}.`;
  },
  run_deferred: (p, r) => {
    const g = reader(p);
    return `${sessionNo(r)} started nothing for ${g("item_ref") ?? "its item"} and deferred${withText(g("run_id"), " run ")}${withText(g("reason"), ": ")}. The next poll wakes it again.`;
  },
  session_dry_run: (p, r) => `${sessionNo(r)} started as a dry run${fields(p).forceDraft === true ? " (drafts only)" : ""}.`,
  // D68 (`kernel/src/sessions/manager.ts`): the session's input is held open while its CLI reports live background work,
  // `{tasks, ceiling_ms}` (`tasks`: the live task ids); and closed, `{reason: "background_done" | "ceiling", tasks}`.
  session_input_held: (p, r) => {
    const tasks = fields(p).tasks;
    const n = Array.isArray(tasks) ? tasks.length : 0;
    return `${sessionNo(r)} stayed open after its turn while ${n === 1 ? "a background task runs" : n > 1 ? `${n} background tasks run` : "its background work runs"}.`;
  },
  // D95 (`kernel/src/sessions/manager.ts`): the held-input ceiling counts awake time only; a gap the computer slept
  // through is recorded `{slept_ms, remaining_ms}` and does not spend the ceiling.
  session_input_hold_slept: (p, r) => {
    const f = fields(p);
    const min = typeof f.slept_ms === "number" && Number.isFinite(f.slept_ms) ? Math.round(f.slept_ms / 60_000) : undefined;
    return `${sessionNo(r)}'s held turn did not count${min === undefined ? " a sleep" : ` ${min} min the computer slept`} against its time limit.`;
  },
  // D95 (`kernel/src/sessions/run-steps.ts`): a coordinator's backgrounded Loomwright step run by the kernel itself.
  // `run_step_started` is its marker (`{step, command, run_id, pid, …}`); `run_step_ended` `{step, run_id, outcome:
  // "exited" | "died" | "killed", code, last_line}`; `run_step_settled` `{step, settled: "woke" | "joined" |
  // "told_owner" | "looped" | "held" | "carded" | "duplicate", why}` (`held`: D102's run-login card or D108's step-loop
  // card, by `why`; `carded`: D110, `questions` `[{lane, tool_use_id}]`; `duplicate`: D114, `holder`, the step holding the lock).
  run_step_started: (p, r) => {
    const g = reader(p);
    return `The kernel runs ${r.sessionId === null ? "a session's" : `session ${r.sessionId}'s`} background step${withText(g("run_id"), " for run ")} itself, so it keeps running when the session ends.`;
  },
  run_step_ended: (p) => {
    const f = fields(p);
    const g = reader(p);
    const how = f.outcome === "exited" ? `finished${typeof f.code === "number" ? ` (exit ${f.code})` : ""}` : f.outcome === "killed" ? "was stopped" : f.outcome === "died" ? "died before it finished" : "ended";
    return `A kernel run step${withText(g("run_id"), " of run ")} ${how}${f.after_sleep === undefined ? "" : ", found after the computer slept"}.`;
  },
  // `run_step_kill_incomplete` `{step, run_id, pgid, by}`: a kill of the step's group left it running; the kernel retries.
  run_step_kill_incomplete: (p) => {
    const g = reader(p);
    return `A kernel run step${withText(g("run_id"), " of run ")} was still running after the kernel tried to stop it; the kernel keeps trying.`;
  },
  // D322: `{count, older_than_days, steps}`.
  run_step_folders_removed: (p) => {
    const g = reader(p);
    const one = fields(p).count === 1;
    return `Studio removed the ${one ? "folder of a run step that" : `folders of ${g("count") ?? "some"} run steps that`} ended more than ${g("older_than_days") ?? "14"} days ago.`;
  },
  run_step_settled: (p) => {
    const f = fields(p);
    const g = reader(p);
    if (f.settled === "woke") return "The kernel woke the run's coordinator after its step ended.";
    if (f.settled === "joined") return "A step ended while the run's next start was already queued; nothing more was needed.";
    if (f.settled === "looped" && f.chain === "no_progress") return `A kernel run step ended again with nothing in the run moving since the last wakes, so the kernel did not wake the run's coordinator${paren(g("why"))}.`;
    if (f.settled === "looped") return `A kernel run step failed again the same way, so the kernel did not wake the run's coordinator${paren(g("why"))}.`;
    // D108: held under the run's pending step-loop card; its yes resumes the coordinator.
    if (f.settled === "held" && f.why === "step_loop_hold") return "A kernel run step ended while the run's step-loop card was waiting on you, so the kernel held it under that card instead of waking the run's coordinator.";
    // D102: held under the pending run-login card; its Retry wakes the coordinator.
    if (f.settled === "held") return "A kernel run step ended while Loomwright runs' sign-in had expired, so the kernel held it for the sign-in card's Retry.";
    // D110: the step only relayed lane questions that have (or get) their Approvals cards; the answer there restarts the lane.
    if (f.settled === "carded") {
      const lanes = Array.isArray(f.questions)
        ? [...new Set(f.questions.map((q) => (typeof q === "object" && q !== null && typeof (q as { lane?: unknown }).lane === "string" ? (q as { lane: string }).lane : null)).filter((l): l is string => l !== null))]
        : [];
      const one = lanes.length <= 1;
      const of = lanes.length === 0 ? "a lane's question" : `${one ? "the question" : "the questions"} of ${lanes.join(", ")}`;
      return `A kernel run step ended only to pass on ${of}, which ${one ? "its card in Approvals asks" : "their cards in Approvals ask"}, so the kernel woke no coordinator and left the answer to ${one ? "that card" : "those cards"}.`;
    }
    // D114: Loomwright refused a second wave-build because another kernel step of the run holds its lock; that step's end reports the build.
    if (f.settled === "duplicate") return `A kernel run step was refused because another build of the run was already running${paren(withText(g("holder"), "step ") || undefined)}, so the kernel woke no coordinator: that build's own end reports it.`;
    return `A kernel run step ended and the kernel told you${paren(g("why"))}.`;
  },
  // D98 (`kernel/src/sessions/step-loop.ts`): the same step of a run failed again with no lane, PR or owner event in
  // between, past the kernel's ceiling. D101: or it ended well again while nothing in the run moved (`chain: "no_progress"`). `run_step_loop` `{step, run_id, lane_run, kind, repeats, ceiling, steps,
  // approval_id, card: "raised" | "pending" | "already_asked"}`; `run_step_loop_settled` `{approval_id, lane_run,
  // outcome: "woke" | "left" | "not_woken" | "withdrawn"}`.
  run_step_loop: (p) => {
    const f = fields(p);
    const g = reader(p);
    const times = typeof f.repeats === "number" && Number.isFinite(f.repeats) ? ` ${f.repeats + 1} times in a row` : " again";
    const card = typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? ` (#${f.approval_id})` : "";
    const asked = f.card === "raised" ? `, so it stopped waking the coordinator and asked you in Approvals${card}` : `; the kernel did not wake the coordinator, and you were already asked${card}`;
    if (f.chain === "no_progress") return `Run${withText(g("run_id"), " ")}'s step${withText(g("kind"), " ")} woke its coordinator${times} with nothing in the run moving${asked}.`;
    return `Run${withText(g("run_id"), " ")}'s step${withText(g("kind"), " ")} failed${times}${asked}.`;
  },
  // D101 (`kernel/src/loomwright/coordinator-wake.ts` `recordLaneStates`): the lane watch's read of a run's lane and
  // wave states, recorded when it changed. `{lane_run, parent_run_id, run_status, lanes: {<lane>: <state>}, waves}`.
  lane_states_seen: (p) => {
    const f = fields(p);
    const g = reader(p);
    const lanes = typeof f.lanes === "object" && f.lanes !== null && !Array.isArray(f.lanes) ? Object.keys(f.lanes as Record<string, unknown>).length : undefined;
    const count = lanes === undefined ? "" : ` (${lanes} lane${lanes === 1 ? "" : "s"})`;
    return `The kernel saw run${withText(g("parent_run_id"), " ")}'s lanes change state${count}.`;
  },
  // D144 (`kernel/src/automate/run-states-seen.ts`): the Manager's run sweep's record of each open run's state, kept so a
  // park or finish is dated by what the kernel saw, never by a run file's mtime. `{workspace_id, seen_at, open: {<run_id>: <state>}}`.
  run_states_seen: (p) => {
    const f = fields(p);
    const runs = typeof f.open === "object" && f.open !== null && !Array.isArray(f.open) ? Object.keys(f.open as Record<string, unknown>).length : undefined;
    const count = runs === undefined ? "" : ` (${runs} open run${runs === 1 ? "" : "s"})`;
    return `The kernel noted where a project's Loomwright runs stand${count}, so it wakes the Manager only for a park or finish that is new.`;
  },
  // D102 (`kernel/src/sessions/run-login.ts`): a run session failed to sign in with the Mac's Claude login (`cli-login`).
  // `run_login_expired` `{session, run_id, checkout, lane_run, approval_id, card: "raised" | "pending" | "superseded"}`;
  // `run_login_settled` `{approval_id, outcome: "retried" | "left" | "login_works", session, runs}`.
  run_login_expired: (p) => {
    const f = fields(p);
    const g = reader(p);
    const who = typeof f.session === "number" && Number.isFinite(f.session) ? `Session ${f.session}` : "A run session";
    const card = typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? ` (#${f.approval_id})` : "";
    const head = `${who}${withText(g("run_id"), " of run ")} couldn't sign in with this ${WORDS.computer}'s Claude login`;
    if (f.card === "raised") return `${head}, so the kernel held Loomwright runs on it and asked you in Approvals to sign in again${card}.`;
    if (f.card === "pending") return `${head}; you were already asked to sign in again${card}.`;
    return `${head}, but a later session of its run has run since, so nothing was asked.`;
  },
  run_login_settled: (p) => {
    const f = fields(p);
    const card = typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? `sign-in card #${f.approval_id}` : "the sign-in card";
    const runs = Array.isArray(f.runs) ? f.runs.filter((r) => typeof r === "object" && r !== null && (r as { outcome?: unknown }).outcome === "woke").length : 0;
    const woke = runs === 0 ? "nothing needed resuming" : `the kernel queued a resume of ${runs === 1 ? "1 held run" : `${runs} held runs`}`;
    if (f.outcome === "retried") return `On your Retry of ${card}, ${woke}.`;
    if (f.outcome === "login_works") return `A run on this ${WORDS.computer}'s Claude login worked again, so ${card} was withdrawn and ${woke}.`;
    return `You left the runs of ${card} as they were.`;
  },
  run_step_loop_settled: (p) => {
    const f = fields(p);
    const card = typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? `card #${f.approval_id}` : "a failing-step card";
    if (f.outcome === "woke") return `On your yes to ${card}, the kernel queued a resume of the run's coordinator.`;
    if (f.outcome === "left") return `You left the run of ${card} as it was.`;
    if (f.outcome === "withdrawn") return `The run of ${card} moved on, so the card was withdrawn.`;
    return `On your yes to ${card}, nothing was queued: the run is closed or a resume of it is already waiting.`;
  },
  // The owner's thread rollover (2026-12-12, `kernel/src/sessions/context-size.ts`, `kernel/src/brain/rollover.ts`).
  // `session_context` {tokens, window, model}: the conversation's size at a result; `session_compacted` {trigger,
  // pre_tokens, post_tokens}: the CLI compacted it on its own.
  session_context: (p, r) => {
    const f = fields(p);
    const tokens = amount(f.tokens);
    const window = amount(f.window);
    return `${sessionNo(r)}'s conversation held ${tokens === undefined ? "an unknown number of" : tokens} tokens${window === undefined ? "" : ` of ${window}`} at the end of its turn.`;
  },
  session_compacted: (p, r) => {
    const f = fields(p);
    const pre = amount(f.pre_tokens);
    const post = amount(f.post_tokens);
    return `${sessionNo(r)}'s conversation was compacted by Claude${pre === undefined ? "" : ` from ${pre} tokens`}${post === undefined ? "" : ` to ${post}`}; some detail may be gone.`;
  },
  // {saved, sent, model, reason, checked}: the agent's saved effort at a start or resume; `sent` null when not used (D197).
  session_effort: (p, r) => {
    const f = reader(p);
    const sent = f("sent");
    const reason = f("reason");
    const saved = f("saved") ?? "an unknown level";
    const model = f("model") ?? "its model";
    if (sent !== undefined && fields(p).checked !== true) return `${sessionNo(r)} asked for ${sent} effort on ${model}; Studio could not check that it takes one.`;
    if (sent !== undefined) return `${sessionNo(r)} was started at ${sent} effort on ${model}.`;
    const why =
      reason === "model_takes_none" ? `${model} takes no effort level`
      : reason === "level_not_offered" ? `${model} doesn't offer it`
      : reason === "not_a_level" ? "it is not an effort level"
      : "the reason was not recorded";
    return `${sessionNo(r)} ran at its model's default effort: the saved effort, ${saved}, was not used because ${why}.`;
  },
  // {thread, agent, message_id, tokens, limit}: the thread passed the owner's rollover size, so its summary was asked for.
  thread_rollover_summary_queued: (p, r) => {
    const g = reader(p);
    const f = fields(p);
    const thread = g("thread");
    const limit = amount(f.limit);
    const tokens = amount(f.tokens);
    return `${thread === undefined ? "A thread" : `Thread ${thread}`}${forAgent(r, g("agent"))} passed your rollover size${limit === undefined ? "" : ` of ${limit} tokens`}${tokens === undefined ? "" : ` (${tokens})`}, so its summary was asked for.`;
  },
  // {thread, to, agent, tokens, limit}: the owner's next message started a fresh thread from the summary.
  thread_rolled_over: (p, r) => {
    const g = reader(p);
    return `Your next message in thread ${g("thread") ?? "?"}${forAgent(r, g("agent"))} started a fresh thread${withText(g("to"), " ")} from its summary.`;
  },
  // {thread, agent, message_id, reason}: the summary could not be used, so the thread continued.
  thread_rollover_skipped: (p, r) => {
    const g = reader(p);
    return `Thread ${g("thread") ?? "?"}${forAgent(r, g("agent"))} kept going instead of rolling over${withText(words(g("reason")), ": ")}.`;
  },
  session_input_released: (p, r) =>
    reader(p)("reason") === "ceiling"
      ? `${sessionNo(r)} reached the kernel's time limit for background work, so it was told to finish.`
      : `${sessionNo(r)}'s background work ended, so it was told to finish.`,
  session_group_command_changed: (p, r) => `${sessionNo(r)}'s recorded process group${withText(reader(p)("pgid"), " ")} changed its command.`,
  session_group_kill_error: (p, r) => `Stopping a leftover process group${withText(reader(p)("pgid"), " ")} of ${sessionNo(r).toLowerCase()} failed${withText(reader(p)("error"), ": ")}.`,
  session_group_kill_incomplete: (p, r) => `A leftover process group${withText(reader(p)("pgid"), " ")} of ${sessionNo(r).toLowerCase()} is still running; the next reap retries.`,
  session_group_killed: (p, r) => `A leftover process group${withText(reader(p)("pgid"), " ")} of ${sessionNo(r).toLowerCase()} was stopped.`,
  session_group_recorded: (p, r) => `${sessionNo(r)} started a process group${withText(reader(p)("pgid"), " ")}.`,
  session_group_skipped: (p, r) => `A leftover process group${withText(reader(p)("pgid"), " ")} of ${sessionNo(r).toLowerCase()} was skipped: ${words(reader(p)("reason")) ?? "no reason recorded"}.`,
  session_id_changed: (_p, r) => `${sessionNo(r)}'s SDK session id changed.`,
  session_kill_error: (p, r) => `Stopping ${sessionNo(r).toLowerCase()}'s process group failed${withText(reader(p)("error"), ": ")}.`,
  session_kill_incomplete: (_p, r) => `${sessionNo(r)}'s process group did not stop before the deadline.`,
  session_kill_retried: (p, r) => `Stopping ${sessionNo(r).toLowerCase()}'s process group was retried${withText(words(reader(p)("reason")), ": ")}.`,
  session_output_appended: (p, r) => {
    const f = fields(p);
    const from = amount(f.from_seq);
    const to = amount(f.to_seq);
    if (from === undefined || to === undefined) return `${sessionNo(r)} wrote output.`;
    return `${sessionNo(r)} wrote output (${from === to ? `entry ${from}` : `entries ${from}–${to}`}).`;
  },
  session_reap_deferred: (p, r) => `${sessionNo(r)} could not be reaped yet${withText(words(reader(p)("reason")), ": ")}.`,
  notifications_set: (p) => `Notifications were turned ${fields(p).on === true ? "on" : "off"}.`,
  fence_set: (p) => (reader(p)("sessions") === "off" ? "The fence around Studio's saved keys was turned off." : "The fence around Studio's saved keys was turned on."),
  session_unfenced: (p, r) => {
    const why = reader(p)("reason");
    if (why === "loomwright_run" && fields(p).noted === true) return `${sessionNo(r)}, a Loomwright run, was only watched: the fence around Studio's saved keys refused it nothing.`;
    return `${sessionNo(r)} ran without the fence around Studio's saved keys${why === "loomwright_run" ? ": Loomwright runs are not fenced yet" : why === "owner_off" ? ": the fence was turned off" : why === "older_work" ? ": work from while the fence was turned off still ran in its project" : ""}.`;
  },
  session_fence_noted: (p, r) => {
    const noted = fields(p).noted;
    const all = Array.isArray(noted) ? (noted as unknown[]) : [];
    const more = fields(p).more;
    const n = all.length + (typeof more === "number" ? more : 0);
    const first = reader(all[0]);
    return `The fence would have stopped ${sessionNo(r).toLowerCase()} ${n === 1 ? "in 1 thing" : `in ${n} things`}${withText(first("program"), ": ")}${first("program") === undefined ? "" : withText(first("what"), " ")}. Nothing was refused.`;
  },
  session_fence_refused: (p, r) => {
    const all = Array.isArray(fields(p).refused) ? (fields(p).refused as unknown[]) : [];
    const first = reader(all[0]);
    return `The fence stopped ${sessionNo(r).toLowerCase()}${withText(first("program"), ": ")}${first("program") === undefined ? "" : withText(first("what"), " ")}${all.length > 1 ? `, and ${all.length - 1} more` : ""}.`;
  },
  session_refused: (p, r) => `${sessionNo(r)} was refused${withText(words(reader(p)("reason")), ": ")}.`,
  session_resume_failed: (p, r) => {
    const g = reader(p);
    return `Resuming ${sessionNo(r).toLowerCase()} failed${paren(withText(g("attempt"), "attempt "))}${withText(g("error"), ": ")}.`;
  },
  session_resume_refused: (p, r) => `Resuming ${sessionNo(r).toLowerCase()} was refused${withText(words(reader(p)("reason")), ": ")}.`,
  session_spawn_after_stop: (p, r) => `${sessionNo(r)} was started again after a stop${paren(withText(reader(p)("attempt"), "attempt "))}.`,
  session_status: (p, r) => {
    const g = reader(p);
    const to = g("to");
    const move = to === undefined ? "changed status" : g("from") === undefined ? `started as ${to}` : `went from ${g("from")} to ${to}`;
    return `${sessionNo(r)} ${move}${paren(words(g("reason")))}.`;
  },
  session_stop_requested: (p, r) => {
    const g = reader(p);
    return `${g("by") === "owner" ? "You" : (g("by") ?? "Someone")} asked ${sessionNo(r).toLowerCase()} to stop${paren(g("mode"))}.`;
  },
  run_required_checks: (p) => {
    const f = fields(p);
    const written = Array.isArray(f.written) ? f.written.filter((c): c is string => typeof c === "string") : undefined;
    const repo = typeof f.repo === "string" ? f.repo : "the repo";
    const removed = Array.isArray(f.removed) ? f.removed.filter((c): c is string => typeof c === "string") : undefined;
    if (removed !== undefined) return `The kernel took back the required checks (${removed.join(", ")}) it had handed to ${repo}'s runs: the branch no longer requires them.`;
    return written === undefined
      ? `The kernel did not hand ${repo}'s required checks to its run${withText(typeof f.skipped === "string" ? f.skipped : undefined, ": ")}.`
      : `The kernel handed ${repo}'s required checks (${written.join(", ")}) to its run's review.`;
  },
  // 28l: a run session started out of Loomwright's PR claim scope, because its playbook has the claim off. Worded so a
  // skipped claim never reads like a broken one (`claim_unreadable`).
  pr_claim_skipped: (p, r) => {
    const f = fields(p);
    const name = plain(f.playbook_name) ?? playbookOf(p, r);
    const repo = plain(f.repo);
    return `PR claim skipped: ${name === undefined ? "its playbook" : `playbook ${name}`} has it off, so ${sessionNo(r).toLowerCase()} runs${repo === undefined ? "" : ` on ${repo}`} without Loomwright's PR claim.`;
  },
  run_declared_checks: (p, r) => {
    const f = fields(p);
    const repo = plain(f.repo) ?? "the repo";
    const session = sessionNo(r).toLowerCase();
    if (typeof f.base_sha !== "string") {
      return `The kernel found no base branch for ${repo}, so ${session} may run none of its checks${withText(words(plain(f.reason)), ": ")}.`;
    }
    // One command can be declared in a workflow and as a script: each is named once.
    const commands = Array.isArray(f.admitted) ? [...new Set((f.admitted as unknown[]).map((c) => plain(fields(c).command)))] : [];
    const admitted = listed(commands);
    const skipped = typeof f.skipped_count === "number" && Number.isSafeInteger(f.skipped_count) && f.skipped_count >= 0 ? f.skipped_count : Array.isArray(f.skipped) ? f.skipped.length : 0;
    const base = `${plain(f.base_ref) ?? "its base branch"} at ${plain(f.base_sha.slice(0, 12)) ?? "a commit"}`;
    const ran = admitted === undefined ? `may run none of ${repo}'s checks` : `may run ${repo}'s declared checks (${admitted})`;
    // 27a: each admitted check whose executable the run's PATH lacks, by its own line (the first 5), unrunnable_count the total.
    const lines = Array.isArray(f.unrunnable)
      ? [...new Set((f.unrunnable as unknown[]).map((u) => fields(u).line).map((l) => (typeof l === "string" ? plain(l) : undefined)).filter((s): s is string => s !== undefined))]
      : [];
    const total = typeof f.unrunnable_count === "number" && Number.isSafeInteger(f.unrunnable_count) && f.unrunnable_count >= 0 ? f.unrunnable_count : lines.length;
    const more = Math.max(total, lines.length) - Math.min(lines.length, 5);
    const unrunnable = lines.length === 0 ? "" : `; ${lines.slice(0, 5).join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
    return `The kernel read ${base}: ${session} ${ran}${skipped > 0 ? `; ${skipped} declared line${skipped === 1 ? " was" : "s were"} skipped` : ""}${unrunnable}.`;
  },
  run_reply_sent: (p, r) => {
    const g = reader(p);
    return `You replied to ${sessionNo(r).toLowerCase()}${withText(g("run_id"), ", run ")}; the run carries on from where it stopped.`;
  },
  // D111: an answer to a run session's stop question that reached the kernel after a later session of the run started.
  run_answer_retargeted: (p, r) => {
    const g = reader(p);
    const from = g("from_session");
    const to = g("to_session");
    return `An answer to ${from === undefined ? "an earlier session" : `session ${from}`}'s question${withText(g("run_id"), " in run ")} came after the run went on, so it went to ${to === undefined ? "the run's newest session" : `session ${to}, the run's newest`}; ${sessionNo(r).toLowerCase()} carries it.`;
  },
  run_answer_undelivered: (p) => {
    const g = reader(p);
    const from = g("from_session");
    const why = g("why");
    return `An answer to ${from === undefined ? "an earlier session" : `session ${from}`}'s question${withText(g("run_id"), " in run ")} came after the run went on and could not be given to its newest session${withText(why, ": ")}. You were notified with the answer, so you can reply on the run.`;
  },
  // D112: the kernel's watch on the app's heartbeat (`kernel/src/console/app-watch.ts`).
  app_unresponsive: (p) => {
    const g = reader(p);
    return `The Studio app stopped answering${withText(g("silent_s"), " for ")}${g("silent_s") === undefined ? "" : " s"} while it was still running. You were notified.`;
  },
  app_responsive: (p) => {
    const g = reader(p);
    return `The Studio app answered again${withText(g("silent_s"), " after ")}${g("silent_s") === undefined ? "" : " s"}.`;
  },
  app_exited: (p) => {
    const f = fields(p);
    return f.was_unresponsive === true ? "The Studio app closed while it was not answering." : "The Studio app closed without saying it was quitting.";
  },
  // D70: the watcher's machine watch (`kernel/src/automate/machine-watch.ts`, `kernel/src/automate/health-propose.ts`).
  machine_watch_set: (p, r) => {
    const g = reader(p);
    const watcher = g("watcher");
    const former = g("previous");
    const previous = former === undefined ? "" : `; the former watcher was ${r.agent(former)}`;
    return watcher === undefined ? `You turned off the machine watch${previous}.` : `You named ${r.agent(watcher)} the watcher of this machine${previous}.`;
  },
  machine_watch_crossed: (p, r) => {
    const g = reader(p);
    const met = listed(fields(p).met);
    // Only a recorded wake is claimed: an older event without `woke`, or `woke: null`, says the watcher was not woken.
    const woke = typeof fields(p).woke === "string" ? g("woke") : undefined;
    const outcome = woke === undefined ? "The watcher was not woken: its charter doesn't grant kernel_health_propose yet." : `The kernel woke ${r.agent(woke)}, the watcher, once.`;
    return `The machine crossed your hold rule${withText(met, ": ")}${withText(g("load1"), "; load ")}${withText(g("cpus"), " on ")}${g("cpus") === undefined ? "" : " CPUs"}. ${outcome}`;
  },
  // A re-arm promises no wake: whether the next crossing wakes anyone depends on the watcher's charter then (invariant 8).
  machine_watch_rearmed: (p) => {
    const g = reader(p);
    return `The machine is back under your hold rule${withText(g("load1"), "; load ")}${withText(g("cpus"), " on ")}${g("cpus") === undefined ? "" : " CPUs"}. The watch is re-armed: the next crossing counts as a new one.`;
  },
  machine_watch_action: (p, r) => {
    const g = reader(p);
    const by = g("by");
    return `The kernel carried out the machine action you allowed${withText(words(g("action")), ": ")}${paren(by === undefined ? undefined : `proposed by ${agentOf(r, by, by)}`)}${withText(g("outcome"), "; outcome: ")}.`;
  },
  // lq3 (D57): the project Manager's answers and the owner's settings for them (`kernel/src/automate/question-routing.ts`).
  question_settings_set: (p) => {
    const f = fields(p);
    const kinds = Array.isArray(f.allowed_kinds) ? f.allowed_kinds.filter((k): k is string => typeof k === "string") : [];
    // D100: Studio has no per-run cap any more; an event from before it may still carry the one then set.
    const cap = typeof f.answer_cap === "number" ? `; answers up to ${f.answer_cap} per run (a cap Studio no longer has)` : "";
    const auto = f.auto_mode === true ? "; auto mode on" : "";
    return `You set which run questions the project's Manager may answer: ${kinds.length === 0 ? "none" : kinds.join(", ")}${auto}${cap}.`;
  },
  // D100: migration 40 dropped a stored per-run answer cap; the kinds and auto mode stayed.
  question_settings_cap_removed: (p) => {
    const f = fields(p);
    return `Studio removed the per-run answer cap${typeof f.answer_cap === "number" ? ` of ${f.answer_cap}` : ""} from the project's question settings: the Manager's answers are no longer counted.`;
  },
  // D100: the kernel could not let the Manager answer a question; it is offered again once that no longer applies.
  run_question_blocked: (p) => {
    const g = reader(p);
    return `The kernel held a run question back from the Manager${withText(g("code"), " (")}${g("code") === undefined ? "" : ")"}${withText(g("message"), ": ")}. It is offered again once that no longer applies.`;
  },
  run_question_answered: (p) => {
    const g = reader(p);
    return `${g("by") ?? "The Manager"} answered ${g("kind") ?? "a run question"} for you${withText(g("run_id"), " in run ")}: ${g("answer") ?? ""}.`;
  },
  // D169: a held card's advice (`kernel/src/approvals/advice.ts`): `{approval_id, by: "manager" | "loomwright", manager,
  // one_click: {ok, why?}, ...}`. The advice is shown on the card; the owner still answers it.
  card_advice_recorded: (p) => {
    const g = reader(p);
    const who = g("by") === "loomwright" ? "Loomwright's own recommendation" : `${g("manager") ?? "The Manager"}'s advice`;
    const oneClick = (fields(p).one_click as { ok?: unknown } | undefined)?.ok === true ? "with a one-click Use recommended" : "without a one-click button";
    return `${who} was put on ${numbered("card", g("approval_id")).replace(/^Card /, "card #")}, ${oneClick}.`;
  },
  run_question_escalated: (p) => {
    const g = reader(p);
    return `${g("by") ?? "The Manager"} left a run question to you${withText(g("reason"), ": ")}.`;
  },
  // D96: a Manager escalation's card (`kernel/src/automate/escalation-card.ts`) is settled by the kernel: `{approval_id,
  // outcome, why?}`; `replied` (the owner's yes sent the Manager's recommendation as their reply), `moved_on` (the
  // question had already moved on), `left` (a no, or a card with nothing to send), `withdrawn` (the question moved on
  // before the owner decided).
  manager_escalation_settled: (p) => {
    const f = fields(p);
    const g = reader(p);
    const card = typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? `card #${f.approval_id}` : "the Manager's escalation card";
    if (f.outcome === "replied") return `On your yes to ${card}, the kernel sent the Manager's recommendation as your reply; the run carries on from where it stopped.`;
    if (f.outcome === "withdrawn") return `The question on ${card} moved on without it, so the card was withdrawn${paren(g("why"))}.`;
    if (f.outcome === "moved_on") return `On your yes to ${card}, nothing was sent: the question had already moved on.`;
    return `Your answer to ${card} sent nothing on your behalf: the question is yours to answer.`;
  },
  run_next_suggested: (p) => {
    const g = reader(p);
    return `${g("by") ?? "The Manager"} suggested starting queued run ${g("queue_id") ?? ""} next${withText(g("reason"), ": ")}.`;
  },
  // lq8 (D60): the owner's run provider (`PUT /settings/runs-auth-provider`): `{from, to, restarting}`, `null` = Studio's sessions' provider.
  runs_auth_provider_chosen: (p) => {
    const f = fields(p);
    const name = (v: unknown): string => (typeof v === "string" ? v : "the same provider as Studio's sessions");
    return `You chose ${name(f.to)} for Loomwright runs (was ${name(f.from)})${f.restarting === true ? "; the kernel restarted on it" : ""}.`;
  },
  // lq8 (D60): a parallel run's lanes (`kernel/src/loomwright/lane-watch.ts`, `lane-view.ts`).
  lane_stop: (p) => {
    const f = fields(p);
    const g = reader(p);
    const lanes = Array.isArray(f.lanes) ? f.lanes.map((l) => fields(l)).map((l) => `${typeof l.lane === "string" ? l.lane : "a lane"} ${l.outcome === "started_again" ? "was started again after the stop and left running" : typeof l.outcome === "string" ? l.outcome : "unknown"}`) : [];
    // A lane whose stop failed, or that only got the signal, may still run: never "stopped".
    const sure = g("error") === undefined && !(Array.isArray(f.lanes) ? f.lanes : []).some((l) => ["failed", "term_sent"].includes(String(fields(l).outcome)));
    return `The kernel ${sure ? "stopped" : "tried to stop"} the lanes of run ${g("parent_run_id") ?? ""} (${g("why") ?? "a stop"})${lanes.length === 0 ? "" : `: ${lanes.join(", ")}`}${withText(g("error"), "; ")}${typeof f.try === "number" && f.try > 1 ? ` (try ${f.try})` : ""}.`;
  },
  // D311: the last try left a lane running, or could not check (`kernel/src/loomwright/lane-stops.ts`): `{tries, left}`.
  lane_stop_gave_up: (p) => {
    const f = fields(p);
    const g = reader(p);
    const left = Array.isArray(f.left) ? f.left.filter((l): l is string => typeof l === "string") : [];
    return `The kernel tried ${g("tries") ?? "several"} times to stop the lanes of run ${g("parent_run_id") ?? ""} and could not confirm ${left.length === 0 ? "that every lane stopped" : `that ${left.join(", ")} stopped`}, so it told you.`;
  },
  lane_auth_not_cli_login: (p) => {
    const g = reader(p);
    return `A lane of run ${g("parent_run_id") ?? ""} ran on a key instead of the CLI login, so the kernel stopped the run.`;
  },
  // `by`: the owner, or the project's Manager (D64); `approval_id` when the answer came from a card that mirrors the
  // lane's question (S1, `kernel/src/loomwright/lane-card.ts`); `note` when the answer carried one.
  lane_answered: (p) => {
    const f = fields(p);
    const g = reader(p);
    const who = g("by") === undefined || g("by") === "owner" ? "You" : g("by");
    const card = typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? ` on approval card #${f.approval_id}` : "";
    const note = g("note") === undefined ? "" : ", with a note";
    return `${who} answered ${g("lane") ?? "a lane"}'s question in run ${g("parent_run_id") ?? ""}${card}: ${g("label") ?? ""}${note}${withText(g("line"), "; Loomwright said: ")}.`;
  },
  // D90: a session's own `lane-answer` call, recorded by the session gate (`kernel/src/sessions/lane-answer-relay.ts`).
  lane_answer_relayed: (p) => {
    const g = reader(p);
    const chose = answeredByClause(fields(p).answered_by) ?? (g("by") === undefined ? "by a session" : `by ${g("by")}`);
    return `${g("lane") ?? "A lane"}'s question in run ${g("parent_run_id") ?? ""} was answered ${chose}${withText(g("session"), ", sent by session #")}: ${g("label") ?? ""}.`;
  },
  // S1: what an approved card that mirrors a lane's question came to (`kernel/src/loomwright/lane-card.ts`).
  lane_card_delivery: (p) => {
    const f = fields(p);
    const g = reader(p);
    const card = typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? `card #${f.approval_id}` : "a card";
    const lane = g("lane") ?? "a lane";
    switch (g("kind")) {
      case "claimed":
        return `The kernel is sending the answer on ${card} to ${lane}'s question.`;
      case "delivered":
        return `The kernel sent the answer on ${card} to ${lane}'s question${withText(g("line"), "; Loomwright said: ")}.`;
      case "already_answered":
        return `${lane}'s question was already answered, so the answer on ${card} was not sent again.`;
      case "ambiguous":
        return `Several lanes ask the question on ${card}, so the kernel sent its answer to none.`;
      case "failed":
        return `The kernel sent the answer on ${card} to ${lane}, and Loomwright refused it${withText(g("message"), ": ")}.`;
      case "interrupted":
        return `Studio stopped while it sent the answer on ${card} to ${lane}, and couldn't finish it${withText(g("message"), ": ")}.`;
      case "split": {
        // D132: a card whose questions relay different lane questions, sent question by question.
        const parts = Array.isArray(f.parts) ? (f.parts as unknown[]) : [];
        const sent = parts.filter((x) => reader(x)("kind") === "delivered").map((x) => reader(x)("lane") ?? "a lane");
        return `The kernel sent the answers on ${card} question by question${sent.length === 0 ? ", to no lane" : `, to ${listed(sent) ?? "its lanes"}`}.`;
      }
      default:
        return `The kernel couldn't check whether ${card} answers a lane's question${withText(g("message"), ": ")}.`;
    }
  },
  // The owner's Stop on one lane from the Lanes page (`kernel/src/loomwright/lane-page.ts`).
  lane_stop_owner: (p) => {
    const g = reader(p);
    return `You stopped ${g("lane") ?? "a lane"} of run ${g("parent_run_id") ?? ""}: ${g("outcome") ?? "unknown"}${withText(g("detail"), "; Loomwright said: ")}.`;
  },
  // D123: the owner's Continue on a stalled lane from the Lanes page (`kernel/src/loomwright/coordinator-recovery.ts`):
  // one wake of the run's coordinator, queued beside this record.
  lane_continue_requested: (p) => {
    const g = reader(p);
    return `You asked the kernel to continue ${g("lane") ?? "a lane"} of run ${g("parent_run_id") ?? ""}, which Loomwright read ${g("state") ?? "stalled"}; it woke the run's coordinator to pick the lane up.`;
  },
  // The owner's note to a lane ("Tell this lane", `kernel/src/loomwright/lane-note.ts`). The note itself is in the
  // record; the sentence says only where it went and what Loomwright answered.
  lane_note_sent: (p) => {
    const f = fields(p);
    const g = reader(p);
    const lane = g("lane") ?? "a lane";
    if (f.ok === true) return `You told ${lane} of run ${g("parent_run_id") ?? ""} something; Loomwright queued your note${withText(g("note_id"), " ")} ${g("line")?.startsWith("lane-note:") === true ? "for the lane's next step" : "and resumed the lane"}.`;
    return `You tried to tell ${lane} of run ${g("parent_run_id") ?? ""} something, and it was not sent${withText(g("error"), " (")}${g("error") === undefined ? "" : ")"}${withText(g("line"), "; Loomwright said: ")}.`;
  },
  // D156: the owner's one-shot relaunch of a stalled lane with Loomwright's test-integrity guard off
  // (`kernel/src/loomwright/lane-guard-off.ts`): `{by: "owner", lane, parent_run_id, form, ok, error?, message?, line}`.
  lane_guard_off_relaunch: (p) => {
    const f = fields(p);
    const g = reader(p);
    const lane = g("lane") ?? "a lane";
    if (f.ok === true) return `You relaunched ${lane} of run ${g("parent_run_id") ?? ""} once with Loomwright's test-integrity guard off${withText(g("line"), "; Loomwright said: ")}. Its later resumes run with the guard on.`;
    return `You tried to relaunch ${lane} of run ${g("parent_run_id") ?? ""} with the test-integrity guard off, and it was not relaunched${withText(g("error"), " (")}${g("error") === undefined ? "" : ")"}${withText(g("line"), "; Loomwright said: ")}.`;
  },
  // D163: the owner's Retry of a lane parked because GitHub could not be reached (`kernel/src/loomwright/lane-network-retry.ts`):
  // `{by: "owner", lane, parent_run_id, state, used, max, ok, error?, message?, line}`.
  lane_network_retry: (p) => {
    const f = fields(p);
    const g = reader(p);
    const lane = g("lane") ?? "a lane";
    if (f.ok === true) return `You retried ${lane} of run ${g("parent_run_id") ?? ""}, which stopped because GitHub could not be reached; Loomwright re-ran its review drain${withText(g("line"), " and said: ")}.`;
    return `You tried to retry ${lane} of run ${g("parent_run_id") ?? ""}, which stopped because GitHub could not be reached, and it was not retried${withText(g("error"), " (")}${g("error") === undefined ? "" : ")"}${withText(g("line"), "; Loomwright said: ")}.`;
  },
  // D174: the owner's Re-check of a lane parked for the merge whose PR moved since it parked
  // (`kernel/src/loomwright/lane-recheck.ts`): `{by: "owner", action, lane, parent_run_id, pr, parked_sha, head_sha, ok, error?, message?, line}`.
  lane_recheck: (p) => {
    const f = fields(p);
    const g = reader(p);
    const lane = g("lane") ?? "a lane";
    const moved = `its PR changed since it parked (was ${(g("parked_sha") ?? "?").slice(0, 7)}, now ${(g("head_sha") ?? "?").slice(0, 7)})`;
    if (f.ok === true) return `You re-checked ${lane} of run ${g("parent_run_id") ?? ""}: ${moved}, and Loomwright started its review on the new version${withText(g("line"), " and said: ")}. It never merges.`;
    return `You tried to re-check ${lane} of run ${g("parent_run_id") ?? ""} (${moved}), and it was not started${withText(g("message"), ": ")}.`;
  },
  // D175: the owner's Change of a live run's lanes at once (`kernel/src/loomwright/lane-parallel.ts`):
  // `{by: "owner", action, parent_run_id, from, to, ok, effect?, wake?, error?, message?, line}`.
  lane_parallel: (p) => {
    const f = fields(p);
    const g = reader(p);
    const run = g("parent_run_id") ?? "";
    const to = typeof f.to === "number" ? String(f.to) : "?";
    if (f.ok === true) {
      if (g("effect") === "unchanged") return `You set run ${run} to ${to} lanes at once; it already ran that many, so nothing changed.`;
      const was = typeof f.from === "number" ? ` from ${String(f.from)}` : "";
      return `You changed run ${run}${was} to ${to} lanes at once; Loomwright ${g("effect") === "lowered" ? "stopped no running lane" : "starts lanes in the new free slots at its next fill"}.`;
    }
    return `You tried to change run ${run} to ${to} lanes at once, and it didn't change${withText(g("message"), ": ")}.`;
  },
  // D136: a page start settled from what its session did (`kernel/src/automate/page-start-outcome.ts`):
  // `{run_id, workspace_id, outcome: "started" | "failed", why?, skip?, notification_id}`.
  page_start_settled: (p) => {
    const g = reader(p);
    const run = withText(g("run_id"), " ");
    if (g("outcome") === "started") return `The run you started from the Loomwright page (action run${run}) began: its session created the run file.`;
    const why: Record<string, string> = {
      launch_refused: "the kernel's launch checks refused it",
      session_ended: "its session ended before creating the run",
      run_file_refused: "the kernel's rail refused the run's first file",
      no_run_file: "its coordinator stopped before creating the run",
    };
    return `The run you started from the Loomwright page (action run${run}) did not start: ${why[g("why") ?? ""] ?? "it never created its run file"}. The kernel marked it failed${g("notification_id") === undefined ? "" : " and told you"}.`;
  },
  lane_question_notified: (p) => {
    const g = reader(p);
    return `The kernel told you ${g("lane") ?? "a lane"} of run ${g("parent_run_id") ?? ""} is asking ${g("header") ?? "a question"}.`;
  },
  // D63: the coordinator wake (`kernel/src/loomwright/coordinator-wake.ts`): `{lane_run, parent_run_id, checkout, keys,
  // queue_id, joined}`, each key `state <lane> <state>` or `wave <pr> merged`; and the keys it later cleared.
  coordinator_wake: (p) => {
    const f = fields(p);
    const g = reader(p);
    const keys = Array.isArray(f.keys) ? f.keys.filter((k): k is string => typeof k === "string") : [];
    const what = keys.length === 0 ? "its lanes changed" : keys.join(", ");
    const run = withText(g("parent_run_id"), " of run ");
    if (f.deferred_to === "loomwright_auto_resume") {
      const lines = Array.isArray(f.lines) ? f.lines.filter((l): l is string => typeof l === "string") : [];
      // D180: an older kernel's record of a merge held for an open owner question (`kernel/src/loomwright/held-merge.ts` `isLegacyQuestionHold`).
      if (lines.some((l) => l.startsWith(QUESTION_HOLD_LINE))) return `The lanes${run} changed (${what}) while a question to you was open; the kernel keeps the merge and tells the run's coordinator once the question is answered.`;
      // D181: an older kernel's record of a lane-only resumer claim, which no coordinator stands behind (`held-merge.ts` `isLaneOnlyClaimDeferral`).
      if (lines.some((l) => LANE_ONLY_CLAIM_LINE.test(l))) return `The lanes${run} changed (${what}); Loomwright's resumer was busy with a lane step, which starts no coordinator, so the kernel tries the merge again.`;
    }
    // D69: a merged wave Loomwright's own resumer holds (`deferred_to`) queues nothing.
    if (f.deferred_to === "loomwright_auto_resume") return `The lanes${run} changed (${what}); Loomwright's own resumer holds the run, so the kernel queued nothing.`;
    const how = f.joined === true ? "joined the resume already queued" : "queued a resume of its coordinator";
    return `The lanes${run} changed (${what}), so the kernel ${how}${typeof f.queue_id === "number" && Number.isFinite(f.queue_id) ? ` (queue ${f.queue_id})` : ""}.`;
  },
  // D87: the lane watchdog (`kernel/src/loomwright/lane-watchdog.ts`): a lane's wait starts or ends (`{lane_run,
  // parent_run_id, key}`), a step for a wait nothing acted on (`{lane, key, step, why, quiet_minutes, queue_id?,
  // approval_id?}`), a watchdog card's decision acted on (`{approval_id, outcome}`), and the owner's setting.
  lane_wait_started: (p) => {
    const g = reader(p);
    return `The kernel saw ${g("key")?.replace(/^state /, "") ?? "a lane wait"}${withText(g("parent_run_id"), " in run ")} and started watching it.`;
  },
  lane_wait_ended: (p) => {
    const g = reader(p);
    return `${g("key")?.replace(/^state /, "") ?? "A lane's wait"}${withText(g("parent_run_id"), " in run ")} ended.`;
  },
  lane_watchdog: (p) => {
    const f = fields(p);
    const g = reader(p);
    const lane = g("lane") ?? "a lane";
    const why = withText(g("why"), ": ");
    if (f.step === "wake") return `Nothing acted on ${lane}${withText(g("parent_run_id"), " of run ")}${why}, so the watchdog queued a resume of its coordinator${typeof f.queue_id === "number" && Number.isFinite(f.queue_id) ? ` (queue ${f.queue_id})` : ""}.`;
    // D149: the lane waits on purpose (a Serialize hold behind a live lane, a merge watcher running): left alone.
    if (f.step === "waiting") return `The watchdog left ${lane}${withText(g("parent_run_id"), " of run ")} alone${withText(g("why"), ": it waits on purpose for ")}.`;
    if (f.step === "release") return `Nothing acted on ${lane}'s scope hold${withText(g("parent_run_id"), " of run ")}${why}, so the watchdog sent its question to Approvals.`;
    return `Nothing acted on ${lane}${withText(g("parent_run_id"), " of run ")}${why}, so the watchdog asked you in Approvals${typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? ` (#${f.approval_id})` : ""}.`;
  },
  lane_watchdog_settled: (p) => {
    const f = fields(p);
    const card = typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? `card #${f.approval_id}` : "a stuck-lane card";
    if (f.outcome === "woke") return `On your yes to ${card}, the kernel queued a resume of the lane's coordinator.`;
    if (f.outcome === "left") return `You left the lane of ${card} as it was.`;
    if (f.outcome === "withdrawn") return `The lane of ${card} moved on, so the card was withdrawn.`;
    // D103: a coordinator wake of the run came after the card asked "no wake coming".
    if (f.outcome === "wake_came") return `A resume of the lane's coordinator came after ${card} asked, so the card was withdrawn.`;
    return `On your yes to ${card}, nothing was queued: the run is closed or a resume of it is already waiting.`;
  },
  lane_watchdog_set: (p) => {
    const f = fields(p);
    if (typeof f.after_minutes !== "number" || typeof f.action !== "string") return "You set the stuck-lane watchdog back to its default.";
    return `You set the stuck-lane watchdog to act after ${f.after_minutes} min: ${f.action === "off" ? "off" : f.action === "card" ? "ask in Approvals only" : "wake the coordinator, else ask"}.`;
  },
  // D119: the owner's machine-wide lane limit (`kernel/src/automate/lane-slots.ts`): the limit `{lanes_at_once}` (null:
  // unset), a lane held for a slot `{lane_run, parent_run_id, lane, in_flight, limit, reason}`, released
  // `{lane_run, parent_run_id, lane, in_flight, limit}`, or a hold/release Loomwright refused `{lane, verb, line}`.
  automate_lane_limit_set: (p) => {
    const n = fields(p).lanes_at_once;
    return typeof n === "number" ? `You set lanes at once to ${n} across all runs.` : "You cleared the lane limit: lanes across runs are not limited.";
  },
  lane_slot_held: (p) => {
    const f = fields(p);
    return `The kernel held lane ${plain(f.lane) ?? "?"} of ${plain(f.parent_run_id) ?? "a run"} through Loomwright: ${typeof f.in_flight === "number" ? f.in_flight : "?"} of ${typeof f.limit === "number" ? f.limit : "?"} lanes at once were running.`;
  },
  lane_slot_released: (p) => {
    const f = fields(p);
    return `A lane slot came free, so the kernel released lane ${plain(f.lane) ?? "?"} of ${plain(f.parent_run_id) ?? "a run"} through Loomwright.`;
  },
  lane_slot_failed: (p) => {
    const f = fields(p);
    const verb = f.verb === "release" ? "release" : "hold";
    return `Loomwright didn't ${verb} lane ${plain(f.lane) ?? "?"} of ${plain(f.parent_run_id) ?? "a run"} for the lane limit${plain(f.line) === undefined ? "" : `: ${plain(f.line)}`}.`;
  },
  // D91: the run stall net (`kernel/src/loomwright/run-stall.ts`): a linked run goes still with nothing working, coming
  // or pending (`{lane_run, parent_run_id, lanes}`), it moves again (`{stall, why}`), the owner is asked (`{stall,
  // approval_id, quiet_minutes, message_from}`), and a stall card's decision is acted on (`{approval_id, outcome}`).
  // D95 (`kernel/src/loop/system-wake.ts`): the kernel noticed it had not run for a while, `{from, to, gap_ms, kind:
  // "sleep" | "pause"}`, and re-checked its live runs at once.
  system_wake_detected: (p) => {
    const f = fields(p);
    const min = typeof f.gap_ms === "number" && Number.isFinite(f.gap_ms) ? ` for ${Math.round(f.gap_ms / 60_000)} min` : "";
    // `pause` is not the owner's Pause (`pause_engaged`): the kernel's own ticks stopped with no sleep the OS reports.
    return f.kind === "sleep"
      ? `The computer slept${min}; on waking the kernel re-checked every live run.`
      : `The kernel's clock stalled${min} with no sleep the computer reports; it then re-checked every live run.`;
  },
  // D222 (`kernel/src/health/power-watch.ts`): the charger was out while a run worked or keep awake was on,
  // `{percent, runs, keep_awake}`; that ended, `{stretch, why: "plugged_in" | "run_ended" | "keep_awake_ended"}`; the owner was alerted, `{alert, percent, asleep_ms}`; the owner's setting.
  power_stretch_started: (p) => {
    const { percent: n, runs } = fields(p);
    return `The ${WORDS.computer} was unplugged while ${Array.isArray(runs) && runs.length === 0 ? "keep awake was on" : "a run was working"}${typeof n === "number" ? `, with the battery at ${n}%` : ""}.`;
  },
  power_stretch_ended: (p) => {
    const why = fields(p).why;
    return why === "plugged_in" ? `The ${WORDS.computer} was plugged in again for 10 minutes.` : why === "keep_awake_ended" ? `Keep awake ended while the ${WORDS.computer} was on battery.` : "The run that worked on battery ended.";
  },
  power_alert: (p) => {
    const f = fields(p);
    if (f.alert === "slept") return `You were told that the ${WORDS.computer}'s sleep slowed a run.`;
    return `You were told to plug in the ${WORDS.computer}${typeof f.percent === "number" ? `, with the battery at ${f.percent}%` : ""}.`;
  },
  power_alerts_set: (p) => {
    const f = fields(p);
    if (typeof f.low_percent !== "number") return "You set the battery alerts back to their default.";
    return f.alerts === "off" ? "You turned the battery alerts off." : `You set the battery alerts to come at ${f.low_percent}%${f.alerts === "all" ? `, and when the ${WORDS.computer} is unplugged` : " only"}.`;
  },
  // D222 (`kernel/src/health/keep-awake.ts`): the owner's change, `{choice}`, `{on_battery}` or `{offer: "declined"}`; a
  // choice that ended by itself, `{choice, why, back_to}`; and macOS's request made and dropped, `{choice, state}`.
  keep_awake_set: (p) => {
    const f = fields(p);
    if (f.offer === "declined") return `You said no to keeping the ${WORDS.computer} awake for a run.`;
    if (typeof f.on_battery === "string") return f.on_battery === "low" ? "You set keep awake to keep going on battery until it is low." : "You set keep awake to pause on battery.";
    if (f.choice === "off") return "You turned keep awake off.";
    return `You set the ${WORDS.computer} to stay awake ${f.choice === "run" ? "while a run is working" : f.choice === "hour" ? "for 1 hour" : "until you turn it off"}.`;
  },
  keep_awake_ended: (p) => {
    const f = fields(p);
    const why = { hour_over: "the hour was over", low_battery: "the battery was low", app_gone: "Studio was closed", kill_switch: "you stopped everything" }[String(f.why)];
    return `Keep awake ended${why === undefined ? "" : `: ${why}`}.${f.back_to === "run" ? " It is back to while a run is working." : ""}`;
  },
  keep_awake_held: () => `Studio started to keep the ${WORDS.computer} awake.`,
  keep_awake_released: () => `Studio stopped keeping the ${WORDS.computer} awake.`,
  // D303: the owner's minutes before a process looks stuck: `{after_min}` (null: back to the default).
  stuck_process_set: (p) => {
    const n = fields(p).after_min;
    return typeof n === "number" ? `You set a process to look stuck after ${n} minutes.` : "You set the minutes before a process looks stuck back to the default.";
  },
  run_stall_started: (p) => `Run${withText(reader(p)("parent_run_id"), " ")} went still: no lane working, nothing starting or running for it, and no card pending.`,
  run_stall_ended: (p) => {
    const g = reader(p);
    return `Run${withText(g("parent_run_id"), " ")} moved again${paren(g("why"))}.`;
  },
  run_stall: (p) => {
    const f = fields(p);
    const g = reader(p);
    const minutes = typeof f.quiet_minutes === "number" && Number.isFinite(f.quiet_minutes) ? ` for ${f.quiet_minutes} min` : "";
    return `Run${withText(g("parent_run_id"), " ")} stood still${minutes} with nothing coming, so the kernel asked you in Approvals${typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? ` (#${f.approval_id})` : ""}.`;
  },
  run_stall_settled: (p) => {
    const f = fields(p);
    const card = typeof f.approval_id === "number" && Number.isFinite(f.approval_id) ? `card #${f.approval_id}` : "a stalled-run card";
    if (f.outcome === "woke") return `On your yes to ${card}, the kernel queued a resume of the run's coordinator.`;
    if (f.outcome === "left") return `You left the run of ${card} as it was.`;
    if (f.outcome === "withdrawn") return `The run of ${card} moved again, so the card was withdrawn.`;
    // D103: a coordinator wake of the run came after the card asked "nothing coming".
    if (f.outcome === "wake_came") return `A resume of the run's coordinator came after ${card} asked, so the card was withdrawn.`;
    return `On your yes to ${card}, nothing was queued: the run is closed or a resume of it is already waiting.`;
  },
  // D69: Loomwright's resumer answered "resumed" for a merged wave, but a block (the kill switch, Manual mode, the
  // owner's Stop) landed first: `{lane_run, parent_run_id, checkout, why, lines}`. The merge wakes again once it clears.
  coordinator_wake_unlaunched: (p) => {
    const g = reader(p);
    return `Loomwright let the kernel resume run ${g("parent_run_id") ?? ""} after a merged wave, but it started nothing (${g("why") ?? "blocked"}); the merge wakes the run again once that clears.`;
  },
  // D82: a coordinator's start could not write its run link: `{checkout, error}`. The lane watch links a resume on its next pass.
  coordinator_link_failed: (p, r) => {
    const g = reader(p);
    return `${sessionNo(r)} started as a run's coordinator, but its link to the run could not be written${withText(g("error"), ": ")}; the lane watch links it on its next pass.`;
  },
  // D162: the owner set (or removed) the repeat-wake limit: `{times}`.
  wake_stop_set: (p) => {
    const t = fields(p).times;
    return typeof t === "number" ? `You set the repeat-wake limit: a key that wakes a run's coordinator ${t} times with the run unchanged stops waking it.` : "You removed the repeat-wake limit.";
  },
  // D162: the owner's limit held a wake: `{lane_run, parent_run_id, key, owner, wakes, times, states, notified}`.
  coordinator_wake_stopped: (p) => {
    const g = reader(p);
    return `The kernel did not wake run ${g("parent_run_id") ?? ""}'s coordinator for "${g("key") ?? "a key"}" again: it had woken it ${g("wakes") ?? "several"} times with the lanes unchanged, your limit. A lane or wave change re-arms it.`;
  },
  // D161: the owner set (or unset) the usage checks: `{checks}`.
  usage_checks_set: (p) => (fields(p).checks === null ? "You turned the usage checks off; none runs." : "You set the usage checks (config/usage-checks.json)."),
  // D161: a usage check opened an alert: `{alert, rule, key}`. It stops nothing.
  usage_alert_opened: (p) => {
    const g = reader(p);
    return `A usage check (${g("rule") ?? "a rule"}) found unusual use and opened an alert; nothing was stopped.`;
  },
  // D161: an alert cleared: `{alert, by}` (owner_dismissed, owner_muted or cause_stopped).
  usage_alert_cleared: (p) => {
    const by = reader(p)("by");
    return `An unusual-use alert cleared: ${by === "owner_dismissed" ? "you dismissed it" : by === "owner_muted" ? "you muted its rule" : "its cause stopped"}.`;
  },
  coordinator_wake_cleared: (p) => {
    const f = fields(p);
    const g = reader(p);
    const keys = Array.isArray(f.keys) ? f.keys.filter((k): k is string => typeof k === "string") : [];
    return `The lanes${withText(g("parent_run_id"), " of run ")} moved on from ${keys.length === 0 ? "an earlier state" : keys.join(", ")}, so the same state can wake its coordinator again.`;
  },
  // D81: the kernel's own command policy refused calls of the run's coordinator session, which ended with its lanes
  // unchanged; a later kernel process re-armed the spent wake keys once: `{lane_run, parent_run_id, session, denials,
  // keys, kernel_started_at}`. The wake itself, or its block, is its own `coordinator_wake` record.
  coordinator_wake_rearmed: (p) => {
    const f = fields(p);
    const g = reader(p);
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : []);
    const keys = strings(f.keys);
    const denials = strings(f.denials);
    const session = typeof f.session === "number" && Number.isFinite(f.session) ? `session ${f.session}` : "a session";
    return `The kernel's command policy had refused calls of ${session}${withText(g("parent_run_id"), " of run ")}${denials.length === 0 ? "" : ` (${denials.join(", ")})`}, and its lanes did not move; this kernel started later, so ${keys.length === 0 ? "the same state" : keys.join(", ")} can wake the coordinator once more.`;
  },
  // D180: Loomwright's resumer held a merged wave or per-PR lane because a question to the owner was open; the kernel
  // keeps the merge and sends it to the run's coordinator once the question clears, once: `{lane_run, parent_run_id,
  // checkout, keys, pr, lines}`.
  coordinator_wake_held: (p) => {
    const f = fields(p);
    const g = reader(p);
    const keys = Array.isArray(f.keys) ? f.keys.filter((k): k is string => typeof k === "string") : [];
    const run = g("parent_run_id");
    return `Loomwright held the resume of ${run === undefined ? "a run" : `run ${run}`} after ${keys.length === 0 ? "a merge" : keys.join(", ")} because a question to you was open; the kernel keeps it and tells the run's coordinator once the question is answered.`;
  },
  // D180: a kept merge whose lane was already closed out (removed, abandoned, or no longer listed) is dropped:
  // `{lane_run, parent_run_id, keys, why: "closed_out"}`. Nothing more is sent for it.
  coordinator_wake_held_released: (p) => {
    const f = fields(p);
    const g = reader(p);
    const keys = Array.isArray(f.keys) ? f.keys.filter((k): k is string => typeof k === "string") : [];
    return `The kernel dropped a kept merge${keys.length === 0 ? "" : ` (${keys.join(", ")})`}${withText(g("parent_run_id"), " of run ")}: its lane was already closed out, so there is nothing left to tell the coordinator.`;
  },
  // D182: why a kept merge was not sent to the coordinator on a pass, recorded once per change of reason: `{lane_run,
  // parent_run_id, keys, why}`, `why` the kernel's own words with pids and times taken out.
  coordinator_wake_held_blocked: (p) => {
    const f = fields(p);
    const g = reader(p);
    const keys = Array.isArray(f.keys) ? f.keys.filter((k): k is string => typeof k === "string") : [];
    return `The kernel still keeps ${keys.length === 0 ? "a merge" : keys.join(", ")}${withText(g("parent_run_id"), " of run ")} and has not told the coordinator yet${withText(g("why"), ": ")}.`;
  },
  // Loomwright's auto-resume scan, run by the kernel because the plugin's own hook skips under host mode
  // (`kernel/src/loomwright/auto-resume.ts`): `{checkout, parent_run_ids, trigger, installed, lines}`, each line
  // Loomwright's own `auto-resume: …`; and a scan that could not run or end cleanly, `{…, why}`.
  loomwright_auto_resume: (p) => {
    const f = fields(p);
    const g = reader(p);
    const lines = Array.isArray(f.lines) ? f.lines.map(plain).filter((l): l is string => l !== undefined) : [];
    const when = g("trigger") === "install" ? `after Loomwright ${g("installed") ?? ""} was installed` : "on its timer";
    const runs = Array.isArray(f.parent_run_ids) ? f.parent_run_ids.map(plain).filter((r): r is string => r !== undefined).join(", ") : "";
    return `The kernel ran Loomwright's auto-resume ${when}${withText(runs === "" ? undefined : runs, " for run ")}: ${lines.length === 0 ? "nothing to report" : lines.join("; ")}.`;
  },
  loomwright_auto_resume_failed: (p) => {
    const g = reader(p);
    return `Loomwright's auto-resume scan did not complete${withText(g("checkout"), " in ")}: ${g("why") ?? "no reason recorded"}.`;
  },
  // 27b: the owner's Retire on a Parked run card (`kernel/src/automate/retired-runs.ts`): `{checkout, run_id, items}`,
  // and since 28c `loomwright: {abandoned, close: {outcome, …}}` (absent on older records).
  automate_run_retired: (p) => {
    const f = fields(p);
    const count = Array.isArray(f.items) ? f.items.length : undefined;
    const items = count === undefined ? "" : ` (${count} ${count === 1 ? "item" : "items"})`;
    const outcome = fields(fields(f.loomwright).close).outcome;
    const lw =
      outcome === "done"
        ? " Loomwright closed its run file."
        : outcome === "parked" || outcome === "failed" || outcome === "unsupported"
          ? ` Loomwright did not close its run file (${outcome}).`
          : "";
    return `You retired run ${plain(f.run_id) ?? "a run"}${items}: it is no longer listed, and no later handover carries its items.${lw}`;
  },
  // D293: a queued run's turn came and some of its items were done or in another run (`kernel/src/loomwright/plan-turn.ts`).
  automate_run_items_left_out: (p) => {
    const f = fields(p);
    const n = Array.isArray(f.left_out) ? f.left_out.length : 0;
    return `Queued run${withText(plain(f.queue_id), " ")} left out ${n} ${n === 1 ? "item" : "items"} at its turn: done, or in another run by then.`;
  },
  // D170: the owner's page /automate start read a live run (`kernel/src/loomwright/actions.ts`): `{action_run, run_id,
  // joined, items, added, reason}`. Joined: Loomwright's queue add took `added`; not: the start queued behind it, `reason`.
  automate_run_join: (p) => {
    const f = fields(p);
    const run = plain(f.run_id);
    // `already` wins over `joined`: an all-already record is never shown as an add, whatever its joined flag says.
    if (f.already === true) return `Your /automate start added nothing: all its open items were already in the running run${withText(run, " ")}.`;
    if (f.joined === true) {
      const n = Array.isArray(f.added) ? f.added.length : undefined;
      const what = n === undefined ? "its items" : `${n} ${n === 1 ? "item" : "items"}`;
      return `Your /automate start added ${what} to the running run${withText(run, " ")} through Loomwright's queue add.`;
    }
    // D183: an add with no answer (or a busy run lock) is tried again; these are the tries' own records.
    if (f.retry === "pending") return `Your /automate start's items aren't in the running run${withText(run, " ")} yet: Loomwright's add gave no answer, so Studio tries again.`;
    if (f.retry === "spent") return `Studio stopped trying to add your /automate start's items to the running run${withText(run, " ")}; its run waits its turn behind it.`;
    if (f.retry === "ended") return `The running run${withText(run, " ")} ended before Studio could add your /automate start's items, so its run starts on its own.`;
    return `Your /automate start couldn't join the running run${withText(run, " ")}, so it was queued behind it${withText(plain(f.reason), ": ")}.`;
  },
  // lq1 (D55): the owner's run queue (`kernel/src/automate/run-queue.ts`): the limit `{runs_at_once}` (null: unset),
  // a move `{queue_id, from, to}` and a removal `{queue_id, reason, agent, kind, checkout}`.
  automate_run_limit_set: (p) => {
    const n = fields(p).runs_at_once;
    return typeof n === "number" ? `You set the run queue to ${n} ${n === 1 ? "run" : "runs"} at once across repos.` : "You cleared the run queue's limit: runs start one at a time.";
  },
  automate_run_moved: (p) => {
    const f = fields(p);
    return `You moved queued run ${plain(f.queue_id) ?? "a run"} to position ${plain(f.to) ?? "?"} in the run queue.`;
  },
  automate_run_dequeued: (p) => {
    const f = fields(p);
    // D183: a queued run whose items joined the live run on a later try is taken off by the kernel, not the owner.
    if (f.reason === "joined_live_run") return `Queued run ${plain(f.queue_id) ?? "a run"} left the run queue: its items joined the running run instead.`;
    return `You removed queued run ${plain(f.queue_id) ?? "a run"} from the run queue; it will not start.`;
  },
  // lq2 (D56): the owner's write of a project's Manager slot (`kernel/src/loomwright/project-crew.ts`): `{workspace_id, manager}`.
  loomwright_manager_set: (p, r) => {
    const f = fields(p);
    const manager = plain(f.manager);
    return manager === undefined
      ? `You cleared the Manager of Loomwright project ${plain(f.workspace_id) ?? "?"}.`
      : `You made ${r.agent(manager)} the Manager of Loomwright project ${plain(f.workspace_id) ?? "?"}: the project's page runs are its runs.`;
  },
  // 27b: a handover handed a retired run's ticket over again (`recordHandedAgain`): `{checkout, items}`.
  automate_retired_item_handed_again: (p) => {
    const f = fields(p);
    const count = Array.isArray(f.items) ? f.items.length : undefined;
    const items = count === undefined ? "tickets" : `${count} ${count === 1 ? "ticket" : "tickets"}`;
    return `A handover handed ${items} of a retired run over again; later handovers carry them while their playbook still lists them.`;
  },
  // 23s: the owner's Discard attempt on a Parked run card (`kernel/src/gui/discard-attempt.ts`): `{checkout, run_id,
  // branch: [{name, outcome}], remote_deleted, remote: {name, outcome}, approvals, leftovers: [{id, outcome}], findings}`.
  automate_attempt_discarded: (p) => {
    const f = fields(p);
    const named = (value: unknown, key: string): { name: string; done: boolean }[] =>
      Array.isArray(value)
        ? (value as unknown[]).map(fields).flatMap((e) => {
            const name = plain(e[key]);
            return name === undefined ? [] : [{ name, done: e.outcome === "done" }];
          })
        : [];
    const parts: string[] = [];
    const branches = named(f.branch, "name");
    const deleted = listed(branches.filter((b) => b.done).map((b) => b.name));
    const kept = listed(branches.filter((b) => !b.done).map((b) => b.name));
    if (deleted !== undefined) parts.push(`deleted branch ${deleted}`);
    if (kept !== undefined) parts.push(`could not delete branch ${kept}`);
    const remote = fields(f.remote);
    const remoteName = plain(remote.name);
    if (remoteName !== undefined) {
      parts.push(typeof f.remote_deleted === "string" ? `deleted ${remoteName} on origin` : remote.outcome === "skipped" ? `kept ${remoteName} on origin` : `could not delete ${remoteName} on origin`);
    }
    const approvals = Array.isArray(f.approvals) ? (f.approvals as unknown[]).filter((n) => typeof n === "number" && Number.isFinite(n)) : [];
    if (approvals.length > 0) parts.push(`withdrew ${approvals.length === 1 ? "approval" : "approvals"} ${listed(approvals) ?? ""}`.trim());
    const leftovers = named(f.leftovers, "id");
    const cleared = leftovers.filter((l) => l.done).length;
    if (cleared > 0) parts.push(`cleared ${cleared} Loomwright ${cleared === 1 ? "leftover" : "leftovers"}`);
    if (leftovers.length > cleared) parts.push(`${leftovers.length - cleared} Loomwright ${leftovers.length - cleared === 1 ? "leftover was" : "leftovers were"} not cleared`);
    const findings = Array.isArray(f.findings) ? (f.findings as unknown[]).filter((x) => typeof x === "string").length : 0;
    if (findings > 0) parts.push(`filed ${findings} Loomwright ${findings === 1 ? "finding" : "findings"}`);
    return `You discarded the attempt of run ${plain(f.run_id) ?? "a run"}: ${parts.length === 0 ? "nothing was left to remove" : parts.join("; ")}.`;
  },
  // 23s: a Loomwright finding the Discard filed under the data dir (`fileFinding`): `{path, run_id, checkout, kind}`.
  loomwright_finding_filed: (p) => {
    const g = reader(p);
    return `The kernel filed a Loomwright finding${withText(g("run_id"), " for run ")}${withText(words(g("kind")), ": ")}${paren(g("path"))}. Nothing was sent anywhere.`;
  },
  // lc-2: a cockpit action run's command session started (`loomwright/actions.ts`): `{source, run_id, workspace_id, action}`.
  loomwright_action_started: (p) => {
    const g = reader(p);
    return `A Loomwright cockpit action${withText(g("action"), " ")} started${withText(g("run_id"), " as run ")}${withText(g("workspace_id"), " in workspace ")}.`;
  },
  // lc-2: that run ended, from its session's end: `{source, run_id, status}`.
  loomwright_action_ended: (p) => {
    const g = reader(p);
    return `A Loomwright cockpit action run${withText(g("run_id"), " ")} ended${withText(words(g("status")), ": ")}.`;
  },
  // D150: your decision on a card a cockpit action run's session raised went to that run, not Wright's chat:
  // `{approval_id, run_id, decision}`.
  loomwright_action_relayed: (p) => {
    const g = reader(p);
    return `Your decision${withText(words(g("decision")), " (")}${g("decision") === undefined ? "" : ")"} on approval card${withText(g("approval_id"), " ")} went to the Loomwright cockpit action run${withText(g("run_id"), " ")} that asked for it.`;
  },
  // D150: a new run took up that approved card, continuing the run that asked: `{approval_id, from_run, run_id}`.
  loomwright_action_continued: (p) => {
    const g = reader(p);
    return `Loomwright cockpit action run${withText(g("run_id"), " ")} took up approved card${withText(g("approval_id"), " ")}, continuing run${withText(g("from_run"), " ")}.`;
  },
  // D259: a step you approved in a requirements conversation began or stopped waiting for its project: `{approval_id, waits}`.
  requirement_relay_waits: (p) => {
    const step = `The requirements step you approved${withText(reader(p)("approval_id"), " on card ")}`;
    return fields(p).waits === true ? `${step} waits for other work in the project to finish, then starts by itself.` : `${step} no longer starts by itself: it goes on with your next message there.`;
  },
  // D287: your press for a model's view of how Loomwright is doing: `{id, model, by}`, then `{id, status, outcome}`.
  doing_ask_started: (p) => `You asked ${reader(p)("model") ?? "a model"} for its view of how Loomwright is doing.`,
  doing_ask_ended: (p) => {
    const status = reader(p)("status");
    if (status === "done") return "A model gave its view of how Loomwright is doing.";
    return status === "stopped" ? "You stopped a model that was looking at how Loomwright is doing." : "A model's view of how Loomwright is doing ended without an answer.";
  },
  auth_provider_chosen: (p) => {
    const g = reader(p);
    return `You chose ${g("to") ?? "an auth provider"} for every session${withText(g("from"), " (was ")}${g("from") === undefined ? "" : ")"}.`;
  },
  auth_api_key_set: () => `You stored an API key in the ${WORDS.keyStore}.`,
  auth_provider_switch_withdrawn: (p) => {
    const g = reader(p);
    return `You kept ${g("kept") ?? "the auth provider in use"}: the pending switch${withText(g("withdrawn"), " to ")} was withdrawn.`;
  },
  auth_provider_restart_deferred: (p) => {
    const g = reader(p);
    return `The kernel did not restart for ${g("to") ?? "the new auth provider"}: a session started meanwhile, so the choice applies at the next start.`;
  },
  // D120: the owner's standing answers to a routine question kind.
  standing_answer_set: (p) => {
    const g = reader(p);
    return `You made a standing answer${withText(g("kind"), " for ")}: Studio answers it ${g("answer") === undefined ? "the same way" : `"${g("answer")}"`}${g("playbook") === undefined ? " in this project" : " for this playbook"} until you undo it${withText(g("replaced"), " (it replaces standing answer ")}${g("replaced") === undefined ? "" : ")"}.`;
  },
  standing_answer_revoked: (p) => {
    const g = reader(p);
    return g("by") === "replaced"
      ? `${numbered("standing answer", g("id"))}${withText(g("kind"), " for ")} was replaced by a newer one.`
      : `You undid ${numbered("standing answer", g("id")).toLowerCase()}${withText(g("kind"), " for ")}: those questions come to you again.`;
  },
  standing_answer_applied: (p) => {
    const g = reader(p);
    return `Your standing answer${withText(listed(fields(p).kinds), " for ")} answered ${g("approval_id") === undefined ? "a question card" : `question card ${g("approval_id")}`}${withText(listed(fields(p).answers), ": ")}.`;
  },
  standing_answer_skipped: (p) => {
    const g = reader(p);
    return `Studio left ${g("approval_id") === undefined ? "a question card" : `question card ${g("approval_id")}`} for you: your standing answer did not apply${withText(g("reason"), " (")}${g("reason") === undefined ? "" : ")"}.`;
  },
  stop_all_completed: (p) => {
    const sessions = fields(p).sessions;
    const left = notStopped(fields(p));
    const but = left.length === 0 ? "" : `, but the kernel couldn't confirm that ${namesOf(left)} stopped`;
    return Array.isArray(sessions) ? `Stop all finished for ${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}${but}.` : `Stop all finished${but}.`;
  },
  stop_failed: (p, r) => `Stopping ${sessionNo(r).toLowerCase()} failed${withText(reader(p)("error"), ": ")}.`,
  stop_requested: (_p, r) => `${sessionNo(r)} asked to stop and left a handoff.`,
  task_created: (p, r) => {
    const g = reader(p);
    return `${taskNo(r)} was created${withText(g("title"), ": ")}${withText(g("state"), " · state ")}.`;
  },
  task_updated: (p, r) => {
    const g = reader(p);
    return `${taskNo(r)} was updated${withText(listed(fields(p).fields), ": ")}${withText(g("state"), " · state ")}.`;
  },
  tool_decision: (p) => {
    const g = reader(p);
    const verdict = g("decision") === "allow" ? "allowed" : g("decision") === "deny" ? "denied" : "decided";
    return `${g("tool") ?? "A tool call"} was ${verdict}${paren(words(g("reason")))}.`;
  },
  trigger_fired: (p, r) => {
    const g = reader(p);
    const items = amount(fields(p).items);
    return `Trigger${withText(g("trigger_id"), " ")} fired${forOf(playbookOf(p, r))}${items === undefined ? "" : ` · ${items} ${items === "1" ? "item" : "items"} found`}.`;
  },
  trigger_missed: (p) => {
    const g = reader(p);
    return `Trigger${withText(g("trigger_id"), " ")} did not fire: ${words(g("reason")) ?? "no reason recorded"}.`;
  },
  trigger_registered: (p) => {
    const g = reader(p);
    return `Trigger${withText(g("trigger_id"), " ")} was registered${paren(g("kind"))}${withText(g("text"), ": ")}.`;
  },
  trigger_removed: (p) => {
    const g = reader(p);
    return `Trigger${withText(g("trigger_id"), " ")} was removed${withText(g("by"), " by ")}${withText(g("text"), ": ")}.`;
  },
  trigger_toggled: (p) => {
    const g = reader(p);
    const enabled = fields(p).enabled;
    return `Trigger${withText(g("trigger_id"), " ")} was turned ${enabled === true ? "on" : enabled === false ? "off" : "on or off"}${withText(g("by"), " by ")}.`;
  },
  trigger_updated: (p) => {
    const g = reader(p);
    return `Trigger${withText(g("trigger_id"), " ")} was updated${paren(g("kind"))}.`;
  },
  // hk-1: `{old, new}`, each a number of days (`old` null when the window was the proposed default).
  usage_window_set: (p) => {
    const f = fields(p);
    const days = typeof f.new === "number" && Number.isInteger(f.new) ? String(f.new) : undefined;
    return days === undefined ? "The usage window was changed." : `The usage window was set to ${days} ${days === "1" ? "day" : "days"}.`;
  },
  wakeup_cancelled: (p) => {
    const g = reader(p);
    return `You cancelled wake-up${withText(g("wakeup_id"), " #")}${withText(g("reason"), ": ")}.`;
  },
  wakeup_scheduled: (p, r) => {
    const g = reader(p);
    return `Wake-up${withText(g("wakeup_id"), " #")} is due ${timeOf(fields(p).due_at, r) ?? "later"}${withText(g("reason"), ": ")}.`;
  },
  // D217: the owner let Wright see something more, on its card or in Settings: `{access, by, approval_id}`.
  wright_access_given: (p) => {
    const g = reader(p);
    return `You let Wright ${accessWords(g("access"))}, ${g("approval_id") === undefined ? "in Settings" : `on approval ${g("approval_id")}`}.`;
  },
  wright_access_taken_back: (p) => {
    const access = reader(p)("access");
    return access === "open_screens" ? "You stopped Wright opening screens." : `You took back Wright's view of ${accessWords(access).replace(/^see /, "")}.`;
  },
  // D219: `{place, message_id}`. The kernel asked; the window may have offered it as a button instead.
  screen_open_asked: (p) => {
    const open = placeHash(fields(p).place);
    return `Wright asked your window to open ${open === undefined ? "a screen" : placeText(open.place)}.`;
  },
  // D280: `{message, restarts}`.
  // D322: `{workspace, path, pr, published}`.
  requirement_marked_done: (p) => {
    const g = reader(p);
    return `You marked ${g("path") ?? "a requirement"} done${withText(g("pr"), ", with PR ")} as the evidence${fields(p).published === false ? "; it is not published yet" : ""}.`;
  },
  message_taken_back: (p) => `You took back a message to ${reader(p)("agent") ?? "an agent"} before its answer began.`,
  message_joined: (p) => `You added words to a request while Wright was on it, so Wright started again${nthTime(p)}.`,
  // D281: `{turn, restarts}`.
  requirement_joined: (p) => `You added words while the product owner was on your last ones, so it started again${nthTime(p)}.`,
  // wa-c: the kernel brought an unedited proposed tool list up to its current proposal (`upgradeProposedTools`): `{file, backup, added}`.
  wright_tool_policy_upgraded: (p) => {
    const f = fields(p);
    const count = Array.isArray(f.added) ? f.added.length : undefined;
    const tools = count === undefined ? "the proposed tools it lacked" : `${count} proposed ${count === 1 ? "tool" : "tools"}`;
    return `The kernel added ${tools} to Wright's tool list${withText(listed(f.added), ": ")}. The list was one the kernel proposed and nobody changed; a backup of the old file was kept${paren(fileName(f.backup))}.`;
  },
  // wa-c: the upgrade failed at a step and left the old file as it was: `{file, step, code}`.
  wright_tool_policy_upgrade_failed: (p) => {
    const g = reader(p);
    return `The kernel could not update Wright's tool list: ${stepFailed(g("step"))}${paren(g("code"))}. The file was left as it was, so Wright keeps its old list.`;
  },
  // wa-b: the kernel replaced an unedited past copy of Wright's role template with the current one (`upgradeWrightRole`): `{file, old_hash, backup}`.
  wright_role_upgraded: (p) => {
    const g = reader(p);
    return `The kernel replaced ${g("file") ?? "Wright's role file"} with the current role template. The old file was a copy of a past template that nobody changed; a backup of it was kept${paren(fileName(fields(p).backup))}.`;
  },
  // wa-b: the role upgrade failed at a step and left the old file as it was: `{file, step, code}`.
  wright_role_upgrade_failed: (p) => {
    const g = reader(p);
    return `The kernel could not update ${g("file") ?? "Wright's role file"}: ${stepFailed(g("step"))}${paren(g("code"))}. The file was left as it was.`;
  },
};

/** The sentence for an event of `kind`; an unknown kind (or a sentence that cannot read its payload) reads "{kind} · {NO_DESCRIPTION}". */
export function auditSentence(kind: string, payload: unknown, refs: SentenceRefs): string {
  const entry = Object.hasOwn(AUDIT_SENTENCES, kind) ? AUDIT_SENTENCES[kind] : undefined;
  if (entry !== undefined) {
    try {
      return entry(payload, refs).replace(/\s+/g, " ").trim();
    } catch {
      // A payload no sentence can read is no worse than a kind without one.
    }
  }
  return `${safe(kind)} · ${NO_DESCRIPTION}`;
}
