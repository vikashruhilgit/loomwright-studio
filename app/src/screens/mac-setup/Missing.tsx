// The first start's last page on a Mac: what isn't there yet, and the way to each. The kernel runs by now. All of it can
// wait, and nothing here installs anything by itself: macOS asks for Git, and the rest opens a page.
import { useEffect, useRef, useState } from "react";
import { KEY_PAGE } from "../../api/contract";
import type { StudioBridge } from "../../api/contract";
import type { MacSetupAction, MacTools } from "../../api/mac-setup";
import { Button } from "../../components/Button/Button";
import { FailureText } from "../../components/Failure/Failure";
import type { Told } from "../../components/Failure/failure-model";
import { openExternalUrl } from "../integrations/actions";
import { send } from "../loomwright/cockpit-api";
import { KeyField, useKeySaved } from "../windows-setup/Accounts";
import { Heading, Line } from "../windows-setup/parts";

/** Saves the folder the owner picks, as Settings does. */
function useFirstProject(api: StudioBridge) {
  const [saved, setSaved] = useState<string>();
  const [failure, setFailure] = useState<Told>();
  const [busy, setBusy] = useState(false);
  const choose = async (): Promise<void> => {
    setFailure(undefined);
    const path = await api.chooseFolder?.().catch(() => null);
    if (typeof path !== "string" || path === "") return;
    setBusy(true);
    const reply = await send<unknown>(api, { method: "POST", path: "/workspaces", body: { path } });
    setBusy(false);
    if (reply.kind === "ok") setSaved(path.split("/").pop() ?? path);
    else if (reply.kind === "refused" && reply.error === "not_checkout") setFailure({ text: "This folder doesn't use Git, so it can't be a project yet. Choose one that does, or add it later in Settings." });
    else setFailure({ text: "This folder couldn't be added. Choose another one, or add it later in Settings." });
  };
  return { saved, failure, busy, choose };
}

export function Missing({ api, tools, press }: { readonly api: StudioBridge; readonly tools: MacTools; readonly press: (action: MacSetupAction) => Promise<void> }) {
  const key = useKeySaved(api);
  const project = useFirstProject(api);
  const [notOpened, setNotOpened] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const button = (words: string, action: MacSetupAction) => (
    <Button size="row" onClick={() => void press(action)}>
      {words}
    </Button>
  );
  const all = key.saved === true && tools.git && tools.gh === "ready" && tools.loomwright && project.saved !== undefined;
  return (
    <>
      <Heading ref={title} words="Studio is running" lead={all ? "Everything Studio works with is on this Mac." : "Some things aren't on this Mac yet. Each one can wait."} />
      <ol className="wset-card" aria-label="What Studio works with">
        {key.saved === true ? (
          <Line n={1} done title="Claude" end="Key saved" />
        ) : (
          <Line
            n={1}
            done={false}
            title="Claude"
            note="Needed before Wright can answer. Paste an API key from Anthropic's Console. Its use is billed to that account."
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
        {tools.git ? <Line n={2} done title="Git" end="There" /> : <Line n={2} done={false} title="Git" note="Needed for projects with code. It comes from Apple, and macOS asks you before it installs it." end={button("Ask macOS for it", "git")} />}
        {tools.gh === "ready" ? (
          <Line n={3} done title="GitHub's tool (gh)" end="Signed in" />
        ) : (
          <Line
            n={3}
            done={false}
            title="GitHub's tool (gh)"
            note={
              tools.gh === "missing"
                ? "Needed for pull requests. Download the Mac installer from its page and open it. Then open Terminal, type gh auth login, and answer its questions."
                : "It is on this Mac and not signed in yet. Open Terminal, type gh auth login, and answer its questions."
            }
            end={button("Open its page", "gh")}
          />
        )}
        {tools.loomwright ? <Line n={4} done title="Loomwright" end="There" /> : <Line n={4} done={false} title="Loomwright" note="Needed for runs that build and open pull requests. It doesn't come with Studio." end={button("How to get it", "loomwright")} />}
        {project.saved !== undefined ? (
          <Line n={5} done title="Your first project" end={project.saved} />
        ) : (
          <Line
            n={5}
            done={false}
            title="Your first project"
            note="A folder on this Mac that uses Git, such as one you cloned."
            end={
              <Button size="row" loading={project.busy} onClick={() => void project.choose()}>
                Choose folder
              </Button>
            }
          >
            {project.failure === undefined ? null : <FailureText failure={project.failure} className="wset-wrong wset-in" />}
          </Line>
        )}
      </ol>
      <div className="wset-acts">
        <Button variant="primary" onClick={() => void press("open")}>
          Open Studio
        </Button>
        <Button onClick={() => void press("check")}>Check again</Button>
        {key.saved === true ? null : <span className="wset-note">The key is kept in this Mac's Keychain.</span>}
      </div>
    </>
  );
}
