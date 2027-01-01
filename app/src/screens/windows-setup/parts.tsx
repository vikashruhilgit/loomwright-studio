// What the pages of the first start share.
import type { ReactNode, Ref } from "react";
import type { Mark, Row } from "./words";

const SIGN: Readonly<Record<Mark, string>> = { ok: "✓", attention: "!", bad: "×", now: "", next: "" };
const SAID: Readonly<Record<Mark, string>> = { ok: "Fine", attention: "Look", bad: "Not possible yet", now: "Now", next: "Later" };

/** `n`: the row's number, for one whose turn hasn't come. */
export function MarkSign({ mark, n }: { readonly mark: Mark; readonly n: number }) {
  return (
    <span className="wset-mark" data-mark={mark}>
      <span aria-hidden="true">{mark === "next" ? n : SIGN[mark]}</span>
      <span className="wset-sr">{SAID[mark]}: </span>
    </span>
  );
}

export function Heading({ words, lead, ref }: { readonly words: string; readonly lead: ReactNode; readonly ref: Ref<HTMLHeadingElement> }) {
  return (
    <div>
      <h1 ref={ref} tabIndex={-1}>
        {words}
      </h1>
      <p className="wset-lead">{lead}</p>
    </div>
  );
}

export function Rows({ rows, percent }: { readonly rows: readonly Row[]; readonly percent?: number | undefined }) {
  return (
    <ul className="wset-card">
      {rows.map((row, i) => (
        <li key={row.title} className="wset-row">
          <MarkSign mark={row.mark} n={i + 1} />
          <div>
            <strong>{row.title}</strong>
            {row.note === undefined ? null : <small>{row.note}</small>}
            {row.mark === "now" && percent !== undefined ? (
              <div className="wset-bar" role="progressbar" aria-label={row.title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
                <i style={{ width: `${percent}%` }} />
              </div>
            ) : null}
          </div>
          <span className="wset-value">{row.value}</span>
        </li>
      ))}
    </ul>
  );
}

/** `*Recovery*` in a sentence is what to look for on the screen. */
const withNames = (text: string): ReactNode => text.split("*").map((part, i) => (i % 2 === 1 ? <b key={i}>{part}</b> : part));

export function List({ title, steps }: { readonly title: string; readonly steps: readonly string[] }) {
  return (
    <div>
      <h2>{title}</h2>
      <ol>
        {steps.map((step) => (
          <li key={step}>{withNames(step)}</li>
        ))}
      </ol>
    </div>
  );
}

export function Line({ n, done, title, note, end, children }: { readonly n: number; readonly done: boolean; readonly title: string; readonly note?: string; readonly end?: ReactNode; readonly children?: ReactNode }) {
  return (
    <li>
      <div className="wset-row">
        <MarkSign mark={done ? "ok" : "next"} n={n} />
        <div>
          <strong>{title}</strong>
          {note === undefined ? null : <small>{note}</small>}
        </div>
        {typeof end === "string" ? <span className="wset-value">{end}</span> : end}
      </div>
      {children}
    </li>
  );
}
