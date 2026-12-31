// The card for a changed setup (D225, D304; `docs/design/evidence/setup-approval/`): what changed, line by line, who waits,
// and the one press that approves it. Drawn on the Approvals screen only.
//
// - The lines are read each time the card opens and live in this component alone: no store, no cache, no log. They are
//   text children, never markup, with every invisible character written out.
// - A value Loomwright takes for a key stays hidden until Show. A hidden one says so; it is a hint and not a promise.
// - Approve sends the fingerprint of the lines on the screen. When anything moved, nothing was approved: the card reads
//   again and marks what is new. There is no key for it, and no "always".
// - "Put the old version back" (D225, step 6) isn't built, so its button isn't here.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Approval, SetupCardApproveResponse, SetupCardLaterResponse, SetupCardOpenResponse, SetupCardPayload, SetupReviewChange, SetupReviewLine, SetupReviewRead, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureLine } from "../../components/Failure/Failure";
import { failed } from "../../components/Failure/failure-log";
import type { FailureReport } from "../../components/Failure/failure-model";
import { dateTimeText, timeText } from "../../components/format";
import { LoadingLine } from "../../components/Loader/Loader";
import { liveStoreFor } from "../../store/react";
import {
  cannotApproveWords,
  changeHeading,
  changeName,
  changedValues,
  everywhere,
  lineKey,
  lineKeys,
  lineParts,
  lineText,
  mayHideMore,
  notShownWords,
  refusedWords,
  setupEndWords,
  setupRunWords,
  setupTitle,
  setupWarnings,
  unreadableWords,
  valueChanged,
  waitingSentence,
  warningNames,
} from "./setup-approval";
import { printable } from "./printable";
import "./setup-approval.css";

/** With more changes than this, each is folded until it is opened. */
const OPEN_UP_TO = 6;
/** Changes of one group drawn at a time. */
const PAGE = 100;

/** Every line of a read whose hidden part may hold more than a key. */
export const hiddenKeys = (read: SetupReviewRead): string[] =>
  read.review.changes.flatMap((c, i) => (["added", "removed"] as const).flatMap((side) => (read.lines[i]?.[side] ?? []).filter(mayHideMore).map((l) => lineKey(c, side, l))));

/** Lines whose hidden part has to be shown before Approve, and how a line says that it was. */
export interface MustShow {
  readonly left: ReadonlySet<string>;
  readonly shown: (key: string) => void;
}
export const MustShowContext = createContext<MustShow>({ left: new Set(), shown: () => undefined });

interface Band {
  readonly title: string;
  readonly text: string;
  readonly report?: FailureReport;
}

export const when = (iso: string | null | undefined): string => {
  const at = new Date(iso ?? "");
  if (Number.isNaN(at.getTime())) return "an unknown time";
  const day = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  return at.toDateString() === new Date().toDateString() ? timeText(at, day) : dateTimeText(at, { day: "numeric", month: "short", ...day });
};

