// The Library (D339): everything Frame made, by kind or in the owner's own folders. A folder here is a way to arrange
// things, not a folder on disk, so moving something never breaks a film. Dragging isn't needed: each thing has a list of
// the folders too. A picture, a GIF or a clip opens its own page, and a film or series the things in it (D340).
import { useState } from "react";
import type { Dispatch, DragEvent, ReactNode, SetStateAction } from "react";
import type { FrameFolder, FrameItem, FrameLibraryResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { SelectField } from "../../components/Input/Input";
import { navigate } from "../chat/model";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import { Glyph } from "./glyphs";
import { NameDialog } from "./NameDialog";
import { NameProject, TAKEN } from "./NameProject";
import { SelectionBar } from "./SelectionBar";
import { sizeWords, totalOf } from "./size";
import { Tile, count } from "./Tile";
import { FRAME_HASH } from "./useHash";
import { useSelecting } from "./useSelecting";
import { useTogether } from "./useTogether";

const KINDS = [
  ["still", "Stills", "No stills yet."],
  ["moving", "Moving", "Nothing that moves yet."],
  ["reel", "Reels", "No reels yet."],
  ["film", "Films", "No films yet."],
  ["series", "Series", "No series yet."],
] as const;
type Shown = "all" | (typeof KINDS)[number][0] | number;
/** What the Library shows, and in which order: kept while one of its things is open. */
export interface LibraryView {
  readonly shown: Shown;
  readonly sort: "new" | "name" | "size";
}
export const FIRST_VIEW: LibraryView = { shown: "all", sort: "new" };

const CHECK = "See what the Library says before you try again.";
const READ = { action: "Open the Library", request: "GET /frame/library", undone: "the Library can’t be shown", check: "Studio tries again by itself." };
const REMOVE = { action: "Remove the folder", request: "DELETE /frame/library/folders/:id", undone: "the folder is still there", check: CHECK };
const FOLDER_TAKEN = "You already have a folder with that name.";

/** Why what Frame made isn't listed, or null when it is. `only`: what is still shown. */
export function missingWords({ state, version, reason }: FrameLibraryResponse["made"], only = "Until then you see your folders, and the films and series you named."): string | null {
  if (state === "ok") return null;
  if (state === "missing") return `What Frame makes shows here once Frame is installed. ${only}`;
  if (state === "off") return `Frame is switched off in Claude’s plugin settings, so it can’t say what it made. ${only}`;
  if (state === "old") return `Frame ${version ?? ""} is too old to say what it made. It can from version 0.5.0. ${only}`;
  return `Frame couldn’t say everything it made${reason === null ? "" : `: ${reason}`}. Some things may be missing here.`;
}

/** The one dialog open, if any. */
type Asking = { readonly what: "new-folder"; readonly moving?: readonly FrameItem[] } | { readonly what: "rename-folder" | "remove-folder" } | { readonly what: "film" | "series" } | { readonly what: "rename"; readonly item: FrameItem };

export function Library({ api, pollMs, view, setView }: { readonly api: StudioBridge; readonly pollMs: number; readonly view: LibraryView; readonly setView: Dispatch<SetStateAction<LibraryView>> }) {
  const { read, reload } = usePolledRead<FrameLibraryResponse>("frame-library", () => send(api, { method: "GET", path: "/frame/library" }), () => false, pollMs);
  const { shown, sort } = view;
  const [asking, setAsking] = useState<Asking | null>(null);
  /** What is being dragged: one thing, or everything selected when it is one of them. */
  const [dragged, setDragged] = useState<readonly FrameItem[]>([]);
  const [over, setOver] = useState<number | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);

  const library = read.lastOk;
  const folders = library?.folders ?? [];
  const items = library?.items ?? [];
  const folder = typeof shown === "number" ? folders.find((f) => f.id === shown) : undefined;
  // A folder that went away shows everything again.
  const here: Shown = typeof shown === "number" && folder === undefined ? "all" : shown;
  const isIn = (item: FrameItem, what: Shown): boolean => what === "all" || (typeof what === "number" ? item.folder === what : item.kind === what);
  const list = items
    .filter((i) => isIn(i, here))
    .sort((a, b) => (sort === "name" ? 0 : sort === "size" ? (b.size?.bytes ?? -1) - (a.size?.bytes ?? -1) : (b.at ?? "").localeCompare(a.at ?? "")) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const selecting = useSelecting(list.map((i) => i.id));
  const together = useTogether(api, selecting, reload);
  const chosen = list.filter((i) => selecting.ids.has(i.id));
  const total = sizeWords(totalOf(list));
  const setShown = (next: Shown): void => {
    selecting.only([]);
    setView((v) => ({ ...v, shown: next }));
  };

  const done = (): void => {
    setAsking(null);
    reload();
  };
  const remove = async (id: number): Promise<void> => {
    setAsking(null);
    setProblem(null);
    const reply = await send(api, { method: "DELETE", path: "/frame/library/folders/:id", params: { id } });
    if (reply.kind === "ok") setShown("all");
    else setProblem(replyFailed(reply, REMOVE));
    reload();
  };

  const row = (what: Shown, name: string, glyph: string, drop: object = {}): ReactNode => (
    <button key={what} type="button" aria-pressed={here === what} onClick={() => setShown(what)} {...drop}>
      <Glyph name={glyph} />
      <span>{name}</span>
      <small>{items.filter((i) => isIn(i, what)).length}</small>
    </button>
  );
  const dropOn = (id: number) => ({
    "data-over": dragged.length > 0 && over === id ? "true" : undefined,
    onDragOver: (event: DragEvent) => {
      if (dragged.length === 0) return;
      event.preventDefault();
      setOver(id);
    },
    onDragLeave: () => setOver(null),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setOver(null);
      void together.move(dragged.filter((i) => i.folder !== id), id);
      setDragged([]);
    },
  });

  const note = library === undefined ? null : missingWords(library.made);
  const inFolder = folder === undefined ? 0 : items.filter((i) => i.folder === folder.id).length;
  const nothing = folder !== undefined ? "Nothing in this folder yet. Drag something onto it, or choose it in a thing’s own list of folders." : (KINDS.find(([id]) => id === here)?.[2] ?? "Nothing here yet.");
  return (
    <div className="frame-library" data-testid="frame-library">
      <header>
        <Button variant="ghost" onClick={() => navigate(FRAME_HASH)}>
          ‹ Frame
        </Button>
        <h2>{folder?.name ?? "Library"}</h2>
        {total === "" ? null : (
          <small className="frame-quiet" data-testid="frame-total">
            {total}
          </small>
        )}
        {folder === undefined ? null : (
          <>
            <Button size="row" variant="ghost" onClick={() => setAsking({ what: "rename-folder" })}>
              Rename folder
            </Button>
            <Button size="row" variant="ghost" onClick={() => setAsking({ what: "remove-folder" })}>
              Remove folder
            </Button>
          </>
        )}
        <span />
        {here === "film" || here === "series" ? <Button onClick={() => setAsking({ what: here })}>{`Name a ${here}`}</Button> : null}
        <SelectField label="Sort" labelHidden value={sort} onChange={(event) => setView((v) => ({ ...v, sort: event.target.value as LibraryView["sort"] }))}>
          <option value="new">Newest first</option>
          <option value="name">By name</option>
          <option value="size">Largest first</option>
        </SelectField>
        <Button onClick={() => setAsking({ what: "new-folder" })}>New folder</Button>
      </header>
      <nav aria-label="What to show">
        {row("all", "Everything", "still")}
        {KINDS.map(([id, name]) => row(id, name, id))}
        <h3>Your folders</h3>
        {folders.map((f) => row(f.id, f.name, "folder", dropOn(f.id)))}
        <p className="frame-quiet">{folders.length === 0 ? "Make a folder to keep things together." : "Drag anything onto a folder to keep it there."}</p>
      </nav>
      <section tabIndex={-1} data-selecting={selecting.on ? "true" : undefined} aria-label={folder?.name ?? "What is shown"}>
        {note === null ? null : (
          <p className="frame-note" role="status" data-testid="frame-library-note">
            {note}
          </p>
        )}
        <FailureText failure={problem ?? (selecting.on ? null : together.problem)} testId="frame-library-problem" />
        {read.latest !== undefined && read.latest.kind !== "ok" ? <FailureText failure={replyFailed(read.latest, READ)} testId="frame-library-read" /> : null}
        {library !== undefined && list.length === 0 ? (
          <p className="frame-quiet" data-testid="frame-library-empty">
            {nothing}
          </p>
        ) : null}
        <ul>
          {list.map((item) => (
            <Tile
              key={item.id}
              api={api}
              item={item}
              select={{ on: selecting.ids.has(item.id), any: selecting.on, toggle: (range) => selecting.toggle(item.id, range) }}
              folders={folders}
              busy={together.busy?.ids.has(item.id) === true}
              onMove={(to) => void together.move([item], to)}
              onRename={() => setAsking({ what: "rename", item })}
              onDrag={(on) => setDragged(!on ? [] : selecting.ids.has(item.id) ? chosen : [item])}
            />
          ))}
        </ul>
      </section>
      <SelectionBar selecting={selecting} together={together} items={chosen} noTrash={library?.no_trash ?? null} folders={folders} onNewFolder={() => setAsking({ what: "new-folder", moving: chosen })} />
      {asking?.what === "film" || asking?.what === "series" ? <NameProject api={api} kind={asking.what} onDone={done} onCancel={() => setAsking(null)} /> : null}
      {asking?.what === "new-folder" ? (
        <NameDialog
          api={api}
          title="New folder"
          label="Name of the folder"
          example="Blog pictures"
          press={asking.moving === undefined ? "Make folder" : "Make folder and move"}
          taken={FOLDER_TAKEN}
          request={(name) => ({ method: "POST", path: "/frame/library/folders", body: { name } })}
          step={{ action: "Make the folder", request: "POST /frame/library/folders", undone: "no folder was made", check: CHECK }}
          onDone={(made) => {
            done();
            if (asking.moving !== undefined) void together.move(asking.moving, (made as FrameFolder).id);
          }}
          onCancel={() => setAsking(null)}
        />
      ) : null}
      {asking?.what === "rename-folder" && folder !== undefined ? (
        <NameDialog
          api={api}
          title="Rename folder"
          label="Name of the folder"
          start={folder.name}
          press="Rename"
          taken={FOLDER_TAKEN}
          request={(name) => ({ method: "PUT", path: "/frame/library/folders/:id", params: { id: folder.id }, body: { name } })}
          step={{ action: "Rename the folder", request: "PUT /frame/library/folders/:id", undone: "it has its old name", check: CHECK }}
          onDone={done}
          onCancel={() => setAsking(null)}
        />
      ) : null}
      {asking?.what === "rename" ? (
        <NameDialog
          api={api}
          title={`Rename ${asking.item.name}`}
          label={`Name of the ${asking.item.kind}`}
          start={asking.item.name}
          press="Rename"
          note="Only the name you see changes."
          taken={TAKEN}
          request={(name) => ({ method: "PUT", path: "/frame/projects/:id", params: { id: asking.item.id.slice("project:".length) }, body: { name } })}
          step={{ action: "Rename it", request: "PUT /frame/projects/:id", undone: "it has its old name", check: CHECK }}
          onDone={done}
          onCancel={() => setAsking(null)}
        />
      ) : null}
      {asking?.what === "remove-folder" && folder !== undefined ? (
        <Dialog
          kind="confirm"
          title={`Remove the folder ${folder.name}?`}
          description={inFolder === 0 ? "It’s empty." : `${count(inFolder, "thing", "things")} in it will be in no folder. Nothing you made is deleted.`}
          action={{ label: "Remove folder", onAction: () => void remove(folder.id) }}
          onCancel={() => setAsking(null)}
        />
      ) : null}
    </div>
  );
}
