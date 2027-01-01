// A film or a series is named before anything is made in it (D339), in the room a still starts in (D341). Naming it makes its
// own folder on disk. It has no shape or quality to choose yet, because Frame can't take one for a film made from here.
import { useState } from "react";
import type { CSSProperties } from "react";
import type { StudioBridge } from "../../api/contract";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { navigate } from "../chat/model";
import { send } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import { KINDS } from "./examples";
import { REFUSED } from "./NameDialog";
import { Room, Wall } from "./Room";
import { LIBRARY_HASH } from "./useHash";

/** What somebody can do about a folder Studio couldn't make. */
const refused = (code: string): string | undefined =>
  code === "frame_home_blocked"
    ? "Something called Frame is already in your home folder, and it isn’t an ordinary folder, so nothing was made. Move it away, then try again."
    : code === "folder_failed"
      ? "Studio couldn’t make a folder in your home folder, so nothing was made."
      : undefined;

export const TAKEN = "A film or series already has that name.";

export function NameProject({ api, kind }: { readonly api: StudioBridge; readonly kind: "film" | "series" }) {
  const [name, setName] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const example = kind === "film" ? "Red umbrella" : "The night market";
  const save = async (): Promise<void> => {
    if (sending || name.trim() === "") return;
    setSending(true);
    setWrong(null);
    setProblem(null);
    const reply = await send(api, { method: "POST", path: "/frame/projects", body: { kind, name } });
    setSending(false);
    if (reply.kind === "ok") return navigate(LIBRARY_HASH);
    const known = reply.kind !== "refused" ? undefined : reply.error === "name_taken" ? TAKEN : REFUSED[reply.error];
    if (known === undefined) setProblem(replyFailed(reply, { action: `Name the ${kind}`, request: "POST /frame/projects", undone: "nothing was made", check: "Look in the Library before you try again.", refused }));
    else setWrong(known);
  };
  return (
    <Room behind={KINDS.find((k) => k.id === kind)?.picture ?? ""} testId="frame-naming">
      <h2 className="frame-say">What’s this {kind} called?</h2>
      <p className="frame-hint" role="status">
        {wrong ?? "You can change it later."}
      </p>
      <form
        id="frame-name"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Wall shape="16:9" number={1}>
          {() => (
            <div className="frame-title">
              <input className="frame-title-input" aria-label={`Name of the ${kind}`} aria-invalid={wrong !== null} style={{ "--frame-letters": (name === "" ? example : name).length } as CSSProperties} value={name} maxLength={60} placeholder={example} autoComplete="off" onChange={(event) => setName(event.target.value)} />
            </div>
          )}
        </Wall>
      </form>
      <p className="frame-hint">It gets a folder of its own, with its characters, places, pictures and sound. Nothing from another film or series gets in.</p>
      <FailureText failure={problem} testId="frame-naming-problem" />
      <div className="frame-dock">
        <button type="submit" form="frame-name" className="frame-go" disabled={sending || name.trim() === ""}>
          {sending ? "Creating it" : `Create ${kind}`}
        </button>
      </div>
    </Room>
  );
}
