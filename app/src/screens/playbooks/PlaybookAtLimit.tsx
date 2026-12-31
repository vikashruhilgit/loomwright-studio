// D327: what happens at a playbook's tokens a day, under that row. The kernel keeps the choice beside the playbook, so
// picking one makes no new version and turns nothing off.
import { useEffect, useState } from "react";
import type { StudioBridge, TokenLimit, TokenLimitsResponse, TokenLimitChoice } from "../../api/contract";
import { AtLimit } from "../../components/AtLimit/AtLimit";
import { send } from "../budget/useUsage";
import { replyFailed } from "../schedules/model";

export function PlaybookAtLimit({ api, id, number }: { readonly api: StudioBridge; readonly id: number; readonly number: number | null }) {
  const [limit, setLimit] = useState<TokenLimit | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let here = true;
    void api.request<TokenLimitsResponse>({ method: "GET", path: "/budget/limits" }).then((reply) => {
      if (here && reply.ok) setLimit(reply.body.limits.find((l) => l.scope === "playbook" && l.key === String(id)));
    }, () => undefined);
    return () => {
      here = false;
    };
  }, [api, id, number]);
  // Not read yet, or a kernel from before it: nothing is shown rather than a guess.
  if (limit === undefined || limit.number !== number) return null;
  if (number === null) return <span className="pb-hint">{`No number yet. Studio learns it from the first ${limit.learns_from} times${limit.learned === 0 ? "" : ` (${limit.learned} so far)`}. Until then it doesn't stop at five times.`}</span>;
  const choice = limit.choice ?? "wait";
  const pick = async (next: TokenLimitChoice): Promise<void> => {
    setBusy(true);
    const saved = await send(api, { method: "PUT", path: "/budget/limits/choice", body: { scope: "playbook", key: String(id), choice: next } });
    setBusy(false);
    setProblem(saved.kind === "ok" ? undefined : replyFailed(saved, { action: "Choose what happens at a token limit", request: "PUT /budget/limits/choice", undone: "nothing was changed", check: "Look at the choice again." }).text);
    if (saved.kind === "ok") setLimit({ ...limit, choice: next });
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
