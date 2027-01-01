// Before a still, and while it is being made (D341), to the "Before a still" drawing. The sentence is what the AI is given.
// What must not be there is under it, because the AI isn't told that: naming it can bring it about. Each part of both is one thing the pictures are checked against, so changing a part changes both. Shapes and quality
// are only what Frame says this AI can do. The press is the owner's yes to this list, this AI and this many.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { FrameMaker, FrameMakersResponse, FrameMaking, FramePlan, FrameThing, StudioBridge } from "../../api/contract";
import { FailureText } from "../../components/Failure/Failure";
import { countText } from "../../components/format";
import type { Failure } from "../../components/Failure/failure-model";
import { navigate } from "../chat/model";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import { Picture } from "./Picture";
import { Room, Wall, ratioOf } from "./Room";
import { FRAME_HASH, thingHash } from "./useHash";

const READ = { action: "Open it", request: "GET /frame/making/:id", undone: "how it stands can’t be shown", check: "Studio tries again by itself." };
const MAKERS = { action: "Ask which AIs there are", request: "GET /frame/makers", undone: "nothing can be made now", check: "Go back and open it again." };
const PRESS = { action: "Make the pictures", request: "POST /frame/making/:id/make", undone: "nothing was sent", check: "See what this page says before you press it again." };
const STOP = { action: "Stop", request: "POST /frame/making/:id/stop", undone: "it goes on", check: "Try again." };
const SHAPES: Readonly<Record<string, string>> = { "1:1": "Square", "16:9": "Wide", "9:16": "Upright", "3:2": "Photo", "2:3": "Tall photo", "4:3": "Classic", "3:4": "Tall classic" };
const COUNTS = [1, 2, 4];
const pictures = (n: number): string => `${n} ${n === 1 ? "picture" : "pictures"}`;
export const busy = (m: Pick<FrameMaking, "status">): boolean => m.status === "planning" || m.status === "making" || m.status === "looking";

/** Nothing left that could be said: the kernel drops the marks at the end too. */
const isGone = (text: string | undefined): boolean => (text ?? "").replace(/[\s.,;:]+$/, "") === "";

/** One part of the sentence, typed over in place. What is in it on the screen is its own: React only sets it once. An emptied one
 *  leaves the sentence, or comes back as it was where the sentence can't do without it (`needed`). */
function Part({ text, now, guess, off, needed = false, onText }: { readonly text: string; readonly now: string; readonly guess: boolean; readonly off: boolean; readonly needed?: boolean; readonly onText: (text: string) => void }) {
  const [first] = useState(text);
  return (
    <span
      className={guess ? "frame-guess" : undefined}
      contentEditable={off ? undefined : "plaintext-only"}
      suppressContentEditableWarning
      role={off ? undefined : "textbox"}
      aria-label={off ? undefined : `Change: ${first}`}
      data-gone={isGone(now) ? "true" : undefined}
      onBlur={(event) => {
        if (!needed || off || !isGone(event.currentTarget.textContent ?? "")) return;
        event.currentTarget.textContent = first;
        onText(first);
      }}
      onInput={(event) => onText(event.currentTarget.textContent ?? "")}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
    >
      {first}
    </span>
  );
}

interface Words {
  readonly parts: readonly string[];
  readonly style: string;
  readonly never: readonly string[];
}
const wordsOf = (p: FramePlan): Words => ({ parts: p.parts.map((x) => x.text), style: p.style.text, never: p.never.map((x) => x.text) });
const swap = (list: readonly string[], i: number, text: string): readonly string[] => list.map((t, j) => (j === i ? text : t));

/** What joins a part that is still there to the one before it. */
const joined = (list: readonly string[], i: number, first: string, next: string): string => (isGone(list[i]) ? "" : list.slice(0, i).every(isGone) ? first : next);

function Sentence({ plan, off, words, onWords }: { readonly plan: FramePlan; readonly off: boolean; readonly words: Words; readonly onWords: (next: Words) => void }) {
  return (
    <div className="frame-say">
      <span data-testid="frame-sentence">
        {plan.parts.map((p, i) => (
          <span key={i} className="frame-joined">
            {joined(words.parts, i, "", p.before)}
            <Part text={p.text} now={words.parts[i] ?? ""} guess={!p.given} off={off} onText={(text) => onWords({ ...words, parts: swap(words.parts, i, text) })} />
          </span>
        ))}
        . It is <Part needed text={plan.style.text} now={words.style} guess={!plan.style.given} off={off} onText={(style) => onWords({ ...words, style })} />.
      </span>
      {plan.never.length === 0 ? null : (
        <small data-gone={words.never.every(isGone) ? "true" : undefined} data-testid="frame-never">
          Checked afterwards, and not told to the AI:{" "}
          {plan.never.map((p, i) => (
            <span key={i} className="frame-joined">
              {joined(words.never, i, "no ", ", and no ")}
              <Part text={p.text} now={words.never[i] ?? ""} guess={!p.given} off={off} onText={(text) => onWords({ ...words, never: swap(words.never, i, text) })} />
            </span>
          ))}
          .
        </small>
      )}
    </div>
  );
}

