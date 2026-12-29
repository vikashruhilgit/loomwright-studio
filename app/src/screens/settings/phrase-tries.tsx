// Trying a phrase by saying it three times, as Settings, Talk shows it: for the approval phrase (D243), and for those that hold
// or end a talk (D277).
import { VOICE_TRIES } from "../../api/contract";
import type { PhraseHeard, PhraseTry, StudioBridge } from "../../api/contract";
import { WORDS } from "../../platform/words";
import { talkOf } from "../../shell/TalkView";

export const NOT_HEARD = "The microphone didn't open. Press Start talk once to see why.";
export const SAY_IT = "Say it the way you would in a talk, 3 times, with a short pause between.";
export const MIC_NOTE = "The microphone is on only while you say it. No sound is kept, and nothing goes to Claude.";
/** Why trying a phrase ended without one that works. */
export const ENDED: Partial<Record<PhraseHeard, string>> = {
  differs: `Your ${WORDS.computer} heard something else at least once. Try again, or pick other words.`,
  quiet: "Nobody spoke, so the microphone is off again. Try again when you're ready.",
  talking: "The microphone is in use. End the talk, or the other try on this page, first.",
  ask: "Studio may not use the microphone yet. Allow it below, under Microphone.",
  refused: `${WORDS.system} doesn't let Studio use the microphone. See below, under Microphone.`,
};

/** Runs `listen` with the microphone open, and the title bar says so for as long as it is on. `undefined`: no answer. */
export async function whileTrying<T>(api: StudioBridge, listen: () => Promise<T>): Promise<T | undefined> {
  talkOf(api).trying(true);
  const ended = await listen().catch(() => undefined);
  talkOf(api).trying(false);
  return ended;
}

export function TryList({ tries, going }: { readonly tries: readonly PhraseTry[]; readonly going: boolean }) {
  return (
    <ol className="settings-phrase-tries">
      {Array.from({ length: VOICE_TRIES }, (_, i) => tries.find((t) => t.n === i + 1)).map((heard, i) => (
        <li key={i} data-same={heard?.same}>
          {heard === undefined ? <span className="settings-cap">{going && i === tries.length ? "Say it now" : "Not yet"}</span> : `“${heard.words}” ${heard.same ? "matches" : "sounds different"}`}
        </li>
      ))}
    </ol>
  );
}
