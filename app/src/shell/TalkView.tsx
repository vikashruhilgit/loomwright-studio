// The talk with Wright, on every screen (D216, D221; the approved mockup is `docs/design/mockups/voice-mode.html`): the one
// control in the title bar with the microphone's state beside it (⌘J), the strip under the screen while a talk is on,
// Wright's icon for the bottom bar, and a panel when a talk can't start. The rules are `talk.ts`'s.
//
// The strip's only button during a talk is Wright, who puts it on hold: Start, Carry on and End are one control in one place. Each part reads only what it draws,
// so the level, which changes several times a second, redraws five small bars and nothing else.
import { useEffect, useState, useSyncExternalStore } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { StudioBridge } from "../api/contract";
import type { CommandRegistry } from "../commands/registry";
import { Button } from "../components/Button/Button";
import { FailureLine } from "../components/Failure/Failure";
import { Dialog } from "../components/Dialog/Dialog";
import { Glyph } from "../components/Glyph";
import { Loader } from "../components/Loader/Loader";
import { WRIGHT } from "../screens/chat/model";
import { liveStoreFor, useLiveStore } from "../store/react";
import { threadLink } from "../screens/loomwright/route";
import { navigation, readDraft, writeDraft } from "./navigation";
import { ASKS_YES, IS_THAT_ALL } from "./spoken";
import { Talk } from "./talk";
import type { HeldWhy, TalkProblem, TalkState } from "./talk";
import { CARD_PRESS } from "./meant";
import { ON_SCREEN } from "./talk-with";
import type { RequirementChat } from "./talk-with";
import { WrightFigure, WrightMark } from "./WrightFigure";
import type { WrightPose } from "./WrightFigure";
import { ariaKeys, showKeys } from "../platform/keys";
import "./talk.css";
import { WORDS } from "../platform/words";

const DRAFT = `chat:${WRIGHT}`;
/** The draft of a requirement chat's message box. */
export const requirementDraft = (thread: number): string => `requirement-reply:${thread}`;
const keepIn = (key: string, words: string): void => {
  const draft = readDraft<string>(key) ?? "";
  writeDraft(key, draft === "" ? words : `${draft}\n${words}`);
};
const talks = new WeakMap<StudioBridge, Talk>();

/** The one talk of this window: it outlives every screen. */
export function talkOf(api: StudioBridge): Talk {
  let talk = talks.get(api);
  if (talk === undefined) {
    const store = liveStoreFor(api);
    talk = new Talk({
      api,
      reply: { text: (id) => store.replyText(id), whole: (id) => store.replyWhole(id), subscribe: (listener) => store.subscribeReplies(listener) },
      looking: (session) => store.getSnapshot().eventLog.some((e) => "session_id" in e && e.session_id === session && e.kind === "tool_decision" && (e.payload as { readonly decision?: unknown } | null)?.decision === "allow"),
      place: () => navigation.openNow()?.place,
      keep: (words) => keepIn(DRAFT, words),
      keepIn: (chat, words) => keepIn(requirementDraft(chat.thread), words),
      show: (card) => void (window.location.hash = `#/approvals/${card}`),
    });
    talks.set(api, talk);
  }
  return talk;
}

export function useTalk<T>(talk: Talk, read: (state: TalkState) => T): T {
  return useSyncExternalStore(talk.subscribe, () => read(talk.snapshot()));
}

/** Whether a talk has the microphone, for a page that must not make a sound over it. */
export function useTalking(api: StudioBridge): boolean {
  return useTalk(talkOf(api), (s) => s.phase === "starting" || s.phase === "on");
}
/** Whether a phrase is being tried in Settings, with the microphone on. */
export function useTrying(api: StudioBridge): boolean {
  return useTalk(talkOf(api), (s) => s.trying);
}

/** Studio's own words about a talk with Wright, for one with the product owner. */
const named = (text: string, chat: RequirementChat | null): string =>
  chat === null ? text : text.replace(/\bWright\b/g, (_, at: number) => (at === 0 || /[.!?] $/.test(text.slice(0, at)) ? "The product owner" : "the product owner"));

function VoiceIcon() {
  return (
    <Glyph className="talk-glyph">
      <path d="M4 10v4h3l5 4V6L7 10zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" />
    </Glyph>
  );
}

function PauseIcon() {
  return (
    <Glyph className="talk-glyph">
      <path d="M9 5v14M15 5v14" />
    </Glyph>
  );
}

