// D327: what happens at a playbook's tokens a day, under that row. The kernel keeps the choice beside the playbook, so
// picking one makes no new version and turns nothing off.
import { useEffect, useState } from "react";
import type { StudioBridge, TokenLimitChoice, TokenLimitsResponse } from "../../api/contract";
import { AtLimit } from "../../components/AtLimit/AtLimit";
import { send } from "../budget/useUsage";
import { replyFailed } from "../schedules/model";

export function PlaybookAtLimit({ api, id, number }: { readonly api: StudioBridge; readonly id: number; readonly number: number | null }) {
  const [choice, setChoice] = useState<TokenLimitChoice | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let here = true;
    void api.request<TokenLimitsResponse>({ method: "GET", path: "/budget/limits" }).then((reply) => {
      if (here && reply.ok) setChoice(reply.body.limits.find((l) => l.scope === "playbook" && l.key === String(id))?.choice ?? undefined);
    }, () => undefined);
    return () => {
      here = false;
    };
  }, [api, id, number]);
  if (number === null) return <span className="pb-hint">No number yet. Studio learns it from the first 5 times.</span>;
  // Not read yet, or a kernel from before it: no choice is shown rather than a guess.
  if (choice === undefined) return null;
  const pick = async (next: TokenLimitChoice): Promise<void> => {
    setBusy(true);
    const saved = await send(api, { method: "PUT", path: "/budget/limits/choice", body: { scope: "playbook", key: String(id), choice: next } });
    setBusy(false);
    setProblem(saved.kind === "ok" ? undefined : replyFailed(saved, { action: "Choose what happens at a token limit", request: "PUT /budget/limits/choice", undone: "nothing was changed", check: "Look at the choice again." }).text);
    if (saved.kind === "ok") setChoice(next);
  };
  return (
    <>
      <AtLimit value={choice} onPick={(next) => void pick(next)} disabled={busy} />
      {problem === undefined ? null : (
        <p className="pb-field-refusal" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}
