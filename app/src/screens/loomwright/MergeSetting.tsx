// D119, D203: who merges this project's PRs, Loomwright's per-repo automation-profile key `merge`. Every Loomwright run
// of the project reads it itself (a page run, a parallel run, a playbook run): Studio passes no flag and never merges.
// The value is Loomwright's, read through its cockpit report and saved through its cockpit action on the owner's Save
// (`GET|PUT /loomwright/workspaces/:id/merge-mode`; the kernel refuses a kernel-started session).
//
// The three choices are in full view, and under them what will merge by itself and what waits for the owner, for the
// choice on screen, so what a choice does is read before it is saved. The lists say what Loomwright's merge check does
// (its trusted-merge conditions and, for lanes, `_lanes_auto_merge`): `never` refuses even a run's own merge option, a
// wave's one PR is never merged by it, and a lane reads the value once, at lane-create. A fact Studio hasn't read (how
// lanes open PRs, the path list) is said as not known, never as a default. An install that doesn't answer the key shows
// why and no choice. Every kernel string renders as React text only.
import { type ReactNode, useId, useState } from "react";
import type { MergeModeResponse, MergeModeValue, MergeModeView, PathListView, StudioBridge, WaveModeView } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { useKept } from "../../shell/navigation";
import { safe } from "../settings/model";
import { type PolledRead, readMergeMode, setMergeMode, usePolledRead } from "./cockpit-api";
import { AboutToggle, type Choice, ChoiceList, Note, OldRead, Unread } from "./parts";
import { repoLine } from "./WaveSetting";
import { useOwnerDraft } from "./ProjectSettings";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

const TITLE = "Who merges a PR";

const CHOICES: readonly Choice<MergeModeValue>[] = Object.freeze([
  { value: "auto", title: "Loomwright merges when everything is green", detail: "Each PR is checked first. If one check fails, that PR waits for you." },
  { value: "ask", title: "Loomwright gets each PR ready and I merge it", detail: "This is Loomwright's own default." },
  { value: "never", title: "I merge every PR by hand", detail: "Loomwright refuses to merge, even for a run started with its own merge option." },
]);

/**
 * When the setting reaches what is already running: Loomwright reads `merge` at a run's next item, but a lane reads it
 * once, at lane-create, into its `lane.json` (`auto_merge`), so a lane created before a Save keeps its old value.
 */
const LANES_KEEP = "A lane already running keeps what it started with.";

/** What else decides what merges, as far as Studio has read it. */
export interface MergeFacts {
  /** How lanes open their PRs: one each, or one for the wave. */
  readonly lanes: "each" | "wave" | "unknown";
  /** How many paths the owner's list holds; 0 is no list, so Loomwright's own check decides. */
  readonly paths: number | "unknown";
}

export function mergeFacts(wave: WaveModeView | undefined, risk: PathListView | undefined): MergeFacts {
  return {
    lanes: wave?.state !== "available" ? "unknown" : wave.value === "on" ? "wave" : "each",
    paths: risk?.state === "available" ? risk.value.length : risk?.state === "undeclared" ? 0 : "unknown",
  };
}

const about = (repo: string | null) => (
  <>
    <p>Studio itself never merges. Loomwright does, through its one merge check. If you told Loomwright to trust a branch with no protection on GitHub, that one condition is left out.</p>
    <p>An ordinary run reads this at its next item. A lane reads it once, when it is created.</p>
    <p>{"A run's own file can say “mode: safe” while its lanes still merge by themselves. The lanes follow this setting, not that line."}</p>
    {repoLine(repo)}
  </>
);

/** What Loomwright merges by itself under `value`; null when it merges nothing. */
function MergesItself({ facts }: { readonly facts: MergeFacts }) {
  return (
    <div data-testid="loomwright-settings-merge-itself">
      <h4>Merges by itself</h4>
      <ul>
        <li>
          <strong>A PR from an ordinary run</strong>
        </li>
        {facts.lanes === "each" ? (
          <li>
            <strong>{"Each lane's own PR"}</strong>
          </li>
        ) : null}
        <li>{"Only when Loomwright's whole merge check passes. That includes: every check on GitHub passed, the review ended clean with no open comments from people, the branch is up to date, and the branch it goes into is protected on GitHub."}</li>
      </ul>
    </div>
  );
}

function riskyPaths(paths: MergeFacts["paths"]): ReactNode {
  const protectedFiles = "or a protected file such as CLAUDE.md, a test setup or a GitHub workflow";
  if (paths === "unknown")
    return (
      <>
        <strong>A PR that changes a path on your list</strong>
        {`, which is not known here, ${protectedFiles}`}
      </>
    );
  if (paths === 0)
    return (
      <>
        <strong>{"A PR Loomwright's own check calls risky"}</strong>
        {`, ${protectedFiles}`}
      </>
    );
  return (
    <>
      <strong>{`A PR that changes ${paths === 1 ? "the one path" : `one of your ${paths} paths`} below`}</strong>
      {`, ${protectedFiles}`}
    </>
  );
}

