// D194: the bar under the Requirements tab's To do list while items are ticked: how many, what one press does, and the
// press. The kernel says beforehand whether the running run takes items (`start` in `GET …/requirements`, decided by the
// same rule as the start itself), so the button names what will happen: "Add to the current run" or "Start a run". The
// start is the project's own page start (`PageStart.tsx`) naming the ticked files instead of a plan doc; its mode,
// approval card, refusals and answers are the same, and the kernel checks every item again.
import { useEffect, useId, useRef } from "react";
import type { StartOutlook } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { type StartContext, StartNote, StartOptionFields, StartOutcome, useStart, useStartOptions } from "./PageStart";
import { itemCount } from "./requirement-groups";

/** What one press does with `n` ticked items, and whether the running run's limit leaves room. `limit`: the owner's own, for a new run. */
export function pickedWords(n: number, start: StartOutlook, limit: number | null): string {
  if (start.how === "join") {
    if (start.limit === null || start.room === null) return `${n === 1 ? "It starts" : "They start"} in the current run as lanes free up.`;
    const { limit: most, room } = start;
    const over = n - room;
    if (over <= 0) return `The run's limit is ${itemCount(most)}, which leaves room for ${room} more.${over === 0 ? ` ${n === 1 ? "This one just fits." : "These just fit."}` : ""}`;
    if (room === 0) return `The run is at its limit of ${itemCount(most)}, so it takes ${n === 1 ? "this one" : "these"} but won't start ${n === 1 ? "it" : "them"} unless the limit is raised.`;
    return `The run's limit is ${itemCount(most)}, which leaves room for ${room}. It takes all ${n}, but won't start ${over} of them unless the limit is raised.`;
  }
  const all = limit !== null && limit < n ? `Your limit lets the new run work through ${limit} of these ${n}.` : n === 1 ? "A new run works on it." : `A new run works through all ${n}.`;
  return start.how === "wait" ? `${start.why} ${all}` : all;
}

const NEW_RUN: StartOutlook = { how: "new", run_id: null, limit: null, room: null, why: null };

export function PickedBar({ ctx, picked, start: outlook, onClear, onTaken }: { readonly ctx: StartContext; readonly picked: readonly string[]; readonly start: StartOutlook | null | undefined; readonly onClear: () => void; readonly onTaken: () => void }) {
  const start = outlook ?? NEW_RUN;
  const joins = start.how === "join";
  const n = picked.length;
  const key = `${ctx.workspace}:picked`;
  const { busy, shown, start: send, clear } = useStart(ctx, key);
  const options = useStartOptions(ctx, key, n > 1);
  const { checked } = options;
  const whyId = useId();
  const taken = useRef(onTaken);
  taken.current = onTaken;
  // The items are on their way (a run took them, one is queued, or a card asks): the ticks have done their work.
  const settled = shown !== null && shown.kind !== "problem" && shown.kind !== "manual";
  useEffect(() => {
    if (settled) taken.current();
  }, [settled]);
  if (n === 0 && shown === null && !busy) return null;
  const why = ctx.blocked ?? (outlook === null ? "Studio can't read this project's Loomwright, so nothing can start." : !joins && "problems" in checked ? "Fix the run options first." : null);
  const press = (): void => {
    // A running run keeps its own options, so a start that joins sends none: a different one would stop it joining.
    if (joins) void send({ args: [], items: picked });
    else if ("args" in checked) void send({ args: checked.args, items: picked });
  };
  const limit = "args" in checked && options.flags.limit.trim() !== "" ? Number(options.flags.limit) : null;
  return (
    <div className="lw-req-dock" role="group" aria-label="Ticked items" data-testid="lw-req-dock" data-how={start.how}>
      {n === 0 ? null : (
        <div className="lw-req-dock-row">
          <div className="lw-req-dock-text">
            <strong data-testid="lw-req-dock-count">{`${itemCount(n)} ticked`}</strong>
            <p id={whyId} className="loomwright-quiet" data-testid="lw-req-dock-words">
              {why !== null && ctx.blocked === null ? why : `${pickedWords(n, start, limit)}${ctx.mode === "ask" ? " You approve it on a card first." : ""}`}
            </p>
            {ctx.blocked === null ? null : <StartNote ctx={ctx} />}
          </div>
          <div className="lw-req-dock-actions">
            <Button variant="ghost" onClick={onClear} disabled={busy}>
              Clear
            </Button>
            {joins ? null : (
              <Button variant="ghost" aria-expanded={options.open} onClick={() => options.setOpen(!options.open)} data-testid="lw-req-dock-options">
                {options.open ? "Hide options" : "Options"}
              </Button>
            )}
            <Button variant="primary" loading={busy} disabled={why !== null} aria-describedby={whyId} onClick={press} data-testid="lw-req-dock-start">
              {joins ? "Add to the current run" : "Start a run"}
            </Button>
          </div>
        </div>
      )}
      {n > 0 && !joins && options.open ? <StartOptionFields options={options} limitHint="Items this run processes. Empty: every one you ticked." /> : null}
      {n === 0 && busy ? <p className="loomwright-quiet">Adding the items…</p> : null}
      {shown === null ? null : (
        <div className="lw-req-dock-row" data-testid="lw-req-dock-outcome">
          <StartOutcome shown={shown} queue={ctx.queue} />
          <Button size="row" variant="ghost" onClick={clear}>
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}
