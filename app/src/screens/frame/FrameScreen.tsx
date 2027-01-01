// Frame's first page (D338): one big frame that shows an example and takes the shape of what is chosen, and below it
// what this computer still needs. A still starts from the idea box (D341). A film or a series can be named, which makes its
// folder (D339). What can't be made from here yet says so, and has no box or button that would do nothing. The Library is a
// page of its own.
import { useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { getBridge } from "../../api/bridge";
import type { FrameInstallRun, FrameMaking, FrameResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { WORDS } from "../../platform/words";
import { POLL_MS, send, usePolledRead } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import { navigate } from "../chat/model";
import { KINDS } from "./examples";
import type { Kind, KindId } from "./examples";
import { FIRST_VIEW, Library } from "./Library";
import { Make } from "./Make";
import { NameProject } from "./NameProject";
import { Project } from "./Project";
import { Thing } from "./Thing";
import { LIBRARY_HASH, makeHash, nameHash, openIn, roomIn, useHash } from "./useHash";
import "./frame.css";

const READ = { action: "Look for Frame", request: "GET /frame", undone: "Studio can't tell if Frame is here", check: "Studio looks again by itself." };
const INSTALL = { action: "Install Frame", request: "POST /frame/install", undone: "nothing was installed", check: "See what this page says before you press it again." };

/** Why an install didn't work, with what the command said. */
function RunFailed({ run }: { readonly run: FrameInstallRun }) {
  const last = run.steps.at(-1);
  return (
    <div data-testid="frame-install-failed">
      <p role="status">Frame wasn’t installed: {run.message}.</p>
      {last === undefined || last.output === "" ? null : (
        <details>
          <summary>What it said</summary>
          <pre>{last.output}</pre>
        </details>
      )}
    </div>
  );
}

/** Below the frame: Frame is here, or what to do about it. */
function Needs({ view, ready, sending, onInstall }: { readonly view: FrameResponse; readonly ready: ReactNode; readonly sending: boolean; readonly onInstall: () => void }) {
  const { install, run, commands } = view;
  if (install.state === "installed") return <div data-testid="frame-ready">{ready}</div>;
  if (install.state === "off") return <p data-testid="frame-off">Frame is installed, but switched off in Claude’s plugin settings. Switch it on there to use it here.</p>;
  if (install.state === "unreadable") {
    return (
      <div data-testid="frame-unreadable">
        <p>Studio can’t tell if Frame is installed.</p>
        <p className="frame-quiet">{install.reason}</p>
      </div>
    );
  }
  const running = run?.state === "running";
  return (
    <div className="frame-add" data-testid="frame-missing">
      <div>
        <h2>Add Frame to start making things</h2>
        <p className="frame-quiet">It’s a free add-on. This runs on your {WORDS.computer}:</p>
        {commands.map((c) => (
          <code key={c}>{c}</code>
        ))}
        {run?.state === "failed" ? <RunFailed run={run} /> : null}
      </div>
      <Button variant="primary" loading={running || sending} onClick={onInstall} data-testid="frame-install">
        {running || sending ? "Installing Frame" : "Install Frame"}
      </Button>
    </div>
  );
}

/** Frame's install, or `ready` once Frame is here. */
function FrameHere({ api, pollMs, ready }: { readonly api: StudioBridge; readonly pollMs: number; readonly ready: (view: FrameResponse) => ReactNode }) {
  /** `told`: the kernel said yes, and the page hasn't read the install yet. The button stays busy, so nobody presses twice. */
  const [sending, setSending] = useState<"no" | "asking" | "told">("no");
  const [problem, setProblem] = useState<Failure | null>(null);
  const { read, reload } = usePolledRead<FrameResponse>("frame", () => send(api, { method: "GET", path: "/frame" }), (body) => body.run?.state === "running", pollMs);
  const install = async (): Promise<void> => {
    setSending("asking");
    setProblem(null);
    const reply = await send<FrameResponse>(api, { method: "POST", path: "/frame/install" });
    setSending(reply.kind === "ok" ? "told" : "no");
    if (reply.kind !== "ok") setProblem(replyFailed(reply, INSTALL));
    reload();
  };
  const latest = read.latest;
  useEffect(() => setSending((s) => (s === "told" ? "no" : s)), [latest]);
  return (
    <>
      {read.lastOk === undefined ? null : <Needs view={read.lastOk} ready={ready(read.lastOk)} sending={sending !== "no"} onInstall={() => void install()} />}
      {latest !== undefined && latest.kind !== "ok" ? <FailureText failure={replyFailed(latest, READ)} testId="frame-problem-read" /> : null}
      <FailureText failure={problem} testId="frame-problem" />
    </>
  );
}

/** An example picture. It moves when it can, unless the owner asked their computer for less motion. */
function Example({ kind }: { readonly kind: Kind }) {
  return (
    <picture>
      {kind.moves === undefined ? null : <source media="(prefers-reduced-motion: no-preference)" srcSet={kind.moves} />}
      <img src={kind.picture} alt={`Example: ${kind.idea}`} data-testid="frame-example" />
    </picture>
  );
}

export function FrameScreen({ pollMs = POLL_MS }: { readonly pollMs?: number }) {
  const api = getBridge() as StudioBridge | undefined;
  const hash = useHash();
  const [view, setView] = useState(FIRST_VIEW);
  const [idea, setIdea] = useState("");
  const { make, name } = roomIn(hash);
  if (api !== undefined && make !== undefined) return <Make key={make} api={api} pollMs={pollMs} id={make} onBack={setIdea} />;
  if (api !== undefined && name !== undefined) return <NameProject key={name} api={api} kind={name} />;
  if (api === undefined || !hash.startsWith(LIBRARY_HASH)) return <Start api={api} pollMs={pollMs} idea={idea} setIdea={setIdea} />;
  const { project, thing } = openIn(hash);
  if (thing !== undefined) return <Thing key={thing} api={api} pollMs={pollMs} item={thing} />;
  if (project !== undefined) return <Project key={project} api={api} pollMs={pollMs} id={project} />;
  return <Library api={api} pollMs={pollMs} view={view} setView={setView} />;
}

const BEGIN = { action: "Read your idea", request: "POST /frame/making", undone: "nothing was started", check: "See what this page says before you press it again." };
const LONGEST_IDEA = 2000;

/** The idea box. Its press starts one short Claude session, and nothing is sent to another AI yet. */
function Idea({ api, example, idea, setIdea, open }: { readonly api: StudioBridge; readonly example: string; readonly idea: string; readonly setIdea: (idea: string) => void; readonly open: number | null }) {
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const begin = async (): Promise<void> => {
    if (sending || idea.trim() === "") return;
    setSending(true);
    setProblem(null);
    const reply = await send<FrameMaking>(api, { method: "POST", path: "/frame/making", body: { idea } });
    setSending(false);
    if (reply.kind === "ok") navigate(makeHash(reply.body.id));
    else setProblem(replyFailed(reply, BEGIN));
  };
  return (
    <>
      <form
        className="frame-ask"
        onSubmit={(event) => {
          event.preventDefault();
          void begin();
        }}
      >
        <textarea
          className="frame-ask-input"
          aria-label="Your idea"
          rows={1}
          maxLength={LONGEST_IDEA}
          placeholder={example}
          value={idea}
          onChange={(event) => setIdea(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void begin();
          }}
        />
        <Button type="submit" variant="primary" loading={sending} disabled={idea.trim() === ""}>
          Make it
        </Button>
      </form>
      <p className="frame-quiet">Claude reads your idea first, which uses tokens. You can change what it made of it before any picture is asked for.</p>
      <FailureText failure={problem} testId="frame-idea-problem" />
      {open === null ? null : (
        <p>
          You have an idea open. <Button size="row" onClick={() => navigate(makeHash(open))}>Go on with it</Button>
        </p>
      )}
    </>
  );
}

/** What the page can't do yet, said plainly. */
const NOT_YET: Readonly<Record<Exclude<KindId, "still">, string>> = {
  moving: "Moving pictures can’t be made from this page yet. Ask the AI you make things with.",
  reel: "Reels can’t be made from this page yet. Ask the AI you make things with.",
  film: "You can name a film here. Its shots can’t be made from this page yet: ask the AI you make things with.",
  series: "You can name a series here. Its shots can’t be made from this page yet: ask the AI you make things with.",
};

function Start({ api, pollMs, idea, setIdea }: { readonly api: StudioBridge | undefined; readonly pollMs: number; readonly idea: string; readonly setIdea: (idea: string) => void }) {
  const [chosen, setChosen] = useState<KindId>("still");
  const kind = KINDS.find((k) => k.id === chosen) ?? (KINDS[0] as Kind);
  return (
    <div className="frame-page" data-testid="screen-frame">
      {api === undefined ? null : (
        <div className="frame-top">
          <Button onClick={() => navigate(LIBRARY_HASH)}>Library</Button>
        </div>
      )}
      <div className="frame-hang">
        <div className="frame-wood" data-kind={kind.id} style={{ "--frame-ratio": kind.ratio } as CSSProperties}>
          {(kind.behind ?? []).map((src) => (
            <div className="frame-behind" key={src}>
              <img src={src} alt="" />
            </div>
          ))}
          <div className="frame-glass" key={kind.id}>
            <Example kind={kind} />
          </div>
        </div>
      </div>
      <p className="frame-idea" aria-live="polite">
        “{kind.idea}” <span className="frame-quiet">Example, made with Grok</span>
      </p>
      <div className="frame-kinds" role="group" aria-label="What Frame makes">
        {KINDS.map((k) => (
          <button key={k.id} type="button" data-kind={k.id} aria-pressed={k.id === chosen} onClick={() => setChosen(k.id)}>
            <i aria-hidden="true">
              <span>
                <img src={k.picture} alt="" />
              </span>
            </i>
            {k.name}
          </button>
        ))}
      </div>
      {api !== undefined && (kind.id === "film" || kind.id === "series") ? <Button onClick={() => navigate(nameHash(kind.id as "film" | "series"))}>{`Name a ${kind.id}`}</Button> : null}
      <div className="frame-needs">
        {api === undefined ? null : (
          <FrameHere api={api} pollMs={pollMs} ready={(view) => (kind.id === "still" ? <Idea api={api} example={kind.idea} idea={idea} setIdea={setIdea} open={view.making} /> : <p className="frame-quiet">{NOT_YET[kind.id]}</p>)} />
        )}
      </div>
    </div>
  );
}
