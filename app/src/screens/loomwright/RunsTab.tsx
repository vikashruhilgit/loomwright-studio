// D188: the project page's one Runs tab, in place of Runs (lc-3) and Automate runs (lc-6). In order: a card per live or
// parked run, those that need the owner first, with the items it still holds; the items ready to start and the ones that
// can't start yet, by folder, from the list Requirements shows (D193, `requirement-groups.ts`); the plans with something
// to start; the finished runs, a page at a time; and, folded, when each Studio action last ran. A quick filter with counts shows one of them, together with the tab's
// search. Loomwright owns the run files and their states; this only shows them, and starts nothing but Start itself.
//
// The counts are the rows a filter lists. `GET …/automate-runs` returns this checkout's unfinished runs first and
// counts every run (or every match of the search, which the kernel runs over all of them), so the first page alone
// gives the cards, and the total less the cards is the finished count. A later page is a second read.
//
// A failed read, a stale one, an unreadable run state, a missing or old board and a meta branch that can't be read each
// say so in the open. What is only background (what Start does in this mode, what the badges mean, how old the board
// is, which meta commit was read) sits behind one quiet line.
import { useEffect, useMemo, useRef } from "react";
import type { LoomwrightAutomateRun, LoomwrightAutomateRunsResponse } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { CopyButton } from "../../components/CopyValue/CopyValue";
import { useResource } from "../../store/react";
import { safe } from "../settings/model";
import { FilterChip } from "../tasks/TasksFilterBar";
import { FinishedRow, Pager } from "./FinishedRuns";
import { StartNote, useStartContext } from "./PageStart";
import type { StartContext } from "./PageStart";
import { PlanRow } from "./PlanRows";
import type { TabProps } from "./ProjectTabs";
import { RunCard } from "./RunCard";
import { StudioActions, lastActionRuns } from "./StudioActions";
import { readAutomateRuns, usePolledRead } from "./cockpit-api";
import { agoText, boardAgeWords, boardRuns, boardStates, laneOfRunId, matchesSearch, planView, readBacklog, reportNamed, runningView, searchTerms } from "./model";
import { About, Chevron, NoMatch, Note, ReadNote } from "./parts";
import { planRunState } from "./planRun";
import { RunReadsProblem, useRunReads } from "./run-reads";
import type { ItemContext } from "./RequirementItems";
import { type SharedItem, byFolder, folderWords, itemCount, itemMatches, itemTitle, placed as placedItems, sharedItems } from "./requirement-groups";
import { NO_FILES } from "./requirement-items";
import { readRequirements } from "./requirements-api";
import { otherRunsOf } from "./other-runs";
import { lanesLink, requirementsFolderLink, workspaceLink } from "./route";
import { AUTOMATE_RUNS_PAGE, PLAN_BADGE_LEGEND, RUN_FILTERS, SEARCH_DEBOUNCE_MS, cardRunning, cardsFor, metaWords, placePlans, planQueued, restWords, runCards, runUnfinished } from "./runs-model";
import type { PlanRowView, RunFilter } from "./runs-model";
import "../tasks/tasks.css";
import "./runs.css";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { navigation, useKept } from "../../shell/navigation";
import { PowerStrip } from "../power/PowerStrip";
import { asSentence } from "../../components/Failure/failure-model";
import { Unreadable } from "./reads";

const RUNS_ROUTE = "GET /loomwright/workspaces/:id/automate-runs";
/** What Start does in this mode, in a few words; the whole sentence is behind the line that shows it. */
const START_WORDS = { ask: "Start asks for your approval first", manual: "Start queues the run at once", auto: "Start queues the run at once" } as const;