function MicIcon({ off = false }: { readonly off?: boolean }) {
  return (
    <Glyph className="talk-glyph">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v4" />
      {off ? <path d="m3 3 18 18" /> : null}
    </Glyph>
  );
}

// ---- before macOS's question ----------------------------------------------------------------------

/** What a talk does with the microphone, before macOS's one question. Settings shows the same panel. */
export function TalkFirstUse({ chat = null, onContinue, onCancel }: { readonly chat?: RequirementChat | null; readonly onContinue: () => void; readonly onCancel: () => void }) {
  return (
    <Dialog
      kind="decision"
      title={named("Talk to Wright", chat)}
      description={
        <ul className="talk-first-use">
          <li>
            <b>The microphone is on only during a talk</b>, or while you try a phrase in Settings. You start it and you end it, and {WORDS.system} shows its own light.
          </li>
          <li>Just talk. {chat === null ? "Wright answers aloud and in Chat." : "The product owner answers aloud and in this chat."} Say “stop” to stop it, or talk over it. Say “hold on”, or your own phrase for it, to pause the talk.</li>
          <li>
            Your {WORDS.computer} turns speech into words. The words go to Claude, <b>and so can other people's nearby.</b> No sound is saved or sent.
          </li>
          {chat === null ? null : (
            <li>
              <b>Explain it in pieces.</b> The product owner asks “{IS_THAT_ALL}” when it seems complete, and writes the requirement once you say yes or “that's all”. Studio can't tell whose voice says it. No card here can be approved by voice.
            </li>
          )}
          <li>{chat === null ? "Wright" : "You can talk to Wright too. It"} has the same access as in Chat, and sees which screen is open. What it reads out, others nearby can hear.</li>
          <li>
            <b>{chat === null ? "It" : "Wright"} reads a change back first</b> and makes it only after your yes. Studio can't tell whose voice says it.
          </li>
          <li>Merging, deleting, spending and giving access always need your own press. Sending does too, unless you turn on approving by voice.</li>
          <li>Next, {WORDS.system} asks for the microphone.</li>
        </ul>
      }
      action={{ label: "Continue", onAction: onContinue }}
      cancelLabel="Not now"
      onCancel={onCancel}
    />
  );
}

// ---- the title bar's control ----------------------------------------------------------------------

export function TalkControl({ api, registry }: { readonly api: StudioBridge; readonly registry: CommandRegistry }) {
  const talk = talkOf(api);
  const phase = useTalk(talk, (s) => s.phase);
  // Carrying on opens the microphone again: the talk is on hold until then.
  const held = phase === "hold";
  const asking = useTalk(talk, (s) => s.asking);
  const trying = useTalk(talk, (s) => s.trying);
  const keychain = useTalk(talk, (s) => s.keychain);
  const chat = useTalk(talk, (s) => s.chat);
  const killed = useLiveStore(api).status?.kill_switch.engaged === true;

  useEffect(
    () =>
      registry.register("talk", [
        { id: "talk.toggle", title: phase === "off" ? "Start talk with Wright" : named(held ? "Carry on talking with Wright" : "End talk with Wright", chat), group: "Wright", shortcut: "⌘J", keywords: ["voice", "speak", "microphone"], run: () => talk.toggle() },
        ...(phase === "on" ? [{ id: "talk.hold", title: "Put the talk on hold", group: "Wright", keywords: ["pause", "mute", "microphone"], run: () => talk.hold() }] : []),
        ...(held ? [{ id: "talk.end", title: named("End talk with Wright", chat), group: "Wright", keywords: ["voice", "stop"], run: () => talk.stop() }] : []),
      ]),
    [registry, talk, phase, held, chat],
  );
  // The kill switch stops everything, this too.
  useEffect(() => {
    if (killed && phase !== "off") talk.end("killed");
  }, [killed, phase, talk]);

  const on = phase === "starting" || phase === "on";
  const line = keychain ? "Waiting for your answer: microphone off" : on ? "Talking: microphone on" : trying ? "Trying your phrase: microphone on" : held ? "On hold: microphone off" : "Off: microphone off";
  return (
    <div className="talk-control" data-testid="talk-control">
      <span className="talk-mic" data-on={(on && !keychain) || trying ? "" : undefined} title={line} data-testid="talk-mic">
        {line}
      </span>
      <Button size="row" variant={held ? "primary" : "secondary"} icon={on ? <span className="talk-square" /> : <MicIcon />} kbd="⌘J" aria-keyshortcuts={ariaKeys("Meta+J")} onClick={() => talk.toggle()}>
        {on ? "End talk" : held ? "Carry on" : "Start talk"}
      </Button>
      {asking ? <TalkFirstUse chat={chat} onContinue={() => void talk.allow()} onCancel={() => talk.dismiss()} /> : null}
    </div>
  );
}

