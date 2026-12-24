// D187: the Requirements tab's item table. One row per item (`requirement-items.ts`): its title, its name under
// `.supervisor/requirements/` (the full path on hover), the board's state, its run, PR and lane, Preview and Discuss.
// Every file name, title and board value is untrusted text, rendered as text. A PR opens only through the app's link
// allowlist, from its number and the saved repo, never from board text.
import { useId, useState } from "react";
import type { RequirementFile, StudioBridge } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { openExternalUrl } from "../integrations/actions";
import { safe } from "../settings/model";
import { type BacklogItem, runIdOf, stateWords } from "./model";
import { Note } from "./parts";
import { RequirementPreview } from "./RequirementPreview";
import { type ItemRow, localWords } from "./requirement-items";
import { automateRunLink } from "./route";
import { useKept } from "../../shell/navigation";

/** Rows drawn at first; "Show more" adds this many again (a project can hold hundreds). */
export const ITEMS_PAGE = 200;

/** Each board state's badge tone; any other state is neutral. */
const BOARD_TONE: Readonly<Record<string, BadgeTone>> = Object.freeze({
  done: "ok",
  in_flight: "accent",
  pr_open: "accent",
  conflict: "danger",
  unknown: "danger",
  parked: "parked",
  open: "attention",
  pending: "attention",
  merged_unstamped: "attention",
});

