// D119: "Lanes at once, all runs", the owner's machine-wide lane limit, on the Loomwright overview beside "Runs at once"
// (one machine setting, like D55's: no project has its own). `GET|PUT /automate/lane-limit`; the write is the owner's
// (the kernel refuses a kernel-started session). Unset is no limit, and nothing ships set. The kernel keeps the limit
// through Loomwright's own lane hold: a lane that would start past it is held, and released when a slot comes free.
// This lists each held lane with its run and Loomwright's recorded reason. Every kernel string renders as React text.
import { useState } from "react";
import type { LaneLimitResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { readLaneLimit, setLaneLimit, usePolledRead } from "./cockpit-api";
import { Note, ReadNote, SettingRow } from "./parts";
import { useOwnerDraft, wholeOrEmpty } from "./ProjectSettings";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** D139: the row's status: what is in effect, and the lanes the kernel last saw running (the box shows the number). */
export function laneLimitLine(view: LaneLimitResponse): string {
  const seen = view.seen;
  const flight = seen === null ? "" : seen.in_flight === null ? "The lanes running now can't be read." : `${seen.in_flight} ${seen.in_flight === 1 ? "lane is" : "lanes are"} running now.`;
  if (view.limit.state === "invalid") return `The lane limit file can't be read, so no lane is held for it.${flight === "" ? "" : ` ${flight}`}`;
  if (view.limit.state === "set") return flight === "" ? "The lanes running now aren't read yet." : flight;
  return `No limit.${flight === "" ? "" : ` ${flight}`}`;
}

/** The control's help: what it is, how it is kept, and what it is not. */
export const LANE_LIMIT_HELP =
  "How many lanes of parallel runs may work at the same time on this machine, across all your runs and projects. A lane counts while it works or waits on an answer; a parked lane doesn't. When the lanes are full, a lane about to start is held by Loomwright and starts when a lane finishes. It is not --parallel (lanes inside one run), which each run still sets.";

export function LaneLimit({ api, pollMs }: { readonly api: StudioBridge; readonly pollMs: number }) {
  const polled = usePolledRead("machine-lane-limit", () => readLaneLimit(api), () => false, pollMs);
  const { read, reload } = polled;
  const view = read.lastOk;
  const box = useOwnerDraft<string>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const about = (max: number) => (
    <>
      <p data-testid="loomwright-lane-limit-help">{LANE_LIMIT_HELP}</p>
      <p>{`1 to ${max}; empty is no limit.`}</p>
    </>
  );
  if (view === undefined) {
    const latest = read.latest;
    return (
      <SettingRow id="lane-limit" title="Lanes at once" testId="loomwright-lane-limit" status={<ReadNote testId="loomwright-lane-limit-state" latest={latest} reading="Reading the lane limit…" failed="The lane limit can't be read" route="GET /automate/lane-limit" />} about={about(32)} />
    );
  }
  const max = view.max;
  const stored = view.limit.lanes_at_once === null ? "" : String(view.limit.lanes_at_once);
  const text = box.draft ?? stored;
  const value = wholeOrEmpty(text, 1, max);
  // One test for "a change that can be saved", on the parsed number, so "05" beside a stored 5 is no change (D139:
  // Save shows exactly when it would do something, never shown and disabled).
  const changed = value !== undefined && value !== view.limit.lanes_at_once && !box.settling;
  const save = async (): Promise<void> => {
    if (value === undefined) return;
    setBusy(true);
    setProblem(null);
    const reply = await setLaneLimit(api, { lanes_at_once: value });
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save the lane limit", request: "PUT /automate/lane-limit", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    else box.saved();
    reload();
  };
  const held = view.seen?.held ?? [];
  return (
    <SettingRow
      id="lane-limit"
      title="Lanes at once"
      testId="loomwright-lane-limit"
      state={view.limit.state}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-lane-limit-now">
          {laneLimitLine(view)}
        </p>
      }
      control={
        <form className="loomwright-setting-form" onSubmit={(e) => { e.preventDefault(); if (changed) void save(); }}>
          <TextField label="Lanes at once" inputMode="numeric" placeholder="No limit" value={text} error={value === undefined ? `A whole number from 1 to ${max}, or empty.` : undefined} onChange={(e) => box.edit(e.target.value)} data-testid="loomwright-lane-limit-input" />
        </form>
      }
      actionShown={changed || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!changed} onClick={() => void save()} aria-label="Save lane limit" data-testid="loomwright-lane-limit-save">
          Save
        </Button>
      }
      about={about(max)}
    >
      {held.length === 0 ? null : (
        <ul className="loomwright-items" aria-label="Lanes waiting for a slot" data-testid="loomwright-lane-limit-held">
          {held.map((h) => (
            <li key={`${h.lane_run}:${h.lane}`} data-testid="loomwright-lane-limit-held-lane" data-lane={h.lane}>
              {`${safe(h.lane)} of ${safe(h.parent_run_id)} waits for a lane slot: ${safe(h.reason)}${h.since === null ? "" : ` (since ${safe(h.since)})`}. It starts when a lane finishes.`}
            </li>
          ))}
        </ul>
      )}
      {(view.seen?.unread ?? []).length === 0 ? null : (
        <Note testId="loomwright-lane-limit-unread">{`Some runs' holds can't be read: ${(view.seen?.unread ?? []).map((u) => safe(u)).join("; ")}.`}</Note>
      )}
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-lane-limit-problem" />
    </SettingRow>
  );
}
