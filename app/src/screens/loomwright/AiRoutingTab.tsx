// D147: a project's AI routing tab, read only. Which AI runs each step of this project's runs, and why, as the active
// Loomwright answers it (`GET /loomwright/workspaces/:id/ai-routing`, its cockpit report `routing-status`), with the
// providers this Mac has (`GET /detect`, presence only, never a secret's value). Loomwright owns every seat, provider,
// default and grant (invariant 1); this tab only says them in words, grouped by stage. Choosing an AI, allowing a
// provider and removing one come in the next step, through Loomwright's own setup actions. An install that doesn't
// report routing shows why, and nothing else. Every kernel string renders as React text only.
import type { DetectResponse, RoutingSeat, RoutingStatus, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { safe } from "../settings/model";
import { readAiRouting, readDetect, replyProblem, usePolledRead } from "./cockpit-api";
import { Note, SettingList, SettingPanel, SettingRow } from "./parts";
import type { TabProps } from "./ProjectTabs";
import { SEAT_WORDS, onUnavailableWords, providerLines, routingSummary, runsOn, stageSummary, stagesOf, whyOf } from "./ai-routing-model";
import { workspaceLink } from "./route";
import type { ProviderLine } from "./ai-routing-model";

function ProviderRow({ line }: { readonly line: ProviderLine }) {
  const mac = line.installed === null ? "Not checked" : line.version === null ? "Installed" : `Installed · ${safe(line.version)}`;
  const login = line.login === "logged_in" ? "Logged in" : line.login === "not_logged_in" ? "Not logged in" : line.login === "unknown" ? "Login unknown" : null;
  return (
    <li className="loomwright-routing-provider" data-testid={`loomwright-routing-provider-${line.id}`} data-allowed={line.allowed} data-installed={String(line.installed)}>
      <span className="loomwright-routing-provider-name">{line.name}</span>
      <span className="loomwright-quiet">{login === null ? mac : `${mac} · ${login}`}</span>
      <span className="loomwright-routing-provider-grant">
        {line.allowed === "always" ? (
          <Badge tone="neutral">Always allowed</Badge>
        ) : line.allowed === "read" ? (
          <Badge tone="accent">{line.writes.length > 0 ? "Allowed · may edit code" : "Allowed to read this repo"}</Badge>
        ) : (
          <span className="loomwright-quiet">{line.requested ? "Asked for, not allowed" : "Not allowed"}</span>
        )}
      </span>
    </li>
  );
}

function Providers({ status, detect, detectProblem }: { readonly status: RoutingStatus; readonly detect: DetectResponse | undefined; readonly detectProblem: string | null }) {
  const lines = providerLines(status, detect);
  // Only what applies: a provider this Mac doesn't have and this repo doesn't name is one quiet line, not a row.
  const shown = lines.filter((l) => l.installed !== false || l.allowed !== "none" || l.requested);
  const absent = lines.filter((l) => !shown.includes(l));
  return (
    <SettingPanel title="Providers on this Mac" note="What this Mac has, and what this repo may send to" testId="loomwright-routing-providers">
      <ul className="loomwright-routing-providers" aria-label="Providers">
        {shown.map((l) => (
          <ProviderRow key={l.id} line={l} />
        ))}
      </ul>
      {absent.length === 0 ? null : <Note testId="loomwright-routing-providers-absent">{`Not on this Mac: ${absent.map((l) => l.name).join(", ")}.`}</Note>}
      {detectProblem === null ? null : <Note testId="loomwright-routing-detect-problem">{`This Mac's providers can't be read: ${detectProblem}.`}</Note>}
    </SettingPanel>
  );
}

function StepRow({ seat }: { readonly seat: RoutingSeat }) {
  const why = whyOf(seat);
  const words = Object.hasOwn(SEAT_WORDS, seat.id) ? (SEAT_WORDS[seat.id] as string) : seat.id.replace(/_/g, " ");
  return (
    <li className="loomwright-routing-step" data-testid={`loomwright-routing-step-${seat.id}`} data-provider={seat.provider ?? "none"} data-tone={why.tone} title={`Loomwright step: ${seat.id}`}>
      <span className="loomwright-routing-step-what">
        <span>{words}</span>
        {seat.kind === "write" ? <Badge tone="attention">Edits code</Badge> : null}
      </span>
      <span className="loomwright-routing-step-on">{runsOn(seat)}</span>
      <span className="loomwright-routing-step-why">{why.text}</span>
    </li>
  );
}

function Routing({ status, refresh }: { readonly status: RoutingStatus; readonly refresh: () => void }) {
  const unavailable = onUnavailableWords(status.on_unavailable);
  return (
    <>
      {stagesOf(status).map(({ stage, seats }) => (
        <SettingPanel key={stage.id} title={stage.title} note={`${stage.when} · ${stageSummary(seats)}`} testId={`loomwright-routing-stage-${stage.id}`}>
          <ul className="loomwright-routing-steps" aria-label={`${stage.title} steps`}>
            {seats.map((s) => (
              <StepRow key={s.id} seat={s} />
            ))}
          </ul>
        </SettingPanel>
      ))}
      <SettingList title="When the chosen AI can't run" testId="loomwright-routing-unavailable">
        <SettingRow
          title="If a step's AI isn't installed"
          testId="loomwright-routing-unavailable-row"
          data={{ "data-value": status.on_unavailable ?? "default" }}
          status={
            <p className="loomwright-setting-now" data-testid="loomwright-routing-unavailable-now">
              {unavailable.set ? `${unavailable.text}. Set for this project.` : `${unavailable.text}. Nothing is set, so this is Loomwright's default.`}
            </p>
          }
          about={
            <p>
              {"Use Claude instead: the step runs on Claude, and the run goes on. Stop the step and tell me (Strict): the step stops and the run asks you, so nothing runs on an AI you didn't choose. Either way, a provider this repo hasn't allowed is never sent anything; that step always uses Claude."}
            </p>
          }
        />
      </SettingList>
      <p className="loomwright-routing-foot">
        <span className="loomwright-quiet" data-testid="loomwright-routing-readonly">
          {"View only for now: choosing an AI for a step, and allowing or removing a provider, come in the next Studio update."}
        </span>
        <button type="button" className="loomwright-inline-action" onClick={refresh} data-testid="loomwright-routing-refresh">
          Read it again
        </button>
      </p>
    </>
  );
}

/** D147: Run settings' one row for the routing: its answer in a line, and the way to the tab. */
export function AiRoutingSummaryRow({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const { read } = usePolledRead(`ai-routing:${workspace}`, () => readAiRouting(api, workspace), (r) => r.routing.state === "reading", pollMs);
  const routing = read.lastOk?.routing;
  const text =
    routing === undefined ? "Reading…" : routing.state === "available" ? routingSummary(routing.status) : routing.state === "reading" ? "Asking Loomwright…" : "Not reported by this Loomwright";
  return (
    <SettingRow
      title="AI routing"
      testId="loomwright-settings-routing-row"
      state={routing?.state ?? "loading"}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-settings-routing-now">
          {text}
        </p>
      }
      control={
        <a className="loomwright-link" href={workspaceLink(workspace, "ai-routing")} data-testid="loomwright-settings-routing-open">
          See each step
        </a>
      }
    />
  );
}

export function AiRoutingTab({ api, workspace, pollMs }: TabProps) {
  return <AiRoutingView key={workspace} api={api} workspace={workspace} pollMs={pollMs} />;
}

function AiRoutingView({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const polled = usePolledRead(`ai-routing:${workspace}`, () => readAiRouting(api, workspace), (r) => r.routing.state === "reading", pollMs);
  const detected = usePolledRead("detect", () => readDetect(api), () => false, pollMs);
  const { read, reload } = polled;
  const routing = read.lastOk?.routing;
  const detect = detected.read.lastOk;
  const detectLatest = detected.read.latest;
  const detectProblem = detect === undefined && detectLatest !== undefined && detectLatest.kind !== "ok" ? replyProblem("GET /detect", detectLatest) : null;
  const refresh = (): void => void readAiRouting(api, workspace, true).then(() => reload());
  const intro = (
    <p className="loomwright-routing-intro" data-testid="loomwright-routing-intro">
      {routing?.state === "available" && routing.status.repo !== null ? <span className="loomwright-routing-repo">{routing.status.repo}</span> : null}
      {"Which AI runs each step of this project's runs, and why. Claude runs every step unless this project chooses otherwise."}
    </p>
  );
  let body;
  if (routing === undefined) {
    const latest = read.latest;
    body = <Note testId="loomwright-routing-state">{latest === undefined || latest.kind === "ok" ? "Reading this project's AI routing…" : `The AI routing can't be read: ${replyProblem("GET /loomwright/workspaces/:id/ai-routing", latest)}.`}</Note>;
  } else if (routing.state === "reading") {
    body = <Note testId="loomwright-routing-state">Asking Loomwright which AI runs each step…</Note>;
  } else if (routing.state === "absent") {
    body = (
      <p className="loomwright-note" data-testid="loomwright-routing-absent">
        <span data-testid="loomwright-routing-why">{safe(routing.why)}</span>{" "}
        <button type="button" className="loomwright-inline-action" onClick={refresh} data-testid="loomwright-routing-absent-refresh">
          Read it again
        </button>
      </p>
    );
  } else {
    body = (
      <>
        <Providers status={routing.status} detect={detect} detectProblem={detectProblem} />
        <Routing status={routing.status} refresh={refresh} />
      </>
    );
  }
  return (
    <div className="loomwright-area loomwright-settings loomwright-routing" data-testid="loomwright-ai-routing" data-state={routing?.state ?? "loading"}>
      {intro}
      {body}
    </div>
  );
}
