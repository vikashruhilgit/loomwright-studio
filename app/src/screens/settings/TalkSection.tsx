// Settings, Talk (D221): Wright's voice, how fast it speaks, and a sample of both. In a talk Wright answers
// with this voice, and the sample waits until the talk is over, because the microphone would hear it. A setting that would do nothing yet is not here. The microphone permission is its own section below (`MicrophoneSection.tsx`). The main process keeps the choice and makes the sound (`electron/voice.ts`).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VOICE_SAMPLE, VOICE_SPEED } from "../../api/contract";
import type { StudioBridge, VoiceOption, VoicePatch, VoiceSettings } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureLine } from "../../components/Failure/Failure";
import { keepFailure } from "../../components/Failure/failure-log";
import type { FailureReport } from "../../components/Failure/failure-model";
import "../../components/Input/Input.css";
import { useTalking } from "../../shell/TalkView";
import { SETTINGS_TEST_IDS as IDS } from "./model";
import { Skeleton } from "./parts";
import { showKeys } from "../../platform/keys";
import { WORDS } from "../../platform/words";

const REGIONS: Readonly<Record<string, string>> = { AU: "Australia", GB: "UK", IE: "Ireland", IN: "India", US: "US", ZA: "South Africa" };
const regionName = (region: string): string => REGIONS[region] ?? region;

