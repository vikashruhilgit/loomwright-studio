// The approved setup (D317; `docs/design/evidence/setup-approval/`): the row in "This machine", and
// its own page at `#/loomwright/approved-setup`, with what would be approved and the one press for all of
// it; and the list of past approvals. Drawn for the owner only.
//
// - It is off until the owner turns it on, and nothing but the row speaks of it (the owner, 2026-12-31).
// - Nothing is read until the owner opens the page, and nothing is approved but by the button on it. No key and no command
//   does it. Turning it off again (D334) is the button at the end of the page's first line, after a question.
// - The first time Loomwright gives a file's name and not its text, so the page says so. Entries that run something are
//   shown with their lines.
// - What was read lives in this component alone: no store, no cache, no log.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApprovedSetupOpenResponse, ApprovedSetupPlaceResult, ApprovedSetupResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { LoadingLine } from "../../components/Loader/Loader";
import { WORDS } from "../../platform/words";
import { Change, MustShowContext, hiddenKeys, when } from "../approvals/SetupApprovalCard";
import type { Item, MustShow } from "../approvals/SetupApprovalCard";
import { printable } from "../approvals/printable";
import { lineKey } from "../approvals/setup-approval";
import { replyFailed } from "../schedules/model";
import { counted, coversWords, coveredWords, filesIn, howWords, leftovers, listed, lookTwice, notOffWords, placeName, placeWords, planOf, projectGroup, rowsOf, runsWhen, sharedGroups, standing, turnOffAsks } from "./approved-setup";
import type { Row, SetupGroup } from "./approved-setup";
import { approveApprovedSetup, openApprovedSetup, readApprovedSetup, turnOffApprovedSetup, usePolledRead } from "./cockpit-api";
import type { PolledRead } from "./cockpit-api";
import { Fold, ReadNote, SettingRow } from "./parts";
import "./approved-setup.css";

type Polled = PolledRead<ApprovedSetupResponse>;
const pressing = (v: ApprovedSetupResponse): boolean => v.press !== null && v.press.finished_at === null;

/** The approved setup's own read; `shown` false reads nothing. */
export const useApprovedSetup = (api: StudioBridge, shown: boolean, pollMs: number): Polled => usePolledRead<ApprovedSetupResponse>(shown ? "approved-setup" : "", () => readApprovedSetup(api), (v) => pressing(v) || v.turning_off, pollMs);

const openProjects = (v: ApprovedSetupResponse): ApprovedSetupResponse["projects"] => v.projects.filter((p) => p.covered_at === null);

function titleOf(v: ApprovedSetupResponse): string {
  if (!v.on) return "Approve your setup as it is today";
  const open = openProjects(v).map((p) => printable(p.project));
  return open.length === 0 ? "The check is on" : `Approve ${open.length > 2 ? counted(open.length, "project") : listed(open)} as ${open.length === 1 ? "it is" : "they are"} today`;
}
/** It was on before, by the list or while this page was open, and is off now. */
const turnedOff = (v: ApprovedSetupResponse, seenOn: boolean): boolean => !v.on && (seenOn || v.approvals.length > 0);
const lastYes = (v: ApprovedSetupResponse): ApprovedSetupResponse["approvals"][number] | undefined => (v.approvals[0]?.how === "off" ? undefined : v.approvals[0]);
const leadOf = (v: ApprovedSetupResponse): string =>
  v.on
    ? openProjects(v).length === 0
      ? `${lastYes(v) === undefined ? "" : `Your last yes in Studio: ${when(lastYes(v)?.at)}. `}Look again to see whether anything changed since. A run you leave working stops if it did.`
      : `The check is on, and Studio has no current yes for ${openProjects(v).length === 1 ? "this project" : "these projects"}. A run you leave working there can stop until there is one.`
    : "From then on, a run you leave working stops if any of this changes without your yes. Until you approve, runs work as they do now.";

