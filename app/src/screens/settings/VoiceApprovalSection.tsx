// Settings, Talk (D243): approving a card by voice. The switch, and the owner's own phrase: picked by typing or saying it, then
// said three times. The main process hears and keeps it (`electron/voice-approval-setup.ts`); once saved, it is never shown again.
import { useCallback, useEffect, useRef, useState } from "react";
import { VOICE_TRIES } from "../../api/contract";
import type { PhraseHeard, PhraseTry, PhraseWeakness, StudioBridge, VoiceApprovalState } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { talkOf, useTalking } from "../../shell/TalkView";
import { dateText } from "../../components/format";
import { WORDS } from "../../platform/words";
import { SETTINGS_TEST_IDS as IDS } from "./model";
import { Skeleton, Switch } from "./parts";

const WHICH = "Emails to people you've written to before, and “wake it” cards. Merging, deleting, money and access always need your press.";
const THEN = "After your phrase, Studio says that it heard you and sounds a tone. Say no to stop it, until 5 seconds after the tone.";
const WEAK: Readonly<Record<PhraseWeakness, string>> = {
  short: "Too short. Use three words or more.",
  long: "Too long. Use eight words or fewer.",
  common: "Too common. People say this all the time. Pick words that don't belong together.",
  taken: "Studio uses one of these words itself, or people say it to answer. Pick others.",
};
const NOT_HEARD = "The microphone didn't open. Press Start talk once to see why.";
/** Why trying the phrase ended without one that works. */
const ENDED: Partial<Record<PhraseHeard, string>> = {
  differs: `Your ${WORDS.computer} heard something else at least once. Try again, or pick other words.`,
  quiet: "Nobody spoke, so the microphone is off again. Try again when you're ready.",
  talking: "End the talk first: the microphone is in use.",
  ask: "Studio may not use the microphone yet. Allow it below, under Microphone.",
  refused: `${WORDS.system} doesn't let Studio use the microphone. See below, under Microphone.`,
};

type Panel = { readonly step: "pick"; readonly hearing: boolean } | { readonly step: "say"; readonly ended: PhraseHeard | undefined };

