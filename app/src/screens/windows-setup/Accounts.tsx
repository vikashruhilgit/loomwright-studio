// The first start's last page (D267): the Claude key, GitHub, and the first project. The kernel runs by now, so this page
// talks to it like any screen. Each of the three can wait: Settings has them too.
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ConnectorsResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureLine, FailureText } from "../../components/Failure/Failure";
import type { Told } from "../../components/Failure/failure-model";
import { useLiveStore } from "../../store/react";
import { AppSetupSheet } from "../integrations/AppSetupSheet";
import { ConnectSheet } from "../integrations/ConnectSheet";
import { openExternalUrl, readConnectors } from "../integrations/actions";
import "../integrations/integrations.css";
import { githubRow } from "../integrations/model";
import { send } from "../loomwright/cockpit-api";
import { ProjectCopyList, useProjectCopies } from "../settings/ProjectCopies";
import { choiceNote, keyNote } from "../settings/ProviderChoice";
import { API_KEY_PROVIDER, parseSettings, providerReady } from "../settings/model";
import { Heading, MarkSign } from "./parts";

export const KEY_PAGE = "https://platform.claude.com/settings/keys";
const AGAIN_MS = 1_000;

/** Whether the sessions run on a saved API key. `undefined` until the kernel says. */
function useKeySaved(api: StudioBridge): { readonly saved: boolean | undefined; readonly mark: () => void } {
  const [saved, setSaved] = useState<boolean>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let here = true;
    const read = async (): Promise<void> => {
      const reply = await send<unknown>(api, { method: "GET", path: "/settings" });
      if (!here) return;
      const view = reply.kind === "ok" ? parseSettings(reply.body) : undefined;
      if (view === undefined) return void (timer = setTimeout(() => void read(), AGAIN_MS));
      const key = view.providers.find((p) => p.id === API_KEY_PROVIDER);
      setSaved((now) => now === true || (key !== undefined && providerReady(key.health) && (key.inUse || view.pendingProvider === API_KEY_PROVIDER)));
    };
    void read();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [api]);
  return { saved, mark: () => setSaved(true) };
}

