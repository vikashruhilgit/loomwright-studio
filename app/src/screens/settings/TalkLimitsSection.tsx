// Settings, Talk (D221): when a talk goes on hold, how long it waits there, and the longest it may last. The main process keeps
// the choices (`electron/talk-limits.ts`); a talk reads them as it starts. What a choice of Never leaves on is said beside it.
import { useCallback, useEffect, useRef, useState } from "react";
import { TALK_LIMIT_CHOICES } from "../../api/contract";
import type { StudioBridge, TalkLimits } from "../../api/contract";
import "../../components/Input/Input.css";
import { SETTINGS_TEST_IDS as IDS } from "./model";

type Key = keyof TalkLimits;
const NEVER = "never";

/** `quiet` is in seconds, the others in minutes. */
export function lengthOf(key: Key, value: number | null): string {
  if (value === null) return "Never";
  if (key === "quiet" && value < 60) return `${value} seconds`;
  const minutes = key === "quiet" ? value / 60 : value;
  const [n, unit] = minutes >= 60 ? [minutes / 60, "hour"] : [minutes, "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

const ROWS: readonly { readonly key: Key; readonly title: string; readonly text: string; readonly never: string }[] = [
  { key: "quiet", title: "Go on hold after quiet", text: "Then the microphone turns off. Your hold phrase does the same at once. A muted talk stays on.", never: "The microphone stays on, and words it hears nearby still go to Claude." },
  { key: "held", title: "End a talk left on hold or muted", text: "Until then you can go on where you were. Muted, it counts from the last thing that happened.", never: "It keeps its place until you end it or quit Studio." },
  { key: "longest", title: "Longest talk", text: "Ends here even while you're talking, with a minute's notice. Time on hold doesn't count.", never: "No time limit. Your token limit still applies." },
];

export function TalkLimitsSection({ api, active }: { readonly api: StudioBridge; readonly active: boolean }) {
  const bridge = api.talk;
  const [limits, setLimits] = useState<TalkLimits | undefined>(undefined);
  const [failed, setFailed] = useState<"read" | "save" | undefined>(undefined);
  // Only the newest answer counts.
  const asked = useRef(0);

  const ask = useCallback(async (call: Promise<TalkLimits>, what: "read" | "save") => {
    const mine = (asked.current += 1);
    try {
      const next = await call;
      if (mine !== asked.current) return;
      setLimits(next);
      setFailed(undefined);
    } catch {
      if (mine === asked.current) setFailed(what);
    }
  }, []);
  useEffect(() => {
    if (active && bridge !== undefined) void ask(bridge.limits(), "read");
  }, [active, bridge, ask]);

  if (bridge === undefined) return null;
  return (
    <section className="settings-blk" aria-labelledby="settings-h-hold" data-testid={IDS.talkLimits}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-hold">
          Hold and ending
        </h2>
      </div>
      <p className="settings-notice" data-tone="neutral">
        Say your hold phrase or click Wright to pause a talk, and click Wright again to go on. A locked or dark screen, or sleep, pauses it too. A change here counts from your next talk.
      </p>
      {failed === undefined ? null : (
        <p className="settings-notice" data-tone="danger" role="alert">
          {failed === "save" ? "That change wasn't saved. Try again." : "Studio couldn't read these settings. Open this page again."}
        </p>
      )}
      {limits === undefined ? null : (
        <ul className="settings-box" aria-label="Hold and ending">
          {ROWS.map(({ key, title, text, never }) => (
            <li key={key}>
              <span className="settings-ttext">
                <b id={`settings-talk-${key}`}>{title}</b>
                <span className="settings-cap" data-tone={limits[key] === null && key === "quiet" ? "attention" : undefined}>
                  {limits[key] === null ? never : text}
                </span>
              </span>
              <span className="field settings-select">
                <select
                  className="field-control"
                  aria-labelledby={`settings-talk-${key}`}
                  value={limits[key] ?? NEVER}
                  onChange={(e) => void ask(bridge.setLimits({ [key]: e.target.value === NEVER ? null : Number(e.target.value) }), "save")}
                >
                  {[...TALK_LIMIT_CHOICES[key], null].map((value) => (
                    <option key={value ?? NEVER} value={value ?? NEVER}>
                      {lengthOf(key, value)}
                    </option>
                  ))}
                </select>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