export function SetupApprovalCard({ api, approval: a, card, titleId }: { readonly api: StudioBridge; readonly approval: Approval; readonly card: SetupCardPayload; readonly titleId: string }) {
  const pending = a.status === "pending";
  const [read, setRead] = useState<SetupReviewRead | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string> | null>(null);
  const [band, setBand] = useState<Band | null>(null);
  const [busy, setBusy] = useState<"open" | "approve" | "later" | null>(null);
  const [showed, setShowed] = useState<ReadonlySet<string>>(new Set());
  const seen = useRef<ReadonlySet<string> | null>(null);
  const alive = useRef(true);
  const store = liveStoreFor(api);

  /** Read what changed now. `keep`: leave the band, and mark what wasn't there at the last read. */
  const open = useCallback(
    async (keep: boolean, moved = false): Promise<void> => {
      setBusy("open");
      if (!keep) setBand(null);
      const result = await api.request<SetupCardOpenResponse>({ method: "POST", path: "/loomwright/setup-cards/:id/open", params: { id: a.id } }).catch(() => undefined);
      if (!alive.current) return;
      setBusy(null);
      if (result?.ok === true) {
        const now = { review: result.body.review, lines: result.body.lines };
        const keys = lineKeys(now);
        const before = seen.current;
        const newer = keep && before !== null ? new Set([...keys].filter((k) => !before.has(k))) : null;
        setFresh(newer);
        if (moved) setBand({ title: "Nothing was approved", text: `Something changed after this was read. Read it again. ${newer !== null && newer.size > 0 ? "What is new is marked." : "Nothing can be marked: what changed is something taken away, or a part that isn't shown."}` });
        seen.current = keys;
        setRead(now);
      } else {
        setRead(null);
        const failure = failed(result, { action: "Read what changed", request: "POST /loomwright/setup-cards/:id/open", undone: "nothing was approved", check: "Press Check again." });
        setBand({ title: "Studio couldn't read what changed", text: failure.text, report: failure.report });
      }
      store.refetch("approvals");
    },
    [api, a.id, store],
  );
  useEffect(() => {
    alive.current = true;
    if (pending) void open(false);
    return () => {
      alive.current = false;
    };
    // Once for each card: a settled card has nothing to read.
  }, [a.id, pending, open]);

  const approve = async (reviewId: string): Promise<void> => {
    if (busy !== null) return;
    setBusy("approve");
    setBand(null);
    const result = await api.request<SetupCardApproveResponse>({ method: "POST", path: "/loomwright/setup-cards/:id/approve", params: { id: a.id }, body: { review_id: reviewId } }).catch(() => undefined);
    if (!alive.current) return;
    if (result?.ok === true && result.body.outcome === "recorded") {
      setBusy(null);
      store.refetch("approvals");
      return;
    }
    const code = result !== undefined && !result.ok && "body" in result ? result.body.error : undefined;
    const moved = result?.ok === true ? result.body.outcome === "moved" : code === "not_shown";
    if (moved) setBand({ title: "Nothing was approved", text: "Something changed after this was read. Studio is reading it again." });
    else if (result?.ok === true && result.body.outcome === "partly") setBand({ title: "Part of it was approved", text: "Loomwright can't approve the rest as it is, so nothing was started. What is left is below." });
    else if (result?.ok === true && result.body.outcome === "refused") setBand({ title: "Nothing was approved", text: refusedWords(result.body.why) });
    else if (result?.ok === true) setBand({ title: "Studio didn't get an answer", text: "It is reading your setup again to see whether your approval was recorded." });
    else {
      const failure = failed(result, { action: "Approve a setup change", request: "POST /loomwright/setup-cards/:id/approve", undone: "nothing was approved", check: "Look at the card again before you press a second time." });
      setBand({ title: "This press may not have arrived", text: failure.text, report: failure.report });
    }
    await open(true, moved);
  };

  const later = async (): Promise<void> => {
    if (busy !== null) return;
    setBusy("later");
    const result = await api.request<SetupCardLaterResponse>({ method: "POST", path: "/loomwright/setup-cards/:id/later", params: { id: a.id } }).catch(() => undefined);
    if (!alive.current) return;
    setBusy(null);
    if (result?.ok !== true) {
      const failure = failed(result, { action: "Leave a card for later", request: "POST /loomwright/setup-cards/:id/later", undone: "nothing changed: the card waits as before", check: "Nothing more is needed." });
      setBand({ title: "That wasn't noted", text: failure.text, report: failure.report });
    }
    store.refetch("approvals");
  };

  const left = useMemo(() => {
    return new Set((read === null ? [] : hiddenKeys(read)).filter((k) => !showed.has(k)));
  }, [read, showed]);
  const mustShow = useMemo((): MustShow => ({ left, shown: (key) => setShowed((s) => new Set(s).add(key)) }), [left]);
  const runs = new Set(card.waiting.map((w) => w.run_id)).size;
  const goesOn = card.lane !== null ? `lane ${printable(card.lane.lane)}` : card.waiting.every((w) => w.lane !== null) ? (card.waiting.length === 1 ? "the lane" : "the lanes") : runs > 1 ? "the runs" : "the run";
  if (!pending) return <Settled approval={a} titleId={titleId} title={setupTitle(card)} />;

  const review = read?.review;
  const everyProject = review?.changes.some(everywhere) ?? false;
  const canApprove = review?.state === "changes" && review.can_approve && review.review_id !== null;
  return (
    <div className="setup-approval" data-testid="setup-card" data-state={review?.state ?? "reading"}>
      <div role="status">{band === null ? null : <BandLine band={band} />}</div>
      <header>
        <h2 className="approvals-title" id={titleId} data-testid="approval-action">
          {fresh !== null && fresh.size > 0 ? `${setupTitle(card)} again` : `${setupTitle(card)}. ${goesOn.charAt(0).toUpperCase()}${goesOn.slice(1)} ${/^the \w+s$/.test(goesOn) ? "are" : "is"} waiting for you.`}
        </h2>
        <p>{waitingSentence(card)}</p>
        {typeof a.setup?.left_at === "string" ? <p className="approvals-note">{`You left this for later at ${when(a.setup.left_at)}.`}</p> : null}
      </header>
      {busy === "open" ? <LoadingLine text="Reading what changed. This can take half a minute." className="approvals-note" /> : null}
      {read === null || review === undefined ? null : review.state === "changes" ? (
        <MustShowContext value={mustShow}>
          <Changes key={review.review_id ?? review.read_at} read={read} card={card} fresh={fresh} />
        </MustShowContext>
      ) : review.state === "none" ? (
        <p>Nothing is different any more.</p>
      ) : (
        <p data-testid="setup-unreadable">{review.state === "not_supported" ? "This version of Loomwright can't say what changed. Update it in Settings." : unreadableWords(review)} Nothing can be approved until Studio can read it all.</p>
      )}
      {!canApprove ? null : (
        <dl className="setup-if">
          <dt>If you approve</dt>
          <dd>{`Exactly this becomes the approved version, and ${goesOn} ${/^the \w+s$/.test(goesOn) ? "start" : "starts"} again.`}</dd>
          <dt>If you don&apos;t</dt>
          <dd>{`Nothing is changed or deleted. Unattended runs stay stopped in ${everyProject ? "every project, because this applies to all of them" : printable(card.project)}.`}</dd>
        </dl>
      )}
      <footer className="setup-foot">
        <div className="approvals-actions">
          {canApprove && busy !== "open" ? (
            <Button variant="primary" loading={busy === "approve"} disabled={busy === "later" || left.size > 0} onClick={() => void approve(review.review_id as string)} data-testid="setup-approve">
              {`Approve and start ${goesOn}`}
            </Button>
          ) : busy === "open" || canApprove ? null : (
            <Button variant="secondary" disabled={busy !== null} onClick={() => void open(false)} data-testid="setup-again">
              Check again
            </Button>
          )}
          <Button variant="ghost" loading={busy === "later"} disabled={busy === "approve" || busy === "open"} onClick={() => void later()} data-testid="setup-later">
            Not now
          </Button>
        </div>
        {canApprove && left.size > 0 && busy !== "open" ? <p data-testid="setup-must-show">{`${left.size === 1 ? "One hidden part" : `${left.size} hidden parts`} may hold more than a key. Press Show there first, then you can approve.${(read?.review.changes.length ?? 0) > PAGE ? " It may be further down a list that isn't shown whole." : ""}`}</p> : null}
        <p className="approvals-note">Only a press here approves this. Wright, LW Manager, lanes, voice and your phone can&apos;t.</p>
      </footer>
    </div>
  );
}

