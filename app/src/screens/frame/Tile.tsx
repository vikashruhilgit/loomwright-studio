// One thing in the Library, or in a film or series: its picture with its name over it, or its kind where there is none.
import type { MouseEvent } from "react";
import type { FrameItem, FrameLibraryResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { navigate } from "../chat/model";
import { Glyph } from "./glyphs";
import { Picture } from "./Picture";
import { sizeWords } from "./size";
import { projectHash, thingHash } from "./useHash";

export const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const SAYS: Readonly<Record<NonNullable<FrameItem["who"]>, string>> = { working: "Being made", approved: "Approved, being finished", waiting: "", done: "Finished", broken: "Frame can’t read it" };

/** What one thing says under its name. */
function stateWords(item: FrameItem): string {
  if (item.gone) return "Its folder is missing from your computer";
  if (item.inside !== null) return item.inside.made === 0 ? "Nothing in it yet" : `${count(item.inside.made, "thing", "things")} made in it`;
  return item.who === null ? "" : SAYS[item.who];
}

/** Where it opens. A film Frame made has no page yet, and what can't be read has nothing to show. */
function opensAt(item: FrameItem): string | null {
  if (item.id.startsWith("project:")) return item.gone ? null : projectHash(item.id.slice("project:".length));
  return item.who !== "broken" && (item.kind === "still" || item.kind === "moving") ? thingHash(item.id) : null;
}

/** A thing's name for reading. Frame names its own things in small letters with dashes; the owner's names stay as typed. */
export function titleOf(name: string): string {
  const words = name.replaceAll("-", " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
export const titleOfItem = (item: Pick<FrameItem, "id" | "name">): string => (item.id.startsWith("project:") ? item.name : titleOf(item.name));

/** How a tile is selected: a click selects it instead of opening it once anything is, and so does one with Shift, Cmd or Ctrl. */
export interface TileSelect {
  readonly on: boolean;
  readonly any: boolean;
  readonly toggle: (range: boolean) => void;
}

export function Tile({ api, item, select, folders = [], busy = false, onMove, onRename, onDrag }: {
  readonly api: StudioBridge;
  readonly item: FrameItem;
  readonly select: TileSelect;
  readonly folders?: FrameLibraryResponse["folders"];
  readonly busy?: boolean;
  readonly onMove?: (folder: number | null) => void;
  readonly onRename?: () => void;
  /** A drag of this thing began, or ended. */
  readonly onDrag?: (on: boolean) => void;
}) {
  const project = item.id.startsWith("project:");
  const words = [stateWords(item), sizeWords(item.size)].filter((w) => w !== "").join(", ");
  const title = titleOfItem(item);
  const to = opensAt(item);
  const click = (event: MouseEvent): void => {
    if (select.any || event.shiftKey || event.metaKey || event.ctrlKey) select.toggle(event.shiftKey);
    else if (to !== null) navigate(to);
  };
  const face = (
    <>
      {item.picture === null ? null : <Picture api={api} picture={item.picture} alt="" small />}
      <i>
        <Glyph name={item.kind} />
      </i>
      <span>
        {item.who === "waiting" || (item.inside?.waiting ?? 0) > 0 ? <em>Your turn</em> : null}
        <strong title={title}>{title}</strong>
        {words === "" ? null : <small>{words}</small>}
      </span>
    </>
  );
  return (
    <li
      className="frame-tile"
      data-project={project ? "true" : undefined}
      data-testid="frame-item"
      data-selected={select.on ? "true" : undefined}
      data-selecting={select.any ? "true" : undefined}
      draggable={folders.length > 0}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", title);
        onDrag?.(true);
      }}
      onDragEnd={() => onDrag?.(false)}
    >
      {to === null ? (
        // The round check beside it does the same for the keyboard.
        <div className="frame-tile-art" onClick={click}>
          {face}
        </div>
      ) : (
        <button type="button" className="frame-tile-art" aria-pressed={select.any ? select.on : undefined} onClick={click}>
          {face}
        </button>
      )}
      {/* Shift has to be seen, so the click is what counts. */}
      <input type="checkbox" className="frame-check" aria-label={`Select ${title}`} checked={select.on} onChange={() => undefined} onClick={(event) => select.toggle(event.shiftKey)} />
      {folders.length === 0 && !(project && onRename !== undefined) ? null : (
        <div className="frame-tile-do">
          {folders.length === 0 ? null : (
            <SelectField label={`Folder for ${title}`} labelHidden value={item.folder ?? ""} disabled={busy} onChange={(event) => onMove?.(event.target.value === "" ? null : Number(event.target.value))}>
              <option value="">In no folder</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </SelectField>
          )}
          {project ? (
            <Button size="row" variant="ghost" onClick={onRename} aria-label={`Rename ${title}`}>
              Rename
            </Button>
          ) : null}
        </div>
      )}
    </li>
  );
}
