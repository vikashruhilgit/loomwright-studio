// Question cards and the help on them, for the "Help me decide" tests and pictures (test-only: imported by
// `HelpMeDecide.test.tsx` and `e2e/help-me-decide.spec.ts`, never by the app). The words are card 276's, a real one.
import type { Approval, CardAdvice, CardAdvicePick, CardCheckResult, CardHelp } from "../../api/contract";

export const HELP_CARD = 276;
export const HELP_OPTIONS = ["Fix none (follow-up all)", "Fix all listed on this PR", "Fix selected on this PR"] as const;
export const HELP_QUESTION =
  'PR #1266 is open and its review pass ended READY, but Phase 4.5 left 3 findings unfixed. Fix them now on this PR? 1. "False denial when the project dir is a git submodule checkout" (HIGH). 2. "Pin row 14 (AC13) is green on its own mutant" (BLOCKING). 3. "needs your ruling: Gate-configuration lens" (HIGH). To fix only some, pick Fix selected and put their numbers in a note.';
const SAYS = [
  "Fix nothing now. All three become follow-up work for later.",
  "Fix all three now, including undoing the safety-check change.",
  "Fix only the ones you name now. The rest become follow-ups.",
];
const options = HELP_OPTIONS.map((label, i) => ({ label, says: SAYS[i] as string }));
export const SELECTED: CardAdvicePick = { label: HELP_OPTIONS[2], note: "1, 2", findings: [1, 2] };
export const NONE_NOW: CardAdvicePick = { label: HELP_OPTIONS[0] };

export const helpAdvice: CardAdvice = {
  approval_id: HELP_CARD,
  by: "manager",
  manager: "lw-manager",
  session: 970,
  summary: "Lane L7's pull request passed review, but the review left three problems open. Two are real bugs worth fixing now. The third is a change to Loomwright's own safety checks that only you can approve.",
  questions: [{ question: HELP_QUESTION, options, recommended: SELECTED }],
  reason: "Problems 1 and 2 are real bugs. Problem 3 is the safety-check change this pull request exists to make, so leave it as it is.",
  rulings: ["This choice leaves finding 3 as it is. Loomwright asks you to rule on it, so picking it is your ruling."],
  one_click: { ok: true },
  at: "2026-12-21T15:59:00.000Z",
};

export function helpCard(over: Partial<Approval> = {}): Approval {
  return {
    id: HELP_CARD,
    requesting_agent: "lw-manager",
    requesting_session: null,
    action: "Lane L7 asks: AUT-DISMISS",
    payload: {
      kind: "owner_question",
      tool: "AskUserQuestion",
      source: "lane-question",
      lane: "L7",
      lane_run: 3,
      parent_run_id: "automate-2026-12-17-202218",
      tool_use_id: "toolu_01G9pAF96zksQrw19cqmbXv4",
      questions: [{ header: "AUT-DISMISS", multiSelect: false, question: HELP_QUESTION, options: HELP_OPTIONS.map((label) => ({ label, description: "" })) }],
    },
    requested_at: "2026-12-21T15:56:27.065Z",
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
    advice: helpAdvice,
    ...over,
  };
}

export function helpResult(over: Partial<CardCheckResult> = {}): CardCheckResult {
  return {
    asks: "The review of lane L7's pull request left three problems open. You choose which are fixed before it merges.",
    questions: [{ question: HELP_QUESTION, options, recommended: SELECTED }],
    checked: [
      { claim: "Problem 1 is a real bug", result: "true", found: "A project inside a git submodule has a .git file, not a folder, and the guard only accepts a folder.", source: "loomwright/scripts/guard-backstop.sh:88", decides: true },
      { claim: "Problem 2 blocks the merge", result: "partly", found: "The test for that branch is missing, but nothing in the merge gate reads it.", source: "loomwright/scripts/test-guard-backstop.sh:140", decides: true },
      { claim: "Problem 3 was already approved", result: "false", found: "No ruling on it is recorded in the run's state.", source: ".supervisor/automate/automate-2026-12-17-202218.md:412", decides: false },
    ],
    not_confirmed: [],
    why: "Problem 1 would refuse every write in a submodule project, and problem 2 is a missing test. Both fit in one fix pass.",
    would_change: "If no project here uses submodules, fixing nothing now would be as good.",
    rulings: ["Picking this leaves problem 3 as it is, and Loomwright counts that as your ruling."],
    one_click: { ok: true },
    ...over,
  };
}

export function cardHelp(now: number, check: Partial<CardHelp["check"]> = {}, over: Partial<CardHelp> = {}): CardHelp {
  const at = (ms: number): string => new Date(now + ms).toISOString();
  return {
    card: HELP_CARD,
    pending: true,
    asked_at: at(-4 * 60_000 - 5_000),
    lane: "L7",
    check: { id: 1, status: "done", outcome: "recorded", session: 990, started_at: at(-98_000), ended_at: at(-60_000), result: helpResult(), compare: { agree: true, differs: null }, tokens: 30_412, out_of_date: null, ...check },
    steps: [],
    hold: { until: at(14 * 60_000), minutes: 15, manager_waits: true },
    kept: false,
    manager_may_answer: true,
    ...over,
  };
}
