// D187, D193: a list of requirement items, drawn the same way on the Requirements tab and the Runs tab. One row per item:
// its title, one plain line on where it stands, its PR and badge, and (on Requirements) Preview and Discuss. The file
// path and what Loomwright's own list says are one click away, in the row's panel. Every file name, title and board
// value is untrusted text, rendered as text. A PR opens only through the app's link allowlist, from its number and the
// saved repo, never from board text.
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { LaneRunView, RequirementFile, StudioBridge } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { openLink } from "../../shell/open-link";
import { safe } from "../settings/model";
import { runIdOf, stateWords } from "./model";
import { MarkDone } from "./MarkDone";
import { RequirementPreview } from "./RequirementPreview";
import { type BuiltSign, type SharedItem, askedByRun, builtWords, doneWords, itemTitle, runItemWords, sendable } from "./requirement-groups";
import { type ItemRow, localWords } from "./requirement-items";
import type { OtherRunsOf } from "./other-runs";
import { OtherRunsMark } from "./OtherRunsMark";
import { automateRunLink } from "./route";
import { useKept } from "../../shell/navigation";

/** Rows drawn at first; "Show more" adds this many again (a project can hold hundreds). */
export const ITEMS_PAGE = 100;

/** A PR link from its number and the saved repo only, or null. */
function prUrl(repo: string | null, n: number): string | null {
  return repo !== null && /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}/pull/${n}` : null;
}

/** The number a PR value names (`#12` or a pull URL), or null. */
export function prNumberOf(pr: string | null): number | null {
  const m = pr === null ? null : /(?:\/pull\/|^#?)([1-9][0-9]{0,8})\/?$/.exec(pr.trim());
  return m === null ? null : Number(m[1]);
}

export function PrLink({ api, repo, pr }: { readonly api: StudioBridge; readonly repo: string | null; readonly pr: number }) {
  const url = prUrl(repo, pr);
  if (url === null) return <span>{`PR ${pr}`}</span>;
  return (
    <button type="button" className="loomwright-link" title={url} onClick={() => void openLink(api, url)}>
      {`PR ${pr}`}
    </button>
  );
}

export interface ItemContext {
  readonly api: StudioBridge;
  readonly workspace: number;
  readonly repo: string | null;
  readonly lanes: readonly LaneRunView[];
  readonly onDiscuss?: (file: RequirementFile) => void;
  /** Open the conversation that checks whether an item is already built. */
  readonly onCheckBuilt?: (file: RequirementFile, sign: BuiltSign) => void;
  /** D322: an item was marked done, or the try failed: read the list again. Absent: it is not offered. */
  readonly onMarkedDone?: () => void;
  /** The project keeps its requirements on a branch of their own, so a done mark is pushed. */
  readonly pushesMarks?: boolean;
  /** D194, D195: the ticks on items ready to start and on drafts (the Requirements tab); absent: no tick is offered. */
  readonly ticks?: ItemTicks;
  /** D195: the open conversation a draft was already sent to, by the draft's path. */
  readonly sentIn?: (path: string) => { readonly title: string; readonly href: string } | null;
  /** D295: the other runs an item is in; absent: no row has the mark. */
  readonly otherRuns?: OtherRunsOf;
  /** A plan doc's count (`planWords`), or null for any other file. */
  readonly planCount?: (file: RequirementFile) => string | null;
}

export interface ItemTicks {
  readonly has: (path: string) => boolean;
  readonly set: (paths: readonly string[], on: boolean) => void;
}

/** A plain checkbox in the row's first column, with a target as tall as the row's controls. `some`: part of a folder. */
export function TickBox({ label, checked, some = false, disabled = false, onChange }: { readonly label: string; readonly checked: boolean; readonly some?: boolean; readonly disabled?: boolean; readonly onChange: (on: boolean) => void }) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current !== null) box.current.indeterminate = some && !checked;
  }, [some, checked]);
  return (
    <label className="lw-req-tick">
      <input ref={box} type="checkbox" checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} data-testid="lw-req-tick" />
    </label>
  );
}

/** Why the item looks built, its PRs one click away, and the conversation that checks it. */
function BuiltLine({ item, ctx }: { readonly item: SharedItem; readonly ctx: ItemContext }) {
  const { built, file } = item;
  const check = ctx.onCheckBuilt;
  if (built === null) return null;
  return (
    <span className="lw-req-built" data-testid="lw-req-built">
      {built.prs.map((n, i) => (
        <span key={n}>
          {i === 0 ? null : ", "}
          <PrLink api={ctx.api} repo={ctx.repo} pr={n} />
        </span>
      ))}
      {builtWords(built.how)}
      {check === undefined || file === null ? null : (
        <>
          {" "}
          <button type="button" className="loomwright-link" aria-label={`Check whether ${safe(itemTitle(item))} is already built`} onClick={() => check(file, built)} data-testid="lw-req-check-built">
            Check it
          </button>
        </>
      )}
      {ctx.onMarkedDone === undefined || file === null ? null : (
        <>
          {" "}
          <MarkDone api={ctx.api} workspace={ctx.workspace} file={file} title={safe(itemTitle(item))} prs={built.prs} pushes={ctx.pushesMarks === true} onMarked={ctx.onMarkedDone} />
        </>
      )}
    </span>
  );
}