/** A PR link from its number and the saved repo only, or null. */
function prUrl(repo: string | null, n: number | null): string | null {
  if (repo === null || n === null || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  return `https://github.com/${repo}/pull/${n}`;
}

const NONE = <span className="loomwright-quiet">None</span>;

function RunValue({ workspace, run }: { readonly workspace: number; readonly run: string | null }) {
  if (run === null) return NONE;
  const id = runIdOf(run);
  return (
    <a className="loomwright-link loomwright-mono" href={automateRunLink(workspace, id)} title={safe(run)}>
      {safe(id)}
    </a>
  );
}

function PrValue({ api, repo, board }: { readonly api: StudioBridge; readonly repo: string | null; readonly board: BacklogItem | null }) {
  if (board === null || board.pr === null) return NONE;
  const url = prUrl(repo, board.prNumber);
  return (
    <>
      {url === null ? (
        <span>{board.pr}</span>
      ) : (
        <button type="button" className="loomwright-link" title={url} onClick={() => void openExternalUrl(api, url)}>
          {board.pr}
        </button>
      )}
      {board.prState === null ? null : <span className="loomwright-quiet">{` ${board.prState.toLowerCase()}`}</span>}
    </>
  );
}

/** An open row's panel: the board's evidence, then the file (either copy, when the checkout's differs). */
function RowPanel({ api, workspace, row, file }: { readonly api: StudioBridge; readonly workspace: number; readonly row: ItemRow; readonly file: RequirementFile }) {
  const [published, setPublished] = useState(row.localCopy === null);
  const shown = published || row.localCopy === null ? file : row.localCopy;
  return (
    <>
      {row.board === null || row.board.evidence === "" ? null : (
        <p className="lw-req-evidence" data-testid="lw-req-evidence">
          {`The board's evidence: ${row.board.evidence}`}
        </p>
      )}
      {row.localCopy === null ? null : (
        <div className="lw-req-copies" role="group" aria-label="Which copy">
          <Button size="row" variant={published ? "ghost" : "secondary"} aria-pressed={!published} onClick={() => setPublished(false)}>
            This checkout's copy
          </Button>
          <Button size="row" variant={published ? "secondary" : "ghost"} aria-pressed={published} onClick={() => setPublished(true)}>
            Published copy
          </Button>
        </div>
      )}
      <RequirementPreview api={api} workspace={workspace} file={shown} />
    </>
  );
}

export interface ItemContext {
  readonly api: StudioBridge;
  readonly workspace: number;
  readonly repo: string | null;
  /** A usable board was read: without one, no state, run, PR or lane is known, so those columns are not drawn. */
  readonly boardRead: boolean;
  /** The files were read: without them, a board row says nothing about its file. */
  readonly filesRead: boolean;
  readonly onDiscuss?: (file: RequirementFile) => void;
  /** A plan doc's count (`planWords`), or null for an item. */
  readonly planCount: (file: RequirementFile) => string | null;
}

function StateValue({ row, ctx }: { readonly row: ItemRow; readonly ctx: ItemContext }) {
  const plan = row.file === null ? null : ctx.planCount(row.file);
  const local = row.file === null ? null : localWords(row.file);
  return (
    <span className="lw-req-state">
      {row.board !== null ? (
        <span title={row.board.evidence === "" ? undefined : row.board.evidence}>
          <Badge tone={BOARD_TONE[row.board.state] ?? "neutral"}>{stateWords(row.board.state)}</Badge>
        </span>
      ) : plan !== null ? (
        <span className="loomwright-quiet" data-testid="lw-req-plan-count" title="The /backlog board tracks items, not plan docs: this counts the plan's checklist items by their board states">
          {plan}
        </span>
      ) : ctx.boardRead ? (
        <span className="loomwright-quiet" title="The /backlog board has no row for this file">
          Not on the board
        </span>
      ) : (
        <span className="loomwright-quiet">No state read</span>
      )}
      {local === null ? null : <span className="lw-req-local">{local}</span>}
    </span>
  );
}

function ItemRowView({ row, ctx, columns }: { readonly row: ItemRow; readonly ctx: ItemContext; readonly columns: boolean }) {
  const [open, setOpen] = useKept(`requirements:${ctx.workspace}:row:${row.key}`, false);
  const panelId = useId();
  const { file, board } = row;
  const { onDiscuss } = ctx;
  return (
    <tbody className="lw-req-item" data-testid="lw-req-file" data-path={file?.path ?? row.key} data-state={board?.state} data-open={open ? "true" : undefined}>
      <tr>
        <td className="lw-req-cell-item">
          <span className="lw-req-file-name">
            <span className="lw-req-file-title">{file?.title ?? row.key}</span>
            {file === null ? null : (
              <span className="loomwright-mono loomwright-quiet" title={safe(file.path)}>
                {row.key}
              </span>
            )}
            {file === null && ctx.filesRead ? (
              <span className="loomwright-quiet" data-testid="lw-req-no-file">
                On the board, but no file was found for it
              </span>
            ) : null}
            {file === null && board !== null && board.evidence !== "" ? <span className="loomwright-quiet">{board.evidence}</span> : null}
          </span>
        </td>
        <td data-label="State" data-testid="lw-req-state-cell">
          <StateValue row={row} ctx={ctx} />
        </td>
        {columns ? (
          <>
            <td data-label="Run" data-none={board?.run == null ? "true" : undefined} data-testid="lw-req-run">
              <RunValue workspace={ctx.workspace} run={board?.run ?? null} />
            </td>
            <td data-label="PR" data-none={board?.pr == null ? "true" : undefined} data-testid="lw-req-pr">
              <PrValue api={ctx.api} repo={ctx.repo} board={board} />
            </td>
            <td data-label="Lane" data-none={board?.lane == null ? "true" : undefined} data-testid="lw-req-lane">
              {board?.lane == null ? NONE : <span className="loomwright-mono">{board.lane}</span>}
            </td>
          </>
        ) : null}
        <td className="lw-req-cell-actions">
          {file === null ? null : (
            <span className="lw-req-file-actions">
              <Button size="row" variant="ghost" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
                {open ? "Hide" : "Preview"}
              </Button>
              {onDiscuss === undefined ? null : (
                <Button size="row" variant="secondary" onClick={() => onDiscuss(file)}>
                  Discuss
                </Button>
              )}
            </span>
          )}
        </td>
      </tr>
      {file === null ? null : (
        <tr id={panelId} className="lw-req-panel-row" hidden={!open}>
          <td colSpan={columns ? 6 : 3}>
            {open ? (
              <div className="lw-req-preview">
                <RowPanel api={ctx.api} workspace={ctx.workspace} row={row} file={file} />
              </div>
            ) : null}
          </td>
        </tr>
      )}
    </tbody>
  );
}

/**
 * One list of items under its heading: the first `ITEMS_PAGE` rows and Show more, or `empty`. `plain` leaves the run,
 * PR and lane columns out (plan docs have none). Remount it (`key`) to start again from the first page.
 */
export function ItemTable({ label, rows, total, empty, plain = false, scope, ctx }: { readonly label: string; readonly rows: readonly ItemRow[]; readonly total: number; readonly empty: string; readonly plain?: boolean; /** What `key` remounts it for (the filter), so its kept page is that list's own. */ readonly scope?: string; readonly ctx: ItemContext }) {
  const [limit, setLimit] = useKept(`requirements:${ctx.workspace}:${scope ?? label}:shown`, ITEMS_PAGE);
  const columns = ctx.boardRead && !plain;
  const left = rows.length - limit;
  return (
    <section className="lw-req-section" aria-label={label}>
      <h3 className="lw-req-heading">
        {label}
        <span className="lw-req-count">{rows.length === total ? total : `${rows.length} of ${total}`}</span>
      </h3>
      {rows.length === 0 ? (
        <Note>{empty}</Note>
      ) : (
        <div className="lw-req-table-wrap">
          <table className="lw-req-table" data-columns={columns ? "all" : "plain"} aria-label={label}>
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">State</th>
                {columns ? (
                  <>
                    <th scope="col">Run</th>
                    <th scope="col">PR</th>
                    <th scope="col">Lane</th>
                  </>
                ) : null}
                <th scope="col">
                  <span className="lw-req-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            {rows.slice(0, limit).map((row) => (
              <ItemRowView key={row.key} row={row} ctx={ctx} columns={columns} />
            ))}
          </table>
        </div>
      )}
      {left > 0 ? (
        <button type="button" className="loomwright-link lw-req-show-more" data-testid="lw-req-more" onClick={() => setLimit(limit + ITEMS_PAGE)}>
          {`Show ${Math.min(ITEMS_PAGE, left)} more of ${left}`}
        </button>
      ) : null}
    </section>
  );
}
