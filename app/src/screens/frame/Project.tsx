// One film or series in the Library: the things Frame made in its folder (D340).
import type { FrameInsideResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureText } from "../../components/Failure/Failure";
import { navigate } from "../chat/model";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import { missingWords } from "./Library";
import { Tile } from "./Tile";
import { LIBRARY_HASH } from "./useHash";

const READ = { action: "Open it", request: "GET /frame/projects/:id", undone: "what is in it can’t be shown", check: "Studio tries again by itself." };

export function Project({ api, pollMs, id }: { readonly api: StudioBridge; readonly pollMs: number; readonly id: string }) {
  const { read } = usePolledRead<FrameInsideResponse>(`frame-project-${id}`, () => send(api, { method: "GET", path: "/frame/projects/:id", params: { id } }), () => false, pollMs);
  const inside = read.lastOk;
  const note = inside === undefined ? null : inside.gone ? "Its folder is missing from your computer." : missingWords(inside.made, "");
  const list = [...(inside?.items ?? [])].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "") || a.name.localeCompare(b.name));
  return (
    <div className="frame-library" data-alone="true" data-testid="frame-project">
      <header>
        <Button variant="ghost" onClick={() => navigate(LIBRARY_HASH)}>
          ‹ Library
        </Button>
        <h2>{inside?.name ?? ""}</h2>
      </header>
      <section aria-label={inside?.name ?? "What is in it"}>
        {note === null ? null : (
          <p className="frame-note" role="status" data-testid="frame-project-note">
            {note}
          </p>
        )}
        {read.latest !== undefined && read.latest.kind !== "ok" ? <FailureText failure={replyFailed(read.latest, READ)} testId="frame-project-read" /> : null}
        {note === null && inside !== undefined && list.length === 0 ? <p className="frame-quiet">Nothing in it yet.</p> : null}
        <ul>
          {list.map((item) => (
            <Tile key={item.id} api={api} item={item} />
          ))}
        </ul>
      </section>
    </div>
  );
}
