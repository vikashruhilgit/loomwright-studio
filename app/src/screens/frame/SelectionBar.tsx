// What floats at the foot of the Library while something is selected (D342): how many, Move to, Delete and clear. What
// couldn't be done is said right above it. A delete asks once, and says what goes.
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { FrameFolder, FrameItem } from "../../api/contract";
import { Dialog } from "../../components/Dialog/Dialog";
import { FailureText } from "../../components/Failure/Failure";
import { Glyph } from "./glyphs";
import { sizeWords, totalOf } from "./size";
import { count, titleOfItem } from "./Tile";
import type { Selecting } from "./useSelecting";
import type { Left, Together } from "./useTogether";

/** What a delete does, before it is done. */
export function deleteWords(items: readonly FrameItem[], inside?: "film" | "series"): { readonly title: string; readonly lines: readonly string[]; readonly press: string } {
  const gone = items.filter((i) => i.gone);
  const going = items.filter((i) => !i.gone);
  const one = items.length === 1 ? items[0] : undefined;
  const kindOf = (i: FrameItem): string => (i.kind === "series" ? "series" : "film");
  if (going.length === 0) {
    return {
      title: one === undefined ? `Take ${items.length} things off the list?` : `Take ${titleOfItem(one)} off the list?`,
      lines: [one === undefined ? "Their folders are already missing from your computer. Nothing else changes." : "Its folder is already missing from your computer. Nothing else changes."],
      press: "Take off the list",
    };
  }
  const lines: string[] = [];
  for (const i of going.filter((g) => g.id.startsWith("project:"))) {
    const made = i.inside?.made;
    if (made === 0) lines.push(one === undefined ? `The ${kindOf(i)} ${titleOfItem(i)} is empty.` : "It’s empty.");
    else lines.push(`${one === undefined ? `The ${kindOf(i)} ${titleOfItem(i)} goes with everything in it` : "Everything in it goes too"}${made === undefined ? "" : `: ${count(made, "thing", "things")}`}.`);
  }
  const approved = going.reduce((n, i) => n + i.approved, 0);
  if (approved > 0) lines.push(one !== undefined && one.inside === null ? "You had approved it." : `You had approved ${approved} of them.`);
  if (inside !== undefined) lines.push(one === undefined ? `Where the ${inside} uses them, they will be missing.` : `Where the ${inside} uses it, it will be missing.`);
  const size = sizeWords(totalOf(going));
  lines.push(`${going.length === 1 && gone.length === 0 ? "It goes" : "They go"} to the Trash${size === "" ? "" : `, ${size}`}. You can take ${going.length === 1 && gone.length === 0 ? "it" : "them"} back out until you empty it, and only then is the space free again.`);
  if (gone.length > 0) lines.push(`${gone.map(titleOfItem).join(", ")} ${gone.length === 1 ? "is" : "are"} only taken off the list: the folder is already missing.`);
  return { title: one === undefined ? `Delete ${items.length} things?` : `Delete ${one.id.startsWith("project:") ? `the ${kindOf(one)} ` : ""}${titleOfItem(one)}?`, lines, press: "Move to Trash" };
}