/** A group of choices in the row, each with its own small drawing. */
function Choices<T extends string | number>({ label, all, chosen, onChoose, name, draw }: { readonly label: string; readonly all: readonly T[]; readonly chosen: T | null; readonly onChoose: (x: T) => void; readonly name: (x: T) => string; readonly draw?: (x: T) => ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      {all.map((x) => (
        <button key={x} type="button" aria-pressed={x === chosen} onClick={() => onChoose(x)}>
          {draw === undefined ? null : <i aria-hidden="true">{draw(x)}</i>}
          <span>{name(x)}</span>
        </button>
      ))}
    </div>
  );
}
function outline(shape: string): ReactNode {
  const r = ratioOf(shape);
  return <b style={{ width: r >= 1 ? 25 : 25 * r, height: r >= 1 ? 25 / r : 25 }} />;
}

/** The sentence, the frames and the one row below: everything before the press. */
function Check({ api, making, plan, onPressed }: { readonly api: StudioBridge; readonly making: FrameMaking; readonly plan: FramePlan; readonly onPressed: () => void }) {
  const { read } = usePolledRead<FrameMakersResponse>("frame-makers", () => send(api, { method: "GET", path: "/frame/makers" }), () => false, 60_000, 24 * 60 * 60_000);
  const makers = read.lastOk?.makers ?? [];
  const before = making.order;
  const [words, setWords] = useState(() => wordsOf(plan));
  /** Drawn afresh when it is put back: a part keeps its own text. */
  const [round, setRound] = useState(0);
  /** The kernel takes no fewer: one part alone is hardly something to check a picture against. */
  const few = words.parts.filter((t) => !isGone(t)).length < 2;
  const gone = [...words.parts, ...words.never].some(isGone);
  const [picked, setPicked] = useState<string | null>(before?.maker ?? null);
  const maker: FrameMaker | undefined = makers.find((m) => m.id === picked) ?? makers.find((m) => m.ready) ?? makers[0];
  const [wanted, setShape] = useState(before?.shape ?? "3:2");
  const shape = maker === undefined || maker.shapes.includes(wanted) ? wanted : (maker.shapes[0] ?? "1:1");
  const [number, setNumber] = useState(before?.count ?? 4);
  const [fine, setFine] = useState<string | null>(before?.quality ?? null);
  const quality = fine !== null && maker?.quality.includes(fine) === true ? fine : null;
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const press = async (ai: FrameMaker): Promise<void> => {
    if (sending) return;
    setSending(true);
    setProblem(null);
    const reply = await send(api, { method: "POST", path: "/frame/making/:id/make", params: { id: String(making.id) }, body: { ...words, shape, count: number, maker: ai.id, quality } });
    if (reply.kind !== "ok") {
      setSending(false);
      setProblem(replyFailed(reply, PRESS));
    }
    onPressed();
  };
  return (
    <>
      <Sentence key={round} plan={plan} off={false} words={words} onWords={setWords} />
      <p className="frame-hint">
        Click any part to change it. The paler parts were filled in for you. Every picture is checked against all of it.{making.tokens === null ? "" : ` Reading your idea used ${countText(making.tokens)} tokens.`}{" "}
        {gone ? (
          <button
            type="button"
            className="frame-undo"
            onClick={() => {
              setWords(wordsOf(plan));
              setRound(round + 1);
            }}
          >
            Put back how it was
          </button>
        ) : null}
      </p>
      {making.message === null ? null : (
        <p className="frame-told" role="status" data-testid="frame-told">
          Nothing was made: {making.message}. Nothing was sent, so you can press it again.
        </p>
      )}
      <FailureText failure={problem} testId="frame-press-problem" />
      {read.latest !== undefined && read.latest.kind !== "ok" ? <FailureText failure={replyFailed(read.latest, MAKERS)} testId="frame-makers-read" /> : null}
      <Wall shape={shape} number={number} />
      {maker === undefined ? (
        read.latest === undefined ? <p className="frame-hint">Asking Frame which AIs are ready…</p> : null
      ) : (
        <>
          <p className="frame-hint" data-testid="frame-press-says">
            {few
              ? "Keep at least two parts of the sentence, or put it back how it was."
              : maker.ready
              ? `Pressing it is your yes to this. ${maker.label} gets this sentence and is asked for ${pictures(number)}, one at a time, which counts against your plan there. Then a fresh Claude session looks at them, which uses tokens.`
              : `${maker.label} isn’t ready${maker.why === null ? "" : `: ${maker.why}`}.`}
          </p>
          <div className="frame-dock">
            {makers.length > 1 ? <Choices label="Which AI" all={makers.map((m) => m.id)} chosen={maker.id} onChoose={setPicked} name={(id) => makers.find((m) => m.id === id)?.label ?? id} /> : null}
            <Choices label="Shape" all={maker.shapes} chosen={shape} onChoose={setShape} name={(s) => SHAPES[s] ?? s} draw={outline} />
            {maker.quality.length === 0 ? (
              <div>
                <p>{maker.label} has no quality setting for pictures</p>
              </div>
            ) : (
              <Choices label="Quality" all={maker.quality} chosen={quality} onChoose={setFine} name={(q) => q} />
            )}
            <Choices label="How many to choose from" all={COUNTS} chosen={number} onChoose={setNumber} name={String} draw={(n) => Array.from({ length: n }, (_, i) => <b key={i} style={{ width: 7, height: 16 }} />)} />
            <button type="button" className="frame-go" disabled={!maker.ready || sending || few || isGone(words.style)} onClick={() => void press(maker)}>
              {`Make ${pictures(number)}`}
            </button>
          </div>
        </>
      )}
    </>
  );
}