/** "Aman (English (India))" is "Aman" in a list already grouped by country; macOS's full name is what is sent. */
const shortName = (name: string): string => name.replace(/ \(English \(.*$/, "");

/** The voices by country, in the order macOS first lists each country. */
export function voiceGroups(voices: readonly VoiceOption[]): (readonly [string, readonly VoiceOption[]])[] {
  const groups = new Map<string, VoiceOption[]>();
  for (const voice of voices) groups.set(voice.region, [...(groups.get(voice.region) ?? []), voice]);
  return [...groups].map(([region, list]) => [regionName(region), list] as const);
}

/**
 * The report of a voice setting that couldn't be read or saved (D240), kept as well. `why` is the system's code, absent when
 * the app's main process gave no answer: a save (`unsure`) may then have been made.
 */
function told(what: "read" | "save" | "unsure", why?: string): FailureReport {
  const report: FailureReport = {
    action: what === "read" ? "Read the voices" : "Save the voice",
    happened: what === "unsure" ? "unknown" : "no",
    at: new Date().toISOString(),
    code: why === undefined ? "no_answer" : what === "read" ? "not_read" : "not_saved",
    ...(why === undefined ? {} : { more: [["Reason", why]] }),
  };
  keepFailure(report);
  return report;
}

/** The page on a computer Studio can't talk on: one line, and no control that would do nothing. */
export function TalkNotYet() {
  return (
    <section className="settings-blk" aria-labelledby="settings-h-talk-not-yet" data-testid={IDS.talkNotYet}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-talk-not-yet">
          Voice and microphone
        </h2>
      </div>
      <ul className="settings-box" aria-label="Voice and microphone">
        <li>
          <span className="settings-ttext">
            <b>Not available yet</b>
            <span className="settings-cap">{WORDS.talkNeeds} You can write to Wright in Chat. Wright can't float above other apps here either: that is only for a talk.</span>
          </span>
        </li>
      </ul>
    </section>
  );
}

export function TalkSection({ api, active }: { readonly api: StudioBridge; readonly active: boolean }) {
  const bridge = api.voice;
  const talking = useTalking(api);
  const [state, setState] = useState<VoiceSettings | undefined>(undefined);
  const [failed, setFailed] = useState<"read" | "save" | "unsure" | "play" | "more" | undefined>(undefined);
  /** The actual error behind a "read", "save" or "unsure". */
  const [report, setReport] = useState<FailureReport | undefined>(undefined);
  const [speed, setSpeed] = useState<number>(VOICE_SPEED.normal);
  const [playing, setPlaying] = useState(false);
  // Only the newest answer counts: a slider sends one change per step.
  const asked = useRef(0);
  const plays = useRef(0);
  const saved = useRef<number>(VOICE_SPEED.normal);
  // Set once System Settings was opened for voices: coming back to Studio reads the list again.
  const gettingMore = useRef(false);

  const ask = useCallback(
    async (call: Promise<VoiceSettings>, what: "read" | "save") => {
      const mine = (asked.current += 1);
      try {
        const next = await call;
        if (mine !== asked.current) return;
        setState(next);
        saved.current = next.wordsPerMinute;
        setSpeed(next.wordsPerMinute);
        const why = next.unsaved ?? next.unread;
        setFailed(why === undefined ? undefined : next.unsaved === undefined ? "read" : "save");
        setReport(why === undefined ? undefined : told(next.unsaved === undefined ? "read" : "save", why));
      } catch {
        if (mine !== asked.current) return;
        setFailed(what === "save" ? "unsure" : what);
        setReport(told(what === "save" ? "unsure" : what));
        setSpeed(saved.current);
      }
    },
    [],
  );

  // Read each time the page opens, since a voice may have been added in macOS. Leaving it ends the sample.
  useEffect(() => {
    if (!active || bridge === undefined) return;
    void ask(bridge.get(), "read");
    const back = (): void => {
      if (gettingMore.current) void ask(bridge.get(), "read");
    };
    window.addEventListener("focus", back);
    return () => {
      window.removeEventListener("focus", back);
      gettingMore.current = false;
      asked.current += 1;
      bridge.stop().catch(() => undefined);
    };
  }, [active, bridge, ask]);

  const change = (patch: VoicePatch): void => {
    if (bridge !== undefined) void ask(bridge.set(patch), "save");
  };
  const play = async (): Promise<void> => {
    if (bridge === undefined) return;
    const mine = (plays.current += 1);
    setPlaying(true);
    setFailed(undefined);
    const ended = await bridge.play().catch(() => "failed" as const);
    if (mine !== plays.current) return;
    setPlaying(false);
    if (ended === "failed") setFailed("play");
  };
  const getMore = async (): Promise<void> => {
    if (bridge === undefined) return;
    gettingMore.current = true;
    const opened = await bridge.more().catch(() => false);
    setFailed((now) => (opened ? (now === "more" ? undefined : now) : "more"));
  };
  const stop = (): void => void bridge?.stop().catch(() => undefined);

  const groups = useMemo(() => voiceGroups(state?.voices ?? []), [state?.voices]);
  const problem =
    bridge === undefined
      ? `This window can't reach this ${WORDS.computer}'s voices.`
      : failed === "read"
        ? `Studio couldn't read the list of voices on this ${WORDS.computer}. Open this page again to try once more.`
        : failed !== "save" && failed !== "unsure" && state !== undefined && state.voice === null
          ? `Studio couldn't find an English voice on this ${WORDS.computer}. You can download one in ${WORDS.settingsApp}, under Accessibility, Read & Speak.`
          : failed === "save"
            ? "That change wasn't saved. Try again."
            : failed === "unsure"
              ? "Studio can't tell if that change was saved. Open this page again to see."
              : failed === "play"
                ? "The sample didn't play. Try again, or pick another voice."
                : failed === "more"
                  ? `Studio couldn't open ${WORDS.settingsApp}. Open it yourself, then go to Accessibility, Read & Speak.`
                  : undefined;
  const ready = state !== undefined && state.voice !== null;

  const moreVoices = (
    <li>
      <span className="settings-ttext">
        <b>More voices</b>
        <span className="settings-cap">Download them from Apple in {WORDS.settingsApp}, under Accessibility, Read & Speak. Then come back here.</span>
      </span>
      <Button size="row" variant="secondary" onClick={() => void getMore()}>
        Get more voices
      </Button>
    </li>
  );

  return (
    <section className="settings-blk" aria-labelledby="settings-h-talk" data-testid={IDS.talk}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-talk">
          Wright's voice
        </h2>
      </div>
      <p className="settings-notice" data-tone="neutral">
        Press Start talk at the top of any screen, or {showKeys("⌘J")}, and talk. Wright answers aloud in this voice, and in Chat. A change counts from the next answer.
      </p>
      {problem === undefined ? null : (
        <FailureLine report={failed === "read" || failed === "save" || failed === "unsure" ? report : undefined}>
          <p className="settings-notice" data-tone="danger" role="alert" data-testid={IDS.talkNote}>
            {problem}
          </p>
        </FailureLine>
      )}
      {bridge !== undefined && state === undefined && failed === undefined ? <Skeleton testId={IDS.talkLoading} what={`this ${WORDS.computer}'s voices`} rows={3} /> : null}
      {ready || bridge === undefined || (state === undefined && failed === undefined) ? null : (
        <ul className="settings-box" aria-label="More voices">
          {moreVoices}
        </ul>
      )}
      {!ready ? null : (
        <ul className="settings-box" aria-label="Wright's voice">
          <li>
            <span className="settings-ttext">
              <b id="settings-talk-voice">Voice</b>
              <span className="settings-cap" data-tone={state.gone === null ? undefined : "attention"}>
                {state.gone === null ? `The English voices on this ${WORDS.computer}.` : `${shortName(state.gone)} is no longer on this ${WORDS.computer}, so Wright uses ${shortName(state.voice ?? "")}.`}
              </span>
            </span>
            <span className="field settings-select">
              <select className="field-control" aria-labelledby="settings-talk-voice" value={state.voice ?? ""} onChange={(e) => change({ voice: e.target.value })}>
                {groups.map(([region, list]) => (
                  <optgroup key={region} label={`English, ${region}`}>
                    {list.map((voice) => (
                      <option key={voice.name} value={voice.name}>
                        {shortName(voice.name)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </span>
          </li>
          <li>
            <span className="settings-ttext">
              <b id="settings-talk-speed">Speed</b>
              <span className="settings-cap settings-tn">{`${speed} words a minute${speed === VOICE_SPEED.normal ? ", the normal speed" : ""}`}</span>
            </span>
            <input
              className="settings-range"
              type="range"
              aria-labelledby="settings-talk-speed"
              aria-valuetext={`${speed} words a minute`}
              min={VOICE_SPEED.min}
              max={VOICE_SPEED.max}
              step={VOICE_SPEED.step}
              value={speed}
              onChange={(e) => {
                const next = Number(e.target.value);
                setSpeed(next);
                change({ wordsPerMinute: next });
              }}
            />
          </li>
          <li>
            <span className="settings-ttext">
              <b>Sample</b>
              <span className="settings-cap">{talking ? "End the talk to play it: the microphone would hear it." : `“${VOICE_SAMPLE}”`}</span>
            </span>
            <Button size="row" variant="secondary" disabled={talking} onClick={() => (playing ? stop() : void play())}>
              {playing ? "Stop" : "Play sample"}
            </Button>
          </li>
          {moreVoices}
        </ul>
      )}
    </section>
  );
}
