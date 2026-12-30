// In "Ask Wright" once the owner picked parts of the page or measured on it (D302): each thing that would go, with a way to take it out,
// and all of it as it goes.
import { useId, useState } from "react";
import type { ReactNode, Ref } from "react";
import type { StudioBridge } from "../../api/contract";
import { countText } from "../../components/format";
import { Glyph } from "../../components/Glyph";
import { MEASURE, WORLD } from "./glyphs";
import { aboutTokens, gapName, gapWay, partLooks, partName, takeOut } from "./held";
import type { Crop, PickedDrawing, PickedGap, PickedPart } from "./held";
import { shownAddress } from "./own-tabs";

const QUESTION_MAX = 500;
const source = ({ type, data }: Crop): string => `data:${type};base64,${data}`;

function Item({ thumb, name, more, off, onOut }: { readonly thumb: ReactNode; readonly name: string; readonly more: string; readonly off: boolean; readonly onOut: () => void }) {
  return (
    <li className="ask-item">
      <span className="ask-thumb">{thumb}</span>
      <span className="ask-item-words">
        <b>{name}</b>
        <span>{more}</span>
      </span>
      <button type="button" className="own-row-button" aria-label={`Take out ${name}`} title="Take it out" disabled={off} onClick={onOut}>
        <Glyph className="own-row-glyph">
          <path d="M18 6 6 18M6 6l12 12" />
        </Glyph>
      </button>
    </li>
  );
}

interface Props {
  readonly api: StudioBridge;
  readonly address: string;
  /** The address goes along. */
  readonly named: boolean;
  readonly onUnname: () => void;
  readonly parts: readonly PickedPart[];
  readonly gaps: readonly PickedGap[];
  readonly drawings: readonly PickedDrawing[];
  readonly question: string;
  readonly field: Ref<HTMLTextAreaElement>;
  readonly sending: boolean;
  readonly onQuestion: (question: string) => void;
}

export function PartsForm({ api, address, named, onUnname, parts, gaps, drawings, question, field, sending, onQuestion }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <textarea
        ref={field}
        className="ask-question"
        rows={2}
        aria-label="Your question about this page"
        placeholder="What do you want to know?"
        maxLength={QUESTION_MAX}
        value={question}
        readOnly={sending}
        onChange={(event) => onQuestion(event.currentTarget.value.replace(/\s*\n\s*/g, " "))}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat) event.currentTarget.form?.requestSubmit();
        }}
      />
      <h3 id={`${id}-goes`}>This goes to Claude</h3>
      <ul className="ask-items" aria-labelledby={`${id}-goes`} data-testid="ask-items">
        {parts.map(({ id: one, part, note, picture }) => (
          <Item key={one} thumb={picture === null ? null : <img src={source(picture)} alt="" />} name={partName(part)} more={`${note === "" ? "Its" : "Your note, its"}${picture === null ? "" : " picture,"} text, size and colours`} off={sending} onOut={() => takeOut(api, [one])} />
        ))}
        {gaps.map(({ id: one, gap }) => (
          <Item key={one} thumb={<Glyph className="own-row-glyph">{MEASURE}</Glyph>} name={gapName(gap)} more={`A distance you measured, ${gapWay(gap)}`} off={sending} onOut={() => takeOut(api, [one])} />
        ))}
        {drawings.map(({ id: one, picture }) => (
          <Item key={one} thumb={<img src={source(picture)} alt="" />} name="Picture with your drawing" more={`${picture.width} × ${picture.height}. Fields you can type in are covered`} off={sending} onOut={() => takeOut(api, [one])} />
        ))}
        {named ? <Item thumb={<Glyph className="own-row-glyph">{WORLD}</Glyph>} name={shownAddress(address)} more="The address, without what follows ? or #" off={sending} onOut={onUnname} /> : null}
      </ul>
      <p className="ask-count-words">
        About {countText(aboutTokens(parts, gaps, drawings, question))} tokens. If you are signed in, this includes what only you can see. It is read by a session that can only write a report.{" "}
        <button type="button" className="ask-see" aria-expanded={open} aria-controls={`${id}-see`} onClick={() => setOpen(!open)}>
          {open ? "Hide what goes" : "See exactly what goes"}
        </button>
      </p>
      {open ? (
        <div id={`${id}-see`} className="ask-text ask-exact" role="region" aria-label="Exactly what goes" tabIndex={0} data-testid="ask-exact">
          {named ? <p>{address}</p> : null}
          {parts.map(({ id: one, part, note, picture }) => (
            <div key={one}>
              <p>
                <b>{partName({ ...part, text: "" })}</b>, {partLooks(part)}
                {part.ink === null && part.ground === null ? "" : ` (${[part.ink, part.ground].filter(Boolean).join(" on ")})`}
              </p>
              {part.text === "" ? null : <p>{part.text}</p>}
              {note === "" ? null : <p>Your note: {note}</p>}
              {picture === null ? <p>No picture of it.</p> : <img src={source(picture)} alt={`The picture of ${partName(part)}`} />}
            </div>
          ))}
          {gaps.map(({ id: one, gap }) => (
            <p key={one}>
              {gapName(gap)} {gapWay(gap)}
            </p>
          ))}
          {drawings.map(({ id: one, picture, words }) => (
            <div key={one}>
              <p>
                <b>Picture with your drawing</b>, {picture.width} × {picture.height}
              </p>
              {words.length === 0 ? null : <p>You wrote on it: {words.join(" · ")}</p>}
              <img src={source(picture)} alt="The page with your drawing on it" />
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