/** The row in "This machine". */
export function ApprovedSetupRow({ polled, onOpen }: { readonly polled: Polled; readonly onOpen: () => void }) {
  const v = polled.read.lastOk;
  if (v?.available === false) return null;
  return (
    <SettingRow
      title="Approved setup"
      testId="approved-setup-row"
      state={v === undefined ? "reading" : v.on ? "on" : "off"}
      status={v === undefined ? <ReadNote latest={polled.read.latest} reading="Reading the approved setup…" failed="The approved setup can't be read" route="GET /loomwright/approved-setup" /> : <p className="loomwright-setting-now">{standing(v)}</p>}
      control={
        <Button onClick={onOpen} data-testid="approved-setup-open">
          {v?.on === true ? "See what is approved" : "See what it covers"}
        </Button>
      }
    />
  );
}

export function ApprovedSetupPage({ api, polled }: { readonly api: StudioBridge; readonly polled: Polled }) {
  const v = polled.read.lastOk;
  const [notOff, setNotOff] = useState<NotOff | null>(null);
  // Once it is off, whoever did that, the page starts anew: what was read or pressed before says nothing any more.
  const [was, setWas] = useState({ on: false, offs: 0 });
  if (v !== undefined && v.on !== was.on) setWas({ on: v.on, offs: was.offs + (v.on ? 0 : 1) });
  if (v?.on === false && notOff !== null) setNotOff(null);
  return (
    <div className="approved" data-testid="approved-setup-page">
      <nav className="loomwright-crumbs" aria-label="Loomwright">
        <a className="loomwright-link" href="#/loomwright">
          Loomwright
        </a>
        <span className="loomwright-quiet">/ Approved setup</span>
        {v !== undefined && v.available && v.on && !pressing(v) ? <TurnOff api={api} polled={polled} view={v} onNotOff={setNotOff} /> : null}
      </nav>
      {v === undefined ? (
        <ReadNote latest={polled.read.latest} reading="Reading the approved setup…" failed="The approved setup can't be read" route="GET /loomwright/approved-setup" />
      ) : !v.available ? (
        <p className="loomwright-note">{`Loomwright takes no approval from Studio on this ${WORDS.computer} yet, so nothing is stopped for a changed setup.`}</p>
      ) : (
        <>
          {notOff === null ? null : (
            <div className="approved-band" role="status" data-testid="approved-setup-not-off">
              <b>{notOff.title}</b>
              {notOff.text === undefined ? null : <p>{notOff.text}</p>}
              <FailureText failure={notOff.failure ?? null} className="loomwright-problem" />
            </div>
          )}
          <Step key={was.offs} seenOn={was.offs > 0} api={api} polled={polled} view={v} />
          {v.on ? <Asks view={v} /> : null}
          <Past view={v} />
        </>
      )}
    </div>
  );
}

// ---- turning it off ------------------------------------------------------------------------------------------------

interface NotOff {
  readonly title: string;
  readonly text?: string;
  readonly failure?: Failure;
}

