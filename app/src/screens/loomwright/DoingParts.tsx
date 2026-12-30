// The parts of "How Loomwright is doing" (D286) from Loomwright's newer reports. Each stands on its own: one that is still
// being read, failed, is switched off or that an older Loomwright doesn't have says so in its place, and the others show.
// Every part is by project, never added. `doing-parts-model.ts` has the words.
import { Fragment, type ReactNode, useId, useState } from "react";
import type { LoomwrightDoingMisses, LoomwrightDoingProject, LoomwrightDoingResponse, LoomwrightDoingReviewers, LoomwrightDoingRounds, LoomwrightDoingStep, LoomwrightDoingStepResponse, LoomwrightDoingSteps, LoomwrightDoingTrial, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { countText } from "../../components/format";
import { useKept } from "../../shell/navigation";
import { openExternalUrl } from "../integrations/actions";
import { safe } from "../settings/model";
import { readDoingStep, usePolledRead } from "./cockpit-api";
import { countOf, dayOf, monthText } from "./doing-model";
import {
  averageText,
  causeText,
  causesFrom,
  emptyText,
  happenedText,
  laterText,
  noFiguresText,
  noReviewersText,
  noTrialText,
  numberText,
  oldFiguresText,
  outcomeText,
  outcomesText,
  problemsText,
  reviewerName,
  roleText,
  ruleText,
  runTokensText,
  secondsText,
  stateText,
  stepAnswer,
  stepLine,
  stepName,
  sumText,
  timeOfStep,
  tokensOfStep,
  trialBadge,
  trialCounts,
  trialNeeds,
} from "./doing-parts-model";
import { Fold, ReadNote } from "./parts";
import { automateRunLink } from "./route";

interface PartProps {
  readonly view: LoomwrightDoingResponse;
  readonly shown: readonly LoomwrightDoingProject[];
  readonly names: ReadonlyMap<number, string>;
}
const nameIn = (names: PartProps["names"], id: number): string => names.get(id) ?? "A project";

/** The projects with figures, each with them, and the rest under the words that say why not (one line per wording). */
function split<T extends { readonly workspace_id: number }>({ shown }: Pick<PartProps, "shown">, parts: readonly T[], report: string, empty: (part: T) => string | null): { readonly have: readonly { readonly p: LoomwrightDoingProject; readonly part: T; readonly old: string | null }[]; readonly none: ReadonlyMap<string, readonly number[]> } {
  const have: { readonly p: LoomwrightDoingProject; readonly part: T; readonly old: string | null }[] = [];
  const none = new Map<string, readonly number[]>();
  for (const p of shown) {
    const part = parts.find((x) => x.workspace_id === p.workspace_id);
    const why = noFiguresText(p, report) ?? (part === undefined ? "Not read yet. Refresh reads it." : empty(part));
    if (why === null && part !== undefined) have.push({ p, part, old: oldFiguresText(p, report) });
    else none.set(why ?? "", [...(none.get(why ?? "") ?? []), p.workspace_id]);
  }
  return { have, none };
}

function Nothing({ none, names, one, testId }: { readonly none: ReadonlyMap<string, readonly number[]>; readonly names: PartProps["names"]; readonly one: boolean; readonly testId: string }) {
  if (none.size === 0) return null;
  return (
    <ul className="doing-nothing" data-testid={testId}>
      {[...none].map(([why, ids]) => (
        <li key={why} className="loomwright-quiet">
          {one ? why : `${ids.map((id) => nameIn(names, id)).join(", ")}: ${why}`}
        </li>
      ))}
    </ul>
  );
}

const Old = ({ text }: { readonly text: string | null }) => (text === null ? null : <span className="loomwright-quiet doing-old">{text}</span>);

function Facts({ facts }: { readonly facts: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="doing-facts">
      {facts.map(([term, value]) => (
        <Fragment key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

// ---- The path of a run ------------------------------------------------------------------------------------------------------

export function Steps({ api, ...at }: PartProps & { readonly api: StudioBridge }) {
  const id = useId();
  const { have, none } = split(at, at.view.steps, "run-steps", (s) => emptyText(s.status, "No runs on record yet.", s.error) ?? (s.steps.length === 0 || s.runs === 0 ? "No runs on record yet." : null));
  return (
    <section className="doing-steps" aria-labelledby={id} data-testid="doing-steps">
      <div className="doing-section-head">
        <h3 id={id}>The path of a run</h3>
        {have.length === 0 ? null : <p className="loomwright-quiet">Pick a step to see what is behind it.</p>}
      </div>
      {have.map(({ p, part, old }) => (
        <Path key={p.workspace_id} api={api} steps={part} name={at.shown.length === 1 ? null : nameIn(at.names, p.workspace_id)} old={old} />
      ))}
      <Nothing none={none} names={at.names} one={at.shown.length === 1} testId="doing-steps-none" />
    </section>
  );
}

function Path({ api, steps, name, old }: { readonly api: StudioBridge; readonly steps: LoomwrightDoingSteps; readonly name: string | null; readonly old: string | null }) {
  const id = useId();
  const [open, setOpen] = useKept<string | null>(`doing:step:${steps.workspace_id}`, null);
  const picked = steps.steps.find((s) => s.id === open);
  const now = new Date();
  return (
    <div className="doing-path" role="group" aria-label={name === null ? "Steps" : `Steps in ${name}`} data-testid="doing-path" data-id={steps.workspace_id}>
      <p className="doing-path-name">
        {name === null ? null : <strong>{name}</strong>}
        <span className="loomwright-quiet">{`${steps.runs === null ? "Runs not counted" : countOf(steps.runs, "run", "runs")}${steps.first === null || steps.last === null ? "" : `, ${dayOf(steps.first, now)} to ${dayOf(steps.last, now)}`}`}</span>
        <Old text={old} />
      </p>
      <ol>
        {steps.steps.map((s) => {
          const answer = stepAnswer(s.answer);
          return (
            <li key={s.id} data-tone={answer.tone} data-testid="doing-step" data-id={s.id}>
              <button type="button" aria-expanded={open === s.id} aria-controls={id} onClick={() => setOpen(open === s.id ? null : s.id)}>
                <strong>{stepName(s)}</strong>
                <span className="loomwright-quiet">{stepLine(s)}</span>
                <span className="doing-step-answer">{answer.text}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <div id={id} hidden={picked === undefined}>
        {picked === undefined ? null : <StepMore key={picked.id} api={api} steps={steps} step={picked} />}
      </div>
    </div>
  );
}

function StepMore({ api, steps, step }: { readonly api: StudioBridge; readonly steps: LoomwrightDoingSteps; readonly step: LoomwrightDoingStep }) {
  const answer = stepAnswer(step.answer);
  return (
    <div className="doing-card doing-step-more" data-testid="doing-step-more">
      <div className="doing-section-head">
        <h4>{step.name === null ? stepName(step) : safe(step.name)}</h4>
        <Badge tone={answer.tone}>{answer.text}</Badge>
      </div>
      {step.what_for === null ? null : <p>{safe(step.what_for)}</p>}
      <Facts
        facts={[
          ["Expected", <>{ruleText(step)}{steps.limits_chosen && step.rule !== null ? <span className="loomwright-quiet"> Loomwright chose this limit; it is not measured.</span> : null}</>],
          ["Runs", outcomesText(step.outcomes)],
          ["Repeated", happenedText(step.repeated)],
          ["Asked you", happenedText(step.asked)],
          ["Time", timeOfStep(step)],
          ["Tokens", tokensOfStep(step.tokens_context, step.tokens_output)],
        ]}
      />
      <StepRuns api={api} workspace={steps.workspace_id} step={step.id} />
    </div>
  );
}

const RUNS_SHOWN = 10;
const RULES: Readonly<Record<string, string>> = { met: "Yes", not_met: "No" };

function StepRuns({ api, workspace, step }: { readonly api: StudioBridge; readonly workspace: number; readonly step: string }) {
  const { read } = usePolledRead<LoomwrightDoingStepResponse>(`doing-step:${workspace}:${step}`, () => readDoingStep(api, workspace, step), () => false, 60_000, 60_000);
  const [all, setAll] = useState(false);
  const runs = read.lastOk?.runs;
  const now = new Date();
  if (runs === undefined) return <ReadNote testId="doing-step-runs-state" latest={read.latest} reading="Reading its runs…" failed="Its runs can't be read" route="GET /loomwright/doing/step" of={step} />;
  if (runs.length === 0) return <p className="loomwright-quiet">No run left a record of this step.</p>;
  return (
    <div className="doing-scroll">
      <table className="doing-table doing-step-runs" data-testid="doing-step-runs">
        <caption className="loomwright-quiet">The runs behind these figures, newest first</caption>
        <thead>
          <tr>
            <th scope="col">Run</th>
            <th scope="col">Date</th>
            <th scope="col">Result</th>
            <th scope="col">As expected</th>
            <th scope="col">Repeated</th>
            <th scope="col">Asked you</th>
            <th scope="col">Time</th>
            <th scope="col">Tokens</th>
          </tr>
        </thead>
        <tbody>
          {(all ? runs : runs.slice(0, RUNS_SHOWN)).map((r, i) => {
            const item = r.item === null ? "A run" : safe(r.item.split("/").pop() ?? r.item).replace(/\.md$/, "");
            // A lane's run is on the page of the run that started it.
            const page = r.run_id === null ? null : r.lane !== null && r.run_id.endsWith(`-${r.lane}`) ? r.run_id.slice(0, -r.lane.length - 1) : r.run_id;
            const { pr } = r;
            return (
              <tr key={`${r.run_id}:${r.item}:${i}`}>
                <th scope="row">
                  {page === null ? item : <a className="loomwright-link" href={automateRunLink(workspace, page)}>{item}</a>}
                  {pr === null ? null : (
                    <button type="button" className="loomwright-link doing-pr" title={safe(pr)} onClick={() => void openExternalUrl(api, pr)}>
                      {/\/pull\/(\d+)/.test(pr) ? `PR #${/\/pull\/(\d+)/.exec(pr)?.[1]}` : "PR"}
                    </button>
                  )}
                </th>
                <td>{r.picked_at === null ? "Not recorded" : dayOf(r.picked_at, now)}</td>
                <td>{outcomeText(r.outcome).replace(/^./, (c) => c.toUpperCase())}</td>
                <td>{Object.hasOwn(RULES, r.rule) ? RULES[r.rule] : "Not judged"}</td>
                <td>{numberText(r.repeats)}</td>
                <td>{numberText(r.asked)}</td>
                <td>{r.seconds === null ? "Not recorded" : secondsText(r.seconds)}</td>
                <td>{runTokensText(r)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {runs.length <= RUNS_SHOWN ? null : (
        <button type="button" className="loomwright-link" onClick={() => setAll(!all)}>
          {all ? "Show the newest only" : `Show all ${runs.length} runs`}
        </button>
      )}
    </div>
  );
}

// ---- What self-review missed --------------------------------------------------------------------------------------------------

export function Misses(at: PartProps) {
  const id = useId();
  const { have, none } = split(at, at.view.misses, "self-review-misses", (m) => emptyText(m.status, "No runs on record yet."));
  const days = have.find(({ part }) => part.after_merge_days !== null)?.part.after_merge_days ?? null;
  const more = have.filter(({ part }) => part.months.length > 0 || (part.escalated.runs ?? 0) > 0);
  return (
    <section aria-labelledby={id} data-testid="doing-misses">
      <div className="doing-section-head">
        <h3 id={id}>What self-review missed</h3>
        {have.length === 0 ? null : <p className="loomwright-quiet">Self-review passed, then PR review found a problem</p>}
      </div>
      {have.length === 0 ? null : (
        <table className="doing-table doing-by-project">
          <thead>
            <tr>
              <th scope="col">Project</th>
              <th scope="col">Missed something</th>
              <th scope="col">Problems</th>
              <th scope="col">{days === null ? "After merge" : `Fixed again in ${days} days`}</th>
            </tr>
          </thead>
          <tbody>
            {have.map(({ p, part, old }) => (
              <tr key={p.workspace_id} data-testid="doing-misses-row" data-id={p.workspace_id}>
                <th scope="row">
                  {nameIn(at.names, p.workspace_id)}
                  <Old text={old} />
                </th>
                <td>{laterText(part.passed, part.min_runs)}</td>
                <td>{problemsText(part.passed)}</td>
                <td>{afterText(part)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {have.length === 0 ? null : <p className="loomwright-quiet doing-under">A problem counts when PR review confirmed it. That is its judgement, not proof.</p>}
      {more.length === 0 ? null : (
        <Fold title="Known problems and results over time" testId="doing-misses-more">
          {more.map(({ p, part }) => (
            <div key={p.workspace_id} className="doing-more-of">
              {at.shown.length === 1 ? null : <strong>{nameIn(at.names, p.workspace_id)}</strong>}
              <p>{`Self-review ended with problems it knew of, and PR review confirmed one: ${laterText(part.escalated, part.min_runs)}. These are not misses.`}</p>
              {part.passed.after_merge.limit === null ? null : <p className="loomwright-quiet">{safe(part.passed.after_merge.limit)}</p>}
              <ByMonth head="Missed something" rows={part.months.map((m) => [m.month, laterText(m.passed, part.min_runs)])} />
            </div>
          ))}
        </Fold>
      )}
      <Nothing none={none} names={at.names} one={at.shown.length === 1} testId="doing-misses-none" />
    </section>
  );
}

function afterText(m: LoomwrightDoingMisses): string {
  const a = m.passed.after_merge;
  if (a.settled === null || a.settled === 0) return stateText(a.state === "ok" ? "no_data" : a.state);
  const undone = a.reverted === null || a.reverted === 0 ? "" : `, ${countText(a.reverted)} undone`;
  return `${numberText(a.followed_by_fix, "Not known")} of ${countText(a.settled)} known${undone}`;
}

function ByMonth({ head, rows }: { readonly head: string; readonly rows: readonly (readonly [string | null, string])[] }) {
  if (rows.length === 0) return null;
  return (
    <table className="doing-table doing-months">
      <caption>Over time</caption>
      <thead>
        <tr>
          <th scope="col">Month</th>
          <th scope="col">{head}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([month, text]) => (
          <tr key={month ?? "none"}>
            <th scope="row">{monthText(month)}</th>
            <td>{text}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---- Review rounds ---------------------------------------------------------------------------------------------------------------

export function Rounds(at: PartProps) {
  const id = useId();
  const { have, none } = split(at, at.view.rounds, "review-rounds", (r) => emptyText(r.status, "No PR on record yet."));
  return (
    <section aria-labelledby={id} data-testid="doing-review-rounds">
      <div className="doing-section-head">
        <h3 id={id}>Why PRs need more review</h3>
        {have.length === 0 ? null : <p className="loomwright-quiet">Rounds of PR review each PR needed</p>}
      </div>
      {have.length === 0 ? null : (
        <table className="doing-table doing-by-project">
          <thead>
            <tr>
              <th scope="col">Project</th>
              <th scope="col">PRs</th>
              <th scope="col">None</th>
              <th scope="col">1</th>
              <th scope="col">2</th>
              <th scope="col">3 or more</th>
              <th scope="col">Average</th>
              <th scope="col">Most common cause</th>
            </tr>
          </thead>
          <tbody>
            {have.map(({ p, part, old }) => (
              <tr key={p.workspace_id} data-testid="doing-rounds-row" data-id={p.workspace_id}>
                <th scope="row">
                  {nameIn(at.names, p.workspace_id)}
                  <Old text={old} />
                </th>
                <td>{numberText(part.rounds.prs)}</td>
                <td>{numberText(part.rounds.zero)}</td>
                <td>{numberText(part.rounds.one)}</td>
                <td>{numberText(part.rounds.two)}</td>
                <td>{numberText(part.rounds.three_or_more)}</td>
                <td>{averageText(part.rounds, part.min_runs)}</td>
                <td>{part.causes.most_common.length > 0 ? part.causes.most_common.map(causeText).join(", ") : part.causes.state === "ok" ? "Not known" : stateText(part.causes.state)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {have.length === 0 ? null : (
        <Fold title="Causes and results over time" testId="doing-rounds-more">
          {have.map(({ p, part }) => (
            <RoundsMore key={p.workspace_id} rounds={part} name={at.shown.length === 1 ? null : nameIn(at.names, p.workspace_id)} />
          ))}
        </Fold>
      )}
      <Nothing none={none} names={at.names} one={at.shown.length === 1} testId="doing-rounds-none" />
    </section>
  );
}

function RoundsMore({ rounds, name }: { readonly rounds: LoomwrightDoingRounds; readonly name: string | null }) {
  const { causes, merged, escalated } = rounds;
  return (
    <div className="doing-more-of">
      {name === null ? null : <strong>{name}</strong>}
      {causes.with_cause === null || causes.with_cause === 0 ? (
        <p>No round names a cause.</p>
      ) : (
        <>
          <p>{`${countOf(causes.with_cause, "round names", "rounds name")} a cause, ${numberText(causes.unknown, "an unknown number")} don't. ${causesFrom(causes.oldest, causes.newest, new Date())}`}</p>
          <Facts facts={causes.each.filter((c) => c.count > 0).map((c) => [causeText(c.id), countText(c.count)] as const)} />
        </>
      )}
      <p className="loomwright-quiet">
        {[
          merged.no_data === null ? null : `${countOf(merged.no_data, "merged PR has", "merged PRs have")} no record, so ${merged.no_data === 1 ? "it is" : "they are"} not counted.`,
          escalated.escalated === null || escalated.prs === null ? null : `PR review ended without a pass on ${countText(escalated.escalated)} of ${countText(escalated.prs)}.`,
          rounds.self_rounds.average === null ? null : `Self-review's own rounds: ${rounds.self_rounds.average} on average.`,
        ].filter((s) => s !== null).join(" ")}
      </p>
      <ByMonth head="Average rounds" rows={rounds.months.map((m) => [m.month, `${averageText(m.rounds, rounds.min_runs)}${m.rounds.prs === null || m.rounds.prs === 0 ? "" : `, ${countOf(m.rounds.prs, "PR", "PRs")}`}`])} />
    </div>
  );
}

// ---- The trial --------------------------------------------------------------------------------------------------------------------

export function Trials(at: PartProps) {
  const id = useId();
  const { have, none } = split(at, at.view.trials, "requirement-check", noTrialText);
  const states = at.view.trials.map(trialBadge);
  const same = states.length === at.shown.length && states.every((s) => s.text === states[0]?.text) ? states[0] : undefined;
  return (
    <section className="doing-card" aria-labelledby={id} data-testid="doing-trials">
      <div className="doing-section-head">
        <h3 id={id}>Trial: planning check</h3>
        {same === undefined ? null : <Badge tone={same.tone}>{same.text}</Badge>}
      </div>
      <p className="loomwright-quiet">Reads each requirement for security holes before planning. It only records, and never stops a run.</p>
      {have.map(({ p, part, old }) => (
        <TrialOf key={p.workspace_id} trial={part} name={at.shown.length === 1 ? null : nameIn(at.names, p.workspace_id)} badge={same === undefined} old={old} />
      ))}
      <Nothing none={none} names={at.names} one={at.shown.length === 1} testId="doing-trials-none" />
    </section>
  );
}

function TrialOf({ trial, name, badge, old }: { readonly trial: LoomwrightDoingTrial; readonly name: string | null; readonly badge: boolean; readonly old: string | null }) {
  const state = trialBadge(trial);
  const needs = trialNeeds(trial);
  return (
    <div className="doing-more-of" data-testid="doing-trial" data-id={trial.workspace_id}>
      {name === null && !badge ? null : (
        <p className="doing-project-name">
          <strong>{name}</strong>
          {badge ? <Badge tone={state.tone}>{state.text}</Badge> : null}
        </p>
      )}
      <Old text={old} />
      {trial.trial === "off" ? <p>It is off now. These counts are from when it was on.</p> : null}
      <Facts facts={trialCounts(trial)} />
      {needs === null ? null : <p className="loomwright-quiet">{needs}</p>}
      {trial.count_started_again === true ? <p className="loomwright-quiet">The check changed, so its count started again.</p> : null}
    </div>
  );
}

// ---- The two reviewers -------------------------------------------------------------------------------------------------------------

export function Reviewers(at: PartProps) {
  const id = useId();
  const { have, none } = split(at, at.view.reviewers, "reviewer-scores", noReviewersText);
  const notes = [...new Set(have.flatMap(({ part }) => part.notes))];
  return (
    <section className="doing-card" aria-labelledby={id} data-testid="doing-reviewers">
      <div className="doing-section-head">
        <h3 id={id}>Reviewers, side by side</h3>
      </div>
      {have.map(({ p, part, old }) => (
        <ReviewersOf key={p.workspace_id} scores={part} name={at.shown.length === 1 ? null : nameIn(at.names, p.workspace_id)} old={old} />
      ))}
      <Nothing none={none} names={at.names} one={at.shown.length === 1} testId="doing-reviewers-none" />
      {notes.length === 0 ? null : (
        <Fold title="What these figures mean" testId="doing-reviewers-notes">
          <ul className="doing-notes">
            {notes.map((n) => (
              <li key={n}>{safe(n)}</li>
            ))}
          </ul>
        </Fold>
      )}
    </section>
  );
}

function ReviewersOf({ scores, name, old }: { readonly scores: LoomwrightDoingReviewers; readonly name: string | null; readonly old: string | null }) {
  const rows: readonly (readonly [string, (r: LoomwrightDoingReviewers["reviewers"][number]) => string])[] = [
    ["Runs", (r) => numberText(r.runs, "Not known")],
    ["Raised", (r) => numberText(r.raised, "Not known")],
    ["Held up", (r) => numberText(r.survived, "Not known")],
    ["Rejected", (r) => numberText(r.refuted, "Not known")],
    ["Not checked", (r) => numberText(r.not_checked, "Not known")],
    ["Fixed", (r) => numberText(r.fixed, "Not known")],
    ["Only this one", (r) => numberText(r.only_this, "Not known")],
    ["Only this one, held up and fixed", (r) => numberText(r.only_survived_and_fixed, "Not known")],
    ["Tokens", (r) => sumText(r.tokens, countText)],
    ["Time", (r) => sumText(r.seconds, secondsText)],
    ["Rounds it did not run", (r) => numberText(r.rounds_did_not_run, "Not known")],
  ];
  return (
    <div className="doing-more-of" data-testid="doing-reviewers-of" data-id={scores.workspace_id}>
      {name === null ? null : <strong>{name}</strong>}
      <Old text={old} />
      {scores.verdict.text === null ? null : <p data-testid="doing-reviewers-verdict">{safe(scores.verdict.text)}</p>}
      {scores.setting === "off" ? <p className="loomwright-quiet">The second reviewer is switched off now.</p> : null}
      <div className="doing-scroll">
        <table className="doing-table doing-reviewers">
          <thead>
            <tr>
              <td />
              {scores.reviewers.map((r, i) => (
                <th key={i} scope="col" title={r.model === null ? undefined : safe(r.model)}>
                  {`${reviewerName(r)}, ${roleText(r.role).toLowerCase()}`}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, of]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {scores.reviewers.map((r, i) => (
                  <td key={i}>{of(r)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