function BandLine({ band }: { readonly band: Band }) {
  return (
    <FailureLine report={band.report}>
      <div className="setup-band" data-testid="setup-band">
        <b>{band.title}</b>
        <p>{band.text}</p>
      </div>
    </FailureLine>
  );
}

function Settled({ approval: a, title, titleId }: { readonly approval: Approval; readonly title: string; readonly titleId: string }) {
  return (
    <div className="setup-approval" data-testid="setup-card" data-state="settled">
      <header>
        <h2 className="approvals-title" id={titleId} data-testid="approval-action">
          {title}
        </h2>
      </header>
      <div role="status" data-testid="approval-outcome">
        <p>
          <b>{`${a.status === "approved" ? "Approved" : "Closed"} at ${when(a.decided_at)}.`}</b> {setupEndWords(a)}
        </p>
        {(a.setup?.runs ?? []).length === 0 ? null : (
          <ul className="setup-runs">
            {(a.setup?.runs ?? []).map((r) => (
              <li key={`${r.run_id}:${r.lane}`}>{setupRunWords(r)}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---- what changed ----------------------------------------------------------------------------------------------------

export interface Item {
  readonly change: SetupReviewChange;
  readonly lines: SetupReviewRead["lines"][number] | undefined;
}

function Changes({ read, card, fresh }: { readonly read: SetupReviewRead; readonly card: SetupCardPayload; readonly fresh: ReadonlySet<string> | null }) {
  const { groups, warnings } = useMemo(() => {
    const byHeading = new Map<string, Item[]>();
    read.review.changes.forEach((change, i) => {
      const heading = changeHeading(change, card);
      byHeading.set(heading, [...(byHeading.get(heading) ?? []), { change, lines: read.lines[i] }]);
    });
    return { groups: [...byHeading], warnings: setupWarnings(read) };
  }, [read, card]);
  const folded = read.review.changes.length > OPEN_UP_TO;
  return (
    <>
      {warnings.length === 0 ? null : (
        <div className="setup-band">
          {warnings.map((w) => (
            <p key={w.title} data-testid="setup-warning" data-kind={w.kind}>
              <b>{w.title}</b> {`in ${warningNames(w)}.`}
            </p>
          ))}
          <p>Check that you put it there. Studio points out programs in new places, web addresses and characters you can&apos;t see. It doesn&apos;t judge the rest.</p>
        </div>
      )}
      {folded ? <p data-testid="setup-count">{`${read.review.changes.length} things changed. Open one to see its lines.`}</p> : null}
      {groups.map(([heading, items]) => (
        <Group key={heading} heading={heading} items={items} folded={folded} fresh={fresh} />
      ))}
    </>
  );
}

function Group({ heading, items, folded, fresh }: { readonly heading: string; readonly items: readonly Item[]; readonly folded: boolean; readonly fresh: ReadonlySet<string> | null }) {
  const [shown, setShown] = useState(PAGE);
  return (
    <section className="setup-group" aria-label={heading}>
      <h3>
        {heading}
        {items.length === 1 ? null : <span className="approvals-note">{` ${items.length}`}</span>}
      </h3>
      {items.slice(0, shown).map((item, i) => (
        <Change key={`${i}:${item.change.scope}:${item.change.name}`} item={item} folded={folded} fresh={fresh} />
      ))}
      {items.length <= shown ? null : (
        <Button size="row" onClick={() => setShown((n) => n + PAGE)}>
          {`Show ${Math.min(PAGE, items.length - shown)} more of ${items.length - shown}`}
        </Button>
      )}
    </section>
  );
}

export function Change({ item: { change: c, lines }, folded, fresh, first = false, note }: { /** What the name alone doesn't say. */ readonly note?: string; /** Of a first approval (D317): what is new doesn't say so, and the page says once that a file has no text. What changed or is gone still does. */ readonly first?: boolean; readonly item: Item; readonly folded: boolean; readonly fresh: ReadonlySet<string> | null }) {
  const isNew = (side: "added" | "removed", l: SetupReviewLine): boolean => fresh?.has(lineKey(c, side, l)) === true;
  const marked = (["added", "removed"] as const).some((side) => (lines?.[side] ?? []).some((l) => isNew(side, l)));
  const { left, shown: tell } = useContext(MustShowContext);
  const unseen = [...new Set((["added", "removed"] as const).flatMap((side) => (lines?.[side] ?? []).map((l) => lineKey(c, side, l))))].filter((k) => left.has(k));
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(!folded || marked || c.cannot_approve !== null || unseen.length > 0);
  const plain = first && c.change === "new";
  const changed = useMemo(() => (lines === undefined ? new Set<string>() : changedValues(lines)), [lines]);
  const hidden = notShownWords(c, lines);
  const head: ReactNode = (
    <>
      <code className="setup-name">{changeName(c)}</code>
      {note === undefined ? null : <span className="setup-word">{note}</span>}
      {folded && hidden !== undefined && !(first && c.not_shown === "first_approval" && c.link !== true) ? <span className="setup-word">{c.link === true ? "a link" : "not all shown"}</span> : null}
      {c.change === "changed" || plain ? null : <span className="setup-word">{c.change === "new" ? "new" : "gone"}</span>}
      {plain ? null : <span className="setup-counts" aria-label={`${c.lines_added} lines added, ${c.lines_removed} removed`}>
        {c.lines_added === 0 ? null : <span data-side="added">{`+${c.lines_added}`}</span>} {c.lines_removed === 0 ? null : <span data-side="removed">{`−${c.lines_removed}`}</span>}
      </span>}
    </>
  );
  return (
    <div className="setup-change" data-testid="setup-change">
      {folded ? (
        <button type="button" className="setup-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {head}
        </button>
      ) : (
        <div className="setup-head">{head}</div>
      )}
      {!open ? null : (
        <>
          {c.cannot_approve === null ? null : <p className="setup-cannot">{cannotApproveWords(c.cannot_approve)}</p>}
          {hidden === undefined ? null : <p className="setup-hidden-note">{hidden}</p>}
          {unseen.length < 2 ? null : (
            <Button
              size="row"
              onClick={() => {
                setAll(true);
                unseen.forEach(tell);
              }}
            >
              {`Show all ${unseen.length} hidden parts here`}
            </Button>
          )}
          <div className="setup-lines">
            {(["removed", "added"] as const).flatMap((side) =>
              (lines?.[side] ?? []).map((l, i) => <Line key={`${side}:${i}`} line={l} side={side} id={lineKey(c, side, l)} all={all && mayHideMore(l)} fresh={isNew(side, l)} changed={valueChanged(l, changed)} />),
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Line({ id, line, side, all, fresh, changed }: { readonly id: string; /** The whole file's were shown at once. */ readonly all: boolean; readonly line: SetupReviewLine; readonly side: "added" | "removed"; readonly fresh: boolean; readonly changed: boolean }) {
  const [own, setOwn] = useState<boolean>();
  const shown = own ?? all;
  const { left, shown: tell } = useContext(MustShowContext);
  const more = left.has(id);
  const parts = lineParts(line);
  return (
    <div className="setup-line" data-side={side} data-new={fresh || undefined} data-testid="setup-line">
      <span className="setup-sign" role="img" aria-label={`${side}${fresh ? ", new since you last read it" : ""}`}>
        {side === "added" ? "+" : "−"}
      </span>
      <span className="setup-text">
        {parts.map((p, i) => (p.hidden && !shown ? <span className="setup-value" key={i}>{more ? `${Array.from(p.text).length} characters hidden, maybe more than a key` : changed ? "value hidden, changed" : "value hidden"}</span> : <span key={i}>{lineText(p.text)}</span>))}
        {line.cut ? <span className="setup-value">cut short</span> : null}
        {parts.some((p) => p.hidden) ? (
          <button type="button" className="setup-show" onClick={() => {
              setOwn(!shown);
              tell(id);
            }}>
            {shown ? "Hide" : "Show"}
          </button>
        ) : null}
      </span>
    </div>
  );
}
