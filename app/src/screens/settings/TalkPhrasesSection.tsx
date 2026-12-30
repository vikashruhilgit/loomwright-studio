// Settings, Talk (D221, D277): the owner's own words to hold and end a talk, up to three for each. One is typed or said, then said
// three times; the main process hears, checks and keeps it (`electron/talk-phrases.ts`). The words that start a talk come
// here once starting by name works: a setting that would do nothing isn't shown.
import { useCallback, useEffect, useRef, useState } from "react";
import { TALK_PHRASES, TALK_PHRASES_MOST, VOICE_TRIES } from "../../api/contract";
import type { PhraseTry, StudioBridge, TalkPhraseKind, TalkPhraseProblem, TalkPhraseTried, TalkPhrases } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { WORDS } from "../../platform/words";
import { useTalking, useTrying } from "../../shell/TalkView";
import { SETTINGS_TEST_IDS as IDS } from "./model";
import { ENDED, MIC_NOTE, NOT_HEARD, SAY_IT, TryList, whileTrying } from "./phrase-tries";

const KINDS: readonly { readonly kind: TalkPhraseKind; readonly title: string; readonly text: string; readonly label: string; readonly ready: readonly string[] }[] = [
  { kind: "hold", title: "Hold", text: "Pauses the talk and turns the microphone off.", label: "A phrase to hold the talk", ready: ["hang on", "give me a minute"] },
  { kind: "end", title: "End", text: "Ends the talk.", label: "A phrase to end the talk", ready: ["close the talk", "goodbye studio"] },
];
const PROBLEMS: Readonly<Record<TalkPhraseProblem, string>> = {
  empty: "Type a phrase, or say it.",
  long: "Too long. Use six words or fewer.",
  taken: "Studio can't use this one. It has a job already, or is too close to words that do. Pick another.",
  mine: "You have this one already, or nearly the same.",
  full: "You have three. Remove one first.",
  unread: "Studio can't read your approval phrase now, so it can't check that this one is different, and saved nothing. Start Studio again, or pick a new approval phrase below.",
};
const quoted = (words: readonly string[]): string => words.map((w) => `“${w}”`).join(" and ");
const same = (a: TalkPhrases[TalkPhraseKind], b: TalkPhrases[TalkPhraseKind]): boolean => a.map((p) => p.text).join("\n") === b.map((p) => p.text).join("\n");

/** `hearing`: one is being picked by saying it. `checking`: before the microphone opens. `trying`: three tries. */
type Step = "pick" | "hearing" | "checking" | "trying" | "tried";

