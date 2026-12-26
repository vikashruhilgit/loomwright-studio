// Settings, Talk (D216): how Wright looks. A pick shows everywhere in Studio at once and changes nothing else about
// Wright. A creature a crew member wears can't be picked, so while the crew can't be read, neither can one of theirs.
import { useState } from "react";
import type { StudioBridge } from "../../api/contract";
import { Avatar, WRIGHT_ID } from "../../components/Avatar/Avatar";
import { CREW_CREATURES, WRIGHT_LOOKS } from "../../components/Avatar/creatures";
import type { WrightLook } from "../../components/Avatar/creatures";
import { setWrightLook, useWrightLook } from "../../components/Avatar/look";
import { useResource } from "../../store/react";
import { SETTINGS_TEST_IDS as IDS } from "./model";

const NAMES: Readonly<Record<WrightLook, string>> = { whale: "Whale", spool: "Spool", jellyfish: "Jellyfish" };
/** A look the crew can wear too: the whale and the spool are Wright's alone. */
const isShared = (look: WrightLook): boolean => (CREW_CREATURES as readonly string[]).includes(look);

export function LookSection({ api }: { readonly api: StudioBridge }) {
  const look = useWrightLook();
  const crew = useResource("agents", api);
  const [kept, setKept] = useState(true);
  const roster = crew?.data?.agents;

  const wearerOf = (option: WrightLook): string | undefined => roster?.find((a) => a.id !== WRIGHT_ID && a.avatar.shape === option)?.display_name;
  /** Why this look can't be picked, or what to know about the one in use; undefined when there is nothing to say. */
  const noteFor = (option: WrightLook): string | undefined => {
    if (!isShared(option)) return undefined;
    const wearer = wearerOf(option);
    if (wearer !== undefined) return option === look ? `${wearer} wears it too` : `${wearer} wears it`;
    if (roster !== undefined || option === look) return undefined;
    return crew?.error === undefined ? "Checking the crew…" : "The crew can't be read right now";
  };

  return (
    <section className="settings-blk" aria-labelledby="settings-h-look" data-testid={IDS.look}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-look">
          Wright's look
        </h2>
      </div>
      <p className="settings-cap settings-look-hint" id="settings-look-hint">
        It changes everywhere in Studio at once, older messages too. Wright's name, voice and work stay the same, and so do Studio's own icons.
      </p>
      {kept ? null : (
        <p className="settings-notice" data-tone="danger" role="alert" data-testid={IDS.lookNote}>
          That change wasn't saved. It lasts until you close Studio.
        </p>
      )}
      <div className="settings-looks" role="group" aria-labelledby="settings-h-look" aria-describedby="settings-look-hint">
        {WRIGHT_LOOKS.map((option) => {
          const note = noteFor(option);
          return (
            <button
              key={option}
              type="button"
              className="settings-look"
              aria-pressed={option === look}
              disabled={note !== undefined && option !== look}
              onClick={() => setKept(setWrightLook(option))}
            >
              <span aria-hidden="true" className="settings-look-face">
                <Avatar agent={{ id: WRIGHT_ID, name: "Wright" }} look={option} state="idle" size={56} />
              </span>
              <span>{NAMES[option]}</span>
              {note === undefined ? null : <span className="settings-cap">{note}</span>}
            </button>
          );
        })}
      </div>
    </section>
  );
}
