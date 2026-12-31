// The box of Find (D315): a small pop-up over the page's top corner, in a view of its own, so the page below it stays live.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Glyph } from "../components/Glyph";
import { countText } from "../components/format";
import { LONGEST_FIND } from "./bridge";
import type { FindBridge, FindState } from "./bridge";

const WAYS = [
  ["back", "The one before", "m6 15 6-6 6 6"],
  ["next", "The next one", "m6 9 6 6 6-6"],
] as const;

export function FindBox({ find }: { readonly find: FindBridge }) {
  const field = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<FindState>();
  const { asked, over, search, found } = state ?? {};
  /** The search whose words are in the field. */
  const of = useRef<number>(undefined);
  const [words, setWords] = useState("");
  useEffect(() => find.onState(setState), [find]);
  useLayoutEffect(() => {
    // What was typed before it heard of any search is for the first one.
    if (of.current !== undefined && of.current !== search) setWords("");
    of.current = search;
  }, [search]);
  useLayoutEffect(() => {
    field.current?.focus();
    // Not what was typed since: the next letter would take its place.
    if (field.current?.value === over) field.current?.select();
    // Only when it is asked for, not with each word.
  }, [asked]);
  const none = words === "" || found === undefined || found.of === 0;
  return (
    <div
      className="find-box"
      role="search"
      aria-label="Find in this page"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) find.act({ do: "end" });
      }}
    >
      <input
        ref={field}
        className="find-input"
        type="text"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={LONGEST_FIND}
        aria-label="Find in this page"
        placeholder="Find in this page"
        value={words}
        onChange={({ currentTarget: { value } }) => {
          setWords(value);
          find.act({ do: "words", words: value, ...(search === undefined ? {} : { search }) });
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || none) return;
          event.preventDefault();
          find.act({ do: event.shiftKey ? "back" : "next" });
        }}
      />
      <span className="find-count" role="status">
        {words === "" || found === undefined ? "" : found.of === 0 ? "Not found" : `${countText(found.at)} of ${countText(found.of)}`}
      </span>
      {WAYS.map(([way, label, path]) => (
        <button key={way} type="button" className="find-button" aria-label={label} title={label} disabled={none} onClick={() => find.act({ do: way })}>
          <Glyph className="find-glyph">
            <path d={path} />
          </Glyph>
        </button>
      ))}
      <button type="button" className="find-button" aria-label="Close Find" title="Close Find" onClick={() => find.act({ do: "end" })}>
        <Glyph className="find-glyph">
          <path d="M18 6 6 18M6 6l12 12" />
        </Glyph>
      </button>
    </div>
  );
}