export function TalkPhrasesSection({ api, active }: { readonly api: StudioBridge; readonly active: boolean }) {
  const bridge = api.talkPhrases;
  const inTalk = useTalking(api);
  const trying = useTrying(api);
  const [phrases, setPhrases] = useState<TalkPhrases | undefined>(undefined);
  const [open, setOpen] = useState<TalkPhraseKind | undefined>(undefined);
  const [step, setStep] = useState<Step>("pick");
  const [text, setText] = useState("");
  const [tries, setTries] = useState<readonly PhraseTry[]>([]);
  const [result, setResult] = useState<TalkPhraseTried | undefined>(undefined);
  const [problem, setProblem] = useState<TalkPhraseProblem | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  /** A talk or the other section has the microphone. */
  const talking = inTalk || (trying && step !== "hearing" && step !== "trying");
  const edit = useRef<HTMLLIElement>(null);
  // What had the focus can be gone after each step.
  useEffect(() => {
    if (open === undefined || step === "hearing" || step === "checking") return;
    (edit.current?.querySelector<HTMLElement>(step === "pick" ? "input" : "[role=status]") ?? edit.current)?.focus();
  }, [open, step, phrases]);
  // Only the newest answer counts, and none after the owner left.
  const asked = useRef(0);

  /** Back to the field, with nothing tried and the microphone closed. */
  const again = useCallback((): void => {
    asked.current += 1;
    bridge?.cancel().catch(() => undefined);
    setStep("pick");
    setTries([]);
    setResult(undefined);
    setProblem(undefined);
    setNote(undefined);
  }, [bridge]);
  const show = useCallback(
    (kind: TalkPhraseKind | undefined): void => {
      again();
      setText("");
      setOpen(kind);
    },
    [again],
  );
  useEffect(() => {
    if (!active || bridge === undefined) return;
    const mine = (asked.current += 1);
    bridge.get().then(
      (now) => mine === asked.current && setPhrases(now),
      () => mine === asked.current && setNote("Studio couldn't read your phrases. Open this page again."),
    );
    return () => show(undefined);
  }, [active, bridge, show]);
  useEffect(() => bridge?.onTry((heard) => setTries((now) => [...now.filter((t) => t.n !== heard.n), heard])), [bridge]);

  if (bridge === undefined || (phrases === undefined && note === undefined)) return null;

  const speak = async (kind: TalkPhraseKind): Promise<void> => {
    again();
    const mine = asked.current;
    setStep("hearing");
    const ended = await whileTrying(api, () => bridge.listen(kind, null));
    if (mine !== asked.current) return;
    setStep("pick");
    if (ended?.how !== "heard") return setNote(ENDED[ended?.how ?? "unknown"] ?? NOT_HEARD);
    setTries((now) => (setText(now.at(-1)?.words ?? ""), []));
  };
  const test = async (kind: TalkPhraseKind): Promise<void> => {
    again();
    const mine = asked.current;
    setStep("checking");
    const found = await bridge.check(kind, text).catch(() => "empty" as const);
    if (mine !== asked.current) return;
    if (found !== null) {
      setStep("pick");
      return setProblem(found);
    }
    setStep("trying");
    const ended = await whileTrying(api, () => bridge.listen(kind, text));
    if (mine !== asked.current) return;
    if (ended !== undefined && ended.problem !== null) {
      setStep("pick");
      return setProblem(ended.problem);
    }
    setResult(ended ?? { how: "unknown", heard: 0, ways: [], often: false, problem: null });
    setStep("tried");
  };
  const change = async (call: Promise<TalkPhrases>, failed: string): Promise<void> => {
    setBusy(true);
    setNote(undefined);
    const next = await call.catch(() => undefined);
    setBusy(false);
    if (next === undefined) return setNote(failed);
    setPhrases(next);
    again();
    setText("");
  };

  const verdict = ((): string | undefined => {
    if (result === undefined) return undefined;
    if (result.how === "differs") return `Won't work. Your ${WORDS.computer} never wrote it down that way. Try again, or pick another.`;
    if (result.how !== "works") return ENDED[result.how] ?? NOT_HEARD;
    const heard = `Heard ${result.heard} of ${VOICE_TRIES} times.`;
    const ways = result.ways.length === 0 ? "" : ` Your ${WORDS.computer} writes it as ${quoted(result.ways)}, and that counts too.`;
    return `${result.heard === VOICE_TRIES ? "Works well." : "Might miss you."} ${heard}${ways}${result.heard === VOICE_TRIES ? "" : " You can save it, but expect to repeat yourself."}`;
  })();
  const works = result?.how === "works";

  return (
    <section className="settings-blk" aria-labelledby="settings-h-phrases" data-testid={IDS.talkPhrases}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-phrases">
          Your phrases
        </h2>
      </div>
      <p className="settings-notice" data-tone="neutral">
        A phrase counts only when it's all you say, and it's never sent to Claude. “OK” and “please” around it are fine. A change counts the next time a talk starts or carries on. “Mute” turns only your microphone off: Wright keeps working and answering, and you press the microphone to be heard again. “Mute”, the End talk button, Esc to silence Wright and the words that answer a card always stay the same.
      </p>
      {phrases === undefined ? null : (
        <ul className="settings-box" aria-label="Your phrases">
          {KINDS.flatMap(({ kind, title, text: what, label, ready }) => {
            const mine = phrases[kind];
            const offers = ready.filter((r) => !mine.some((p) => p.text === r));
            const row = (
              <li key={kind}>
                <span className="settings-ttext">
                  <b>{title}</b>
                  <span className="settings-cap">
                    Say {mine.map((p) => `“${p.text}”`).join(" or ")}. {what}
                  </span>
                </span>
                <Button size="row" variant="secondary" aria-label={`Change the phrases for ${title}`} aria-expanded={open === kind} disabled={busy} onClick={() => show(open === kind ? undefined : kind)}>
                  {open === kind ? "Done" : "Change"}
                </Button>
              </li>
            );
            if (open !== kind) return [row];
            return [
              row,
              <li key={`${kind}-edit`} className="settings-phrase" data-testid={IDS.talkPhraseEdit} ref={edit} tabIndex={-1}>
                <ul className="settings-phrase-mine" aria-label={`Phrases for ${title}`}>
                  {mine.map((p) => (
                    <li key={p.text}>
                      <span>
                        “{p.text}”{p.heard.length === 0 ? null : <span className="settings-cap"> or {quoted(p.heard)}</span>}
                      </span>
                      {mine.length === 1 ? null : (
                        <Button size="row" variant="ghost" aria-label={`Remove “${p.text}”`} disabled={busy} onClick={() => void change(bridge.remove(kind, p.text), "It wasn't removed. Try again.")}>
                          Remove
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                {mine.length >= TALK_PHRASES_MOST ? (
                  <p className="settings-cap">{PROBLEMS.full}</p>
                ) : step === "pick" || step === "hearing" || step === "checking" ? (
                  <>
                    <TextField
                      label={label}
                      value={text}
                      maxLength={60}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={step !== "pick"}
                      hint={offers.length === 0 ? "Two or three words work best." : `Two or three words work best. In a test, ${quoted(offers)} ${offers.length === 1 ? "was" : "were"} heard every time.`}
                      {...(problem === undefined ? {} : { error: PROBLEMS[problem] })}
                      onChange={(e) => {
                        setText(e.target.value);
                        setProblem(undefined);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && text.trim() !== "" && step === "pick" && !talking) void test(kind);
                      }}
                    />
                    <div className="settings-phrase-acts">
                      <Button size="row" variant="primary" disabled={text.trim() === "" || step !== "pick" || talking || busy} onClick={() => void test(kind)}>
                        Test it: say it 3 times
                      </Button>
                      <Button size="row" variant="secondary" disabled={step !== "pick" || talking || busy} onClick={() => void speak(kind)}>
                        {step === "hearing" ? "Listening. Say it now" : "Say it instead"}
                      </Button>
                    </div>
                    {step === "checking" ? <p className="settings-cap">Wait a moment. If {WORDS.system} asks about the {WORDS.keyStore}, answer that first.</p> : null}
                    {talking ? <p className="settings-cap">{ENDED.talking}</p> : null}
                  </>
                ) : (
                  <>
                    <p role="status" tabIndex={-1}>{verdict ?? SAY_IT}</p>
                    <TryList tries={tries.map((t) => ({ ...t, same: t.same || (result?.ways.includes(t.words) ?? false) }))} going={step === "trying"} />
                    {works && result.often ? (
                      <p className="settings-notice" data-tone="attention">
                        <b>It can come by accident.</b> People say this all the time, so your talk may {kind === "hold" ? "pause" : "end"} when you don't mean it.
                      </p>
                    ) : null}
                    <div className="settings-phrase-acts">
                      {works ? (
                        <Button size="row" variant="primary" disabled={busy} onClick={() => void change(bridge.save(), "Studio couldn't keep the phrase, so nothing changed. Try again.")}>
                          Save
                        </Button>
                      ) : null}
                      {step === "trying" ? null : (
                        <Button size="row" variant={works ? "secondary" : "primary"} disabled={talking || busy} onClick={() => void test(kind)}>
                          Try again
                        </Button>
                      )}
                      <Button size="row" variant={step === "trying" ? "secondary" : "ghost"} disabled={busy} onClick={again}>
                        Pick another
                      </Button>
                    </div>
                  </>
                )}
                {same(mine, TALK_PHRASES[kind]) ? null : (
                  <div className="settings-phrase-acts">
                    <Button size="row" variant="ghost" disabled={busy} onClick={() => void change(bridge.reset(kind), "Nothing changed. One of the first phrases may be too close to words you use for something else.")}>
                      Go back to {quoted(TALK_PHRASES[kind].map((p) => p.text))}
                    </Button>
                  </div>
                )}
                <p className="settings-cap">{MIC_NOTE}</p>
              </li>,
            ];
          })}
        </ul>
      )}
      {note === undefined ? null : (
        <p className="settings-notice" data-tone="danger" role="alert">
          {note}
        </p>
      )}
    </section>
  );
}