/** How one row reads: the line under its title, its badge and its PR. */
interface RowWords {
  readonly why: string | null;
  readonly badge: { readonly tone: BadgeTone; readonly words: string } | null;
  readonly pr: number | null;
}

const RUN_TONE: Readonly<Record<string, BadgeTone>> = { Working: "accent", "Needs you": "attention", Finishing: "ok", Waiting: "neutral" };

function rowWords(item: SharedItem, ctx: ItemContext): RowWords {
  const boardPr = item.board?.prNumber ?? null;
  if (item.place === "in_run" && item.run !== null && item.file !== null) {
    const w = runItemWords(item.file.path, item.run, ctx.lanes);
    return { why: w.why, badge: { tone: RUN_TONE[w.badge] ?? "neutral", words: w.badge }, pr: prNumberOf(w.pr) };
  }
  // Ready items only: a blocked one already says what its file lacks. The built line names its own PRs.
  if (item.group === "todo") {
    const alone = item.place === "ready" && item.file?.facts?.lacks.includes("touches") === true;
    return { why: alone ? "Doesn't say which files it changes, so it runs alone while the others wait" : item.why, badge: null, pr: item.built === null ? boardPr : null };
  }
  if (item.group === "parked") return { why: item.why === null ? null : safe(item.why), badge: { tone: "parked", words: "Parked" }, pr: null };
  if (item.group === "done") {
    const w = doneWords(item);
    return { why: w.why, badge: { tone: item.state === "abandoned" ? "neutral" : "ok", words: w.badge }, pr: boardPr };
  }
  if (item.group === "notes") return { why: item.file === null ? null : (ctx.planCount?.(item.file) ?? null), badge: null, pr: null };
  return { why: askedByRun(item) ? "The run that found this will ask you about it first" : null, badge: null, pr: null };
}

/** An open row's panel: its path, what Loomwright's list says, then the file (either copy, when the checkout's differs). */
function RowPanel({ ctx, item, file }: { readonly ctx: ItemContext; readonly item: ItemRow; readonly file: RequirementFile | null }) {
  const [published, setPublished] = useState(item.localCopy === null);
  const { board } = item;
  const shown = published || item.localCopy === null ? file : item.localCopy;
  const local = file === null ? null : localWords(file);
  return (
    <>
      <p className="lw-req-evidence loomwright-mono">{`${safe(file?.path ?? item.key)}${local === null ? "" : ` \u00b7 ${local}`}`}</p>
      {board === null ? null : (
        <p className="lw-req-evidence" data-testid="lw-req-evidence">
          {`Loomwright's item list says: ${stateWords(board.state)}${board.pr === null ? "" : `, ${board.pr}${board.prState === null ? "" : ` ${board.prState.toLowerCase()}`}`}${board.lane === null ? "" : `, lane ${board.lane}`}.${board.evidence === "" ? "" : ` ${board.evidence}`}`}
          {board.run === null ? null : (
            <>
              {" Run "}
              <a className="loomwright-link loomwright-mono" href={automateRunLink(ctx.workspace, runIdOf(board.run))}>
                {safe(runIdOf(board.run))}
              </a>
            </>
          )}
        </p>
      )}
      {item.localCopy === null ? null : (
        <div className="lw-req-copies" role="group" aria-label="Which copy">
          <Button size="row" variant={published ? "ghost" : "secondary"} aria-pressed={!published} onClick={() => setPublished(false)}>
            This checkout's copy
          </Button>
          <Button size="row" variant={published ? "secondary" : "ghost"} aria-pressed={published} onClick={() => setPublished(true)}>
            Published copy
          </Button>
        </div>
      )}
      {shown === null ? null : <RequirementPreview api={ctx.api} workspace={ctx.workspace} file={shown} />}
    </>
  );
}