/** D193: items by folder, one line each; choosing and starting them is on Requirements. */
function FolderLines({ workspace, items, link, label }: { readonly workspace: number; readonly items: readonly SharedItem[]; readonly link: string; readonly label: string }) {
  return (
    <ul className="lw-req-box lw-req-rows" aria-label={label}>
      {byFolder(items).map((g) => {
        const only = g.items.length === 1 ? (g.items[0] as SharedItem) : undefined;
        const built = g.items.filter((i) => i.built !== null).length;
        return (
          <li key={g.folder} className="lw-req-row" data-testid="loomwright-runs-folder" data-folder={g.folder} data-items={g.items.length}>
            <div className="lw-req-row-head">
              <div className="lw-req-row-text">
                <span className="lw-req-box-title loomwright-mono">{folderWords(g.folder)}</span>
                <span className="lw-req-why">{only === undefined ? itemCount(g.items.length) : safe(itemTitle(only))}</span>
                {only?.why == null ? null : <span className="lw-req-why">{only.why}</span>}
              </div>
              <div className="lw-req-row-side">
                {built === 0 ? null : <Badge tone="attention">{only !== undefined ? "Looks already built" : `${built} ${built === 1 ? "looks" : "look"} already built`}</Badge>}
                <a className="loomwright-link" href={requirementsFolderLink(workspace, g.folder)} aria-label={`${link} in ${folderWords(g.folder)}`}>
                  {link}
                </a>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const isRow = (r: LoomwrightAutomateRun, id: string): boolean => r.run_id === id || (r.kind === "run" && (r.lane_runs ?? []).some((l) => l.run_id === id));

export function RunsTab({ api, workspace, data, args, pollMs, query = "" }: TabProps) {
  const [filter, setFilter] = useKept<RunFilter>(`runs:${workspace}:filter`, "all");
  const [offset, setOffset] = useKept(`runs:${workspace}:page`, 0);
  const [allPlans, setAllPlans] = useKept(`runs:${workspace}:plans`, false);
  const [opened, setOpened] = useKept<ReadonlySet<string>>(`runs:${workspace}:opened`, () => new Set(args.run === undefined ? [] : [args.run]));
  const doneRef = useRef<HTMLElement>(null);
  const runReads = useRunReads(api, workspace, data.path, pollMs);
  const { reads } = runReads;
  const approvals = useResource("approvals", api)?.data?.approvals;
  const startBase = useStartContext(api, workspace, data, pollMs);
  // D193: the same files Requirements reads, so both tabs stand on one list.
  const filesRead = usePolledRead(`requirements:${workspace}`, () => readRequirements(api, workspace), () => false, pollMs);

  // The kernel searches every run, so the query goes to it once typing pauses; a new search starts at page one.
  const [searched, setSearched] = useKept(`runs:${workspace}:searched`, query.trim());
  useEffect(() => {
    const next = query.trim();
    if (next === searched) return undefined;
    const timer = setTimeout(() => {
      setSearched(next);
      setOffset(0);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, searched, setOffset, setSearched]);

  // A link names a run or a plan, also while the tab is mounted: show it whatever the filter was.
  useEffect(() => {
    if (args.run === undefined && args.plan === undefined) return;
    // D191: a return shows the tab as it was left, not as the link first opened it.
    if (navigation.arrival === "return") return;
    setFilter("all");
    const { run } = args;
    if (run !== undefined) setOpened((prev) => (prev.has(run) ? prev : new Set([...prev, run])));
  }, [args.run, args.plan, setFilter, setOpened]);

  // Only this checkout's own unfinished run changes under us; a meta copy never does.
  const busy = (body: LoomwrightAutomateRunsResponse): boolean => body.runs.some((r) => r.kind === "run" && runUnfinished(r));
  const headRead = usePolledRead(`${workspace}:0:${searched}`, () => readAutomateRuns(api, workspace, 0, AUTOMATE_RUNS_PAGE, searched), busy, pollMs);
  const tailRead = usePolledRead(offset === 0 ? "" : `${workspace}:${offset}:${searched}`, () => readAutomateRuns(api, workspace, offset, AUTOMATE_RUNS_PAGE, searched), () => false, pollMs);
  const latest = headRead.read.latest;
  // While a new search is read, the last answer stays on show, marked busy, so the page never blanks between keystrokes.
  const held = useRef<{ readonly workspace: number; readonly page: LoomwrightAutomateRunsResponse } | undefined>(undefined);
  if (headRead.read.lastOk !== undefined) held.current = { workspace, page: headRead.read.lastOk };
  const earlier = held.current?.workspace === workspace ? held.current.page : undefined;
  const failed = latest !== undefined && latest.kind !== "ok" ? latest : null;
  const head = headRead.read.lastOk ?? (failed === null ? earlier : undefined);
  const settling = head !== undefined && (headRead.read.lastOk === undefined || query.trim() !== searched);

  // A link to a run that is on no page read so far: the kernel finds it by its id.
  const wanted = args.run;
  const onPage = wanted === undefined || head === undefined || [...head.runs, ...(tailRead.read.lastOk?.runs ?? [])].some((r) => isRow(r, wanted));
  const linkRead = usePolledRead(onPage ? "" : `run:${workspace}:${wanted}`, () => readAutomateRuns(api, workspace, 0, AUTOMATE_RUNS_PAGE, wanted ?? ""), () => false, pollMs);

  // 28r: a Refresh reads the workspace again once its meta fetch landed; read the runs again then too.
  const reloads = [headRead.reload, tailRead.reload, runReads.reload, filesRead.reload];
  const reloadAll = useRef(reloads);
  reloadAll.current = reloads;
  const seenData = useRef(data);
  useEffect(() => {
    if (seenData.current === data) return;
    seenData.current = data;
    for (const again of reloadAll.current) again();
  }, [data]);

  const start: StartContext = { ...startBase, ...(runReads.queue === undefined ? {} : { queue: runReads.queue }), onStarted: runReads.reload };
  const terms = searchTerms(query);
  const searching = terms.length > 0;
  const live = runningView(data.running);
  const sessions = live.sessions.filter((s) => matchesSearch(terms, s));
  const actions = lastActionRuns(data.actions, terms);

  const cards = useMemo(() => runCards(head?.runs ?? [], reads, approvals), [head, reads, approvals]);
  const cardIds = new Set(cards.map((c) => c.run.run_id));
  // The workspace read names a live run the list doesn't hold (it just started, or the list can't be read).
  const listed = new Set((head?.runs ?? []).map((r) => r.run_id));
  const liveIds = [...new Set([...live.runs, ...live.lanes.map((id) => laneOfRunId(id)?.runId ?? id)])].filter((id) => !listed.has(id) && matchesSearch(terms, id));

  const board = data.bodies.backlog;
  const report = reportNamed(data.reports, "backlog");
  const states = useMemo(() => boardStates(board), [board]);
  const stateRuns = useMemo(() => boardRuns(board), [board]);
  const files = filesRead.read.lastOk;
  const { lanes } = reads;
  const shared = useMemo(() => {
    const view = readBacklog(board);
    return sharedItems(files ?? NO_FILES, view.kind === "ok" ? view : null, lanes);
  }, [files, board, lanes]);
  // Until the files and the lanes have been read once, a count would only be a guess.
  const itemsKnown = runReads.landed && files !== undefined;
  const items = itemsKnown ? shared.all.filter((i) => itemMatches(terms, i)) : [];
  const readyItems = placedItems(items, "ready");
  const blockedItems = placedItems(items, "blocked");
  const queuedItems = placedItems(items, "queued");
  const itemCtx: ItemContext = { api, workspace, repo: data.repo, lanes, otherRuns: otherRunsOf(workspace, files, reads) };
  const filesProblem = files === undefined && filesRead.read.latest !== undefined && filesRead.read.latest.kind !== "ok" ? filesRead.read.latest : null;
  // A `plan=` link narrows the plans to the one it names until the owner types a search.
  const planTerms = searching ? terms : searchTerms(args.plan ?? "");
  const narrowed = planTerms.length > 0;
  // The plans don't depend on the search, so a search whose read failed still lists them.
  const planDocs = head?.plans ?? earlier?.plans ?? [];
  const waitingPaths = new Set((files?.waiting ?? []).map((w) => w.path));
  const planRows: readonly PlanRowView[] = planDocs.map((plan) => ({ plan, view: planView(plan, states, stateRuns), state: planRunState(plan, reads), queued: planQueued(plan, waitingPaths) }));
  const placed = placePlans(planRows, cardIds);
  const matches = (v: PlanRowView): boolean => matchesSearch(planTerms, v.plan.path, v.plan.title, ...v.plan.items.map((i) => i.path));
  const ready = placed.ready.filter(matches);
  const rest = placed.rest.filter(matches);

  const finishedOf = (page: LoomwrightAutomateRunsResponse): readonly LoomwrightAutomateRun[] => page.runs.filter((r) => !cardIds.has(r.run_id));
  const doneTotal = head === undefined ? 0 : head.total - cards.length;
  const page = offset === 0 ? head : tailRead.read.lastOk;
  const rows = page === undefined ? [] : finishedOf(page);
  const first = offset === 0 ? 1 : offset - cards.length + 1;
  const lastRow = first + rows.length - 1;
  const linkedRun = onPage ? undefined : linkRead.read.lastOk?.runs.find((r) => isRow(r, wanted ?? ""));

  const counts: Readonly<Record<RunFilter, number>> = {
    all: cards.length + liveIds.length + readyItems.length + queuedItems.length + blockedItems.length + ready.length + doneTotal,
    needs: cardsFor("needs", cards).length,
    running: cards.filter(cardRunning).length + liveIds.length,
    ready: readyItems.length,
    blocked: blockedItems.length,
    done: doneTotal,
  };
  const filterLabel = RUN_FILTERS.find((f) => f.id === filter)?.label ?? "";
  const shownCards = cardsFor(filter, cards);
  const shows = (f: RunFilter): boolean => filter === "all" || filter === f;
  const nothing = head !== undefined && !settling && searching && counts.all + rest.length + sessions.length + actions.length === 0;
  const toggle = (id: string) => () =>
    setOpened((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  // An old link may name a lane's run file: its parent's row is the one it opens.
  const openId = (run: LoomwrightAutomateRun): string => (wanted !== undefined && isRow(run, wanted) ? wanted : run.run_id);

  const boardAge = states === null ? null : boardAgeWords(report);
  const meta = head === undefined ? null : metaWords(head.meta, head.meta_freshness);
  const metaFailed = head !== undefined && head.meta !== null && ("error" in head.meta || head.meta_freshness?.last_failure != null);
  const quiet = [
    start.blocked === null && start.mode !== null ? START_WORDS[start.mode] : null,
    boardAge !== null && report !== undefined && !report.stale && report.age_seconds !== null ? `item states read ${agoText(report.age_seconds)}` : null,
  ].filter((w): w is string => w !== null);

  const liveSection = shownCards.length > 0 || (shows("running") && (liveIds.length > 0 || sessions.length > 0 || live.problem !== null)) || (head !== undefined && !searching && filter !== "ready" && filter !== "blocked" && filter !== "done");
  return (
    <div className="lw-runs" data-testid="loomwright-runs" aria-busy={settling || undefined}>
      <PowerStrip api={api} />
      {head === undefined ? null : (
        <div className="tasks-chips" role="group" aria-label="Filter runs" data-testid="loomwright-runs-filter">
          {RUN_FILTERS.map((f) => (
            <FilterChip key={f.id} group="state" pressed={filter === f.id} label={f.label} {...(f.id === "all" || (!itemsKnown && (f.id === "ready" || f.id === "blocked")) ? {} : { count: counts[f.id] })} alert={f.id === "needs"} testId={`loomwright-runs-filter-${f.id}`} onPress={() => setFilter(f.id)} />
          ))}
        </div>
      )}
      {head === undefined ? null : (
        <About label={quiet.length === 0 ? "About this page" : `About this page: ${quiet.join(", ")}`} testId="loomwright-runs-about">
          {start.blocked === null ? <StartNote ctx={start} /> : null}
          <p data-testid="loomwright-backlogs-legend">{PLAN_BADGE_LEGEND}</p>
          {boardAge === null || report?.stale === true ? null : <p data-testid="loomwright-backlogs-board-age">{boardAge}</p>}
          {meta === null || metaFailed ? null : (
            <div className="loomwright-copyable loomwright-meta-line">
              <p data-testid="loomwright-automate-meta">{meta}</p>
              {/* The line names the commit by its first 8 characters; Copy copies the whole sha. */}
              {head.meta !== null && !("error" in head.meta) ? <CopyButton value={safe(head.meta.commit)} what="full commit" tipAlign="right" testId="loomwright-automate-meta-copy" /> : null}
            </div>
          )}
        </About>
      )}
      <p className="loomwright-sr-only" role="status" data-testid="loomwright-runs-status">
        {head === undefined ? "" : settling ? "Searching" : `${counts[filter]} listed under ${filterLabel}`}
      </p>
      {head === undefined && failed === null ? (
        <Loading text="Reading this project's runs…" testId="loomwright-automate-runs-state" onRetry={headRead.reload}>
          <SkeletonLines shape="cards" />
        </Loading>
      ) : null}
      {failed === null ? null : (
        <div className="lw-runs-failed" role="alert" data-testid={head === undefined ? "loomwright-automate-runs-state" : "loomwright-automate-runs-stale"}>
          <Unreadable latest={failed} route={RUNS_ROUTE}>
            {(why) => (
              <p>
                <span className="loomwright-problem">{head === undefined ? "This project's runs can't be read right now." : "The last read failed, so this is the earlier good one."}</span>{" "}
                <span className="loomwright-quiet">{asSentence(why)}</span>
              </p>
            )}
          </Unreadable>
          <Button size="row" variant="secondary" loading={headRead.reading} onClick={headRead.reload} data-testid="loomwright-runs-retry">
            Try again
          </Button>
        </div>
      )}
      <RunReadsProblem problem={runReads.problem} testId="loomwright-runs-reads-problem" />
      {metaFailed && meta !== null ? <Note testId="loomwright-automate-meta">{meta}</Note> : null}

      {!liveSection ? null : (
        <section className="lw-runs-section" aria-label="Running now" data-testid="loomwright-runs-live">
          <h3 className="lw-runs-heading">{shownCards.length === 0 || shownCards.every(cardRunning) ? "Running now" : shownCards.some(cardRunning) || liveIds.length > 0 ? "Running and parked" : "Parked"}</h3>
          {live.problem === null || !shows("running") ? null : <p className="loomwright-problem" data-testid="loomwright-runs-problem">{`The run state can't be read: ${live.problem}`}</p>}
          {shownCards.length === 0 ? null : (
            <ul className="lw-runs-cards" aria-label="Live and parked runs">
              {shownCards.map((card) => {
                const id = openId(card.run);
                const plan = placed.onCard.find((p) => p.state.kind !== "start" && p.state.runId === card.run.run_id);
                return <RunCard key={card.run.run_id} api={api} workspace={workspace} pollMs={pollMs} card={card} plan={plan} reads={reads} items={itemsKnown ? shared.all.filter((i) => i.place === "in_run" && i.run === card.run.run_id) : []} itemCtx={itemCtx} open={opened.has(id)} toggle={toggle(id)} linked={id === wanted} />;
              })}
            </ul>
          )}
          {!shows("running") || liveIds.length === 0 ? null : (
            <ul className="loomwright-items" aria-label="Live runs not in the list yet">
              {liveIds.map((id) => (
                <li key={id} className="loomwright-item" data-testid="loomwright-live-run">
                  <span className="loomwright-item-main">
                    <Badge tone="accent">Running</Badge>
                    <span className="loomwright-mono">{id}</span>
                  </span>
                  <span className="loomwright-item-side">
                    <a className="loomwright-link" href={workspaceLink(workspace, "queue")}>
                      Queue
                    </a>
                    <a className="loomwright-link" href={lanesLink(workspace, id)}>
                      Lanes
                    </a>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {shownCards.length > 0 || (shows("running") && liveIds.length > 0) || live.problem !== null || searching || head === undefined ? null : (
            <p className="loomwright-quiet" data-testid="loomwright-runs-idle">
              {filter === "needs" ? "No run in this project needs you." : live.state === "parked" && cards.length === 0 && !reads.known ? "A Loomwright run is parked." : "No run is live or parked in this project."}
            </p>
          )}
          {!shows("running") || sessions.length === 0 ? null : (
            <p className="loomwright-quiet" data-testid="loomwright-live-session">
              {`Live here now: ${sessions.join(", ")}. `}
              <a className="loomwright-link" href="#/sessions">
                Open in Sessions
              </a>
            </p>
          )}
        </section>
      )}

      {/* One skeleton at a time: while the runs themselves are first read, theirs stands for the page. */}
      {!shows("ready") || (searching && readyItems.length === 0) || (head === undefined && failed === null && !itemsKnown) ? null : (
        <section className="lw-runs-section" aria-label="Ready to start" data-testid="loomwright-runs-ready">
          <h3 className="lw-runs-heading">
            Ready to start {itemsKnown ? <span className="lw-runs-count">{readyItems.length}</span> : null}
          </h3>
          {filesProblem !== null ? (
            <Unreadable latest={filesProblem} route="GET /loomwright/workspaces/:id/requirements">{(why) => <p className="loomwright-problem">{`The requirement files can't be read: ${why}.`}</p>}</Unreadable>
          ) : !itemsKnown ? (
            <ReadNote
              testId="loomwright-runs-items-state"
              latest={undefined}
              reading="Reading the project's requirements…"
              failed="The requirement files can't be read"
              route="GET /loomwright/workspaces/:id/requirements"
              shape="rows"
              onRetry={() => {
                filesRead.reload();
                runReads.reload();
              }}
            />
          ) : readyItems.length === 0 ? (
            <p className="loomwright-quiet">
              {"Every open item is in a run or waiting. "}
              <a className="loomwright-link" href={workspaceLink(workspace, "requirements")}>
                Add work in Requirements
              </a>
            </p>
          ) : (
            <>
              <p className="loomwright-quiet">The same items as Requirements. Open a folder there to tick what to start.</p>
              <FolderLines workspace={workspace} items={readyItems} link="Choose items" label="Items ready to start" />
            </>
          )}
        </section>
      )}

      {filter !== "all" || queuedItems.length === 0 ? null : (
        <section className="lw-runs-section" aria-label="Waiting to start" data-testid="loomwright-runs-queued">
          <h3 className="lw-runs-heading">
            {"Waiting to start "}
            <span className="lw-runs-count">{queuedItems.length}</span>
          </h3>
          <p className="loomwright-quiet">
            {"In a run that waits its turn. "}
            <a className="loomwright-link" href={workspaceLink(workspace, "queue")}>
              Open the queue
            </a>
          </p>
          <FolderLines workspace={workspace} items={queuedItems} link="See items" label="Items waiting to start" />
        </section>
      )}

      {!shows("blocked") || (blockedItems.length === 0 && filter !== "blocked") ? null : (
        <section className="lw-runs-section" aria-label="Can't start yet" data-testid="loomwright-runs-blocked">
          <h3 className="lw-runs-heading">
            {"Can't start yet "}
            <span className="lw-runs-count">{blockedItems.length}</span>
          </h3>
          {blockedItems.length === 0 ? <p className="loomwright-quiet">Nothing is held back.</p> : <FolderLines workspace={workspace} items={blockedItems} link="See why" label="Items that can't start yet" />}
        </section>
      )}

      {!shows("ready") || (head === undefined && planDocs.length === 0) || (searching && ready.length + rest.length === 0) ? null : (
        <section className="lw-runs-section" aria-label="Plans" data-testid="loomwright-backlogs">
          <h3 className="lw-runs-heading">
            Plans <span className="lw-runs-count">{ready.length}</span>
          </h3>
          {ready.length === 0 ? null : <p className="loomwright-quiet">A plan starts all its open items at once, in its own order. They are among the items above.</p>}
          {start.blocked === null || ready.length === 0 ? null : <StartNote ctx={start} />}
          {states === null && planDocs.length > 0 ? <Note testId="loomwright-backlogs-no-board">{"The backlog report hasn't been read, so items show each plan's own check marks. Refresh reads it."}</Note> : null}
          {boardAge !== null && report?.stale === true && planDocs.length > 0 ? <Note testId="loomwright-backlogs-board-age">{boardAge}</Note> : null}
          {ready.length > 0 ? (
            <ul className="loomwright-items" aria-label="Plans ready to start">
              {ready.map((row) => (
                <PlanRow key={row.plan.path} workspace={workspace} row={row} lanes={reads.lanes} start={start} />
              ))}
            </ul>
          ) : (
            <p className="loomwright-quiet" data-testid="loomwright-backlogs-none">
              {narrowed && !searching && placed.onCard.some(matches) ? (
                "That plan's run isn't finished: it is on the run's card above."
              ) : narrowed ? (
                "No matching plan has anything to start."
              ) : (
                <>
                  {planDocs.length === 0 ? "This project has no plan doc yet. " : "No plan has anything to start. "}
                  <a className="loomwright-link" href={workspaceLink(workspace, "requirements")}>
                    Add work in Requirements
                  </a>
                </>
              )}
            </p>
          )}
          {rest.length === 0 ? null : narrowed ? (
            <h4 className="loomwright-label" data-testid="loomwright-backlogs-rest-state">{`Matching, with nothing to start (${restWords(rest)})`}</h4>
          ) : (
            <button type="button" className="loomwright-disclose lw-runs-all" aria-expanded={allPlans} data-testid="loomwright-backlogs-all" onClick={() => setAllPlans(!allPlans)}>
              <Chevron />
              {`${allPlans ? "Hide" : "Show"} ${rest.length} with nothing to start: ${restWords(rest)}`}
            </button>
          )}
          {rest.length > 0 && (allPlans || narrowed) ? (
            <ul className="loomwright-items" aria-label="Plans with nothing to start">
              {rest.map((row) => (
                <PlanRow key={row.plan.path} workspace={workspace} row={row} lanes={reads.lanes} start={undefined} />
              ))}
            </ul>
          ) : null}
          {narrowed && !searching ? (
            <a className="loomwright-link" href={workspaceLink(workspace, "runs")} data-testid="loomwright-backlogs-every">
              Show every plan
            </a>
          ) : null}
        </section>
      )}

      {!shows("done") || head === undefined || (searching && doneTotal === 0) ? null : (
        <section ref={doneRef} className="lw-runs-section" aria-label="Done" data-testid="loomwright-runs-done">
          <h3 className="lw-runs-heading">
            Done <span className="lw-runs-count">{doneTotal}</span>
          </h3>
          {onPage || linkedRun !== undefined ? null : (
            linkRead.read.latest?.kind === "ok" ? (
              <Note testId="loomwright-runs-linked-state">{`Run ${safe(wanted ?? "")} isn't among this project's runs.`}</Note>
            ) : (
              <ReadNote testId="loomwright-runs-linked-state" latest={linkRead.read.latest} reading="Finding the run you opened…" failed="The run you opened can't be read" route={RUNS_ROUTE} onRetry={linkRead.reload} />
            )
          )}
          {linkedRun === undefined ? null : (
            <ul className="loomwright-items" aria-label="The run you opened" data-testid="loomwright-runs-linked">
              <FinishedRow api={api} workspace={workspace} pollMs={pollMs} run={linkedRun} meta={head.meta} open={opened.has(wanted ?? "")} toggle={toggle(wanted ?? "")} linked otherRuns={itemCtx.otherRuns} />
            </ul>
          )}
          {page === undefined ? (
            <ReadNote testId="loomwright-runs-page-state" latest={tailRead.read.latest} reading="Reading older runs…" failed="These runs can't be read" route={RUNS_ROUTE} shape="rows" onRetry={tailRead.reload} />
          ) : rows.length === 0 ? (
            doneTotal === 0 ? <p className="loomwright-quiet" data-testid="loomwright-runs-done-none">No run has finished in this project yet.</p> : null
          ) : (
            <ul className="loomwright-items" aria-label="Finished runs, newest first">
              {rows.map((run) => {
                const id = openId(run);
                return <FinishedRow key={`${run.origin}:${run.run_id}`} api={api} workspace={workspace} pollMs={pollMs} run={run} meta={head.meta} open={opened.has(id)} toggle={toggle(id)} linked={id === wanted} otherRuns={itemCtx.otherRuns} />;
              })}
            </ul>
          )}
          <Pager
            first={first}
            last={lastRow}
            total={doneTotal}
            headingRef={doneRef}
            onNewer={offset > 0 ? () => setOffset(Math.max(0, offset - AUTOMATE_RUNS_PAGE)) : null}
            onOlder={head.total > offset + AUTOMATE_RUNS_PAGE ? () => setOffset(offset + AUTOMATE_RUNS_PAGE) : null}
          />
        </section>
      )}

      {nothing ? <NoMatch query={query} /> : null}
      {!nothing && searching && !settling && head !== undefined && counts[filter] === 0 && !(filter === "ready" && rest.length > 0) && filter !== "all" ? (
        <Note testId="loomwright-runs-filter-none">{`Nothing under ${filterLabel} matches "${safe(query.trim())}". ${counts.all === 0 ? "All may still show other matches." : `${counts.all} ${counts.all === 1 ? "match" : "matches"} under All.`}`}</Note>
      ) : null}
      {filter === "all" ? <StudioActions runs={actions} searching={searching} /> : null}
    </div>
  );
}
