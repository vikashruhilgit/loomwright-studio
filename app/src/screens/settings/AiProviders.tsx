// Settings › AI providers (D143 ruling 1, D201), built to `docs/design/mockups/ai-providers.html`: every AI Studio knows,
// what it can do here, who pays for it, and how to use Grok.
//
// - How Claude is paid for sits inside Claude's row, because it covers only Claude: a section of its own read as covering
//   every AI. Both choices are the same controls as before (`ProviderChoice`, `RunsProviderChoice`), opened by Change, and
//   stay mounted while closed so a half-typed field or a note is not lost. They need the kernel's settings only, so they
//   work while the look at this Mac is still running or failed.
// - Something wrong with the account opens the part that fixes it, since the band above points at it.
// - Studio takes no part in signing in to another AI (invariant 6): it shows a line to paste in the owner's Terminal.
// - No AI is turned on here. Which AI takes a step is chosen per project, on Loomwright's own terms.
import { type ReactNode, useId, useState } from "react";
import type { SignInRow, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { LAST_KNOWN } from "../../shell/last-known";
import { workspaceLink } from "../loomwright/route";
import {
  GROK_INSTALL,
  GROK_LOGIN,
  GROK_STEP_TOKENS,
  type OtherAi,
  type ProjectRouting,
  type ToolState,
  type Use,
  grokPaidBy,
  grokStepsDone,
  lookedText,
  mayWords,
  modelsLine,
  nothingRead,
  otherAis,
  payWords,
  projectLine,
  runsPay,
  sessionsPay,
  statusOf,
  stepsLine,
  stepsTaken,
  toolRow,
  toolState,
} from "./ai-providers-model";
import { AuthFacts, CommandLine, CommandsSection } from "./AuthSection";
import { API_KEY_PROVIDER, SETTINGS_TEST_IDS as IDS, type SettingsView, providerReady, safe } from "./model";
import { Skeleton, WarnGlyph } from "./parts";
import { ProviderChoice } from "./ProviderChoice";
import { RunsProviderChoice } from "./RunsProviderChoice";
import { type AiProviders, useAiProviders } from "./useAiProviders";

type Tone = "ok" | "attention" | "neutral";

const go = (hash: string): void => {
  window.location.hash = hash;
};

/** One AI: its name and state, what it can do, who pays, and its controls. `children` is what opens under it. */
function AiRow({ id, name, state, tone, can, paidBy, actions, children }: { readonly id: string; readonly name: string; readonly state: string; readonly tone: Tone; readonly can: ReactNode; readonly paidBy?: string; readonly actions?: ReactNode; readonly children?: ReactNode }) {
  const label = useId();
  return (
    <li className="settings-ai" aria-labelledby={label} data-testid={IDS.aiRow} data-ai={id}>
      <div className="settings-ai-head">
        <span className="settings-dot" data-tone={tone} aria-hidden="true" />
        <div className="settings-ai-text">
          <p className="settings-ai-name">
            <b id={label}>{name}</b>
            <span data-tone={tone} data-testid={IDS.aiState}>
              {state}
            </span>
          </p>
          <p className="settings-text">{can}</p>
          {paidBy === undefined ? null : (
            <p data-testid={IDS.aiPaidBy}>
              <span className="settings-ai-key">Paid by</span> {paidBy}
            </p>
          )}
        </div>
        <div className="settings-ai-do">{actions}</div>
      </div>
      {children}
    </li>
  );
}

function DetailsButton({ name, open, controls, onToggle }: { readonly name: string; readonly open: boolean; readonly controls: string; readonly onToggle: () => void }) {
  return (
    <Button size="row" variant="ghost" aria-expanded={open} aria-controls={controls} aria-label={`${open ? "Hide details" : "Details"}: ${name}`} data-testid={IDS.aiDetails} onClick={onToggle}>
      {open ? "Hide" : "Details"}
    </Button>
  );
}

function Facts({ id, rows }: { readonly id: string; readonly rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className="settings-kv settings-ai-well" id={id}>
      {rows.map(([term, value]) => (
        <div className="settings-row" key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---- Claude, with how it is paid for ----------------------------------------------------------------------------

function PayRow({ what, who, id, same, change, forced }: { readonly what: string; readonly who: string; readonly id: string; readonly same: boolean; readonly change: ReactNode; /** Something here needs the owner: shown open. */ readonly forced: boolean }) {
  const [chosen, setChosen] = useState<boolean | undefined>(undefined);
  const open = chosen ?? forced;
  const panel = useId();
  const words = payWords(id);
  return (
    <div className="settings-pay" data-testid={IDS.aiPayRow}>
      <div className="settings-pay-line">
        <div>
          <b>{what}</b>
          <p className="settings-text">{who}</p>
        </div>
        <div>
          <p>{same ? `${words.name} (same as Studio)` : words.name}</p>
          <p className="settings-text">{words.cost}</p>
        </div>
        {change === null ? null : (
          <Button size="row" aria-expanded={open} aria-controls={panel} aria-label={`${open ? "Close" : "Change"}: ${what}`} data-testid={IDS.aiPayChange} onClick={() => setChosen(!open)}>
            {open ? "Close" : "Change"}
          </Button>
        )}
      </div>
      <div id={panel} className="settings-pay-panel" hidden={!open}>
        {change}
      </div>
    </div>
  );
}

function ClaudeRow({ api, view, placeholder, now, offline, ai, onChanged }: Omit<AiProvidersPaneProps, "active"> & { readonly ai: AiProviders }) {
  // A subscription token that is missing or running out is fixed with the commands in Details; an API key in its own field.
  const health = view?.provider.health;
  const apiKey = view?.provider.id === API_KEY_PROVIDER;
  const wrong = health !== undefined && health.status !== "ok";
  const [chosen, setChosen] = useState<boolean | undefined>(undefined);
  const open = chosen ?? (wrong && !apiKey);
  const panel = useId();
  const cli = ai.detect.lastOk?.ai.find((a) => a.id === "claude");
  const inUse = ai.detect.lastOk?.in_use ?? view?.provider.id;
  const models = inUse === undefined || inUse === null ? undefined : ai.detect.lastOk?.models[inUse];
  const runs = view === undefined ? null : runsPay(view);
  const state = health === undefined ? "" : offline ? LAST_KNOWN : providerReady(health) ? "Ready" : "Needs you";
  return (
    <AiRow
      id="claude"
      name="Claude"
      state={state}
      tone={health === undefined || offline ? "neutral" : providerReady(health) ? "ok" : "attention"}
      can="Runs Wright, your crew, your playbooks, and every Loomwright step you haven't given to another AI."
      actions={view === undefined ? null : <DetailsButton name="Claude" open={open} controls={panel} onToggle={() => setChosen(!open)} />}
    >
      <section className="settings-ai-well" aria-labelledby={`${panel}-pay`} data-testid={IDS.aiPay}>
        <h3 className="settings-title" id={`${panel}-pay`}>
          How Claude is paid for
        </h3>
        <p className="settings-text">This is only about Claude. Other AIs use their own accounts, shown in their rows.</p>
        {view === undefined ? (
          placeholder
        ) : (
          <>
            <PayRow
              what="Studio's own sessions"
              who="Wright and your crew"
              id={sessionsPay(view)}
              same={false}
              forced={(wrong && apiKey) || (view.pendingProvider ?? null) !== null}
              change={view.providers.length === 0 ? null : <ProviderChoice api={api} view={view} offline={offline} onChanged={onChanged} />}
            />
            {runs === null ? null : (
              <PayRow what="Loomwright runs" who="Claude's part of each run" id={runs.id} same={runs.same} forced={view.runsProvider?.chosen !== view.runsProvider?.inUse} change={<RunsProviderChoice api={api} view={view} offline={offline} onChanged={onChanged} />} />
            )}
          </>
        )}
      </section>
      {view === undefined ? null : (
        <div className="settings-ai-well" id={panel} hidden={!open}>
          <AuthFacts view={view} now={now} offline={offline} />
          <dl className="settings-kv">
            {cli?.version == null ? null : (
              <div className="settings-row">
                <dt>Version</dt>
                <dd>{safe(cli.version)}</dd>
              </div>
            )}
            {models === undefined || models.rows.length === 0 ? null : (
              <div className="settings-row">
                <dt>Models</dt>
                <dd>{models.rows.map((m) => safe(m.display_name)).join(", ")}</dd>
              </div>
            )}
          </dl>
          <CommandsSection view={view} />
        </div>
      )}
    </AiRow>
  );
}

// ---- Grok, with the way to use it ----------------------------------------------------------------------------------

function GrokPath({ id, done, ai, offline }: { readonly id: string; readonly done: 0 | 1 | 2; readonly ai: AiProviders; readonly offline: boolean }) {
  const paste = (text: string, command: string): ReactNode => (
    <>
      <p>{text}</p>
      <CommandLine command={command} testId={IDS.aiCommand} />
      <Button size="row" loading={ai.looking} disabled={offline} onClick={ai.checkAgain}>
        I've done this, check again
      </Button>
    </>
  );
  // Projects where Grok is already allowed first: they are the shortest way to a first step.
  const picks = (ai.projects ?? [])
    .flatMap((p) => {
      const status = statusOf(p);
      return status === undefined ? [] : [{ id: p.id, name: p.name, may: mayWords(status, "grok", "Grok"), allowed: status.grants.includes("grok") }];
    })
    .sort((a, b) => Number(b.allowed) - Number(a.allowed));
  const steps: readonly { readonly title: string; readonly body: ReactNode }[] = [
    { title: "Install Grok", body: paste("Open Terminal, an app already on your Mac. Paste this line and press Return. It downloads xAI's own installer and runs it.", GROK_INSTALL) },
    { title: "Sign in with your own Grok account", body: paste("Open Terminal, paste this line and press Return. Terminal shows where to sign in, in your browser. Studio never asks for your password and never sees it.", GROK_LOGIN) },
    {
      title: "Choose a step for it",
      body: (
        <>
          <p>Open a project and set one step to Grok. A review step is the safest first try.</p>
          {picks.length === 0 ? <p className="settings-text">{ai.projects === undefined ? "Reading your projects…" : "No project's steps can be read yet. They show under “Which AI does each step” once they can."}</p> : null}
          {picks.map((p) => (
            <div className="settings-ai-pick" key={p.id}>
              <Button size="row" onClick={() => go(workspaceLink(p.id, "ai-routing"))}>
                {`Choose in ${p.name}`}
              </Button>
              <span className="settings-text">{p.may}</span>
            </div>
          ))}
        </>
      ),
    },
  ];
  return (
    <section className="settings-ai-well" id={id} aria-labelledby={`${id}-h`} data-testid={IDS.aiGrokPath}>
      <h3 className="settings-title" id={`${id}-h`}>
        Use Grok in a Loomwright run
      </h3>
      <p className="settings-text">{`Grok takes single steps of a run. It can't be a crew member.${done < 2 ? " Terminal is needed for one line at a time, and there is no way around it yet." : ""}`}</p>
      <ol className="settings-ai-steps">
        {steps.map((step, i) => (
          <li key={step.title} data-done={i < done ? "true" : undefined} aria-current={i === done ? "step" : undefined}>
            <p>
              <b>{step.title}</b>
              {i < done ? <span data-tone="ok">Done</span> : null}
            </p>
            {i === done ? step.body : null}
          </li>
        ))}
      </ol>
      <div className="settings-ai-cost">
        <h4>What a Grok step costs</h4>
        <p>{`Grok's part is paid by your Grok account. Each step uses ${GROK_STEP_TOKENS} before it reads anything. Saving a step sends Grok one short test message too.`}</p>
        <p>The run around it stays on Claude, and Claude's part is paid as set in Claude's row.</p>
        <h4>If Grok can't do a step</h4>
        <p>Claude does it instead, unless you chose to stop. There is one exception: if Grok fails while writing code, that step stops after a second try.</p>
      </div>
    </section>
  );
}

const STATE_WORDS: Readonly<Record<ToolState, { readonly text: string; readonly tone: Tone }>> = {
  absent: { text: "Not installed", tone: "neutral" },
  signed_out: { text: "Not signed in", tone: "attention" },
  signed_in: { text: "Signed in", tone: "ok" },
  unknown: { text: "Installed, sign-in not known", tone: "neutral" },
  unread: { text: "Not known", tone: "neutral" },
};

const NO_ANSWER = "It gave no answer Studio could use. You may be offline. Your projects' choices haven't changed.";

function GrokRow({ row, version, ai, offline }: { readonly row: SignInRow | undefined; readonly version: string | null; readonly ai: AiProviders; readonly offline: boolean }) {
  const [path, setPath] = useState(false);
  const [details, setDetails] = useState(false);
  const panel = useId();
  const state = toolState(row);
  const uses: Use = stepsTaken("grok", ai.projects ?? []);
  const stuck = state === "unknown" || state === "unread";
  const words = STATE_WORDS[state];
  const text = state === "signed_in" ? (uses.steps > 0 ? "Signed in, in use" : ai.projects === undefined ? "Signed in" : "Signed in, not used yet") : words.text;
  const can =
    state === "signed_in" ? stepsLine(uses) : state === "signed_out" ? "Could take single steps of a Loomwright run once you sign in." : state === "absent" ? "Could take single steps of a Loomwright run, once installed and signed in." : NO_ANSWER;
  return (
    <AiRow
      id="grok"
      name="Grok"
      state={text}
      tone={offline ? "neutral" : words.tone}
      can={can}
      paidBy={grokPaidBy(state, row?.via ?? null)}
      actions={
        <>
          {stuck ? (
            <Button size="row" loading={ai.looking} disabled={offline} onClick={ai.checkAgain}>
              Check again
            </Button>
          ) : (
            <Button size="row" variant={state === "signed_in" && uses.steps === 0 && !path ? "primary" : "secondary"} aria-expanded={path} aria-controls={`${panel}-path`} aria-label={path ? "Close: Use Grok" : undefined} data-testid={IDS.aiUseGrok} onClick={() => setPath(!path)}>
              {path ? "Close" : "Use Grok"}
            </Button>
          )}
          {state === "absent" ? null : <DetailsButton name="Grok" open={details} controls={panel} onToggle={() => setDetails(!details)} />}
        </>
      }
    >
      {path && !stuck ? <GrokPath id={`${panel}-path`} done={grokStepsDone(state)} ai={ai} offline={offline} /> : null}
      {details && state !== "absent" ? (
        <Facts
          id={panel}
          rows={[
            ...(version === null ? [] : [["Version", version] as const]),
            ["Account", state === "signed_in" ? (row?.via === "account" ? "The grok.com account it is signed in with. Which plan isn't known." : row?.via === "api_key" ? "An xAI API key" : "Signed in. Which account isn't known.") : state === "signed_out" ? "Signed out" : "Not known this time"],
            // Grok's own order: an active sign-in first, the key only without one (its guide, "Auth Precedence").
            ...(state === "signed_out" ? [["If you set an xAI API key", "Grok would use the key, because it isn't signed in"] as const] : state === "signed_in" && row?.via === "account" ? [["If you also set an xAI API key", "Not used while Grok is signed in. The sign-in comes first."] as const] : []),
            ["Models", state === "signed_out" ? "Shown once you sign in" : modelsLine(row?.models ?? null)],
          ]}
        />
      ) : null}
    </AiRow>
  );
}

// ---- Cursor and the rest ---------------------------------------------------------------------------------------------

function CursorRow({ row, version }: { readonly row: SignInRow | undefined; readonly version: string | null }) {
  const [details, setDetails] = useState(false);
  const panel = useId();
  const state = toolState(row);
  if (state === "absent") return null;
  const words = STATE_WORDS[state];
  return (
    <AiRow
      id="cursor-agent"
      name="Cursor"
      state={words.text}
      // Signed in is no more than that here: whether a run can use it is Loomwright's to say, so no green light.
      tone="neutral"
      can={state === "signed_in" || state === "signed_out" ? "Whether a Loomwright run can use its sign-in isn't known yet. Loomwright has to report that, so there is nothing for you to do." : NO_ANSWER}
      paidBy="Its own Cursor sign-in, never your Claude account. Studio can't see which plan."
      actions={<DetailsButton name="Cursor" open={details} controls={panel} onToggle={() => setDetails(!details)} />}
    >
      {details ? (
        <Facts
          id={panel}
          rows={[
            ...(version === null ? [] : [["Version", version] as const]),
            ["Account", state === "signed_in" ? "Cursor says it is signed in. Which plan isn't known." : state === "signed_out" ? "Signed out" : "Not known this time"],
            ["Models", state === "signed_out" ? "Shown once you sign in" : modelsLine(row?.models ?? null)],
          ]}
        />
      ) : null}
    </AiRow>
  );
}

function Absent({ rows }: { readonly rows: readonly OtherAi[] }) {
  if (rows.length === 0) return null;
  return (
    <li className="settings-ai" data-testid={IDS.aiAbsent}>
      <details>
        <summary>
          <b>Not on this Mac</b>
          <span className="settings-text">{rows.map((r) => r.name).join(", ")}</span>
        </summary>
        <p className="settings-text">Each would use its own account, never your Claude one.</p>
        <dl className="settings-kv">
          {rows.map((r) => (
            <div className="settings-row" key={r.id}>
              <dt>{r.name}</dt>
              <dd>{r.text}</dd>
            </div>
          ))}
        </dl>
      </details>
    </li>
  );
}

// ---- Which AI does each step --------------------------------------------------------------------------------------------

function Projects({ ai }: { readonly ai: AiProviders }) {
  const { projects } = ai;
  const shown = (projects ?? []).filter((p) => p.view?.state === "available");
  const reading = (projects ?? []).filter((p) => p.view === undefined || p.view.state === "reading");
  const none = (projects ?? []).filter((p): p is ProjectRouting & { readonly view: { readonly state: "absent"; readonly why: string } } => p.view?.state === "absent");
  let note: string | undefined;
  if (projects === undefined) note = ai.projectsFailed ? "Your projects couldn't be read. Press Check again." : "Reading your projects…";
  else if (projects.length === 0) note = "You have no saved projects yet. Add one under Workspaces.";
  else if (reading.length > 0) note = `Reading ${reading.map((p) => p.name).join(", ")}…`;
  return (
    <section className="settings-blk" aria-labelledby="settings-h-ai-steps" data-testid={IDS.aiProjects}>
      <h2 className="settings-title" id="settings-h-ai-steps">
        Which AI does each step
      </h2>
      <p className="settings-text">You choose this for each project. An AI only works where you allow it.</p>
      {shown.length === 0 ? null : (
        <ul className="settings-box" aria-labelledby="settings-h-ai-steps">
          {shown.map((p) => {
            const status = statusOf(p);
            return status === undefined ? null : (
              <li key={p.id} data-testid={IDS.aiProject}>
                <span className="settings-ttext">
                  <b>{p.name}</b>
                  <span className="settings-text">{projectLine(status)}</span>
                </span>
                <Button size="row" aria-label={`Open AI for each step: ${p.name}`} onClick={() => go(workspaceLink(p.id, "ai-routing"))}>
                  Open AI for each step
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {note === undefined ? null : (
        <p className="settings-text" role="status">
          {note}
        </p>
      )}
      {none.length === 0 ? null : (
        <details className="settings-ai-none">
          <summary>{none.length === 1 ? "1 project can't show its steps" : `${none.length} projects can't show their steps`}</summary>
          <ul>
            {none.map((p) => (
              <li key={p.id}>{`${p.name}: ${safe(p.view.why)}`}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

// ---- The page -------------------------------------------------------------------------------------------------------------

export interface AiProvidersPaneProps {
  readonly api: StudioBridge;
  readonly view: SettingsView | undefined;
  /** What to draw for Claude's payment while there is no view: the skeleton, the failure card or "Status unknown". */
  readonly placeholder: ReactNode;
  readonly now: Date;
  readonly offline: boolean;
  /** This pane is the one on screen: only then are the AIs asked. */
  readonly active: boolean;
  readonly onChanged: () => void;
}

export function AiProvidersPane({ api, view, placeholder, now, offline, active, onChanged }: AiProvidersPaneProps) {
  const ai = useAiProviders(api, active, offline);
  const answer = ai.signIns.lastOk;
  const latest = ai.signIns.latest;
  const failed = (latest !== undefined && latest.kind !== "ok") || (answer !== undefined && nothingRead(answer));
  const readable = answer !== undefined && !nothingRead(answer);
  const others = otherAis(ai.detect.lastOk);
  const version = (id: string): string | null => {
    const v = ai.detect.lastOk?.ai.find((a) => a.id === id)?.version;
    return v === null || v === undefined ? null : safe(v);
  };
  const cursor = toolRow(answer, "cursor-agent");
  const cursorAbsent: readonly OtherAi[] = readable && toolState(cursor) === "absent" ? [{ id: "cursor-agent", name: "Cursor", version: null, text: "No need to install it yet: whether its sign-in reaches a Loomwright run isn't known." }] : [];
  const when = ai.looking ? "Looking for AIs on this Mac…" : failed ? (readable ? `Last look failed. ${lookedText(answer?.checked_at, now)}` : "Last look failed") : lookedText(answer?.checked_at, now);
  return (
    <>
      <section className="settings-blk" aria-labelledby="settings-h-ai" data-testid={IDS.ai}>
        <div className="settings-ai-title">
          <h2 className="settings-title" id="settings-h-ai">
            AIs on this Mac
          </h2>
          <span className="settings-cap" role="status" data-testid={IDS.aiChecked}>
            {offline && answer !== undefined ? `${when} (${LAST_KNOWN})` : when}
          </span>
          <Button size="row" loading={ai.looking} disabled={offline} title={offline ? "Needs the kernel" : undefined} data-testid={IDS.aiCheck} onClick={ai.checkAgain}>
            Check again
          </Button>
        </div>
        <ul className="settings-box settings-ais" aria-labelledby="settings-h-ai">
          <ClaudeRow api={api} view={view} placeholder={placeholder} now={now} offline={offline} ai={ai} onChanged={onChanged} />
          {readable ? (
            <>
              <GrokRow row={toolRow(answer, "grok")} version={version("grok")} ai={ai} offline={offline} />
              <CursorRow row={cursor} version={version("cursor-agent")} />
            </>
          ) : failed && !ai.looking ? (
            <li className="settings-ai" data-testid={IDS.aiFailed}>
              <div className="settings-ai-head">
                <WarnGlyph />
                <div className="settings-ai-text">
                  <b>Can't tell whether Grok and Cursor are signed in</b>
                  <p className="settings-text">Your Mac gave no answer Studio could use. This doesn't mean they are missing. Runs and crew go on as before.</p>
                </div>
              </div>
            </li>
          ) : offline ? (
            <li className="settings-ai settings-text">Studio can't look for other AIs until the kernel answers.</li>
          ) : (
            <li className="settings-ai">
              <Skeleton testId={IDS.aiLooking} what="Grok and Cursor" rows={2} />
            </li>
          )}
          {others?.here.map((a) => (
            <AiRow key={a.id} id={a.id} name={a.name} state={a.version === null ? "Installed" : `Installed, ${a.version}`} tone="neutral" can={a.text} paidBy="Its own account, never your Claude one." />
          ))}
          <Absent rows={[...cursorAbsent, ...(others?.absent ?? [])]} />
        </ul>
        <p className="settings-text">Wright and your crew always run on Claude, because Studio's approvals and limits work only there. That is why Grok isn't in a crew member's Model menu.</p>
      </section>
      <Projects ai={ai} />
    </>
  );
}