export function VoiceApprovalSection({ api, active }: { readonly api: StudioBridge; readonly active: boolean }) {
  const bridge = api.voiceApproval;
  const talking = useTalking(api);
  const [state, setState] = useState<VoiceApprovalState | undefined>(undefined);
  const [panel, setPanel] = useState<Panel | undefined>(undefined);
  const [text, setText] = useState("");
  const [tries, setTries] = useState<readonly PhraseTry[]>([]);
  const [weak, setWeak] = useState<PhraseWeakness | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // Only the newest answer counts, and none after the owner left.
  const asked = useRef(0);

  const close = useCallback((): void => {
    asked.current += 1;
    bridge?.cancel().catch(() => undefined);
    setPanel(undefined);
    setText("");
    setTries([]);
    setWeak(undefined);
    setNote(undefined);
  }, [bridge]);
  const read = useCallback(async (): Promise<void> => {
    if (bridge === undefined) return;
    const mine = (asked.current += 1);
    const next = await bridge.get().catch(() => ({ on: null, since: null, unreadable: false }));
    if (mine === asked.current) setState(next);
  }, [bridge]);
  // Leaving the page closes the microphone and forgets what was tried.
  useEffect(() => {
    if (!active || bridge === undefined) return;
    void read();
    return close;
  }, [active, bridge, read, close]);
  useEffect(() => bridge?.onTry((heard) => setTries((now) => [...now.filter((t) => t.n !== heard.n), heard])), [bridge]);

  if (bridge === undefined) return null;

  const change = async (call: Promise<VoiceApprovalState>, failed: string): Promise<boolean> => {
    setBusy(true);
    setNote(undefined);
    const next = await call.catch(() => undefined);
    setBusy(false);
    if (next === undefined) setNote(failed);
    else setState(next);
    return next !== undefined;
  };
  const toggle = async (): Promise<void> => {
    if (state?.on === true) return void change(bridge.set(false), "Studio couldn't turn it off. Try again.");
    if (state?.since == null || state.unreadable) return setPanel({ step: "pick", hearing: false });
    // A phrase that can't be read any more is picked again.
    if (!(await change(bridge.set(true), "Studio couldn't turn it on. Try again, or pick a new phrase."))) setPanel({ step: "pick", hearing: false });
  };
  /** Opens the microphone, and the title bar says so for as long as it is on. */
  const listen = async (what: string | null): Promise<PhraseHeard> => {
    talkOf(api).trying(true);
    const ended = await bridge.listen(what).catch(() => "unknown" as const);
    talkOf(api).trying(false);
    return ended;
  };
  const speak = async (): Promise<void> => {
    const mine = (asked.current += 1);
    setNote(undefined);
    setWeak(undefined);
    setTries([]);
    setPanel({ step: "pick", hearing: true });
    const ended = await listen(null);
    if (mine !== asked.current) return;
    setPanel({ step: "pick", hearing: false });
    if (ended !== "heard") return setNote(ENDED[ended] ?? NOT_HEARD);
    setTries((now) => (setText(now.at(-1)?.words ?? ""), []));
  };
  const test = async (): Promise<void> => {
    const mine = (asked.current += 1);
    setNote(undefined);
    const found = await bridge.weakness(text).catch(() => "short" as const);
    if (mine !== asked.current) return;
    setWeak(found ?? undefined);
    if (found !== null) return;
    setTries([]);
    setPanel({ step: "say", ended: undefined });
    const ended = await listen(text);
    if (mine === asked.current) setPanel({ step: "say", ended });
  };
  const again = (): void => {
    asked.current += 1;
    bridge.cancel().catch(() => undefined);
    setTries([]);
    setNote(undefined);
    setPanel({ step: "pick", hearing: false });
  };
  const save = async (): Promise<void> => {
    if (await change(bridge.save(), "Studio couldn't keep the phrase, so nothing changed. Try again.")) close();
    else setPanel({ step: "pick", hearing: false });
  };

  const on = state?.on === true;
  const works = panel?.step === "say" && panel.ended === "works";
  return (
    <section className="settings-blk" aria-labelledby="settings-h-approve" data-testid={IDS.voiceApproval}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-approve">
          Approving by voice
        </h2>
      </div>
      {state === undefined ? <Skeleton testId={IDS.voiceApprovalLoading} what="approving by voice" rows={1} /> : null}
      {state === undefined ? null : (
        <ul className="settings-box" aria-label="Approving by voice">
          <li>
            <span className="settings-ttext">
              <b>Approve cards by voice</b>
              <span className="settings-cap" data-tone={state.on === null ? "attention" : undefined}>
                {state.on === null ? "Studio can't tell if this is on: the kernel isn't answering." : `${on ? "On." : "Off."} ${WHICH} ${THEN}`}
              </span>
            </span>
            <Switch checked={on} label={`Approve cards by voice is ${on ? "on" : "off"}`} busy={busy} disabled={busy || state.on === null || panel !== undefined} testId={IDS.voiceApprovalToggle} onToggle={() => void toggle()} />
          </li>
          {(state.since === null && !state.unreadable) || panel !== undefined ? null : (
            <li>
              <span className="settings-ttext">
                <b>Approval phrase</b>
                <span className="settings-cap" data-tone={state.unreadable ? "attention" : undefined}>
                  {state.unreadable || state.since === null
                    ? `Studio can't read it, so don't say it.${on ? " Until you pick a new one or turn this off, no talk starts." : ""} If you said no to ${WORDS.system}'s question about the ${WORDS.keyStore}, starting Studio again asks once more.`
                    : `Set on ${dateText(new Date(state.since), { day: "numeric", month: "long" }, "en-GB")}. It's hidden, and only this ${WORDS.computer} has it.`}
                </span>
              </span>
              <Button size="row" variant="secondary" disabled={talking} onClick={() => setPanel({ step: "pick", hearing: false })}>
                {state.unreadable ? "Pick a new phrase" : "Change"}
              </Button>
            </li>
          )}
          {panel === undefined ? null : (
            <li className="settings-phrase" data-testid={IDS.phrase}>
              {panel.step === "pick" ? (
                <>
                  <TextField
                    label="Your approval phrase"
                    value={text}
                    maxLength={100}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={panel.hearing}
                    hint="Three words or more that you'd never say by accident. Pick it when nobody else is in the room, and don't use a password."
                    {...(weak === undefined ? {} : { error: WEAK[weak] })}
                    onChange={(e) => {
                      setText(e.target.value);
                      setWeak(undefined);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && text.trim() !== "" && !panel.hearing) void test();
                    }}
                  />
                  <div className="settings-phrase-acts">
                    <Button size="row" variant="primary" disabled={text.trim() === "" || panel.hearing || talking} onClick={() => void test()}>
                      Test it: say it 3 times
                    </Button>
                    <Button size="row" variant="secondary" disabled={panel.hearing || talking} onClick={() => void speak()}>
                      {panel.hearing ? "Listening. Say it now" : "Say it instead"}
                    </Button>
                    <Button size="row" variant="ghost" onClick={close}>
                      Cancel
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p role="status">{works ? "It works well. Studio knows it by the way you say it." : panel.ended === undefined ? "Say it the way you would in a talk, 3 times, with a short pause between." : (ENDED[panel.ended] ?? NOT_HEARD)}</p>
                  <ol className="settings-phrase-tries">
                    {Array.from({ length: VOICE_TRIES }, (_, i) => tries.find((t) => t.n === i + 1)).map((heard, i) => (
                      <li key={i} data-same={heard?.same}>
                        {heard === undefined ? <span className="settings-cap">{panel.ended === undefined && i === tries.length ? "Say it now" : "Not yet"}</span> : `“${heard.words}” ${heard.same ? "matches" : "sounds different"}`}
                      </li>
                    ))}
                  </ol>
                  <div className="settings-phrase-acts">
                    {works ? (
                      <Button size="row" variant="primary" disabled={busy} onClick={() => void save()}>
                        Save and turn on
                      </Button>
                    ) : panel.ended === undefined ? null : (
                      <Button size="row" variant="primary" disabled={talking} onClick={() => void test()}>
                        Try again
                      </Button>
                    )}
                    <Button size="row" variant="secondary" onClick={again}>
                      Pick another
                    </Button>
                    <Button size="row" variant="ghost" onClick={close}>
                      Cancel
                    </Button>
                  </div>
                </>
              )}
              <p className="settings-cap">The microphone is on only while you say it. No sound is kept, and nothing goes to Claude.</p>
            </li>
          )}
        </ul>
      )}
      {note === undefined ? null : (
        <p className="settings-notice" data-tone="danger" role="alert">
          {note}
        </p>
      )}
      <p className="settings-notice" data-tone="attention">
        <b>It isn't a lock.</b> Anyone who has heard your phrase can say it, and a recording works too. Studio doesn't know whose voice it is.
      </p>
    </section>
  );
}
