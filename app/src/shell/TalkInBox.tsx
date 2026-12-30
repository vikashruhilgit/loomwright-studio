// Talk in a chat's message box: with Wright in Wright's (D279), with the product owner in a requirement chat's (D281). It
// shows only while a talk can start from here: never where Studio can't talk (`api.talk` is missing, as on Windows), and not
// during a talk. Wright's talk has its strip on every screen; a requirement chat's own box shows its talk (`TalkingBox`), and
// the strip does once the owner looks at something else.
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { StudioBridge } from "../api/contract";
import { Button } from "../components/Button/Button";
import { Glyph } from "../components/Glyph";
import { Level, MicButton, shownOf, steadyOf, talkOf, useTalk } from "./TalkView";
import type { RequirementChat } from "./talk-with";

export function TalkInBox({ api, chat = null }: { readonly api: StudioBridge; readonly chat?: RequirementChat | null }) {
  return api.talk === undefined ? null : <Start api={api} chat={chat} />;
}

function Start({ api, chat }: { readonly api: StudioBridge; readonly chat: RequirementChat | null }) {
  const talk = talkOf(api);
  const off = useSyncExternalStore(talk.subscribe, () => talk.snapshot().phase === "off");
  if (!off) return null;
  return (
    <Button
      size="row"
      className="composer-tool"
      aria-label="Talk"
      title={chat === null ? "Talk to Wright" : "Talk to the product owner"}
      icon={
        <Glyph className="talk-glyph">
          <rect x="9" y="2" width="6" height="12" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v4" />
        </Glyph>
      }
      onClick={() => void talk.start(chat)}
    >
      Talk
    </Button>
  );
}

/** Whether the talk is in the chat on this screen, whose box then shows it. `onChange`: a message of the talk began, grew or ended. */
export function useTalkingHere(api: StudioBridge, thread: number, onChange: () => void): boolean {
  const talk = talkOf(api);
  useEffect(() => {
    if (api.talk === undefined) return;
    talk.box(thread);
    return () => talk.box(null);
  }, [api, talk, thread]);
  const here = useTalk(talk, (s) => s.boxed && s.phase !== "off");
  const working = useTalk(talk, (s) => (s.chat?.thread === thread && s.working?.id != null ? `${s.working.id} ${s.working.text}` : ""));
  const changed = useRef(onChange);
  changed.current = onChange;
  const first = useRef(true);
  useEffect(() => {
    if (!first.current) changed.current();
    first.current = false;
  }, [working]);
  return here;
}

/** The message box of a requirement chat during its talk. What was typed before waits, and is there again after it. */
export function TalkingBox({ api, stop }: { readonly api: StudioBridge; /** Stops an answer that this talk didn't ask for. */ readonly stop?: (() => void) | undefined }) {
  const talk = talkOf(api);
  const state = useTalk(talk, steadyOf);
  const box = useRef<HTMLDivElement>(null);
  // The button that started the talk is gone, and so is the text.
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  const { icon, state: says, hint, words, tone } = shownOf(state, <Level talk={talk} />, talk.holdPhrase);
  const stops = state.working !== null ? () => talk.interrupt() : stop;
  return (
    <div ref={box} className="composer talking-box" data-open="" data-tone={tone} role="group" aria-label="Talk with the product owner" tabIndex={-1} data-testid="talking-box">
      <p className="talking-words">{words}</p>
      <div className="composer-row">
        <p className="talk-state">
          {icon}
          <b role="status">{says}</b>
          {hint === undefined ? null : <span className="talk-hint">{state.lastMinute ? "This talk ends in a minute" : hint}</span>}
        </p>
        {state.phase === "hold" ? (
          <Button size="row" variant="primary" onClick={() => void talk.carryOn()}>
            Carry on
          </Button>
        ) : stops === undefined ? null : (
          <Button size="row" variant="secondary" aria-label="Stop the product owner's answer" onClick={stops}>
            Stop
          </Button>
        )}
        {state.phase === "hold" ? null : <MicButton talk={talk} />}
        <Button size="row" variant="secondary" onClick={() => talk.stop()}>
          End talk
        </Button>
      </div>
    </div>
  );
}
