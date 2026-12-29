// A column's heading: at the top of an open column, or beside the field when the column is closed. A heading with cards
// under it is a button that shows only that column; a second press brings the others back. An empty one is plain text.
import type { ReactNode } from "react";
import { Badge } from "../../components/Badge/Badge";
import { emptyWords } from "./columns";
import type { ColumnView } from "./columns";
import { trustedCount } from "./filter";
import type { ColumnId } from "./model";

/** The count, with what a reader of the screen needs where the text alone doesn't say it (D196). */
export function CountText({ count, trust }: { readonly count: number; readonly trust: ColumnView["trust"] }) {
  const text = trustedCount(count, trust);
  return (
    <>
      {text}
      {text === String(count) ? null : <span className="tasks-vh">{count === 0 ? " not known yet" : " or more"}</span>}
    </>
  );
}

export function ColumnName({ view, onPress }: { readonly view: ColumnView; readonly onPress: (id: ColumnId) => void }) {
  const { column, press, pressed } = view;
  if (!press) return column.label;
  return (
    <button type="button" className="tasks-head-press" aria-pressed={pressed} aria-describedby={`tasks-count-${column.id}`} data-head={column.id} data-testid={`tasks-press-${column.id}`} title={pressed ? "Show every column" : "Show only this column"} onClick={() => onPress(column.id)}>
      {column.label}
    </button>
  );
}

export function HeadCount({ view }: { readonly view: ColumnView }) {
  return (
    <span className="tasks-head-count" id={`tasks-count-${view.column.id}`}>
      <Badge>
        <CountText count={view.count} trust={view.trust} />
      </Badge>
    </span>
  );
}

/** The sign that a heading can be pressed. */
export function PressSign({ view }: { readonly view: ColumnView }) {
  if (!view.press || view.pressed) return null;
  return (
    <svg className="tasks-head-sign" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  );
}

/** The closed columns, as headings beside the field. */
export function ClosedHeads({ columns, unknown, onPress, children }: { readonly columns: readonly ColumnView[]; readonly unknown: string; readonly onPress: (id: ColumnId) => void; readonly children?: ReactNode }) {
  const closed = columns.filter((c) => !c.open);
  return (
    <div className="tasks-heads">
      {closed.map((c) => (
        <span key={c.column.id} className="tasks-col-head tasks-head-closed" data-wait={c.column.id === "wait" && c.count > 0 ? "" : undefined} data-pressable={c.press ? "" : undefined} data-testid={`tasks-head-${c.column.id}`}>
          <span className="tasks-dot" data-column={c.column.id} aria-hidden="true" />
          <span className="tasks-col-label">
            <ColumnName view={c} onPress={onPress} />
          </span>
          <HeadCount view={c} />
          <PressSign view={c} />
          {c.count === 0 ? <span className="tasks-vh"> {emptyWords(c, unknown)}</span> : null}
        </span>
      ))}
      {children}
    </div>
  );
}
