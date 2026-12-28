// D120: the project's standing answers in Manager and questions: every "always answer <kind> with <option>" the owner made from
// a question card, how often each has answered and when, and Undo. Undone and replaced ones stay listed (greyed) so the
// owner can see what answered past cards. Nothing is made standing here: that starts from a card (Approvals), where
// the owner sees the question and its options. Every value is untrusted text, rendered as React text.
import { type ReactNode, useState } from "react";
import type { StandingAnswer, StandingAnswerResponse, StandingAnswersResponse } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { send, usePolledRead } from "./cockpit-api";
import { timeText } from "./model";
import { About, OldRead, Unread } from "./parts";
import type { TabProps } from "./ProjectTabs";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** `words`: Loomwright's own words for each kind of question, by its code. */
export function StandingAnswers({ api, workspace, pollMs, words = {} }: Pick<TabProps, "api" | "workspace" | "pollMs"> & { readonly words?: Readonly<Record<string, string>> | undefined }) {
  const polled = usePolledRead(
    `settings-standing:${workspace}`,
    () => send<StandingAnswersResponse>(api, { method: "GET", path: "/standing-answers", query: { workspace_id: String(workspace) } }),
    () => false,
    pollMs,
  );
  const { read, reload } = polled;
  const [busy, setBusy] = useState<number | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const list = read.lastOk;
  if (list === undefined) return <Unread testId="loomwright-settings-standing-state" polled={polled} reading="Reading the standing answers…" failed="Can't read the standing answers. Some may still be in use." route="GET /standing-answers" shape="rows" count={2} />;
  const kindOf = (kind: string): ReactNode => {
    const said = Object.prototype.hasOwnProperty.call(words, kind) ? words[kind] : undefined;
    const code = <span className="loomwright-mono loomwright-kind-code">{safe(kind)}</span>;
    return said === undefined || said === "" ? code : <>{safe(said)} {code}</>;
  };
  const live = list.standing_answers.filter((s) => s.revoked_at === null);
  const past = list.standing_answers.filter((s) => s.revoked_at !== null);
  const undo = async (s: StandingAnswer): Promise<void> => {
    setBusy(s.id);
    setProblem(null);
    const reply = await send<StandingAnswerResponse>(api, { method: "POST", path: "/standing-answers/:id/revoke", params: { id: s.id } });
    setBusy(null);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Revoke a standing answer", request: "POST /standing-answers/:id/revoke", undone: "nothing was changed", check: "Look at the list before you press it again." }));
    reload();
  };
  return (
    <div data-testid="loomwright-settings-standing">
      {live.length === 0 ? (
        <p data-testid="loomwright-settings-standing-none">No standing answers. Every question goes to the Manager or to you.</p>
      ) : (
        <ul className="loomwright-list" data-testid="loomwright-settings-standing-live">
          {live.map((s) => (
            <li key={s.id} data-testid="loomwright-settings-standing-row">
              {kindOf(s.kind)}
              {` → “${safe(s.answer)}”${s.playbook === null ? "" : ` (playbook #${s.playbook} only)`} · answered ${s.applied} ${s.applied === 1 ? "card" : "cards"}${s.last_applied_at === null ? "" : `, last ${timeText(s.last_applied_at)}`} · set ${timeText(s.set_at)} `}
              <Button size="row" variant="ghost" loading={busy === s.id} onClick={() => void undo(s)} data-testid="loomwright-settings-standing-undo">
                Undo
              </Button>
            </li>
          ))}
        </ul>
      )}
      <OldRead testId="loomwright-settings-standing-old" route="GET /standing-answers" polled={polled} />
      <FailureText failure={problem} className="loomwright-note" testId="loomwright-settings-standing-problem" />
      {past.length === 0 ? null : (
        <details>
          <summary className="loomwright-quiet">{`Undone or replaced (${past.length})`}</summary>
          <ul className="loomwright-list loomwright-quiet">
            {past.map((s) => (
              <li key={s.id}>{kindOf(s.kind)}{` → “${safe(s.answer)}” · answered ${s.applied} · ${s.revoked_by === "replaced" ? "replaced" : "undone"} ${timeText(s.revoked_at ?? "")}`}</li>
            ))}
          </ul>
        </details>
      )}
      <p className="loomwright-quiet">{"To add one, choose “Always answer this way” on a question in Approvals."}</p>
      <About>
        <p>
          Studio answers each kind listed here with your answer, before the Manager is asked, on every card of this project (or only one playbook's runs). Options that stop, drop, discard, waive or dismiss work, and the ones Loomwright marks yours alone, are never standing.
        </p>
      </About>
    </div>
  );
}