// ---- why there is no talk -------------------------------------------------------------------------

type Offer = "system" | "type" | "settings";
interface Line {
  readonly title: string;
  readonly text: string;
  readonly offers: readonly Offer[];
}
const TYPE = ["type"] as const;
const REFUSED: Line = {
  title: "Studio can't use the microphone",
  text: `It's turned off for Studio in ${WORDS.system}. Turn it on under Privacy & Security, Microphone, then restart Studio. Running work carries on.`,
  offers: ["system", "type"],
};

export const TALK_LINES: Readonly<Record<TalkProblem, Line>> = {
  // It couldn't start.
  refused: REFUSED,
  permission: REFUSED,
  blocked: { title: "Studio can't use the microphone", text: `This ${WORDS.computer}'s settings block it, and Studio can't ask for it. If someone else manages this ${WORDS.computer}, ask them.`, offers: TYPE },
  restart: { title: "Restart Studio first", text: `${WORDS.system} allows the microphone now, but Studio can use it only after you quit it and open it again. Running work carries on.`, offers: TYPE },
  phrase: {
    title: "Don't say your approval phrase now",
    text: "Approving by voice is on, but Studio can't read your phrase, so it couldn't keep it from Wright. That's why the talk didn't start. In Settings, under Talk, pick a new phrase or turn approving by voice off. Cards wait for your press.",
    offers: ["settings", "type"],
  },
  none: { title: "No microphone found", text: "Connect one, then press Start talk again.", offers: TYPE },
  unknown: { title: "The talk didn't start", text: "Studio couldn't check the microphone. Press Start talk to try again.", offers: TYPE },
  older: { title: "Talking isn't available", text: WORDS.talkNeeds, offers: TYPE },
  missing: { title: "Talking isn't available", text: "This copy of Studio is missing the part that listens. Installing Studio again puts it back.", offers: TYPE },
  files: { title: "Talking isn't available", text: `Your ${WORDS.computer} hasn't got the speech files for English yet, and Studio can't download them itself.`, offers: TYPE },
  // It ended by itself.
  sound: { title: "The talk ended", text: "The sound from the microphone stopped. Check that it's connected, then press Start talk.", offers: TYPE },
  broken: { title: "The talk ended", text: "The part of Studio that listens stopped working. Press Start talk to try again.", offers: TYPE },
  longest: { title: "The talk ended", text: "It reached the longest time a talk may last. You can change that in Settings, under Talk.", offers: [] },
  held: { title: "The talk ended", text: "It was on hold for too long. You can change that in Settings, under Talk.", offers: [] },
  killed: { title: "The talk ended", text: "The kill switch is on, so Wright can't work. Release it, then start again.", offers: [] },
  unsent: { title: "That didn't reach Wright", text: "Your words wait in the message box.", offers: TYPE },
  waits: { title: "Wright can't talk now", text: "A limit is reached. Your message waits its turn in Chat. Typing works, and it waits too.", offers: TYPE },
  queued: { title: "Wright can't talk now", text: "Your message waits its turn in Chat. Typing works, and it waits too.", offers: TYPE },
};

/** Opens the chat of the talk with the cursor in its message box. */
function typeInstead(chat: RequirementChat | null): void {
  window.location.hash = chat === null ? "#/chat" : threadLink(chat.workspace, chat.thread);
  let frames = 30;
  const focus = (): void => {
    const box = document.querySelector<HTMLTextAreaElement>(chat === null ? ".chat-composer textarea" : ".lw-req-replybox textarea");
    if (box !== null) box.focus();
    else if ((frames -= 1) > 0) requestAnimationFrame(focus);
  };
  requestAnimationFrame(focus);
}

