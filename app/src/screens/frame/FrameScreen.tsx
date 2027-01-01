// Frame's first page (D338): one big frame that shows an example and takes the shape of what is chosen, and below it
// what this computer still needs. Nothing can be made from here yet, so the page has no box to type an idea into: it
// would be a button that does nothing. It says so instead. A film or a series can be named, which makes its folder (D339),
// and the Library is a page of its own.
import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { getBridge } from "../../api/bridge";
import type { FrameInstallRun, FrameResponse, StudioBridge } from "../../api/contract";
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
import { NameProject } from "./NameProject";
import { Project } from "./Project";
import { Thing } from "./Thing";
import { LIBRARY_HASH, openIn, useHash } from "./useHash";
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
function Needs({ view, sending, onInstall }: { readonly view: FrameResponse; readonly sending: boolean; readonly onInstall: () => void }) {
  const { install, run, commands } = view;
  if (install.state === "installed") {
    return (
      <p className="frame-quiet" data-testid="frame-ready">
        Frame {install.version} is installed. You can’t make things from this page yet: that comes next.
      </p>
    );
  }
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

function FrameHere({ api, pollMs }: { readonly api: StudioBridge; readonly pollMs: number }) {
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
      {read.lastOk === undefined ? null : <Needs view={read.lastOk} sending={sending !== "no"} onInstall={() => void install()} />}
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
  if (api === undefined || !hash.startsWith(LIBRARY_HASH)) return <Start api={api} pollMs={pollMs} />;
  const { project, thing } = openIn(hash);
  if (thing !== undefined) return <Thing key={thing} api={api} pollMs={pollMs} item={thing} />;
  if (project !== undefined) return <Project key={project} api={api} pollMs={pollMs} id={project} />;
  return <Library api={api} pollMs={pollMs} view={view} setView={setView} />;
}

function Start({ api, pollMs }: { readonly api: StudioBridge | undefined; readonly pollMs: number }) {
  const [naming, setNaming] = useState(false);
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
      {api !== undefined && (kind.id === "film" || kind.id === "series") ? (
        <>
          <Button onClick={() => setNaming(true)}>{`Name a ${kind.id}`}</Button>
          {naming ? <NameProject api={api} kind={kind.id} onDone={() => navigate(LIBRARY_HASH)} onCancel={() => setNaming(false)} /> : null}
        </>
      ) : null}
      <div className="frame-needs">{api === undefined ? null : <FrameHere api={api} pollMs={pollMs} />}</div>
    </div>
  );
}