function TurnOff({ api, polled, view: v, onNotOff }: { readonly api: StudioBridge; readonly polled: Polled; readonly view: ApprovedSetupResponse; readonly onNotOff: (said: NotOff | null) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!v.can_turn_off) return <span className="loomwright-quiet approved-end" data-testid="approved-setup-cannot-turn-off">To turn it off here, update Loomwright first.</span>;
  const turnOff = async (): Promise<void> => {
    setAsking(false);
    if (busy) return;
    setBusy(true);
    onNotOff(null);
    const reply = await turnOffApprovedSetup(api);
    setBusy(false);
    if (reply.kind === "ok") {
      const { outcome, why, file } = reply.body;
      if (outcome === "on") onNotOff({ title: "Not turned off", text: notOffWords(why, file) });
      else if (outcome === "unknown") onNotOff({ title: "It isn't known whether it is off", text: "Loomwright gave no answer. Look at this page again in a minute." });
    } else if (reply.kind === "refused" && reply.error === "busy") onNotOff({ title: "Not turned off", text: notOffWords("busy", null) });
    else onNotOff({ title: reply.kind === "refused" ? "Not turned off" : "No answer to Turn off", failure: replyFailed(reply, { action: "Turn off the approved setup", request: "POST /loomwright/approved-setup/turn-off", undone: "it is still on", check: "This page says whether it is on." }) });
    polled.reload();
  };
  return (
    <>
      <span className="approved-end">
        <Button size="row" loading={busy || v.turning_off} onClick={() => setAsking(true)} data-testid="approved-setup-turn-off">
          Turn off
        </Button>
      </span>
      {asking ? (
        <Dialog
          kind="confirm"
          title="Turn off the approved setup?"
          description={
            <div className="approved-ask">
              {turnOffAsks(v.stopped_runs).map((t) => (
                <p key={t}>{t}</p>
              ))}
            </div>
          }
          cancelLabel="Keep it on"
          action={{ label: "Turn off", onAction: () => void turnOff() }}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </>
  );
}

/** What asks again once the check is on, and whether it can be turned off again: read before the first press, and shown on. */
function Asks({ view: v }: { readonly view: ApprovedSetupResponse }) {
  return (
    <div className="approved-band" data-tone="quiet" data-testid="approved-setup-asks">
      <b>When it asks</b>
      <p>Update Loomwright in Studio asks nothing more when GitHub confirms that its files are the published ones and nothing else changed. An update of Claude asks nothing either.</p>
      <p>It asks again for:</p>
      <ul>
        <li>an update of Loomwright made outside Studio, or one that Studio installs by itself</li>
        <li>a plugin, plugin source, connected tool or automatic command that is new or changed</li>
        <li>an instruction file that is new or changed without a merged pull request, or that is gone</li>
        <li>a project you add or move, when it has any of these of its own</li>
        <li>a lane that was already open when Loomwright was updated</li>
      </ul>
      {v.on ? null : <p>{v.can_turn_off ? "You can turn it off again on this page." : "It can't be turned off again here until you update Loomwright."}</p>}
    </div>
  );
}

// ---- the step --------------------------------------------------------------------------------------------------------

/** The places being read, and what each answered. */
interface Look {
  readonly places: readonly (number | null)[];
  readonly reads: readonly ApprovedSetupOpenResponse[];
  readonly done: boolean;
}

function Step({ api, polled, view: v, seenOn }: { readonly seenOn: boolean; readonly api: StudioBridge; readonly polled: Polled; readonly view: ApprovedSetupResponse }) {
  const [look, setLook] = useState<Look | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  /** The press made on this page, whose end is told here: its answer, and how many reads had begun by then. */
  const [mine, setMine] = useState<{ readonly view: ApprovedSetupResponse; readonly reads: number } | null>(null);
  const round = useRef(0);
  const running = pressing(v);

  const start = useCallback(
    async (view: ApprovedSetupResponse): Promise<void> => {
      const now = ++round.current;
      const open = openProjects(view);
      const places = [null, ...(open.length > 0 ? open : view.projects).map((p) => p.workspace_id)];
      setProblem(null);
      setMine(null);
      setLook({ places, reads: [], done: false });
      for (const place of places) {
        const reply = await openApprovedSetup(api, place);
        if (round.current !== now) return;
        if (reply.kind !== "ok") {
          setLook(null);
          setProblem(replyFailed(reply, { action: "Read the setup", request: "POST /loomwright/approved-setup/open", undone: "nothing was approved", check: "Press Look again." }));
          return;
        }
        setLook((l) => (l === null ? l : { ...l, reads: [...l.reads, reply.body] }));
      }
      setLook((l) => (l === null ? l : { ...l, done: true }));
      polled.reload();
    },
    [api, polled.reload],
  );
  // With something to approve it is read at once. An approved setup, one the owner turned off and a press under way wait
  // for a button.
  const begun = useRef(false);
  useEffect(() => {
    if (begun.current) return;
    begun.current = true;
    if (!turnedOff(v, seenOn) && (!v.on || openProjects(v).length > 0) && !running) void start(v);
  }, [v, running, start]);
  useEffect(
    () => () => {
      round.current += 1;
      begun.current = false;
    },
    [],
  );

  const approve = async (places: ReturnType<typeof planOf>["places"]): Promise<void> => {
    if (sending) return;
    setSending(true);
    setProblem(null);
    const reply = await approveApprovedSetup(api, places);
    setSending(false);
    if (reply.kind === "ok") {
      setMine({ view: reply.body, reads: polled.readsStarted() });
      setLook(null);
    } else setProblem(replyFailed(reply, { action: "Approve the setup", request: "POST /loomwright/approved-setup/approve", undone: "nothing was approved", check: "Press Look again before you approve." }));
    polled.reload();
  };

  // Until a read that began after the press is here, the press's own answer says where it stands.
  const known = mine === null || v.press?.started_at === mine.view.press?.started_at;
  if (!known && (polled.lastOkSeq ?? 0) <= (mine?.reads ?? 0)) return <Pressing view={mine?.view ?? v} />;
  if (running) return <Pressing view={v} />;
  const again = (
    <Button onClick={() => void start(v)} data-testid="approved-setup-again">
      {turnedOff(v, seenOn) && look === null ? "See what it covers" : "Look again"}
    </Button>
  );
  if (!known) {
    return (
      <section className="approved-step" role="status" data-testid="approved-setup-lost">
        <div className="approved-band">
          <b>It isn&apos;t known what was approved</b>
          <p>Studio&apos;s service started again before it was done. Look again to see what is left.</p>
        </div>
        <div className="approved-actions">{again}</div>
      </section>
    );
  }
  if (mine !== null) return <Ended view={v} again={again} />;
  if (look === null) {
    return (
      <section className="approved-step">
        <Unfinished view={v} />
        {v.on ? (
          <header>
            <h2>{titleOf(v)}</h2>
            <p>{leadOf(v)}</p>
          </header>
        ) : (
          <div className="approved-band" data-tone="quiet" data-testid="approved-setup-off">
            <b>The check is off</b>
            {!turnedOff(v, seenOn) ? (
              <p>Nothing was approved and a changed setup doesn&apos;t stop a run. You can turn it on here whenever you want.</p>
            ) : (
              <p>{`${v.turned_off_at === null ? "It was turned off" : `You turned it off ${offWhen(v.turned_off_at)}`}. A changed setup doesn't stop a run.`}</p>
            )}
          </div>
        )}
        <FailureText failure={problem} className="loomwright-problem" />
        <div className="approved-actions">{again}</div>
      </section>
    );
  }
  return (
    <section className="approved-step" data-testid="approved-setup-step">
      <Unfinished view={v} />
      <header>
        <h2>{titleOf(v)}</h2>
        <p>{leadOf(v)}</p>
      </header>
      {look.done ? null : <LoadingLine text={`Reading ${look.reads.length + 1} of ${look.places.length}: ${nameAt(v, look.places[look.reads.length])}. Each can take half a minute.`} className="loomwright-note" />}
      {look.done ? <Shown key={round.current} view={v} reads={look.reads} sending={sending} problem={problem} onApprove={(p) => void approve(p)} onLeave={() => setLook(null)} again={again} /> : null}
    </section>
  );
}

const offWhen = (at: string): string => `${new Date(at).toDateString() === new Date().toDateString() ? "today at" : "on"} ${when(at)}`;

const nameAt = (v: ApprovedSetupResponse, place: number | null | undefined): string => (place === null || place === undefined ? "what your projects share" : printable(v.projects.find((p) => p.workspace_id === place)?.project ?? "a project"));

function Shown({ view: v, reads, sending, problem, onApprove, onLeave, again }: { readonly view: ApprovedSetupResponse; readonly reads: readonly ApprovedSetupOpenResponse[]; readonly sending: boolean; readonly problem: Failure | null; readonly onApprove: (places: ReturnType<typeof planOf>["places"]) => void; readonly onLeave: () => void; readonly again: React.ReactNode }) {
  const [showed, setShowed] = useState<ReadonlySet<string>>(new Set());
  const facts = useMemo(() => {
    const shared = reads.find((r) => r.workspace_id === null);
    const projects = reads.filter((r) => r.workspace_id !== null);
    return { groups: [...(shared === undefined ? [] : sharedGroups(shared, !v.on)), ...projects.map((p) => projectGroup(p, !v.on || v.projects.find((q) => q.workspace_id === p.workspace_id)?.covered_at === null))], warnings: lookTwice(reads), left: leftoversOf(projects), hidden: reads.flatMap(hiddenKeys), projects: projects.length, named: reads.some((r) => r.review.changes.some((c) => c.not_shown === "first_approval")) };
  }, [reads, v.on, v.projects]);
  const left = useMemo(() => new Set(facts.hidden.filter((k) => !showed.has(k))), [facts, showed]);
  const mustShow = useMemo((): MustShow => ({ left, shown: (key) => setShowed((s) => new Set(s).add(key)) }), [left]);
  const plan = planOf(reads, v.on);
  return (
    <MustShowContext value={mustShow}>
      {plan.blocked === undefined ? null : (
        <div className="approved-band" data-testid="approved-setup-blocked">
          <b>Nothing can be approved yet</b>
          <p>{plan.blocked}</p>
        </div>
      )}
      {facts.warnings.length === 0 && facts.left.length === 0 ? null : (
        <div className="approved-band" data-testid="approved-setup-warnings">
          <b>Worth a look</b>
          {facts.warnings.map((w) => (
            <p key={w.text}>
              {`${w.text}: `}
              {w.names.map((n, i) => (
                <Fragment key={`${i}:${n}`}>
                  {i === 0 ? null : ", "}
                  <code>{n}</code>
                </Fragment>
              ))}
              {w.more === 0 ? "." : ` and ${counted(w.more, "more", "more")}.`}
            </p>
          ))}
          {facts.left.map((l) => (
            <p key={`${l.project}:${l.folder}`}>
              {`${counted(l.files, "file")} in ${printable(l.project)} ${l.files === 1 ? "is" : "are"} what a tool left in `}
              <code>{l.folder}</code>
              {". When that tool runs again, a run would stop. If you don't need them, delete that folder first and look again."}
            </p>
          ))}
        </div>
      )}
      {facts.named ? <p className="loomwright-note">Loomwright gives the names of your files here and not their text. Open a file yourself if you want to read it first.</p> : null}
      {facts.groups.length === 0 ? null : (
        <div className="approved-groups">
          {facts.groups.map((g) => (
            <Group key={g.id} group={g} left={left} />
          ))}
        </div>
      )}
      {plan.left.length === 0 || plan.blocked !== undefined ? null : (
        <div className="approved-band" data-testid="approved-setup-left">
          <b>{`${listed(plan.left.map((l) => l.project))} would be left out`}</b>
          {plan.left.map((l) => (
            <p key={l.project}>{`${l.project}: ${l.why}`}</p>
          ))}
          <p>{`A run you leave working there would stop until ${plan.left.length === 1 ? "it is" : "they are"} approved.`}</p>
        </div>
      )}
      {v.on || plan.blocked !== undefined ? null : <Asks view={v} />}
      {v.on || plan.blocked !== undefined ? null : (
        <div className="approved-band" data-tone="quiet" data-testid="approved-setup-unsaved">
          <b>Projects you haven&apos;t saved in Studio</b>
          <p>{`This doesn't cover them. After your yes, a run you leave working there stops too, also one you started in a terminal, when that project has its own connected tools, automatic commands or plugins, or instruction files that didn't come through a merged pull request.`}</p>
          {v.unsaved.length === 0 ? null : <p>{`Studio knows of ${listed(v.unsaved.map((n) => printable(n)))}.`}</p>}
          <p>Save such a project in Studio first and look again, or approve it there with Loomwright&apos;s own command.</p>
        </div>
      )}
      <FailureText failure={problem} className="loomwright-problem" />
      {!plan.some ? <p data-testid="approved-setup-none">Nothing is different from what you approved.</p> : null}
      <footer className="approved-foot">
        <div className="approved-actions">
          {plan.places.length > 0 && plan.some && problem === null ? (
            <Button variant="primary" loading={sending} disabled={left.size > 0} onClick={() => onApprove(plan.places)} data-testid="approved-setup-approve">
              {plan.left.length === 0 ? "Approve all of it" : "Approve the rest"}
            </Button>
          ) : (
            again
          )}
          {plan.some ? (
            <Button variant="ghost" disabled={sending} onClick={onLeave} data-testid="approved-setup-leave">
              Not now
            </Button>
          ) : null}
        </div>
        {left.size > 0 ? <p data-testid="approved-setup-must-show">{`${counted(left.size, "hidden part")} may hold more than a key. Press Show there first, then you can approve.`}</p> : null}
        <p className="loomwright-note">{`${coversWords(plan.places.length === 0 ? facts.projects : plan.places.length - 1)} Only a press here approves it.`}</p>
      </footer>
    </MustShowContext>
  );
}

const leftoversOf = (projects: readonly ApprovedSetupOpenResponse[]): { readonly project: string; readonly folder: string; readonly files: number }[] => projects.flatMap((p) => leftovers(p).map((l) => ({ project: p.project ?? "", ...l })));

/** Those that must be seen before Approve, or can't be approved, come first, so that no page of a long list hides one. */
const neededFirst = <T,>(all: readonly T[], itemsOf: (t: T) => readonly Item[], left: ReadonlySet<string>): readonly T[] => {
  const needed = new Set(all.filter((t) => opensFirst(itemsOf(t), left)));
  return needed.size === 0 ? all : [...needed, ...all.filter((t) => !needed.has(t))];
};
const hasHidden = (items: readonly Item[], left: ReadonlySet<string>): boolean => left.size > 0 && items.some(({ change, lines }) => (["added", "removed"] as const).some((side) => (lines?.[side] ?? []).some((l) => left.has(lineKey(change, side, l)))));
/** What has to be seen before Approve, or can't be approved, is open from the start. */
const opensFirst = (items: readonly Item[], left: ReadonlySet<string>): boolean => items.some((i) => i.change.cannot_approve !== null) || hasHidden(items, left);

function Group({ group: g, left }: { readonly group: SetupGroup; readonly left: ReadonlySet<string> }) {
  const [first] = useState(() => opensFirst(g.items, left));
  const [open, setOpen] = useState(first);
  return (
    <Fold title={g.title} side={g.side} open={first} onToggle={setOpen} testId={`approved-setup-group-${g.id}`}>
      {g.notes.map((n) => (
        <p className="loomwright-note" key={n}>
          {n}
        </p>
      ))}
      {open ? <Rows items={g.items} left={left} first={g.first} /> : null}
    </Fold>
  );
}

/** Files drawn at a time. */
const PAGE = 100;

function Rows({ items, under, left, first }: { readonly first: boolean; readonly items: readonly Item[]; readonly under?: string; readonly left: ReadonlySet<string> }) {
  // As it was when the list was opened: a row must not move when its part is shown.
  const [must] = useState(left);
  const rows = useMemo(() => neededFirst(rowsOf(items, under), (r) => ("item" in r ? [r.item] : r.items), must), [items, under, must]);
  const [shown, setShown] = useState(PAGE);
  return (
    <div className="approved-rows">
      {rows.slice(0, shown).map((r, i) => ("item" in r ? <Change key={`${i}:${r.item.change.scope}:${r.item.change.name}`} item={r.item} note={runsWhen(r.item.change)} folded first={first} fresh={null} /> : <Folder key={`folder:${r.folder}`} row={r} left={left} first={first} />))}
      {rows.length <= shown ? null : (
        <Button size="row" onClick={() => setShown((n) => n + PAGE)}>
          {`Show ${Math.min(PAGE, rows.length - shown)} more of ${rows.length - shown}`}
        </Button>
      )}
    </div>
  );
}

function Folder({ row: r, left, first }: { readonly first: boolean; readonly row: Extract<Row, { readonly folder: string }>; readonly left: ReadonlySet<string> }) {
  const [open, setOpen] = useState(() => opensFirst(r.items, left));
  const plugin = r.items[0]?.change.scope.startsWith("plugin:") === true;
  return (
    <div className="setup-change">
      <button type="button" className="setup-head" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="approved-setup-folder">
        <code className="setup-name">{r.folder}</code>
        {r.leftover ? <span className="setup-word">left by a tool</span> : null}
        <span className="setup-counts">{counted(filesIn(r.items), "file")}</span>
      </button>
      {/* A plugin's files are listed as they are; a folder shows what is in it, again in folders. */}
      {open ? <div className="approved-inside">{plugin ? <Paged items={r.items} left={left} first={first} /> : <Rows items={r.items} under={`${r.folder}/`} left={left} first={first} />}</div> : null}
    </div>
  );
}

function Paged({ items: all, left, first }: { readonly first: boolean; readonly items: readonly Item[]; readonly left: ReadonlySet<string> }) {
  const [must] = useState(left);
  const items = useMemo(() => neededFirst(all, (i) => [i], must), [all, must]);
  const [shown, setShown] = useState(PAGE);
  return (
    <div className="approved-rows">
      {items.slice(0, shown).map((item, i) => (
        <Change key={`${i}:${item.change.name}`} item={item} folded first={first} fresh={null} />
      ))}
      {items.length <= shown ? null : (
        <Button size="row" onClick={() => setShown((n) => n + PAGE)}>
          {`Show ${Math.min(PAGE, items.length - shown)} more of ${items.length - shown}`}
        </Button>
      )}
    </div>
  );
}

// ---- after the press -------------------------------------------------------------------------------------------------

function Places({ view: v }: { readonly view: ApprovedSetupResponse }) {
  return (
    <ul className="approved-places">
      {(v.press?.places ?? []).map((p) => (
        <li key={String(p.workspace_id)} data-outcome={p.outcome}>
          <b>{placeName(p)}</b> {placeWords(p)}.
        </li>
      ))}
    </ul>
  );
}

const fine = (p: ApprovedSetupPlaceResult): boolean => p.outcome === "recorded" || p.outcome === "matches";

/** The last press, while something it didn't approve still isn't: also after the page was left meanwhile. */
function Unfinished({ view: v }: { readonly view: ApprovedSetupResponse }) {
  const { press } = v;
  if (press === null || press.finished_at === null) return null;
  const { finished_at } = press;
  const since = (p: ApprovedSetupPlaceResult): boolean =>
    p.workspace_id === null ? v.approvals.some((a) => a.at > finished_at && a.places.some((q) => q.workspace_id === null && !q.partly)) : (v.projects.find((q) => q.workspace_id === p.workspace_id)?.covered_at ?? "") > finished_at || !v.projects.some((q) => q.workspace_id === p.workspace_id);
  if (press.places.every((p) => fine(p) || since(p))) return null;
  return (
    <div className="approved-band" data-testid="approved-setup-unfinished">
      <b>{`Your press at ${when(press.started_at)} didn't approve everything`}</b>
      <Places view={v} />
    </div>
  );
}

function Pressing({ view: v }: { readonly view: ApprovedSetupResponse }) {
  const places = v.press?.places ?? [];
  const at = Math.min(places.filter((p) => p.outcome !== "waiting").length + 1, places.length);
  return (
    <section className="approved-step" data-testid="approved-setup-pressing">
      <LoadingLine text={`Loomwright is checking everything once more and recording it, ${at} of ${places.length}. You can leave this page.`} className="loomwright-note" />
      <Places view={v} />
    </section>
  );
}

function Ended({ view: v, again }: { readonly view: ApprovedSetupResponse; readonly again: React.ReactNode }) {
  const places = v.press?.places ?? [];
  const recorded = places.filter(fine);
  const projects = recorded.filter((p) => p.workspace_id !== null).length;
  const all = recorded.length === places.length;
  return (
    <section className="approved-step" role="status" data-testid="approved-setup-ended">
      <div className="approved-band" data-tone={all ? "ok" : undefined}>
        <b>{!places.some((p) => p.outcome === "recorded") ? (all ? "Nothing was left to approve" : "Nothing was approved") : `${all ? "Approved" : "Partly approved"} at ${when(v.press?.finished_at)}`}</b>
        {all ? <p>{`Your setup${projects === 0 ? " is" : ` and ${projects === 1 ? "this project" : `these ${projects} projects`} are`} covered. A run you leave working now stops if any of it changes without your yes.`}</p> : <Places view={v} />}
        {all || recorded.length === 0 ? null : <p>A run you leave working in what isn&apos;t approved stops until it is.</p>}
      </div>
      {all ? null : <div className="approved-actions">{again}</div>}
    </section>
  );
}

function Past({ view: v }: { readonly view: ApprovedSetupResponse }) {
  return (
    <section className="approved-past" aria-label="Past approvals">
      <h3>Past approvals</h3>
      {v.approvals.length === 0 ? (
        <p className="loomwright-note">None yet.</p>
      ) : (
        <ul data-testid="approved-setup-past">
          {v.approvals.map((a) => (
            <li key={`${a.at}:${a.how}`}>
              <b>{howWords(a)}</b>
              <time dateTime={a.at}>{when(a.at)}</time>
              <p>{coveredWords(a)}</p>
            </li>
          ))}
        </ul>
      )}
      <p className="loomwright-note">Each entry says what it covered and when, not the lines. An approval made outside Studio isn&apos;t listed.</p>
    </section>
  );
}
