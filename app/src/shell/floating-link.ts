// What the window above other apps is told of the talk (D323), and what a press there does to it. The talk is this window's own
// (`talk.ts`); the main process shows what is told here (`electron/floating.ts`).
//
// Nothing of a card is ever told: only that something needs the owner.
import { useEffect } from "react";
import type { FloatingMic, FloatingPress, FloatingShown, FloatingWants, StudioBridge } from "../api/contract";
import { WORDS } from "../platform/words";
import type { Talk, TalkState } from "./talk";
import { named, talkOf } from "./TalkView";

/** `needs`: how often something began to need the owner, and whether it still does. `went`: the talk has begun to hear once. */
export interface FloatingNow {
  readonly needs: number;
  readonly waits: boolean;
  readonly went: boolean;
}

function micOf({ phase, muted }: TalkState, went: boolean): FloatingMic {
  if (phase === "hold") return "carry-on";
  if (phase === "starting") return went ? "opening" : "none";
  return muted ? "unmute" : "mute";
}

/** What it says when nobody speaks and nothing is being worked on. */
function restWords(s: TalkState): string {
  if (s.lastMinute) return "This talk ends in a minute";
  if (s.answer?.over === "failed") return `This ${WORDS.computer}'s voice didn't work. The answer is in Chat`;
  if (s.last?.kind === "failed") return "Wright couldn't answer that. Chat says why";
  if (s.last?.kind === "kept-back") return "Not sent to Wright";
  if (s.last?.kind === "not-for-wright") return "That didn't sound meant for Wright";
  return s.muted ? "Wright can't hear you" : "Go ahead";
}

function doing(s: TalkState, waits: boolean): Pick<FloatingShown, "state" | "title" | "words"> {
  const needs = { state: "needs", title: "Something needs you", words: "" } as const;
  if (s.keychain) return { state: "starting", title: `${WORDS.system} is asking`, words: "Answer it to start" };
  if (s.card !== null) return needs;
  if (s.phase === "starting") return { state: "starting", title: "Getting ready", words: "" };
  if (s.phase === "on") {
    if (s.live !== "") return { state: "listening", title: "Listening", words: s.live };
    const { answer } = s;
    if (answer !== null && answer.at !== null && answer.over === null) return { state: "speaking", title: "Wright speaks", words: answer.says.slice(answer.at).join(" ") };
  }
  if (waits || s.notice !== null) return needs;
  if (s.phase === "hold") return { state: "hold", title: "On hold", words: "Microphone off" };
  if (s.holdsAt !== null) return { state: "listening", title: "Listening", words: "On hold soon. Say anything to go on" };
  if (s.retrying) return { state: "working", title: "Trying again", words: "That didn't reach Wright" };
  if (s.working !== null) return { state: "working", title: "Working", words: s.working.text };
  return s.muted ? { state: "muted", title: "Muted", words: restWords(s) } : { state: "listening", title: "Listening", words: restWords(s) };
}

/** Null: no talk is on. */
export function floatingOf(s: TalkState, { needs, waits, went }: FloatingNow): FloatingShown | null {
  if (s.phase === "off") return null;
  const { state, title, words } = doing(s, waits);
  return { state, mic: micOf(s, went), title: named(title, s.chat), words: named(words, s.chat).slice(0, 200), level: state === "listening" ? s.level : 0, needs };
}

/** Does what the owner saw on the button. One that comes after a change does nothing: a late press never opens the microphone. */
export function pressOn(talk: Talk, press: FloatingPress): void {
  const { phase, muted } = talk.snapshot();
  if (press === "end") talk.stop();
  else if (press === "carry-on" && phase === "hold") void talk.carryOn();
  else if (press === "unmute" && phase === "on" && muted) talk.mic();
  // While it is being opened again, this keeps it closed.
  else if (press === "mute" && (phase === "starting" || (phase === "on" && !muted))) talk.mute();
}

export interface FloatingLink {
  /** The cards that wait for the owner, whenever they change. */
  cards(ids: readonly number[]): void;
  end(): void;
}

export function linkFloating(api: StudioBridge, talk: Talk): FloatingLink {
  const bridge = api.floating;
  if (bridge === undefined) return { cards: () => undefined, end: () => undefined };
  let wants: FloatingWants = "off";
  let told = "null";
  let known: ReadonlySet<number> | undefined;
  /** The ones that came during this talk, while the owner was away from Studio. */
  const unseen = new Set<number>();
  let needs = 0;
  let asked = false;
  let went = false;

  const tell = (): void => {
    const s = talk.snapshot();
    if (s.phase === "off") {
      unseen.clear();
      needs = 0;
      went = asked = false;
    }
    if (s.phase === "on" || s.phase === "hold") went = true;
    const asks = s.card !== null || s.notice !== null;
    if (asks && !asked) needs += 1;
    asked = asks;
    const shown = wants === "off" ? null : floatingOf(s, { needs, waits: unseen.size > 0, went });
    const next = shown === null || wants === "seen" ? shown : { ...shown, level: 0 };
    const key = JSON.stringify(next);
    if (key === told) return;
    told = key;
    void bridge.tell(next).catch(() => undefined);
  };
  const want = (next: FloatingWants): void => {
    wants = next;
    // At Studio itself the owner sees what waits.
    if (next === "front") unseen.clear();
    tell();
  };
  let pushed = false;
  const offs = [
    bridge.onWants((next) => {
      pushed = true;
      want(next);
    }),
    bridge.onPress((press) => pressOn(talk, press)),
    talk.subscribe(tell),
  ];
  void bridge.wants().then((next) => (pushed ? undefined : want(next)), () => undefined);
  return {
    cards(ids) {
      const now = new Set(ids);
      for (const id of unseen) if (!now.has(id)) unseen.delete(id);
      if (known !== undefined && talk.snapshot().phase !== "off" && wants !== "front") {
        for (const id of now) {
          if (known.has(id)) continue;
          unseen.add(id);
          needs += 1;
        }
      }
      known = new Set([...(known ?? []), ...now]);
      tell();
    },
    end: () => offs.forEach((off) => off()),
  };
}

const links = new WeakMap<StudioBridge, FloatingLink>();

/** Called once, by the bottom bar, which is always there and reads the cards. The talk outlives every screen, and so does the link. */
export function useFloating(api: StudioBridge, cards: readonly { readonly id: number; readonly status: string }[] | undefined): void {
  useEffect(() => {
    if (api.talk === undefined || api.floating === undefined) return;
    if (!links.has(api)) links.set(api, linkFloating(api, talkOf(api)));
    if (cards !== undefined) links.get(api)?.cards(cards.filter((c) => c.status === "pending").map((c) => c.id));
  }, [api, cards]);
}
