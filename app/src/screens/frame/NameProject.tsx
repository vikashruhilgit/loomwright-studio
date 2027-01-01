// A film or a series is named before anything is made in it (D339). Naming it makes its own folder on disk.
import type { StudioBridge } from "../../api/contract";
import reel from "./examples/reel.webp";
import city from "./examples/city.webp";
import mira from "./examples/mira.webp";
import { NameDialog } from "./NameDialog";

/** What somebody can do about a folder Studio couldn't make. */
const refused = (code: string): string | undefined =>
  code === "frame_home_blocked"
    ? "Something called Frame is already in your home folder, and it isn’t an ordinary folder, so nothing was made. Move it away, then try again."
    : code === "folder_failed"
      ? "Studio couldn’t make a folder in your home folder, so nothing was made."
      : undefined;

export const TAKEN = "A film or series already has that name.";

export function NameProject({ api, kind, onDone, onCancel }: { readonly api: StudioBridge; readonly kind: "film" | "series"; readonly onDone: () => void; readonly onCancel: () => void }) {
  return (
    <NameDialog
      api={api}
      wide
      title={`What’s this ${kind} called?`}
      label={`Name of the ${kind}`}
      example={kind === "film" ? "Red umbrella" : "The night market"}
      press={`Create ${kind}`}
      note="You can change it later."
      taken={TAKEN}
      request={(name) => ({ method: "POST", path: "/frame/projects", body: { kind, name } })}
      step={{ action: `Name the ${kind}`, request: "POST /frame/projects", undone: "nothing was made", check: "Look in the Library before you try again.", refused }}
      onDone={onDone}
      onCancel={onCancel}
    >
      <ul className="frame-inside" aria-label="What is kept in it">
        {(
          [
            ["Characters", mira],
            ["Places", reel],
            ["Pictures and clips", city],
            ["Voices and sound", null],
          ] as const
        ).map(([what, picture]) => (
          <li key={what}>
            <i aria-hidden="true">
              {picture === null ? (
                <svg viewBox="0 0 24 24">
                  <path d="M3 12h2M7 8v8M11 5v14M15 8v8M19 11v2" />
                </svg>
              ) : (
                <img src={picture} alt="" />
              )}
            </i>
            {what}
          </li>
        ))}
      </ul>
      <p className="frame-quiet">All of this is kept in a folder of its own. Nothing from another film or series gets in unless you copy it here.</p>
    </NameDialog>
  );
}
