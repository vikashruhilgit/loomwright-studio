// The Library (D339): everything Frame made, by kind or in the owner's own folders. A folder here is a way to arrange
// things, not a folder on disk, so moving something never breaks a film. Dragging isn't needed: each thing has a list of
// the folders too. Pictures aren't shown yet, so each thing shows its kind, and nothing opens: that comes later.
import { useState } from "react";
import type { DragEvent, ReactNode } from "react";
import type { FrameItem, FrameLibraryResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { SelectField } from "../../components/Input/Input";
import { navigate } from "../chat/model";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import { NameDialog } from "./NameDialog";
import { NameProject, TAKEN } from "./NameProject";
import { FRAME_HASH } from "./useHash";

const GLYPHS: Readonly<Record<string, string>> = {
  still: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM3 16l5-4 4 3 3-2 6 4",
  moving: "M8 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM12 9l4 3-4 3ZM3 8v8",
  reel: "M9.500 2.500h5A2.500 2.500 0 0 1 17 5v14a2.500 2.500 0 0 1-2.500 2.500h-5A2.500 2.500 0 0 1 7 19V5a2.500 2.500 0 0 1 2.500-2.500ZM11 9.500l3.500 2.500-3.500 2.500Z",
  film: "M4.500 5h15a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM2.500 9h19M2.500 15h19M7 5v4M12 5v4M17 5v4M7 15v4M12 15v4M17 15v4",
  series: "M5 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM7 5h10.500A1.500 1.500 0 0 1 19 6.500V17M10.500 2H20a2 2 0 0 1 2 2v10",
  folder: "M3 6.500A1.500 1.500 0 0 1 4.500 5H9l2 2.500h8.500A1.500 1.500 0 0 1 21 9v8.500a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 17.500Z",
  unknown: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 8v5M12 16v.5",
};
const Glyph = ({ name }: { readonly name: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={GLYPHS[name] ?? GLYPHS.unknown} />
  </svg>
);

const KINDS = [
  ["still", "Stills", "No stills yet."],
  ["moving", "Moving", "Nothing that moves yet."],
  ["reel", "Reels", "No reels yet."],
  ["film", "Films", "No films yet."],
  ["series", "Series", "No series yet."],
] as const;
type Shown = "all" | (typeof KINDS)[number][0] | number;

const CHECK = "See what the Library says before you try again.";
const READ = { action: "Open the Library", request: "GET /frame/library", undone: "the Library can’t be shown", check: "Studio tries again by itself." };
const MOVE = { action: "Move it", request: "PUT /frame/library/place", undone: "it is where it was", check: CHECK };
const REMOVE = { action: "Remove the folder", request: "DELETE /frame/library/folders/:id", undone: "the folder is still there", check: CHECK };
const FOLDER_TAKEN = "You already have a folder with that name.";

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Why what Frame made isn't listed, or null when it is. */
function missingWords({ state, version, reason }: FrameLibraryResponse["made"]): string | null {
  const only = "Until then you see your folders, and the films and series you named.";
  if (state === "ok") return null;
  if (state === "missing") return `What Frame makes shows here once Frame is installed. ${only}`;
  if (state === "off") return `Frame is switched off in Claude’s plugin settings, so it can’t say what it made. ${only}`;
  if (state === "old") return `Frame ${version ?? ""} is too old to say what it made. It can from version 0.5.0. ${only}`;
  return `Frame couldn’t say everything it made${reason === null ? "" : `: ${reason}`}. Some things may be missing here.`;
}

/** What one thing says under its name. */
function stateWords(item: FrameItem): string {
  if (item.gone) return "Its folder is missing from your computer";
  if (item.inside !== null) return item.inside.made === 0 ? "Nothing in it yet" : `${count(item.inside.made, "thing", "things")} made in it`;
  return item.who === "working" ? "Being made" : item.who === "done" ? "Finished" : item.who === "broken" ? "Frame can’t read it" : "";
}

function Tile({ item, folders, busy, onMove, onRename, onDrag }: {
  readonly item: FrameItem;
  readonly folders: FrameLibraryResponse["folders"];
  readonly busy: boolean;
  readonly onMove: (folder: number | null) => void;
  readonly onRename: () => void;
  readonly onDrag: (id: string | null) => void;
}) {
  const project = item.id.startsWith("project:");
  const words = stateWords(item);
  return (
    <li
      className="frame-tile"
      data-project={project ? "true" : undefined}
      data-testid="frame-item"
      draggable={folders.length > 0}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", item.name);
        onDrag(item.id);
      }}
      onDragEnd={() => onDrag(null)}
    >
      <div className="frame-tile-art" data-kind={item.kind}>
        <Glyph name={item.kind} />
        {item.who === "waiting" || (item.inside?.waiting ?? 0) > 0 ? <em>Your turn</em> : null}
      </div>
      <strong title={item.name}>{item.name}</strong>
      {words === "" ? null : <span className="frame-quiet">{words}</span>}
      <div className="frame-tile-do">
        {folders.length === 0 ? null : (
          <SelectField label={`Folder for ${item.name}`} labelHidden value={item.folder ?? ""} disabled={busy} onChange={(event) => onMove(event.target.value === "" ? null : Number(event.target.value))}>
            <option value="">In no folder</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </SelectField>
        )}
        {project ? (
          <Button size="row" variant="ghost" onClick={onRename} aria-label={`Rename ${item.name}`}>
            Rename
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/** The one dialog open, if any. */
type Asking = { readonly what: "new-folder" | "rename-folder" | "remove-folder" } | { readonly what: "film" | "series" } | { readonly what: "rename"; readonly item: FrameItem };

export function Library({ api, pollMs }: { readonly api: StudioBridge; readonly pollMs: number }) {
  const { read, reload } = usePolledRead<FrameLibraryResponse>("frame-library", () => send(api, { method: "GET", path: "/frame/library" }), () => false, pollMs);
  const [shown, setShown] = useState<Shown>("all");
  const [byName, setByName] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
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
    .sort((a, b) => (byName ? 0 : (b.at ?? "").localeCompare(a.at ?? "")) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const done = (): void => {
    setAsking(null);
    reload();
  };
  const move = async (item: string, to: number | null): Promise<void> => {
    setMoving(item);
    setProblem(null);
    const reply = await send(api, { method: "PUT", path: "/frame/library/place", body: { item, folder: to } });
    if (reply.kind !== "ok") setProblem(replyFailed(reply, MOVE));
    setMoving(null);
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
    "data-over": dragged !== null && over === id ? "true" : undefined,
    onDragOver: (event: DragEvent) => {
      if (dragged === null) return;
      event.preventDefault();
      setOver(id);
    },
    onDragLeave: () => setOver(null),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setOver(null);
      if (dragged !== null && items.find((i) => i.id === dragged)?.folder !== id) void move(dragged, id);
      setDragged(null);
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
        <SelectField label="Sort" labelHidden value={byName ? "name" : "new"} onChange={(event) => setByName(event.target.value === "name")}>
          <option value="new">Newest first</option>
          <option value="name">By name</option>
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
      <section aria-label={folder?.name ?? "What is shown"}>
        {note === null ? null : (
          <p className="frame-note" role="status" data-testid="frame-library-note">
            {note}
          </p>
        )}
        <FailureText failure={problem} testId="frame-library-problem" />
        {read.latest !== undefined && read.latest.kind !== "ok" ? <FailureText failure={replyFailed(read.latest, READ)} testId="frame-library-read" /> : null}
        {library !== undefined && list.length === 0 ? (
          <p className="frame-quiet" data-testid="frame-library-empty">
            {nothing}
          </p>
        ) : null}
        <ul>
          {list.map((item) => (
            <Tile key={item.id} item={item} folders={folders} busy={moving === item.id} onMove={(to) => void move(item.id, to)} onRename={() => setAsking({ what: "rename", item })} onDrag={setDragged} />
          ))}
        </ul>
      </section>
      {asking?.what === "film" || asking?.what === "series" ? <NameProject api={api} kind={asking.what} onDone={done} onCancel={() => setAsking(null)} /> : null}
      {asking?.what === "new-folder" ? (
        <NameDialog
          api={api}
          title="New folder"
          label="Name of the folder"
          example="Blog pictures"
          press="Make folder"
          taken={FOLDER_TAKEN}
          request={(name) => ({ method: "POST", path: "/frame/library/folders", body: { name } })}
          step={{ action: "Make the folder", request: "POST /frame/library/folders", undone: "no folder was made", check: CHECK }}
          onDone={done}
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
