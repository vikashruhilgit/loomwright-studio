// D120: the project's standing answers in Manager and questions: every "always answer <kind> with <option>" the owner made from
// a question card, how often each has answered and when, and Undo. Undone and replaced ones stay listed (greyed) so the
// owner can see what answered past cards. Nothing is made standing here: that starts from a card (Approvals), where
// the owner sees the question and its options. Every value is untrusted text, rendered as React text.
import { useState } from "react";
import type { StandingAnswer, StandingAnswerResponse, StandingAnswersResponse } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { replyProblem, send, usePolledRead } from "./cockpit-api";
import { timeText } from "./model";
import { About, Note, ReadNote } from "./parts";
import type { TabProps } from "./ProjectTabs";

export function StandingAnswers({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const { read, reload } = usePolledRead(
    `settings-standing:${workspace}`,
    () => send<StandingAnswersResponse>(api, { method: "GET", path: "/standing-answers", query: { workspace_id: String(workspace) } }),
    () => false,
    pollMs,
  );
  const [busy, setBusy] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const list = read.lastOk;
  if (list === undefined) {
    const latest = read.latest;
    return <ReadNote testId="loomwright-settings-standing-state" latest={latest} reading="Reading the standing answers…" failed="The standing answers can't be read" route="GET /standing-answers" shape="rows" count={2} />;
  }
  const live = list.standing_answers.filter((s) => s.revoked_at === null);
  const past = list.standing_answers.filter((s) => s.revoked_at !== null);
  const undo = async (s: StandingAnswer): Promise<void> => {
    setBusy(s.id);
    setProblem(null);
    const reply = await send<StandingAnswerResponse>(api, { method: "POST", path: "/standing-answers/:id/revoke", params: { id: s.id } });
    setBusy(null);
    if (reply.kind !== "ok") setProblem(reply.kind === "refused" ? safe(reply.message ?? reply.error) : replyProblem("POST /standing-answers/:id/revoke", reply));
    reload();
  };
  return (
    <div data-testid="loomwright-settings-standing">
      {live.length === 0 ? (
        <p data-testid="loomwright-settings-standing-none">No standing answers: every question goes to the Manager or to you.</p>
      ) : (
        <ul className="loomwright-list" data-testid="loomwright-settings-standing-live">
          {live.map((s) => (
            <li key={s.id} data-testid="loomwright-settings-standing-row">
              <span className="loomwright-mono">{safe(s.kind)}</span>
              {` → “${safe(s.answer)}”${s.playbook === null ? "" : ` (playbook #${s.playbook} only)`} · answered ${s.applied} ${s.applied === 1 ? "card" : "cards"}${s.last_applied_at === null ? "" : `, last ${timeText(s.last_applied_at)}`} · set ${timeText(s.set_at)} `}
              <Button size="row" variant="ghost" loading={busy === s.id} onClick={() => void undo(s)} data-testid="loomwright-settings-standing-undo">
                Undo
              </Button>
            </li>
          ))}
        </ul>
      )}
      {problem === null ? null : <Note testId="loomwright-settings-standing-problem">{`Nothing changed: ${problem}`}</Note>}
      {past.length === 0 ? null : (
        <details>
          <summary className="loomwright-quiet">{`Undone or replaced (${past.length})`}</summary>
          <ul className="loomwright-list loomwright-quiet">
            {past.map((s) => (
              <li key={s.id}>{`${safe(s.kind)} → “${safe(s.answer)}” · answered ${s.applied} · ${s.revoked_by === "replaced" ? "replaced" : "undone"} ${timeText(s.revoked_at ?? "")}`}</li>
            ))}
          </ul>
        </details>
      )}
      <About>
        <p>
          Studio answers each kind listed here with your answer, before the Manager is asked, on every card of this project (or only one playbook's runs). Options that stop, drop, discard, waive or dismiss work, and the ones Loomwright marks yours alone, are never standing. Make one from a question card in Approvals ("Always answer … this way").
        </p>
      </About>
    </div>
  );
}