function LeftOver({ left, onClose }: { readonly left: Left; readonly onClose: () => void }) {
  const one = left.of === 1 ? left.things[0] : undefined;
  return (
    <div className="frame-left" role="alert" data-testid="frame-left">
      {one !== undefined ? (
        <p>
          {one.name} wasn’t {left.did}: {one.why}.
        </p>
      ) : (
        <>
          <p>
            {left.things.length} of {left.of} {left.things.length === 1 ? "wasn’t" : "weren’t"} {left.did}:
          </p>
          <ul>
            {left.things.map((t, i) => (
              <li key={i}>
                <strong>{t.name}</strong>: {t.why}.
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" aria-label="Close this message" onClick={onClose}>
        <Glyph name="clear" />
      </button>
    </div>
  );
}

/** The folders, opened above its button. Arrow keys go through them, and Esc closes the list alone. */
function MoveTo({ folders, disabled, onMove, onNew }: { readonly folders: readonly FrameFolder[]; readonly disabled: boolean; readonly onMove: (folder: number | null) => void; readonly onNew: () => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const outside = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || box.current?.contains(event.target) !== true) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const close = (): void => {
    setOpen(false);
    button.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!open) return;
    const all = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[event.key];
    if (event.key === "Tab") setOpen(false);
    if (event.key !== "Escape" && to === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (to === undefined) close();
    else all[to]?.focus();
  };
  const entry = (name: string, glyph: string, act: () => void): ReactNode => (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      onClick={() => {
        close();
        act();
      }}
    >
      <Glyph name={glyph} />
      <span>{name}</span>
    </button>
  );
  return (
    <div ref={box} onKeyDown={onKeyDown}>
      <button ref={button} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled} onClick={() => setOpen(!open)}>
        <Glyph name="folder" />
        Move to
      </button>
      {open ? (
        <div className="frame-folders" id={id} role="menu" aria-label="Move to">
          <div>
            {folders.map((f) => (
              <div key={f.id} role="none">
                {entry(f.name, "folder", () => onMove(f.id))}
              </div>
            ))}
          </div>
          {entry("In no folder", "none", () => onMove(null))}
          {entry("New folder", "add", onNew)}
        </div>
      ) : null}
    </div>
  );
}

export function SelectionBar({ selecting, together, items, noTrash, inside, folders, onNewFolder }: {
  readonly selecting: Selecting;
  readonly together: Together;
  /** What is selected. */
  readonly items: readonly FrameItem[];
  readonly noTrash: string | null;
  /** The kind of project whose things these are. */
  readonly inside?: "film" | "series";
  /** Left out where there is nothing to move to. */
  readonly folders?: readonly FrameFolder[];
  readonly onNewFolder?: () => void;
}) {
  /** What the owner is asked about: what is shown while they read it doesn't change under it. */
  const [asked, setAsked] = useState<readonly FrameItem[] | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const was = useRef(false);
  const { on } = selecting;
  const { busy, left, problem } = together;
  useEffect(() => {
    // The button that was pressed is gone with the bar: the keyboard goes on from the list.
    if (was.current && !on && (document.activeElement === null || document.activeElement === document.body)) end.current?.parentElement?.querySelector<HTMLElement>("section")?.focus({ preventScroll: true });
    was.current = on;
  }, [on]);
  const size = sizeWords(totalOf(items));
  const said = `${items.length} selected`;
  const words = asked === null ? null : deleteWords(asked, inside);
  const ask = (): void => {
    together.forget();
    if (noTrash !== null && items.some((i) => !i.gone)) together.refuse(`Nothing was deleted: ${noTrash}.`);
    else setAsked(items);
  };
  return (
    <div className="frame-foot" ref={end}>
      <p className="frame-said" role="status" data-testid="frame-selected">
        {on ? `${said}${size === "" ? "" : `, ${size}`}` : was.current ? "Nothing is selected" : ""}
      </p>
      {left === null ? null : <LeftOver left={left} onClose={together.forget} />}
      {on && problem !== null ? (
        <div className="frame-left">
          <FailureText failure={problem} testId="frame-together-problem" />
        </div>
      ) : null}
      {on ? (
        <div className="frame-bar" role="group" aria-label="What is selected" data-testid="frame-bar">
          <p>
            <strong>{busy === null ? said : busy.did === "moved" ? "Moving" : "Moving to the Trash"}</strong>
            {size === "" ? null : <small>{size}</small>}
          </p>
          {folders === undefined || onNewFolder === undefined ? null : <MoveTo folders={folders} disabled={busy !== null} onMove={(to) => void together.move(items, to)} onNew={onNewFolder} />}
          <div>
            <button type="button" className="frame-bar-delete" disabled={busy !== null} onClick={ask}>
              <Glyph name="trash" />
              Delete
            </button>
          </div>
          <div>
            <button
              type="button"
              aria-label="Clear the selection"
              onClick={() => {
                together.forget();
                selecting.only([]);
              }}
            >
              <Glyph name="clear" />
              Clear
            </button>
          </div>
        </div>
      ) : null}
      {asked === null || words === null ? null : (
        <Dialog
          kind="confirm"
          title={words.title}
          description={words.lines.map((line) => (
            <p key={line} className="frame-confirm">
              {line}
            </p>
          ))}
          action={{
            label: words.press,
            onAction: () => {
              setAsked(null);
              void together.remove(asked);
            },
          }}
          onCancel={() => setAsked(null)}
        />
      )}
    </div>
  );
}
