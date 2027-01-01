// One film or series in the Library: the things Frame made in its folder (D340).
import type { FrameInsideResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureText } from "../../components/Failure/Failure";
import { navigate } from "../chat/model";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import { missingWords } from "./Library";
import { SelectionBar } from "./SelectionBar";
import { sizeWords, totalOf } from "./size";
import { Tile, titleOfItem } from "./Tile";
import { LIBRARY_HASH } from "./useHash";
import { useSelecting } from "./useSelecting";
import { useTogether } from "./useTogether";

const READ = { action: "Open it", request: "GET /frame/projects/:id", undone: "what is in it can’t be shown", check: "Studio tries again by itself." };

export function Project({ api, pollMs, id }: { readonly api: StudioBridge; readonly pollMs: number; readonly id: string }) {
  const { read, reload } = usePolledRead<FrameInsideResponse>(`frame-project-${id}`, () => send(api, { method: "GET", path: "/frame/projects/:id", params: { id } }), () => false, pollMs);
  const inside = read.lastOk;
  const note = inside === undefined ? null : inside.gone ? "Its folder is missing from your computer." : missingWords(inside.made, "");
  const list = [...(inside?.items ?? [])].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "") || titleOfItem(a).localeCompare(titleOfItem(b)));
  const selecting = useSelecting(list.map((i) => i.id));
  const together = useTogether(api, selecting, reload);
  const size = sizeWords(totalOf(list));
  return (
    <div className="frame-library" data-alone="true" data-testid="frame-project">
      <header>
        <Button variant="ghost" onClick={() => navigate(LIBRARY_HASH)}>
          ‹ Library
        </Button>
        <h2>{inside?.name ?? ""}</h2>
        {size === "" ? null : (
          <small className="frame-quiet" data-testid="frame-total">
            {size}
          </small>
        )}
      </header>
      <section tabIndex={-1} data-selecting={selecting.on ? "true" : undefined} aria-label={inside?.name ?? "What is in it"}>
        {note === null ? null : (
          <p className="frame-note" role="status" data-testid="frame-project-note">
            {note}
          </p>
        )}
        {read.latest !== undefined && read.latest.kind !== "ok" ? <FailureText failure={replyFailed(read.latest, READ)} testId="frame-project-read" /> : null}
        {note === null && inside !== undefined && list.length === 0 ? <p className="frame-quiet">Nothing in it yet.</p> : null}
        <ul>
          {list.map((item) => (
            <Tile key={item.id} api={api} item={item} select={{ on: selecting.ids.has(item.id), any: selecting.on, toggle: (range) => selecting.toggle(item.id, range) }} />
          ))}
        </ul>
      </section>
      <SelectionBar selecting={selecting} together={together} items={list.filter((i) => selecting.ids.has(i.id))} noTrash={inside?.no_trash ?? null} inside={inside?.kind} />
    </div>
  );
}