function WaitsForYou({ value, facts }: { readonly value: MergeModeValue; readonly facts: MergeFacts }) {
  return (
    <div data-testid="loomwright-settings-merge-waits">
      <h4>Waits for you</h4>
      <ul>
        {value === "auto" ? (
          <>
            <li>{riskyPaths(facts.paths)}</li>
            {facts.lanes === "wave" ? (
              <li>
                <strong>{"The one PR that joins a wave's lanes"}</strong>, always
              </li>
            ) : null}
            <li>
              <strong>Any PR where one check fails</strong>
              {" or can't be read"}
            </li>
            {facts.lanes === "unknown" ? <li>{"How lanes open their PRs is not known here, so a lane's PR may merge by itself or wait."}</li> : null}
          </>
        ) : (
          <li>
            <strong>Every PR.</strong> Loomwright stops when it is ready and tells you.
          </li>
        )}
        {value === "ask" ? <li>{"One exception: a run you start yourself in a terminal with Loomwright's merge option can still merge."}</li> : null}
      </ul>
    </div>
  );
}

export const useMergeRead = (api: StudioBridge, workspace: number, pollMs: number): PolledRead<MergeModeResponse> =>
  usePolledRead(`settings-merge:${workspace}`, () => readMergeMode(api, workspace), (r) => r.merge.state === "reading", pollMs);

export function MergeSetting({ api, workspace, polled, facts }: { readonly api: StudioBridge; readonly workspace: number; readonly polled: PolledRead<MergeModeResponse>; readonly facts: MergeFacts }) {
  const { read, reload } = polled;
  const merge: MergeModeView | undefined = read.lastOk?.merge;
  const form = useOwnerDraft<MergeModeValue>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [open, setOpen] = useKept(`about:settings-merge:${workspace}`, false);
  const headId = useId();
  const aboutId = useId();
  const known = merge?.state === "available" ? merge : null;
  const shown = form.draft ?? known?.value ?? null;
  const dirty = known !== null && !form.settling && shown !== known.value;
  const save = async (value: MergeModeValue): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    const reply = await setMergeMode(api, workspace, { value });
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save how merging works", request: "PUT /loomwright/workspaces/:id/merge-mode", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    else if (reply.body.ok !== true) {
      setSaid(reply.body.awaiting_approval ? "Not saved yet: it waits for your approval in Approvals." : "Not saved: Loomwright didn't confirm it.");
    } else {
      setSaid(`Saved. An ordinary run follows it from its next item, and new lanes follow it. ${LANES_KEEP}`);
      form.saved();
    }
    reload();
  };
  return (
    <section className="loomwright-choice-card" aria-labelledby={headId} data-testid="loomwright-settings-merge" data-value={known?.value} data-source={known?.source}>
      <div className="loomwright-setting-head">
        <h3 id={headId} className="loomwright-setting-title">
          {TITLE}
        </h3>
        <AboutToggle open={open} controls={aboutId} onToggle={() => setOpen((o) => !o)} testId="loomwright-settings-merge-about" />
      </div>
      <div id={aboutId} className="loomwright-about-body loomwright-setting-about" hidden={!open}>
        {about(known?.repo ?? null)}
      </div>
      {merge === undefined || merge.state === "reading" ? (
        <Unread testId="loomwright-settings-merge-state" polled={polled} reading="Reading who merges this project's PRs…" failed="Can't read who merges this project's PRs, so don't assume they wait for you." route={"GET /loomwright/workspaces/:id/merge-mode"} />
      ) : merge.state === "absent" ? (
        <p className="loomwright-setting-now" data-testid="loomwright-settings-merge-why">
          {safe(merge.why)}{" "}
          <button type="button" className="loomwright-inline-action" onClick={() => void readMergeMode(api, workspace, true).then(() => reload())} data-testid="loomwright-settings-merge-refresh">
            Read it again
          </button>
        </p>
      ) : shown === null ? null : (
        <>
          <ChoiceList
            labelledBy={headId}
            choices={CHOICES}
            value={shown}
            disabled={busy}
            onPick={(next) => {
              form.edit(next, next === merge.value);
              setSaid(null);
              setProblem(null);
            }}
            testId="loomwright-settings-merge-value"
          />
          <OldRead testId="loomwright-settings-merge-old" route="GET /loomwright/workspaces/:id/merge-mode" polled={polled} />
          <div className="loomwright-outcomes" aria-live="polite">
            {shown === "auto" ? <MergesItself facts={facts} /> : null}
            <WaitsForYou value={shown} facts={facts} />
          </div>
          {merge.advisory === null ? null : <Note testId="loomwright-settings-merge-advisory">{`Loomwright: ${safe(merge.advisory)}`}</Note>}
          {dirty || busy ? (
            <div className="loomwright-save-bar">
              <span role="status" data-testid="loomwright-settings-merge-unsaved">{`Not saved yet. New lanes will follow it. ${LANES_KEEP}`}</span>
              <span className="loomwright-save-actions">
                <Button variant="ghost" disabled={busy} onClick={() => { form.undo(); setProblem(null); }} data-testid="loomwright-settings-merge-undo">
                  Undo
                </Button>
                <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => void save(shown)} aria-label="Save who merges a PR" data-testid="loomwright-settings-merge-save">
                  Save
                </Button>
              </span>
            </div>
          ) : null}
        </>
      )}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-merge-saved">
          {said}
        </p>
      )}
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-settings-merge-problem" />
    </section>
  );
}
