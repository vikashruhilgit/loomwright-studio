// Settings, Talk (D216, D221): whether Studio may use the microphone. Before macOS's one question, the first-use panel says
// what a talk will do with it. Every way it can be off has its own line, and a button only where one helps. The main process asks macOS (`electron/microphone.ts`).
import { useCallback, useEffect, useRef, useState } from "react";
import type { MicrophoneState, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TalkFirstUse } from "../../shell/TalkView";
import { SETTINGS_TEST_IDS as IDS } from "./model";
import { WORDS } from "../../platform/words";

/** The line for each state. `off` is why it can't be used, in the attention colour; `then` is what the owner can do. */
export const MICROPHONE_LINES: Readonly<Record<MicrophoneState, { readonly off?: string; readonly then: string }>> = {
  ask: { then: `Not allowed yet. ${WORDS.system} asks you once.` },
  allowed: { then: `Allowed in ${WORDS.system}. Studio uses it only during a talk you start, or while you try a phrase on this page.` },
  refused: { off: `Off: ${WORDS.system} doesn't let Studio use the microphone.`, then: `Allow it in ${WORDS.settingsApp}, then quit Studio and open it again.` },
  blocked: { off: `Off: this ${WORDS.computer}'s settings block the microphone.`, then: `Studio can't ask for it. If someone else manages this ${WORDS.computer}, ask them.` },
  none: { off: `Studio found no microphone on this ${WORDS.computer}.`, then: "Connect one, then come back here." },
  restart: { off: `Allowed in ${WORDS.system}, but not in Studio yet.`, then: "Quit Studio and open it again." },
  unknown: { off: "Studio couldn't check the microphone.", then: "Come back to this page to check again." },
};

export function MicrophoneSection({ api, active }: { readonly api: StudioBridge; readonly active: boolean }) {
  const bridge = api.microphone;
  const [state, setState] = useState<MicrophoneState | undefined>(undefined);
  const [explaining, setExplaining] = useState(false);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<"unanswered" | "unopened" | undefined>(undefined);
  // Only the newest answer counts: a read started before macOS's question must not undo its answer.
  const turn = useRef(0);

  const read = useCallback(async (call: Promise<MicrophoneState>): Promise<MicrophoneState | undefined> => {
    const mine = (turn.current += 1);
    const next = await call.catch(() => "unknown" as const);
    if (mine !== turn.current) return undefined;
    setState(next);
    return next;
  }, []);

  // Read each time the page opens, and when the owner comes back from System Settings or plugs one in.
  useEffect(() => {
    if (!active || bridge === undefined || asking) return;
    const check = (): void => void read(bridge.get());
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [active, bridge, asking, read]);
  // Leaving the page closes the panel: it is never left waiting over another page.
  useEffect(() => {
    if (!active) setExplaining(false);
  }, [active]);

  const ask = async (): Promise<void> => {
    if (bridge === undefined) return;
    setExplaining(false);
    setNote(undefined);
    setAsking(true);
    const next = await read(bridge.ask());
    setAsking(false);
    if (next === "ask") setNote("unanswered");
  };
  const openSettings = async (): Promise<void> => {
    if (bridge === undefined) return;
    const opened = await bridge.openSettings().catch(() => false);
    setNote(opened ? undefined : "unopened");
  };

  const shown = bridge === undefined ? "unknown" : state;
  const line = shown === undefined ? undefined : MICROPHONE_LINES[shown];
  return (
    <section className="settings-blk" aria-labelledby="settings-h-microphone" data-testid={IDS.microphone}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-microphone">
          Microphone
        </h2>
      </div>
      {note === undefined ? null : (
        <p className="settings-notice" data-tone="danger" role="alert" data-testid={IDS.microphoneNote}>
          {note === "unanswered" ? `${WORDS.system} didn't give an answer. Try again.` : `Studio couldn't open ${WORDS.settingsApp}. Open it yourself, then go to Privacy & Security, Microphone.`}
        </p>
      )}
      <ul className="settings-box" aria-label="Microphone">
        <li>
          <span className="settings-ttext" role="status">
            <b>Use the microphone</b>
            {asking ? (
              <span className="settings-cap">Waiting for your answer to {WORDS.system}.</span>
            ) : line === undefined ? (
              <span className="settings-cap">Checking…</span>
            ) : (
              <>
                {line.off === undefined ? null : (
                  <span className="settings-cap" data-tone="attention">
                    {line.off}
                  </span>
                )}
                <span className="settings-cap">{line.then}</span>
              </>
            )}
          </span>
          {asking ? null : shown === "ask" ? (
            <Button size="row" variant="secondary" onClick={() => setExplaining(true)}>
              Allow microphone
            </Button>
          ) : shown === "refused" ? (
            <Button size="row" variant="secondary" onClick={() => void openSettings()}>
              Open {WORDS.settingsApp}
            </Button>
          ) : null}
        </li>
      </ul>
      {explaining ? (
        <TalkFirstUse onContinue={() => void ask()} onCancel={() => setExplaining(false)} />
      ) : null}
    </section>
  );
}
