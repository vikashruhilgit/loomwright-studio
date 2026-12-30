// Find in this page (D315): a slim field in the page's own row. The words go to the page's own search and nowhere else.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { OwnTab, StudioBridge } from "../../api/contract";
import { Glyph } from "../../components/Glyph";
import { countText } from "../../components/format";
import { act } from "./own-tabs";

/** What an address field or a page can hold of it; the main process cuts at the same length. */
const LONGEST = 200;
const WAYS = [
  ["back", "The one before", "m6 15 6-6 6 6"],
  ["next", "The next one", "m6 9 6 6 6-6"],
] as const;

export function FindField({ api, tab, asked, onEnd }: { readonly api: StudioBridge; readonly tab: OwnTab; /** Goes up each time the owner asks for it. */ readonly asked: number; readonly onEnd: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const [words, setWords] = useState("");
  const { id, address, loading, found } = tab;
  const find = (what: string, way?: "next" | "back"): void => act(api, { do: "find", tab: id, words: what, ...(way === undefined ? {} : { way }) });
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [asked]);
  useEffect(() => () => act(api, { do: "find-end", tab: id }), [api, id]);
  // On the next page the same words are looked for again.
  const last = useRef(words);
  last.current = words;
  useEffect(() => {
    if (!loading && last.current !== "") act(api, { do: "find", tab: id, words: last.current });
  }, [api, id, address, loading]);
  const none = words === "" || found === undefined || found.of === 0;
  return (
    <div
      className="find-field"
      role="search"
      aria-label="Find in this page"
      data-testid="find-field"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        act(api, { do: "find-end", tab: id, back: true });
        onEnd();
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
        maxLength={LONGEST}
        aria-label="Find in this page"
        placeholder="Find in this page"
        value={words}
        onChange={(event) => {
          setWords(event.currentTarget.value);
          find(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || none) return;
          event.preventDefault();
          find(words, event.shiftKey ? "back" : "next");
        }}
      />
      <span className="find-count" role="status">
        {words === "" || found === undefined ? "" : found.of === 0 ? "Not found" : `${countText(found.at)} of ${countText(found.of)}`}
      </span>
      {WAYS.map(([way, label, path]) => (
        <button key={way} type="button" className="own-row-button" aria-label={label} title={label} disabled={none} onClick={() => find(words, way)}>
          <Glyph className="find-glyph">
            <path d={path} />
          </Glyph>
        </button>
      ))}
      <button
        type="button"
        className="own-row-button"
        aria-label="Close Find"
        title="Close Find"
        onClick={() => {
          act(api, { do: "find-end", tab: id, back: true });
          onEnd();
        }}
      >
        <Glyph className="find-glyph">
          <path d="M18 6 6 18M6 6l12 12" />
        </Glyph>
      </button>
    </div>
  );
}
