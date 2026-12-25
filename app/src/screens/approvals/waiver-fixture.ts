// A lane's AUT-WAIVE card and advice that recommends the waiver, for the tests and pictures (test-only: imported by
// `waiver.test.tsx`, the chat tests and `e2e/waiver-note.spec.ts`, never by the app). The gate's words are Loomwright's.
import type { Approval, CardAdvice, CardAdvicePick } from "../../api/contract";
import { cardHelp, helpResult } from "./help-fixture";

export const WAIVER_CARD = 373;
export const WAIVE = "Waive this step";
export const KEEP = "Keep parked";
export const WAIVE_QUESTION =
  "The validation gate held this PR back: V3 Running system was not run. It cannot run before merge. Waive this running-system step (merge, then validate)? Your answer note is recorded verbatim as the waiver words.";
export const SUGGESTED = "This check needs the deployed app, so I will run it right after the merge.";

const options = [
  { label: WAIVE, says: "The pull request can merge, and the check is run afterwards." },
  { label: KEEP, says: "The pull request waits until someone runs the check." },
];
export const waivePick: CardAdvicePick = { label: WAIVE, note: SUGGESTED };
const REFUSED = { ok: false, why: `"${WAIVE}" stops, drops, discards, abandons, deletes, dismisses or waives, so you pick it yourself` } as const;

export function waiverAdvice(pick: CardAdvicePick | null = waivePick): CardAdvice {
  return {
    approval_id: WAIVER_CARD,
    by: "manager",
    manager: "lw-manager",
    session: 1200,
    summary: "Lane L34's pull request is ready, but one check can only run on the deployed app. You decide if it may merge first.",
    questions: [{ question: WAIVE_QUESTION, options, recommended: pick }],
    reason: "Nothing short of the deployed app can run this check.",
    rulings: [],
    one_click: REFUSED,
    at: "2026-12-25T09:02:00.000Z",
  };
}

export function waiverCard(over: Partial<Approval> = {}): Approval {
  return {
    id: WAIVER_CARD,
    requesting_agent: "lw-manager",
    requesting_session: null,
    action: "Lane L34 asks: AUT-WAIVE",
    payload: {
      kind: "owner_question",
      tool: "AskUserQuestion",
      source: "lane-question",
      lane: "L34",
      lane_run: 3,
      parent_run_id: "automate-2026-12-17-202218",
      tool_use_id: "toolu_01WaiveL34",
      questions: [{ header: "AUT-WAIVE", multiSelect: false, question: WAIVE_QUESTION, options: [WAIVE, KEEP].map((label) => ({ label, description: "" })) }],
    },
    requested_at: "2026-12-25T09:00:00.000Z",
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
    ...over,
  };
}

/** "Help me decide" on that card, recommending `pick`. */
export function waiverHelp(now: number, pick: CardAdvicePick = waivePick) {
  const result = helpResult({
    asks: "One check for lane L34 can only run on the deployed app. You choose if the pull request may merge before it.",
    questions: [{ question: WAIVE_QUESTION, options, recommended: pick }],
    checked: [{ claim: "The check can't run before the merge", result: "true", found: "It opens the deployed app, and only a merge deploys it.", source: ".supervisor/requirements/l34.md:41", decides: true }],
    why: "Nothing before the merge can run it, and every other check passed.",
    would_change: "If the app could be deployed from this branch, run the check there first.",
    rulings: [],
    one_click: REFUSED,
  });
  return cardHelp(now, { result, compare: null }, { card: WAIVER_CARD, lane: "L34" });
}
