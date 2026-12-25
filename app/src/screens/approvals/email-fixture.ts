// An email card as the kernel files it (`kernel/src/integrations/email/send.ts`), for tests. Every value is invented.
import type { Approval } from "../../api/contract";

export const EMAIL = {
  from: "owner@example.test",
  to: ["maya@example.org"],
  cc: ["accounts@example.org"],
  bcc: [] as readonly string[],
  subject: "Re: Invoice 1182",
  body: "Hi Maya,\n\nThanks for the reminder. Invoice 1182 is approved and will be paid on Friday, 2 January.\n\nCould you send a corrected copy with the new address on it? The one we have still shows the old office.\n\nBest,\nSam",
  html: "",
  url: "https://mail.google.com/mail/#drafts/r-812",
};

const CHOICES: Readonly<Record<string, readonly [string, string]>> = { send: ["Send", "Don't send"], service: ["Allow once", "Deny"], unknown: ["It was sent", "It wasn't. Ask me again"] };

export function emailApproval(id = 412, payload: Readonly<Record<string, unknown>> = {}, overrides: Partial<Approval> = {}): Approval {
  const stage = typeof payload.stage === "string" ? payload.stage : "send";
  const [once, deny] = CHOICES[stage] as readonly [string, string];
  return {
    id,
    requesting_agent: "wright",
    requesting_session: null,
    action: "send an email",
    payload: { source: "email-send", stage: "send", mailbox: "owner@example.test", draft_id: "r-812", asked_session: 7, email: EMAIL, ...payload },
    requested_at: "2026-12-26T09:12:00.000Z",
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
    choices: [
      { label: once, decision: "once" },
      { label: deny, decision: "deny" },
    ],
    ...overrides,
  };
}

/** Gmail's own question, in the shape its guide gives. */
export const QUESTION = { title: "Approve sending this email", message: "Loomwright Studio wants to send an email to **maya@example.org** and accounts@example.org.", allow: "Allow once", deny: "Deny" };

export function decidedEmail(outcome: NonNullable<Approval["email_send"]>["outcome"], text: string, over: Partial<Approval> = {}): Approval {
  const no = outcome === "denied";
  return emailApproval(412, {}, { status: no ? "denied" : "approved", decision: no ? "deny" : "once", decided_by: "owner", decided_at: "2026-12-26T09:14:00.000Z", email_send: { outcome, text, at: "2026-12-26T09:14:02.000Z" }, ...over });
}
