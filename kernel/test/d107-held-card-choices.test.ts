// D107: a kernel-held card's two answers are one table, and the approvals listing carries them, so the app draws the
// same buttons the gateway sends. Live case, card 202 (2026-12-16, the owner's studio.db, read only): the run-login
// card's action said "sign in to Claude again in Terminal, then Retry", while the app drew Allow once, Always for this
// playbook (disabled) and Deny, because nothing in `GET /approvals` named the card's answers.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  approvalView,
  decideApproval,
  DISK_CLEAN_CARD_SOURCE,
  getApproval,
  HEALTH_KILL_CARD_SOURCE,
  heldChoicesOf,
  KERNEL_HELD_CARD_SOURCE,
  KERNEL_HELD_CHOICES,
  LANE_QUESTION_CARD_SOURCE,
  LANE_WATCHDOG_CARD_SOURCE,
  LIMIT_STOP_CARD_SOURCE,
  listApprovals,
  MANAGER_ESCALATION_CARD_SOURCE,
  requestApproval,
  RUN_LOGIN_CARD_SOURCE,
  RUN_STALL_CARD_SOURCE,
  STEP_LOOP_CARD_SOURCE,
} from "../src/approvals/store.js";
import { approvalCard, cardKindOf } from "../src/gateway/cards.js";
import { OWNER_QUESTION_KIND, OWNER_QUESTION_TOOL } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";

const NOW = new Date("2026-12-16T03:04:48.173Z");
let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d107-"));
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const SOURCES = [HEALTH_KILL_CARD_SOURCE, DISK_CLEAN_CARD_SOURCE, KERNEL_HELD_CARD_SOURCE, LANE_WATCHDOG_CARD_SOURCE, LIMIT_STOP_CARD_SOURCE, RUN_STALL_CARD_SOURCE, STEP_LOOP_CARD_SOURCE, RUN_LOGIN_CARD_SOURCE, MANAGER_ESCALATION_CARD_SOURCE] as const;

function held(source: string, payload: Record<string, unknown> = {}): number {
  return requestApproval(store, { agent: "lw-manager", sessionId: null, action: `a ${source} card`, payload: { source, ...payload }, source: "tool", notify: false }, NOW).id;
}

describe("D107: a kernel-held card's answers", () => {
  it("card 202's shape: the listing carries Retry and Leave it while it is pending, and nothing once decided", () => {
    const id = requestApproval(
      store,
      {
        agent: "lw-manager",
        sessionId: null,
        action: "Loomwright runs' sign-in on this Mac has expired: sign in to Claude again in Terminal, then Retry",
        payload: { source: RUN_LOGIN_CARD_SOURCE, provider: "cli-login", session: 651, run_id: "automate-2026-12-09-005520", checkout: "/x", lane_run: 2, error: "OAuth session expired" },
        source: "tool",
        notify: false,
      },
      NOW,
    ).id;
    const listed = listApprovals(store).find((a) => a.id === id);
    expect(listed?.choices).toEqual([
      { label: "Retry", decision: "once" },
      { label: "Leave it", decision: "deny" },
    ]);
    decideApproval(store, { id, decision: "once", by: "owner" }, new Date(NOW.getTime() + 625_630));
    expect(approvalView(store, getApproval(store, id) as NonNullable<ReturnType<typeof getApproval>>).choices).toBeUndefined();
  });

  it("every kernel-held action source has two answers, once then deny, and the gateway's buttons are exactly them", () => {
    // D220: an email to send has its two answers too, but in Studio only; `integrations-email-send.test.ts` covers its card.
    // D304: so has changed setup, whose two words answer nothing outside its own card; `d304-setup-card.test.ts` covers it.
    // D319: so has the question about a browser task's model, whose yes needs a model; `browser-task-tool.test.ts` covers it.
    expect(Object.keys(KERNEL_HELD_CHOICES).sort()).toEqual([...SOURCES, "browser-model", "email-send", "setup-approval"].sort());
    for (const source of SOURCES) {
      const id = held(source);
      const view = listApprovals(store).find((a) => a.id === id);
      const choices = KERNEL_HELD_CHOICES[source];
      expect(choices?.map((c) => c.decision), source).toEqual(["once", "deny"]);
      expect(view?.choices, source).toEqual(choices);
      const card = approvalCard(store, id);
      expect(card?.shape, source).toBe("choices");
      expect(card !== undefined && card.shape === "choices" ? card.choices : undefined, source).toEqual(choices);
      expect(cardKindOf(view as NonNullable<typeof view>, "tool"), source).not.toBe("unknown");
    }
  });

  it("no choices on a session's approval, a question card, a lane question, or an unknown source", () => {
    store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at) VALUES (7, 'wright', 'running', '/x', ?)").run(NOW.toISOString());
    const session = requestApproval(store, { agent: "wright", sessionId: 7, action: "comment", payload: { source: RUN_LOGIN_CARD_SOURCE }, source: "tool", notify: false }, NOW).id;
    const question = held(KERNEL_HELD_CARD_SOURCE, { kind: OWNER_QUESTION_KIND, tool: OWNER_QUESTION_TOOL, questions: [{ question: "Which?", header: "Pick", options: [{ label: "A", description: "" }, { label: "B", description: "" }], multiSelect: false }] });
    const lane = held(LANE_QUESTION_CARD_SOURCE);
    const other = held("something-else");
    const byId = new Map(listApprovals(store).map((a) => [a.id, a]));
    for (const id of [session, question, lane, other]) {
      expect(byId.get(id)?.choices, String(id)).toBeUndefined();
      expect(heldChoicesOf(getApproval(store, id) as NonNullable<ReturnType<typeof getApproval>>), String(id)).toBeUndefined();
    }
  });
});