export function TalkProblemPanel({ api }: { readonly api: StudioBridge }) {
  const talk = talkOf(api);
  const problem = useTalk(talk, (s) => s.problem);
  const failure = useTalk(talk, (s) => s.failure);
  const chat = useTalk(talk, (s) => s.chat);
  const [unopened, setUnopened] = useState(false);
  useEffect(() => setUnopened(false), [problem]);
  if (problem === null) return null;
  const { title, text, offers } = TALK_LINES[problem];
  const openSystem = async (): Promise<void> => {
    const opened = await api.microphone?.openSettings().catch(() => false);
    if (opened === true) talk.dismiss();
    else setUnopened(true);
  };
  return (
    <section className="talk-problem" aria-label="Talk" data-testid="talk-problem" data-problem={problem}>
      <div role="alert">
        <h2>{failure?.report.happened === "unknown" ? named("That may not have reached Wright", chat) : named(title, chat)}</h2>
        <FailureLine report={failure?.report}>
          <p>{failure === null ? named(text, chat) : `${failure.text} ${named(text, chat)}`}</p>
        </FailureLine>
        {unopened ? <p>Studio couldn't open {WORDS.settingsApp}. Open it yourself, then go to Privacy & Security, Microphone.</p> : null}
      </div>
      <div className="talk-problem-acts">
        {offers.includes("system") ? (
          <Button size="row" variant="secondary" onClick={() => void openSystem()}>
            Open {WORDS.settingsApp}
          </Button>
        ) : null}
        {offers.includes("settings") ? (
          <Button
            size="row"
            variant="secondary"
            onClick={() => {
              talk.dismiss();
              window.location.hash = "#/settings/talk";
            }}
          >
            Open Settings, Talk
          </Button>
        ) : null}
        {offers.includes("type") ? (
          <Button
            size="row"
            variant="ghost"
            onClick={() => {
              talk.dismiss();
              typeInstead(chat);
            }}
          >
            Type instead
          </Button>
        ) : null}
        <Button size="row" variant="ghost" onClick={() => talk.dismiss()}>
          Close
        </Button>
      </div>
    </section>
  );
}

// ---- the strip ------------------------------------------------------------------------------------

/** Five bars that follow the sound: the owner sees that Studio hears them. */
export function Level({ talk }: { readonly talk: Talk }) {
  const level = useTalk(talk, (s) => s.level);
  return (
    <span className="talk-level" data-level={level} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

export interface Shown {
  readonly pose: WrightPose;
  readonly icon: ReactNode;
  readonly state: string;
  readonly hint?: string;
  readonly words: ReactNode;
  readonly tone?: "danger" | "held" | "soon";
}

/** Why it is on hold, when the owner didn't ask for it. */
const HELD: Readonly<Record<HeldWhy, string>> = {
  asked: "",
  quiet: "Nobody spoke for a while. ",
  again: "The microphone didn't open. ",
  locked: `Your ${WORDS.computer} was locked. `,
  asleep: `Your ${WORDS.computer} went to sleep. `,
  dark: "Your screen turned off. ",
};

/** Seconds until a quiet talk goes on hold. */
function Countdown({ until }: { readonly until: number }) {
  const left = () => Math.max(0, Math.ceil((until - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    setSeconds(left());
    const timer = setInterval(() => setSeconds(left()), 500);
    return () => clearInterval(timer);
  }, [until]);
  return <span className="talk-count">{`${seconds} s`}</span>;
}

/** A bar that runs out with the time to answer, or to stop it. */
function TimeLeft({ until }: { readonly until: number }) {
  const [ms] = useState(() => Math.max(0, until - Date.now()));
  return <span className="talk-left" style={{ "--talk-left": `${ms}ms` } as CSSProperties} aria-hidden="true" />;
}

/** While a card is read to the owner, and until they have answered (D243). What they say is never shown. */
function shownCard(card: NonNullable<TalkState["card"]>, level: ReactNode): Shown {
  switch (card.s) {
    case "reading":
      return { pose: "speak", icon: <VoiceIcon />, state: "Studio is reading the card", hint: "Say “stop” to end it", words: <>{card.now} <span className="talk-quiet">{card.rest}</span></> };
    case "again":
      return { pose: "listen", icon: <VoiceIcon />, state: card.why === "yes" ? "“Yes” isn't enough" : "That wasn't your phrase", hint: "One more try", words: "Say your approval phrase, or press the button on the card.", tone: "soon" };
    case "listening":
      return {
        pose: "listen",
        icon: level,
        state: "Waiting for your phrase",
        hint: card.again === "early" ? "That was too early. Say it again" : card.again === undefined ? "10 seconds" : "One more try",
        words: <>{card.ask} <span className="talk-quiet" aria-hidden="true">•••</span><TimeLeft key={card.until} until={card.until} /></>,
      };
    case "heard":
      return { pose: "speak", icon: <VoiceIcon />, state: "That's your phrase", hint: "Say anything to keep it back", words: card.says };
    case "stopping":
      return { pose: "work", icon: <Loader />, state: "That's your phrase", hint: "Say anything to keep it back", words: <>It goes in <Countdown until={card.until} /><TimeLeft key={card.until} until={card.until} /></> };
    case "sending":
      return { pose: "work", icon: <Loader />, state: "Approved", words: <span className="talk-quiet">Working on it.</span> };
  }
}

/** How a card's turn ended. The first word is the state, when it needs the owner's eye. */
const CARD_ENDS: Readonly<Record<Extract<TalkState["last"], { readonly kind: "card" }>["how"], { readonly state?: string; readonly text: string }>> = {
  sent: { text: "Sent. You approved it by voice." },
  approved: { text: "Approved by voice. The card says how it goes." },
  unsent: { state: "It isn't confirmed", text: "You approved it, but Gmail didn't confirm it. The card says why." },
  unclear: { state: "Studio can't tell", text: "The kernel stopped answering, so this may be approved or not. Look at the card before you do it again." },
  no: { text: "OK. The card stays in Approvals." },
  kept: { text: "OK. The card stays in Approvals." },
  quiet: { state: "Nobody answered", text: "Nothing was done. The card waits in Approvals. Say “read the card again” to go back to it." },
  wrong: { state: "Not approved", text: "The card waits in Approvals, and needs your press." },
  press: { state: "It needs your press", text: "This one always needs your press." },
  pressed: { text: "The card has its answer." },
  changed: { state: "The card changed", text: "It isn't what was read out any more, so nothing was done." },
  noise: { state: "Not approved", text: "Something kept cutting in, so this one needs your press." },
  deaf: { state: "Not approved", text: "Studio couldn't hear well enough to know if you said stop, so nothing was done. The card stays in Approvals." },
  voice: { state: "Not approved", text: `This ${WORDS.computer}'s voice didn't work, so the card needs your press.` },
  failed: { state: "Not approved", text: "Something went wrong, so nothing was done. The card waits in Approvals." },
  off: { text: "Approving by voice is off. The card waits in Approvals." },
  none: { text: "No card can be approved by voice now." },
  hold: { text: "The card waits in Approvals." },
  "end-talk": { text: "The card waits in Approvals." },
  ended: { text: "The card waits in Approvals." },
};

/**
 * What the product owner answered, under its name: whatever it claims is its own claim. Studio's own lines stand apart. In its
 * own chat (`boxed`) the whole answer is right above, so its last sentence is enough.
 */
function Answered({ says, boxed }: { readonly says: readonly string[]; readonly boxed: boolean }) {
  const its = says.filter((t) => t !== CARD_PRESS && t !== ON_SCREEN);
  return (
    <>
      {its.length === 0 ? null : <><span className="talk-quiet">Product owner:</span> {boxed ? its.at(-1) : its.join(" ")} </>}
      {says.includes(CARD_PRESS) ? <span className="talk-quiet">{CARD_PRESS}</span> : null}
    </>
  );
}

export function shownOf(s: TalkState, level: ReactNode, holdPhrase: string): Shown {
  const busy = <Loader />;
  const { chat } = s;
  const of = (text: string): string => named(text, chat);
  const there = chat === null ? "in Chat" : "in the chat";
  if (s.keychain) return { pose: "idle", icon: busy, state: `${WORDS.system} is asking`, hint: "Microphone off", words: `It asks if Studio may use the ${WORDS.keyStore}, where the key to your approval phrase is. The talk starts once you answer. End talk stops waiting.`, tone: "soon" };
  if (s.phase === "starting") return { pose: "idle", icon: busy, state: "Getting ready", words: "Wait a moment before you speak." };
  if (s.phase === "hold") {
    const went = s.working !== null ? of("Wright finishes its answer meanwhile, and tells you when you carry on.") : of("Wright kept its place.");
    return { pose: "muted", icon: <PauseIcon />, state: "On hold", hint: s.trying ? "Microphone on, only for your phrase" : "Microphone off", words: <span className="talk-quiet">{HELD[s.held ?? "asked"]}{went} {s.trying ? of("Wright hears nothing you say.") : "Nothing you say is heard."}</span>, tone: "held" };
  }
  if (s.card !== null) return shownCard(s.card, level);
  if (s.holdsAt !== null) return { pose: "listen", icon: level, state: "Quiet", hint: "Say anything to go on", words: <>On hold in <Countdown until={s.holdsAt} /></>, tone: "soon" };
  const listening = { pose: "listen", icon: level, state: "Listening" } as const;
  if (s.live !== "") return { ...listening, hint: s.thinking ? "Take your time" : `Say “${holdPhrase}” to pause`, words: s.live };
  const { answer } = s;
  if (answer !== null && answer.at !== null && answer.over === null) {
    // The sentence being said is brighter than the ones still to come.
    const [now, ...rest] = answer.says.slice(answer.at);
    return { pose: "speak", icon: <VoiceIcon />, state: "Speaking", hint: s.waiting === "" ? "Say “stop”, or just talk" : `Next: ${s.waiting}`, words: <>{chat === null || now === CARD_PRESS || now === ON_SCREEN ? null : <span className="talk-quiet">Product owner: </span>}{now} <span className="talk-quiet">{rest.join(" ")}</span></> };
  }
  const mute = answer?.over === "failed" ? `This ${WORDS.computer}'s voice didn't work. The answer is ${there}` : undefined;
  if (s.working !== null && s.waiting === "" && answer !== null) return { pose: "work", icon: busy, state: "Answering", hint: mute ?? (answer.over === "cut" ? `The rest is ${there}` : "Say “stop” to stop it"), words: answer.says.join(" ") };
  if (s.working !== null) {
    const you = <span className="talk-quiet">You: {s.working.text}</span>;
    if (s.retrying) return { pose: "work", icon: busy, state: of("That didn't reach Wright"), hint: "Trying again", words: you, tone: "danger" };
    return { pose: "work", icon: busy, state: "Working", hint: s.waiting !== "" ? `Next: ${s.waiting}` : chat === null ? "Say “stop” to stop it" : "Say more any time, or “stop”", words: you };
  }
  switch (s.last?.kind) {
    case "answer":
      if (chat !== null) return { ...listening, hint: mute ?? (answer?.says.some((t) => t.includes(IS_THAT_ALL)) === true ? "Say “yes” to have it written, or add more" : "Say more, or “that's all” when you're done"), words: <Answered says={answer?.says ?? []} boxed={s.boxed} /> };
      return { ...listening, hint: mute ?? (answer?.over === "cut" ? "You spoke, so Wright stopped. The rest is in Chat" : answer?.over === "done" && answer.says.at(-1) === ASKS_YES ? "Say “yes” to go ahead" : "Wright answered in Chat"), words: answer?.says.join(" ") ?? s.last.text };
    case "not-for-wright":
      return { ...listening, words: <span className="talk-quiet">“{s.last.text}” didn't sound meant for Wright, so it stayed quiet.{s.last.dropped ? " The change it read out was dropped. Ask again if you still want it." : ""}</span> };
    case "studio":
      return { ...listening, hint: mute ?? "Studio answered from its own records", words: answer?.says.join(" ") ?? s.last.text };
    case "left-out":
      return { ...listening, words: <span className="talk-quiet">“{s.last.text}” asked nothing, so Studio left it out.</span> };
    case "failed":
      return { ...listening, words: <span className="talk-quiet">{chat === null ? "Wright couldn't answer that. Chat says why." : "The product owner couldn't answer that. The chat says why."}</span> };
    case "card": {
      const end = CARD_ENDS[s.last.how];
      return end.state === undefined ? { ...listening, words: end.text } : { pose: "listen", icon: level, state: end.state, words: s.last.text ?? end.text, tone: "soon" };
    }
    case "kept-back":
      return { pose: "listen", icon: level, state: of("Not sent to Wright"), words: "That sounded like your approval phrase, or a part of it. Studio dropped those words.", tone: "soon" };
    case "dropped":
      return { ...listening, words: <span className="talk-quiet">The change Wright read out was dropped. Ask again if you still want it.</span> };
    case "stopped":
      return { ...listening, hint: "Stopped", words: <span className="talk-quiet">Studio does nothing until you speak again.</span> };
    default:
      return { ...listening, words: <span className="talk-quiet">{chat === null ? "Go ahead. Ask about what's on your screen." : "Go ahead. Explain it in pieces, and say “that's all” when you're done."}</span> };
  }
}

const withoutLevel = new WeakMap<TalkState, TalkState>();
let steady: TalkState | undefined;
/** The state without the level, the same object while nothing else changed: the strip isn't redrawn for each sound. */
export function steadyOf(state: TalkState): TalkState {
  const known = withoutLevel.get(state);
  if (known !== undefined) return known;
  const last = steady;
  const same = last !== undefined && (Object.keys(state) as (keyof TalkState)[]).every((k) => k === "level" || Object.is(state[k], last[k]));
  steady = same ? last : { ...state, level: 0 };
  withoutLevel.set(state, steady);
  return steady;
}

export function TalkStrip({ api }: { readonly api: StudioBridge }) {
  const talk = talkOf(api);
  const state = useTalk(talk, steadyOf);
  const card = state.card !== null && state.card.s !== "sending";
  // Esc keeps the card back, wherever the cursor is.
  useEffect(() => {
    if (!card) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      void api.talk?.stopCard().catch(() => undefined);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [api, card]);
  // The chat's own message box shows it.
  if (state.phase === "off" || state.boxed) return null;
  const { chat } = state;
  const { pose, icon, state: says, hint, words, tone } = shownOf(state, <Level talk={talk} />, talk.holdPhrase);
  const held = state.phase === "hold";
  return (
    <section className="talk-strip" aria-label={named("Talk with Wright", chat)} data-testid="talk-strip" data-tone={tone}>
      {/* Hold replaces mute (D221): one click on Wright, and the next carries on. */}
      {state.phase === "starting" ? (
        <WrightFigure pose={pose} />
      ) : (
        <button type="button" className="talk-wright" aria-label={held ? "Carry on" : "Put on hold"} title={held ? "Carry on" : "Put on hold"} onClick={() => (held ? void talk.carryOn() : talk.hold())}>
          <WrightFigure pose={pose} />
        </button>
      )}
      <div>
        {/* Only the state is announced: reading the owner's own words back over them would get in their way. */}
        <p className="talk-state">
          {icon}
          <b role="status">{says}</b>
          {hint === undefined ? null : <span className="talk-hint">{hint}</span>}
        </p>
        {chat === null ? null : (
          <p className="talk-with">
            With the product owner. <a href={threadLink(chat.workspace, chat.thread)}>Open the chat</a>
          </p>
        )}
        <p className="talk-words">{words}</p>
      </div>
      {held ? (
        <Button size="row" variant="ghost" onClick={() => talk.stop()}>
          End talk
        </Button>
      ) : card ? (
        <Button size="row" variant="secondary" kbd="esc" onClick={() => void api.talk?.stopCard().catch(() => undefined)}>
          Cancel
        </Button>
      ) : state.lastMinute ? (
        <span className="talk-last">This talk ends in a minute</span>
      ) : null}
    </section>
  );
}

// ---- Wright in the bottom bar ----------------------------------------------------------------------

/**
 * Wright's icon in the bottom bar (`Dock.tsx`), in its place whatever the talk does. With no talk a press starts one. During
 * one it is lit, and a press is the press on Wright in the strip: hold, and carry on. While one starts a press does nothing.
 */
export function WrightButton({ api }: { readonly api: StudioBridge }) {
  const talk = talkOf(api);
  const phase = useTalk(talk, (s) => s.phase);
  const words = { off: "Talk to Wright", starting: "The talk is starting", on: "Put the talk on hold", hold: "Carry on talking" }[phase];
  // ⌘J starts a talk and carries it on. During one it ends it, which this press doesn't.
  const key = phase === "off" || phase === "hold";
  const press = (): void => {
    if (phase === "on") talk.hold();
    else if (phase === "hold") void talk.carryOn();
    else if (phase === "off") void talk.start();
  };
  return (
    <button
      type="button"
      className="dock-btn dock-wright"
      data-lit={phase === "off" ? undefined : ""}
      // Not `disabled`: that would take the focus from the owner who just pressed it.
      aria-disabled={phase === "starting" ? true : undefined}
      aria-label={words}
      aria-keyshortcuts={key ? ariaKeys("Meta+J") : undefined}
      data-tip={key ? `${words}  ${showKeys("⌘J")}` : words}
      onClick={press}
    >
      <WrightMark />
    </button>
  );
}