function KeyField({ api, onSaved }: { readonly api: StudioBridge; readonly onSaved: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Told>();
  const id = useId();

  const save = async (): Promise<void> => {
    const key = field.current?.value.trim() ?? "";
    if (field.current === null || key === "") return;
    // Emptied before it is sent: this window doesn't keep the key.
    field.current.value = "";
    setFilled(false);
    setBusy(true);
    const ask = (request: Parameters<StudioBridge["request"]>[0]) => api.request<unknown>(request).catch(() => undefined);
    const stored = await ask({ method: "PUT", path: "/settings/api-key", body: { key } });
    if (stored?.status !== 200) setFailure(keyNote(stored));
    else {
      // Saving a key doesn't yet run the sessions on it (D42). The kernel starts again for that.
      const chosen = await ask({ method: "PUT", path: "/settings/auth-provider", body: { provider: API_KEY_PROVIDER } });
      if (chosen?.ok === true) return onSaved();
      const { text, report } = choiceNote(chosen, API_KEY_PROVIDER);
      setFailure({ text: `The key is saved. ${text}`, ...(report === undefined ? {} : { report }) });
    }
    setBusy(false);
  };

  return (
    <form
      className="wset-key"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="wset-sr" htmlFor={id}>
        API key
      </label>
      <div className="field" data-variant="text">
        <input ref={field} id={id} className="field-control" type="password" placeholder="API key" autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={busy} onChange={(event) => setFilled(event.currentTarget.value.trim() !== "")} />
      </div>
      <Button variant="primary" type="submit" disabled={!filled} loading={busy}>
        Save
      </Button>
      <FailureLine report={failure?.report}>
        {failure === undefined ? null : (
          <p className="wset-wrong" role="alert">
            {failure.text}
          </p>
        )}
      </FailureLine>
    </form>
  );
}

/** Connects GitHub with the same dialogs as Integrations, until its row says that it is connected. */
function GitHubDialogs({ api, open, onOpen }: { readonly api: StudioBridge; readonly open: { readonly kind: "app"; readonly run: number } | { readonly kind: "token" }; readonly onOpen: (next: "app" | "token" | undefined) => void }) {
  const { eventLog } = useLiveStore(api);
  const newest = eventLog[eventLog.length - 1]?.id;
  const [connectors, setConnectors] = useState<ConnectorsResponse>();
  useEffect(() => {
    let here = true;
    void readConnectors(api).then((reply) => here && reply.kind === "ok" && setConnectors(reply.body));
    return () => void (here = false);
  }, [api, newest]);
  const connector = githubRow(connectors);
  const connected = connector?.method === "app" && ["connected", "expiring", "needs_permissions"].includes(connector.status);
  // After the dialog's own look at the row: one that goes away before it knows cancels the setup.
  useEffect(() => {
    if (connected) onOpen(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);
  if (open.kind === "token") return <ConnectSheet api={api} mode="connect" onClose={() => onOpen(undefined)} onConnected={() => onOpen(undefined)} />;
  return <AppSetupSheet key={open.run} api={api} events={eventLog} connector={connector} onClose={() => onOpen(undefined)} onSetUpAgain={() => onOpen("app")} onPasteToken={() => onOpen("token")} />;
}

function Line({ n, done, title, note, end, children }: { readonly n: number; readonly done: boolean; readonly title: string; readonly note?: string; readonly end?: ReactNode; readonly children?: ReactNode }) {
  return (
    <li>
      <div className="wset-row">
        <MarkSign mark={done ? "ok" : "next"} n={n} />
        <div>
          <strong>{title}</strong>
          {note === undefined ? null : <small>{note}</small>}
        </div>
        {typeof end === "string" ? <span className="wset-value">{end}</span> : end}
      </div>
      {children}
    </li>
  );
}

export function Accounts({ api, onDone }: { readonly api: StudioBridge; readonly onDone: () => void }) {
  const key = useKeySaved(api);
  const copies = useProjectCopies(api);
  const [dialog, setDialog] = useState<{ readonly kind: "app"; readonly run: number } | { readonly kind: "token" }>();
  const [notOpened, setNotOpened] = useState(false);
  const runs = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  const connected = copies.read.lastOk?.connected ?? false;
  const projects = copies.read.lastOk?.projects ?? [];
  const known = key.saved !== undefined && copies.read.lastOk !== undefined;

  // The page has another title once GitHub is there.
  const projectsNow = connected && dialog === undefined;
  const before = useRef(projectsNow);
  useEffect(() => {
    if (projectsNow && !before.current) title.current?.focus();
    before.current = projectsNow;
  }, [projectsNow]);

  const openDialog = (next: "app" | "token" | undefined): void => {
    copies.readAgain();
    setDialog(next === "app" ? { kind: "app", run: (runs.current += 1) } : next === undefined ? undefined : { kind: "token" });
  };
  const copying = projects.some((p) => p.state === "copying");
  const started = copying || projects.some((p) => p.state === "done");

  return (
    <>
      {connected ? (
        <Heading ref={title} words="Choose your first project" lead="Studio makes its own copy in its Linux. A copy you already have on this PC stays where it is, and Studio never touches it." />
      ) : (
        <Heading ref={title} words="Wright's kernel is running" lead="Two connections and a project, and Wright can start. You can do each of them later in Settings." />
      )}
      <ol className="wset-card" aria-label="Your accounts and your first project">
        {key.saved === true ? (
          <Line n={1} done title="Claude" end="Key saved" />
        ) : (
          <Line
            n={1}
            done={false}
            title="Claude"
            note="Paste an API key from Anthropic's Console. Its use is billed to that account."
            end={
              <Button size="row" variant="ghost" onClick={() => void openExternalUrl(api, KEY_PAGE).then((opened) => setNotOpened(!opened))}>
                Get a key
              </Button>
            }
          >
            {notOpened ? <FailureText failure={{ text: `Studio couldn't open your browser. The page is ${KEY_PAGE.slice("https://".length)}.` }} className="wset-wrong wset-in" /> : null}
            <KeyField api={api} onSaved={key.mark} />
          </Line>
        )}
        {connected ? (
          <Line n={2} done title="GitHub" end="Connected" />
        ) : (
          <Line
            n={2}
            done={false}
            title="GitHub"
            note="So Studio can fetch your projects. You choose which ones it may see."
            end={
              <Button size="row" disabled={!known} onClick={() => openDialog("app")}>
                Connect
              </Button>
            }
          />
        )}
        {connected ? (
          <Line n={3} done={projects.some((p) => p.state === "done")} title="Your first project" note="The projects GitHub lets Studio see.">
            <div className="wset-in wset-projects">
              <ProjectCopyList api={api} copies={copies} />
            </div>
          </Line>
        ) : (
          <Line
            n={3}
            done={false}
            title="Your first project"
            note="Needs GitHub."
            end={
              <Button size="row" disabled>
                Choose
              </Button>
            }
          />
        )}
      </ol>
      <div className="wset-acts">
        <Button variant={connected && started ? "primary" : "secondary"} onClick={onDone}>
          {connected && started ? "Open Studio" : "Do this later"}
        </Button>
        {copying ? <span className="wset-note">The copy goes on.</span> : key.saved === true ? null : <span className="wset-note">The key is kept encrypted for your Windows user, never in Linux.</span>}
      </div>
      {dialog === undefined ? null : <GitHubDialogs api={api} open={dialog} onOpen={openDialog} />}
    </>
  );
}