/** What is known of a run that is over without all its pictures. Nothing is sent again by itself. */
function ended(m: FrameMaking): string {
  const what = m.status === "stopped" ? `Stopped: ${m.message ?? "it was stopped"}` : m.status === "lost" ? (m.message ?? "Studio was stopped") : m.plan === null ? `Claude couldn’t turn your idea into a picture to ask for: ${m.message ?? "it didn’t say why"}` : `No picture was made: ${m.message ?? "it didn’t say why"}`;
  return `${what}.${m.may_count ? " Something was sent, or may have been, so it may have counted against your plan. Studio doesn’t send it again by itself." : ""}`;
}

export function Make({ api, pollMs, id, onBack }: { readonly api: StudioBridge; readonly pollMs: number; readonly id: string; readonly onBack: (idea: string) => void }) {
  const { read, reload } = usePolledRead<FrameMaking>(`frame-making-${id}`, () => send(api, { method: "GET", path: "/frame/making/:id", params: { id } }), busy, pollMs);
  const making = read.lastOk;
  const item = making?.item ?? null;
  const running = making?.status === "making" || making?.status === "looking";
  const made = making?.made ?? 0;
  const { read: thing } = usePolledRead<FrameThing>(running && item !== null && made > 0 ? `frame-made-${item}-${made}` : "", () => send(api, { method: "GET", path: "/frame/thing", query: { item: item ?? "" } }), () => false, pollMs);
  const shown = useRef<readonly (string | null)[]>([]);
  if (thing.lastOk !== undefined) shown.current = thing.lastOk.versions.map((v) => v.picture);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [stopping, setStopping] = useState(false);
  const over = making?.status === "done" && item !== null ? item : null;
  useEffect(() => {
    // Its own page has the pictures, what the viewer saw, and Approve.
    if (over !== null) window.location.replace(thingHash(over));
  }, [over]);
  const stop = async (): Promise<void> => {
    setStopping(true);
    const reply = await send(api, { method: "POST", path: "/frame/making/:id/stop", params: { id } });
    if (reply.kind !== "ok") {
      setStopping(false);
      setProblem(replyFailed(reply, STOP));
    }
    reload();
  };
  const label = making?.order == null ? null : `Made with ${making.order.maker.charAt(0).toUpperCase()}${making.order.maker.slice(1)}`;
  const count = making?.order?.count ?? 0;
  return (
    <Room colours={making?.plan?.colours} aside={running && label !== null ? <small>{label}</small> : null} testId="frame-make">
      {read.latest !== undefined && read.latest.kind !== "ok" ? <FailureText failure={replyFailed(read.latest, READ)} testId="frame-make-read" /> : null}
      <FailureText failure={problem} testId="frame-make-problem" />
      {making === undefined ? null : making.can_make && making.plan !== null ? (
        <Check key={making.id} api={api} making={making} plan={making.plan} onPressed={reload} />
      ) : (
        <>
          {making.plan === null ? <p className="frame-say">“{making.idea}”</p> : <Sentence plan={making.plan} off words={wordsOf(making.plan)} onWords={() => undefined} />}
          <p className="frame-hint" role="status" data-testid="frame-stands">
            {making.status === "planning"
              ? "Claude is turning your idea into a picture to ask for. This can take a minute."
              : making.status === "making"
                ? `Picture ${Math.min(made + 1, count)} of ${count} is being made. You can leave this page: it goes on.`
                : making.status === "looking"
                  ? "A fresh viewer is looking at the pictures."
                  : ended(making)}
          </p>
          {running && making.order !== null ? (
            <Wall shape={making.order.shape} number={count}>
              {(i) => {
                const picture = shown.current[i] ?? null;
                return picture === null ? null : <Picture api={api} picture={picture} alt={`Version ${i + 1}`} />;
              }}
            </Wall>
          ) : (
            <span className="frame-fill" />
          )}
          <div className="frame-dock">
            {busy(making) ? (
              <button type="button" className="frame-go" disabled={stopping} onClick={() => void stop()}>
                {stopping ? "Stopping" : "Stop"}
              </button>
            ) : item !== null && made > 0 ? (
              <button type="button" className="frame-go" onClick={() => navigate(thingHash(item))}>
                {`See ${pictures(made)}`}
              </button>
            ) : (
              <button type="button" className="frame-go" onClick={() => {
                  onBack(making.idea);
                  navigate(FRAME_HASH);
                }}>
                Back to your idea
              </button>
            )}
          </div>
        </>
      )}
    </Room>
  );
}
