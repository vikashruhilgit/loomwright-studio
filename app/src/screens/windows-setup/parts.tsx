// What the pages of the first start share.
import type { ReactNode, Ref } from "react";
import type { Mark } from "./words";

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
