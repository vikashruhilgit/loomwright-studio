// D294: what Loomwright's two reviewers did on one item's PR, folded inside the item's box on a run's page. One read
// answers for every PR of the run. The folded line, the sentence and every figure are Loomwright's own
// (`reviewer-scores-by-pr`); a figure it doesn't have is a word, never 0, and nothing here scores.
import type { LoomwrightPrReviewer, LoomwrightPrReviewers, LoomwrightPrReviewersResponse } from "../../api/contract";
import { countText } from "../../components/format";
import { useKept } from "../../shell/navigation";
import type { Read } from "../schedules/model";
import { safe } from "../settings/model";
import type { TabProps } from "./ProjectTabs";
import { readPrReviewers, usePolledRead } from "./cockpit-api";
import { versionsText } from "./doing-model";
import { sumText } from "./doing-parts-model";
import { Fold, ReadNote } from "./parts";
import { runUnfinished } from "./runs-model";
import type { Run } from "./runs-model";

/** The report takes this many PRs in one call (`kernel/src/loomwright/pr-reviewers.ts`). */
export const MAX_REVIEWER_PRS = 100;
const LIVE_READ_MS = 60_000;
const DONE_READ_MS = 10 * 60_000;

export type ReviewersRead = Read<LoomwrightPrReviewersResponse>;

/** The PRs of a run's items, each once: a wave PR carries several items, so its reviewers are not one item's. */
export const reviewedPrs = (run: Pick<Run, "items">): readonly number[] => [...new Set(run.items.flatMap((i) => i.prs.filter((p) => p.kind === "item").map((p) => p.number)))];

/** One read for all of a run's PRs, while the run is open on the page. */
export function useRunReviewers(api: TabProps["api"], workspace: number, run: Run): ReviewersRead {
  const prs = reviewedPrs(run).slice(0, MAX_REVIEWER_PRS).join(",");
  return usePolledRead<LoomwrightPrReviewersResponse>(prs === "" ? "" : `pr-reviewers:${workspace}:${prs}`, () => readPrReviewers(api, workspace, prs), (body) => runUnfinished(run) || body.state === "kill_switch", LIVE_READ_MS, DONE_READ_MS).read;
}

/** The folded line: Loomwright's own words for this PR, or why there are none. */
export function foldedText(read: ReviewersRead, pr: number): string {
  const body = read.lastOk;
  if (body === undefined) return read.latest === undefined ? "Reading…" : "Can't be read";
  if (body.state === "no_report") return "Needs a newer Loomwright";
  if (body.state === "kill_switch") return "Not read, the kill switch is on";
  if (body.state === "failed") return "Can't be read";
  const row = body.prs.find((p) => p.pr === pr);
  return row === undefined ? "Not read" : safe(row.line ?? "Not known");
}

const said = (n: number | null): string => (n === null ? "Not known" : countText(n));
const timeOf = (s: number): string => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`);
const capital = (word: string): string => word.replace(/^./, (c) => c.toUpperCase());
const nameOf = (r: LoomwrightPrReviewer): string => [...new Set(r.providers.flatMap((p) => (p.provider === null ? [] : [capital(safe(p.provider))])))].join(", ") || "Not known";

function ReviewersTable({ row }: { readonly row: LoomwrightPrReviewers }) {
  return (
    <div className="lw-reviewers-wrap">
      <table className="lw-reviewers">
        <thead>
          <tr>
            {["Reviewer", "Raised", "Held up", "Rejected", "Fixed", "Only this one", "Tokens", "Time"].map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {row.reviewers.map((r, i) => (
            <tr key={i}>
              <th scope="row">
                <strong>{nameOf(r)}</strong>
                <span className="loomwright-quiet">{`${capital(safe(r.role))}, ${said(r.rounds_ran)} of ${said(row.rounds)} ${row.rounds === 1 ? "round" : "rounds"}`}</span>
              </th>
              {r.rounds_ran === 0 ? (
                <td colSpan={7} className="loomwright-quiet">
                  Did not run
                </td>
              ) : (
                <>
                  <td>{said(r.raised)}</td>
                  <td>
                    {said(r.survived)}
                    {r.not_checked === null || r.not_checked === 0 ? null : <span className="loomwright-quiet">{`${r.not_checked} not checked`}</span>}
                  </td>
                  <td>{said(r.refuted)}</td>
                  <td>{said(r.fixed)}</td>
                  <td>{said(r.only_this)}</td>
                  <td>{sumText(r.tokens, countText)}</td>
                  <td>{sumText(r.seconds, timeOf)}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Opened({ read, pr }: { readonly read: ReviewersRead; readonly pr: number }) {
  const body = read.lastOk;
  if (body === undefined) return <ReadNote testId="loomwright-item-reviewers-state" latest={read.latest} reading="Reading this PR's reviewers…" failed="This PR's reviewers can't be read" route="GET /loomwright/workspaces/:id/pr-reviewers" of={String(pr)} />;
  if (body.state === "no_report") return <p>{`${versionsText([body.plugin_version])} has no report for this. Update Loomwright to get it.`}</p>;
  if (body.state === "kill_switch") return <p>Studio starts nothing while the kill switch is on. This is read again after you release it.</p>;
  if (body.state === "failed") return <p>{`Loomwright's report failed: ${safe(body.reason ?? "no reason given").replace(/\.$/, "")}.`}</p>;
  const row = body.prs.find((p) => p.pr === pr);
  if (row === undefined) return <p>{body.prs.length >= MAX_REVIEWER_PRS ? `Studio reads the first ${MAX_REVIEWER_PRS} PRs of a run, and this one comes after them.` : "Loomwright's report did not answer for this PR."}</p>;
  return (
    <>
      {row.reviewers.length === 0 ? null : <ReviewersTable row={row} />}
      {row.text === null ? null : <p>{safe(row.text)}</p>}
      {row.reviewers.length === 0 ? null : <p className="loomwright-quiet">Held up means the other reviewer did not reject it. It is not proof that the problem was real.</p>}
    </>
  );
}

/** One PR's reviewers, folded until the owner opens it. It stays as they left it while the page reads again. */
export function ItemReviewers({ read, workspace, pr, only }: { readonly read: ReviewersRead; readonly workspace: number; readonly pr: number; readonly only: boolean }) {
  const [open, setOpen] = useKept(`pr-reviewers:${workspace}:${pr}`, false);
  return (
    <Fold title={only ? "Reviewers:" : `Reviewers of PR #${pr}:`} note={foldedText(read, pr)} open={open} onToggle={setOpen} testId="loomwright-item-reviewers">
      {open ? <Opened read={read} pr={pr} /> : null}
    </Fold>
  );
}
