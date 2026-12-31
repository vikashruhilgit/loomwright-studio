// The public browser's part (D230, D263): the row above the page, and what a task did. Four states: nobody may browse yet, nothing
// to do, at work, finished. While a task works, its page can be there too
// (`LivePage.tsx`).
//
// Every address here came from a web page: text children only, never a link.
import type { ReactNode } from "react";
import type { BrowserStep, BrowserTask, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { ReadSentence } from "../../components/Failure/ReadFailure";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { Glyph } from "../../components/Glyph";
import { countText } from "../../components/format";
import { readDraft, writeDraft } from "../../shell/navigation";
import { WrightMark } from "../../shell/WrightFigure";
import { clock, requestComposerFocus, threadHash as chatHash } from "../chat/model";
import { memberBrowserHash } from "../team/model";
import { LivePage } from "./LivePage";
import { setPageView, useOnScreen, usePageView } from "./page-view";
import type { BrowserPart } from "./part";
import { act } from "./own-tabs";
import { endedText, pageNow, pagesText, readsText, sentText, shortAddress, startAgain, stepText, stopTask, useAgain, useAnyoneMay, useBrowserNow, useSteps, useStopping } from "./task";

const go = (hash: string): void => {
  window.location.hash = hash;
};

export function BrowserRow({ api, talk }: { readonly api: StudioBridge; readonly talk?: ReactNode }) {
  const { running, name } = useBrowserNow(api);
  const { seen } = useSteps(api, running);
  const stopping = useStopping(running?.id);
  const onScreen = useOnScreen();
  const text = readsText(running);
  const page = onScreen === null ? pageNow(seen?.steps) : shortAddress(onScreen);
  const view = usePageView(readsText(running) ? undefined : running?.id);
  return (
    <header className="browser-row" data-working={running === undefined ? undefined : ""} data-testid="browser-row">
      <h1 className="vh">Browser</h1>
      <WrightMark />
      <b>{running === undefined ? "Wright" : page === undefined && !text ? `${name} is starting` : `${name} is reading`}</b>
      <span className="browser-row-address">{running === undefined ? "Not working in the browser" : text ? sentText(running) : page}</span>
      {talk}
      {running === undefined || view === undefined ? null : view === "background" ? (
        <button type="button" className="browser-row-act" onClick={() => setPageView(running.id, "page")}>
          Show it
        </button>
      ) : (
        <>
          <button type="button" className="browser-row-act" aria-pressed={view === "list"} onClick={() => setPageView(running.id, view === "list" ? "page" : "list")}>
            <Glyph className="browser-row-glyph">
              <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
            </Glyph>
            <span>What it did</span>
          </button>
          <button type="button" className="browser-row-act" onClick={() => setPageView(running.id, "background")}>
            Move to background
          </button>
        </>
      )}
      {running === undefined ? null : (
        <button type="button" className="browser-row-stop" aria-disabled={stopping ? true : undefined} onClick={() => void stopTask(api, running.id)}>
          {stopping ? "Stopping…" : "Stop"}
        </button>
      )}
    </header>
  );
}

function Steps({ steps, task }: { readonly steps: readonly BrowserStep[]; readonly task: BrowserTask }) {
  return (
    <section className="browser-steps" aria-label="What it did">
      <h2>What it did</h2>
      {steps.length === 0 ? <p className="browser-quiet">{task.status === "running" ? "Nothing yet." : "It opened no page."}</p> : null}
      <ol>
        {steps.map((step, index) => (
          <li key={index} data-did={step.did}>
            <time dateTime={step.at}>{clock(step.at)}</time>
            <span>{stepText(step)}</span>
          </li>
        ))}
      </ol>
      <p className="browser-quiet">
        {task.status === "running" ? `${pagesText(task.pages)} of ${countText(task.limits.pages)} allowed for this task` : `${pagesText(task.pages)} read, ${countText(task.tokens)} tokens used`}
      </p>
    </section>
  );
}

/** For a message the window may not send by itself: its words go back in the message box, and the owner reads and sends them. */
function backInTheBox(agent: string, words: string): void {
  const key = `chat:${agent}`;
  const held = readDraft<string>(key) ?? "";
  if (!held.includes(words)) writeDraft(key, held === "" ? words : `${held}\n${words}`);
  go(chatHash(agent));
  requestComposerFocus(agent);
}

function Task({ api, task, name }: { readonly api: StudioBridge; readonly task: BrowserTask; readonly name: string }) {
  const { seen, failure } = useSteps(api, task);
  const asked = task.status === "running" || task.status === "done" ? null : (seen?.asked ?? null);
  const again = useAgain(task.id);
  // The list knows first that it ended; the counts of a running one are in the newer read.
  const shown = seen !== undefined && task.status === "running" ? { ...task, pages: seen.task.pages, tokens: seen.task.tokens } : task;
  return (
    <article className="browser-task" data-testid="browser-task" data-status={task.status}>
      <h2>{task.status === "running" ? `${name} is working on this` : `${endedText(task)} at ${clock(task.ended_at)}`}</h2>
      <p className="browser-task-words">{task.task}</p>
      {task.status === "done" ? <p className="browser-quiet">The answer is in Chat.</p> : null}
      <p className={again === "sent" ? "browser-quiet" : "vh"} role="status">
        {again === "sent" ? `Your message was sent to ${name} again. The answer comes in Chat.` : ""}
      </p>
      <div className="browser-acts">
        {asked === null || again === "sent" ? null : (
          <Button size="row" variant="primary" aria-disabled={again === "sending" ? true : undefined} onClick={() => (asked.typed ? void startAgain(api, task, asked) : backInTheBox(task.agent, asked.text))}>
            {again === "sending" ? "Sending…" : "Start again"}
          </Button>
        )}
        <Button size="row" onClick={() => go(chatHash(task.agent))}>
          {task.status === "done" ? "See the answer" : "Back to Chat"}
        </Button>
      </div>
      {readsText(task) ? (
        // It opened nothing, so there are no steps.
        task.status === "running" ? null : <p className="browser-quiet">{countText(task.tokens)} tokens used</p>
      ) : seen !== undefined ? (
        <Steps steps={seen.steps} task={shown} />
      ) : failure !== undefined ? (
        <ReadSentence latest={failure} step={{ action: "Read what the browser did", request: "GET /browser/tasks/:id" }} down="What it did shows here once the kernel is back.">
          {(sentence) => <p className="browser-quiet">What it did can&apos;t be shown. {sentence}</p>}
        </ReadSentence>
      ) : (
        <Loading text="Reading what it did…">
          <SkeletonLines count={3} />
        </Loading>
      )}
    </article>
  );
}

/** The owner's own way in: a tab of their own. */
function Yourself({ api }: { readonly api: StudioBridge }) {
  return (
    <section className="browser-card" data-testid="browser-yourself">
      <h2>Open a page yourself</h2>
      <p>Type an address, or words to search for. Wright can&apos;t see your pages.</p>
      <div className="browser-acts">
        <Button variant="primary" onClick={() => act(api, { do: "new" })}>
          New tab
        </Button>
      </div>
    </section>
  );
}

function NobodyMay() {
  return (
    <section className="browser-card" data-testid="browser-off">
      <h2>Ask Wright to look something up</h2>
      <p>Nobody may use the browser for a task yet. You choose who may, and on which sites, in Team under Edit.</p>
      <div className="browser-acts">
        <Button variant="primary" onClick={() => go(memberBrowserHash("wright"))}>
          Let Wright use it
        </Button>
        <Button onClick={() => go("#/team")}>Choose in Team</Button>
      </div>
    </section>
  );
}

function Idle() {
  return (
    <section className="browser-card" data-testid="browser-idle">
      <h2>Ask Wright to look something up</h2>
      <p>Say in Chat what you want to know. Wright reads public pages for you, signed out. What it does shows here.</p>
      <div className="browser-acts">
        <Button
          variant="primary"
          onClick={() => {
            go("#/chat");
            requestComposerFocus("wright");
          }}
        >
          Ask in Chat
        </Button>
      </div>
    </section>
  );
}

export function TaskBody({ api }: { readonly api: StudioBridge }) {
  const { known, running, newest, name, error } = useBrowserNow(api);
  const { may, error: unread } = useAnyoneMay(api);
  const view = usePageView(readsText(running) ? undefined : running?.id);
  if (!known) {
    return error === undefined ? (
      <Loading text="Reading the browser's tasks…">
        <SkeletonLines count={3} />
      </Loading>
    ) : (
      <ReadSentence latest={error} step={{ action: "Read the browser's tasks", request: "GET /browser/tasks" }} down="The browser's tasks show here once the kernel is back.">
        {(sentence) => <p className="browser-quiet">The browser&apos;s tasks can&apos;t be shown. {sentence}</p>}
      </ReadSentence>
    );
  }
  if (view === "page") return <LivePage api={api} />;
  return (
    <>
      {running !== undefined || (api.ownTabs === undefined && newest !== undefined && may !== false) ? null : (
        <div className="browser-ways">
          {api.ownTabs === undefined ? null : <Yourself api={api} />}
          {may === undefined ? null : may === false ? <NobodyMay /> : <Idle />}
        </div>
      )}
      {running === undefined && may === undefined && unread !== undefined ? (
        <ReadSentence latest={unread} step={{ action: "Read who may browse", request: "GET /agents" }} down="Who may browse shows here once the kernel is back.">
          {(sentence) => <p className="browser-quiet">Who may browse can&apos;t be shown. {sentence}</p>}
        </ReadSentence>
      ) : newest === undefined && may === undefined ? (
        <Loading text="Reading who may browse…">
          <SkeletonLines count={3} />
        </Loading>
      ) : null}
      {newest === undefined ? null : <Task key={newest.id} api={api} task={newest} name={name} />}
    </>
  );
}

export const taskPart: BrowserPart = { shows: () => true, Component: TaskBody };
