// Settings, Talk: how much humour Wright has in a talk. The main process keeps the choice (`electron/talk-tone.ts`), and each
// message of a talk carries it to the kernel, which has the words for Wright (`kernel/src/brain/spoken.ts`).
import { useCallback, useEffect, useRef, useState } from "react";
import { TALK_TONES } from "../../api/contract";
import type { StudioBridge, TalkTone } from "../../api/contract";
import { SETTINGS_TEST_IDS as IDS } from "./model";

const NAMES: Readonly<Record<TalkTone, string>> = { off: "Off", light: "Light", playful: "Playful" };
/** The same answer in each, to "Did the tests pass?". One that Wright answers: Studio itself says what waits, the same for every choice. */
const EXAMPLES: Readonly<Record<TalkTone, string>> = {
  off: "Yes, all of them passed.",
  light: "All green. Enjoy it while it lasts.",
  playful: "All green. I'd do a victory lap, but I have no legs.",
};

export function TalkToneSection({ api, active }: { readonly api: StudioBridge; readonly active: boolean }) {
  const bridge = api.talk;
  const [tone, setTone] = useState<TalkTone | undefined>(undefined);
  const [failed, setFailed] = useState<"read" | "save" | undefined>(undefined);
  // Only the newest answer counts.
  const asked = useRef(0);

  const ask = useCallback(async (call: Promise<TalkTone>, what: "read" | "save") => {
    const mine = (asked.current += 1);
    try {
      const next = await call;
      if (mine !== asked.current) return;
      setTone(next);
      setFailed(undefined);
    } catch {
      if (mine === asked.current) setFailed(what);
    }
  }, []);
  useEffect(() => {
    if (active && bridge !== undefined) void ask(bridge.tone(), "read");
  }, [active, bridge, ask]);

  if (bridge === undefined) return null;
  return (
    <section className="settings-blk" aria-labelledby="settings-h-tone" data-testid={IDS.talkTone}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-tone">
          Wright's humour
        </h2>
      </div>
      <p className="settings-notice" data-tone="neutral">
        Only in a talk, and at most one light remark in an answer. Problems, money, cards and private messages always stay plain. A change counts from the next thing you say.
      </p>
      {failed === undefined ? null : (
        <p className="settings-notice" data-tone="danger" role="alert">
          {failed === "save" ? "That change wasn't saved. Try again." : "Studio couldn't read this setting. Open this page again."}
        </p>
      )}
      {tone === undefined ? null : (
        <ul className="settings-box" aria-label="Wright's humour">
          <li>
            <span className="settings-ttext">
              <b id="settings-talk-tone">Humour</b>
              <span className="settings-cap">“Did the tests pass?” “{EXAMPLES[tone]}”</span>
            </span>
            <span className="settings-chips" role="group" aria-labelledby="settings-talk-tone">
              {TALK_TONES.map((one) => (
                <button key={one} type="button" className="settings-chip" aria-pressed={tone === one} onClick={() => void ask(bridge.setTone(one), "save")}>
                  {NAMES[one]}
                </button>
              ))}
            </span>
          </li>
        </ul>
      )}
    </section>
  );
}