function ItemRowView({ item, ctx, brief }: { readonly item: SharedItem; readonly ctx: ItemContext; readonly brief: boolean }) {
  const [open, setOpen] = useKept(`requirements:${ctx.workspace}:row:${item.key}`, false);
  const panelId = useId();
  const { file } = item;
  const { why, badge, pr } = rowWords(item, ctx);
  // Worth a line only on an item still to do; on any other it is in the panel.
  const local = file === null || brief || item.group !== "todo" || item.place === "blocked" ? null : localWords(file);
  const { onDiscuss, ticks } = ctx;
  // Not on a plan or a note: neither is ever an item of a run.
  const others = file === null || item.group === "notes" ? [] : (ctx.otherRuns?.({ path: file.path, run: item.run, queued: item.place === "queued", open: item.group !== "done" }) ?? []);
  const sent = file === null ? null : (ctx.sentIn?.(file.path) ?? null);
  const tick = ticks === undefined || file === null || !(item.place === "ready" || sendable(item)) ? null : { box: ticks, path: file.path };
  return (
    <li className="lw-req-row" data-testid="lw-req-file" data-path={file?.path ?? item.key} data-group={item.group} data-place={item.place ?? undefined} data-built={item.built === null ? undefined : item.built.how}>
      <div className="lw-req-row-head" data-tick={tick === null ? undefined : "true"}>
        {tick === null ? null : <TickBox label={safe(itemTitle(item))} checked={tick.box.has(tick.path)} onChange={(on) => tick.box.set([tick.path], on)} />}
        <div className="lw-req-row-text">
          <span className="lw-req-file-title" title={safe(file?.path ?? item.key)}>
            {safe(itemTitle(item))}
          </span>
          {why === null ? null : (
            <span className="lw-req-why" data-testid="lw-req-why">
              {why}
            </span>
          )}
          <BuiltLine item={item} ctx={ctx} />
          {sent === null ? null : (
            <span className="lw-req-why" data-testid="lw-req-sent">
              {"Already with the product owner: "}
              <a className="loomwright-link" href={sent.href}>
                {safe(sent.title)}
              </a>
            </span>
          )}
          {local === null ? null : <span className="lw-req-local">{local}</span>}
        </div>
        <div className="lw-req-row-side">
          <OtherRunsMark api={ctx.api} runs={others} />
          {pr === null ? null : <PrLink api={ctx.api} repo={ctx.repo} pr={pr} />}
          {item.built === null ? null : <Badge tone="attention">Looks already built</Badge>}
          {badge === null ? null : <Badge tone={badge.tone}>{badge.words}</Badge>}
          {brief ? null : (
            <span className="lw-req-file-actions">
              <Button size="row" variant="ghost" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
                {open ? "Hide" : "Preview"}
              </Button>
              {onDiscuss === undefined || file === null || item.group === "done" || item.place === "in_run" || item.place === "queued" ? null : (
                <Button size="row" variant={item.place === "blocked" ? "secondary" : "ghost"} onClick={() => onDiscuss(file)}>
                  Discuss
                </Button>
              )}
            </span>
          )}
        </div>
      </div>
      {brief ? null : (
        <div id={panelId} className="lw-req-preview" hidden={!open}>
          {open ? <RowPanel ctx={ctx} item={item} file={file} /> : null}
        </div>
      )}
    </li>
  );
}

/**
 * A box of rows: an optional head, the first `ITEMS_PAGE` rows, then Show more. `brief` leaves the row's own controls
 * out (the Runs tab, which links to Requirements for them). `label` names the list, so its kept page is its own.
 */
export function ItemBox({ label, items, ctx, head, brief = false }: { readonly label: string; readonly items: readonly SharedItem[]; readonly ctx: ItemContext; readonly head?: ReactNode; readonly brief?: boolean }) {
  const [limit, setLimit] = useKept(`requirements:${ctx.workspace}:${label}:shown`, ITEMS_PAGE);
  const left = items.length - limit;
  return (
    <div className="lw-req-box">
      {head === undefined ? null : <div className="lw-req-box-head">{head}</div>}
      <ul className="lw-req-rows" aria-label={label}>
        {items.slice(0, limit).map((item) => (
          <ItemRowView key={item.key} item={item} ctx={ctx} brief={brief} />
        ))}
      </ul>
      {left > 0 ? (
        <button type="button" className="loomwright-disclose lw-req-show-more" data-testid="lw-req-more" onClick={() => setLimit(limit + ITEMS_PAGE)}>
          {`Show ${Math.min(ITEMS_PAGE, left)} more of ${left}`}
        </button>
      ) : null}
    </div>
  );
}

/** A box that starts closed: its head says what is in it, and one control shows the rows. */
export function FoldedBox({ label, title, tick = null, note, items, ctx, open: first = false }: { readonly label: string; readonly title: ReactNode; readonly tick?: ReactNode; readonly note: ReactNode; readonly items: readonly SharedItem[]; readonly ctx: ItemContext; readonly open?: boolean }) {
  const [open, setOpen] = useKept(`requirements:${ctx.workspace}:${label}:open:${String(first)}`, first);
  return (
    <ItemBox
      label={label}
      items={open ? items : []}
      ctx={ctx}
      head={
        <>
          {tick}
          <span className="lw-req-box-title">{title}</span>
          <span className="lw-req-row-side">
            {note}
            <Button size="row" variant="ghost" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} ${label}`} onClick={() => setOpen(!open)}>
              {open ? "Hide" : "Show"}
            </Button>
          </span>
        </>
      }
    />
  );
}
