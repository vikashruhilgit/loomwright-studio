// Team's view (phase 5 item 14): the roster as agent cards (Wright first, the whale),
// a 320px inspector (`--inspector-width`) that shows and edits one agent
// through the owner's routes, the New crew member charter form, and ⌘K
// commands for every Team action. hk-1 adds the usage state on each card,
// Archive and Restore in the inspector, and a "Show archived" toggle that
// reads `GET /agents?archived=1` (the `archivedAgents` resource) instead.
//
// Data comes only from the live store (`useResource`: REST plus the one event
// feed), per crew member `GET /agents/:id` (not a store resource: fetched
// here, and again when an `agent_*` event arrives), and `GET /connectors` for
// the inspector's Connectors row (fetched on mount, and again when a
// `connector_status` event arrives). Wright has no detail route
// (`GET /agents/wright` answers `409 reserved`), so it is never requested.
// Every write goes through `./actions.ts`; its result reaches the cards through
// the feed, never a local edit of the roster.
//
// Contract gaps (no kernel or contract change here; Subtask 2 records them in
// the evidence README): `RosterEntry` has no role or current task, so a crew
// member's role is its charter persona from `GET /agents/:id` and the task is
// its running brain message on a live session (`GET /sessions`); no route reports Wright's effort or delegation
// depth; and `AgentCard` needs a numeric limit and has no sessions or status
// slot, so the card is composed here from `CardGrid` and the `card-*` classes.
import { type KeyboardEvent, type Ref, useCallback, useEffect, useId, useRef, useState } from "react";
import type { RosterEntry, StudioBridge, UsageWindow, WrightSetField } from "../../api/contract";
import { commandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Avatar } from "../../components/Avatar/Avatar";
import type { AvatarState } from "../../components/Avatar/Avatar";
import { Button } from "../../components/Button/Button";
import { BUDGET_ATTENTION_PERCENT, CardGrid, budgetPercent, formatTokens } from "../../components/Card/Card";
import { Dialog } from "../../components/Dialog/Dialog";
import { TextField } from "../../components/Input/Input";
import { StatusDot } from "../../components/StatusDot/StatusDot";
import { Badge } from "../../components/Badge/Badge";
import { UsageBadge, isUsage, windowText } from "../../components/UsageBadge";
import type { StatusState } from "../../components/StatusDot/StatusDot";
import { useLiveStore, useResource, useRosterEventId } from "../../store/react";
import type { ResourceError } from "../../store/store";
import { REFETCH_THROTTLE_MS } from "../../store/store";
import { focusLost } from "../chat/model";
import { fetchAgentDetail, fetchConnectors, renameAgent, turnAgent } from "./actions";
import { type GithubLevels, useTeamCommands } from "./commands";
import { type GithubLevel, changeGithubGrant, githubLevel } from "./Connectors";
import { type AvatarLook, type DetailState, Inspector, type WrightSetValues } from "./Inspector";
import {
  type ConnectorsState,
  TASK_LOADING,
  TASK_UNAVAILABLE,
  type TaskLine,
  acceptedSettings,
  agentSessionsText,
  crewIds,
  isWright,
  orderRoster,
  roleOf,
  rosterModel,
  settingsRead,
  memberIdFromHash,
  sharedNames,
  taskLineFor,
  threadHash,
  tokensLimitWords,
} from "./model";
import { NewCrewMember } from "./NewCrewMember";
import "./team.css";
import { navigation, useGoneAfterReturn, useKept, usePlaceName } from "../../shell/navigation";

// ---- Details -----------------------------------------------------------------------------

/**
 * Each crew member's `GET /agents/:id`, fetched when the crew changes and
 * again when a roster event arrives: trailing, `REFETCH_THROTTLE_MS` after the
 * last such event, so the feed's replay burst on subscribe is one round. An answer older than the
 * latest request for that id is dropped. Wright is never in `ids`.
 */
function useAgentDetails(api: StudioBridge, ids: readonly string[], eventId: number): ReadonlyMap<string, DetailState> {
  const [details, setDetails] = useState<ReadonlyMap<string, DetailState>>(() => new Map());
  const generation = useRef(new Map<string, number>());
  const idsKey = ids.join("\n");
  const latestIds = useRef(ids);
  latestIds.current = ids;

  const fetchAll = useCallback(
    (list: readonly string[]) => {
      for (const id of list) {
        const mine = (generation.current.get(id) ?? 0) + 1;
        generation.current.set(id, mine);
        void fetchAgentDetail(api, id).then((outcome) => {
          if (generation.current.get(id) !== mine) return;
          setDetails((prev) => new Map(prev).set(id, outcome.ok ? { status: "ok", detail: outcome.body } : { status: "error", message: outcome.message }));
        });
      }
    },
    [api],
  );

  useEffect(() => {
    const list = idsKey === "" ? [] : idsKey.split("\n");
    setDetails((prev) => new Map(list.map((id) => [id, prev.get(id) ?? { status: "loading" }])));
    fetchAll(list);
    return () => {
      // Answers for this round are dropped once the crew changes or the screen unmounts.
      for (const id of list) generation.current.set(id, (generation.current.get(id) ?? 0) + 1);
    };
  }, [idsKey, fetchAll]);

  useEffect(() => {
    if (eventId === 0) return;
    const timer = window.setTimeout(() => fetchAll(latestIds.current), REFETCH_THROTTLE_MS);
    return () => window.clearTimeout(timer);
  }, [eventId, fetchAll]);

  return details;
}

/** Each crew member's GitHub level, read from its accepted detail; a member whose detail is loading, refused or unreadable is unknown (absent). Wright is never in it. */
function githubLevels(roster: readonly RosterEntry[], details: ReadonlyMap<string, DetailState>): GithubLevels {
  const levels = new Map<string, GithubLevel | undefined>();
  for (const agent of roster) {
    if (isWright(agent)) continue;
    const detail = details.get(agent.id);
    levels.set(agent.id, detail?.status === "ok" ? githubLevel(acceptedSettings(detail.detail), agent) : undefined);
  }
  return levels;
}

/** The id of the newest `connector_status` event in the feed, 0 when none. */
function useConnectorEventId(api: StudioBridge): number {
  const { eventLog } = useLiveStore(api);
  for (let i = eventLog.length - 1; i >= 0; i -= 1) {
    const e = eventLog[i];
    if (e !== undefined && e.kind === "connector_status") return e.id;
  }
  return 0;
}

/**
 * `GET /connectors`, fetched on mount and again when a `connector_status` event
 * arrives (trailing, `REFETCH_THROTTLE_MS` after the last one). A failed read is
 * `error` ("state unknown"), never "not connected"; a refetch keeps the last
 * answer until the next one lands. An answer older than the latest request is dropped.
 */
function useConnectors(api: StudioBridge, eventId: number): ConnectorsState {
  const [state, setState] = useState<ConnectorsState>({ status: "loading" });
  const generation = useRef(0);

  const fetchOnce = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    void fetchConnectors(api).then((outcome) => {
      if (generation.current !== mine) return;
      setState(outcome.ok ? { status: "ok", connectors: outcome.body } : { status: "error" });
    });
  }, [api]);

  useEffect(() => {
    fetchOnce();
    return () => {
      // The answer in flight is dropped once the screen unmounts.
      generation.current += 1;
    };
  }, [fetchOnce]);

  useEffect(() => {
    if (eventId === 0) return;
    const timer = window.setTimeout(fetchOnce, REFETCH_THROTTLE_MS);
    return () => window.clearTimeout(timer);
  }, [eventId, fetchOnce]);

  return state;
}

// ---- The card ----------------------------------------------------------------------------

// `unknown` (approvals, messages or sessions not read) has no dot: no state is claimed. Its avatar keeps the
// neutral pose, and the avatar's label carries the task line's words. `AvatarState` has no unknown
// state, so that label still reads "idle" before them (contract gap 6 in the evidence README).
const DOT_STATE: Readonly<Record<TaskLine["state"], StatusState | undefined>> = { waiting: "waiting", working: "working", idle: "idle", unknown: undefined };
const AVATAR_STATE: Readonly<Record<TaskLine["state"], AvatarState>> = { waiting: "waiting", working: "working", idle: "idle", unknown: "idle" };

/** An agent's avatar, from its task line: the card and the inspector header show the same one. */
function avatarFor(agent: RosterEntry, task: TaskLine): AvatarLook {
  return { state: agent.status === "off" ? "idle" : AVATAR_STATE[task.state], action: task.state === "unknown" ? task.text : undefined };
}

/** Today's tokens against the daily limit, "no limit" when it is unset, or "limit unknown" when the settings file did not read ok. */
function budgetText(agent: RosterEntry): string {
  if (agent.tokens_per_day === null) return `${formatTokens(agent.tokens_today)} today · ${tokensLimitWords(agent)}`;
  return `${formatTokens(agent.tokens_today)} of ${formatTokens(agent.tokens_per_day)} today`;
}

interface TeamCardProps {
  readonly agent: RosterEntry;
  /** Undefined while a crew member's detail loads. */
  readonly role: string | undefined;
  readonly task: TaskLine;
  /** The agent's name collides with another's: the card shows its id under the name. */
  readonly idShown: boolean;
  readonly selected: boolean;
  readonly onOpen: () => void;
  readonly cardRef: Ref<HTMLDivElement>;
  /** hk-1: the window the usage state reads against, for its tooltip. */
  readonly usageWindow?: UsageWindow | undefined;
}

/**
 * One agent: avatar, name, role (two-line clamp, full text as the card's
 * tooltip), the task line, then the budget block pinned to the bottom (the
 * meter is the only divider), sessions against sessions at once, and status.
 * The whole card is the one action: Enter, Space or a click opens it.
 */
/**
 * D115: the card's flag when the member reaches folders its charter doesn't list (a Manager slot, sessions started
 * there), from the roster's `workspace_mismatches`; nothing at 0, unknown (`null`) or from a kernel before D115.
 */
export function reachText(agent: RosterEntry): string | undefined {
  const n = agent.workspace_mismatches;
  if (typeof n !== "number" || n <= 0) return undefined;
  return n === 1 ? "Works in 1 folder its charter doesn't list" : `Works in ${n} folders its charter doesn't list`;
}

function TeamCard({ agent, role, task, idShown, selected, onOpen, cardRef, usageWindow }: TeamCardProps) {
  const id = useId();
  const limited = agent.tokens_per_day !== null;
  const percent = limited ? budgetPercent(agent.tokens_today, agent.tokens_per_day ?? 0) : 0;
  const dot = DOT_STATE[task.state];
  const avatar = avatarFor(agent, task);
  const reach = reachText(agent);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen();
    }
  };
  return (
    <div
      ref={cardRef}
      className={selected ? "card team-card selected" : "card team-card"}
      data-kind="agent"
      data-agent-id={agent.id}
      data-testid="team-card"
      role="button"
      tabIndex={0}
      aria-current={selected ? "true" : undefined}
      aria-labelledby={`${id}-name`}
      aria-describedby={`${idShown ? `${id}-agent-id ` : ""}${id}-role ${id}-task ${id}-budget ${id}-sessions ${id}-status${isUsage(agent.usage) ? ` ${id}-usage` : ""}${reach === undefined ? "" : ` ${id}-reach`}`}
      title={role}
      onClick={onOpen}
      onKeyDown={onKeyDown}
    >
      <div className="card-head">
        <span className="card-avatar">
          <Avatar
            agent={{ id: agent.id, name: agent.display_name, shape: agent.avatar.shape, hue: agent.avatar.hue }}
            state={avatar.state}
            size={36}
            action={avatar.action}
            live={agent.status !== "off"}
          />
        </span>
        <div className="card-heading">
          <div className="card-name" id={`${id}-name`} title={agent.id}>
            {agent.display_name}
          </div>
          {idShown ? <div className="card-id" id={`${id}-agent-id`} data-testid="team-card-id">{agent.id}</div> : null}
          <div className="card-role" id={`${id}-role`} data-testid="team-card-role">
            {role ?? ""}
          </div>
        </div>
      </div>
      <div className="card-task-line">
        <span className="card-task-dot">{dot === undefined ? null : <StatusDot state={dot} hideLabel />}</span>
        <span
          className="card-task"
          id={`${id}-task`}
          data-idle={task.state === "idle" ? "true" : undefined}
          data-unknown={task.state === "unknown" ? "true" : undefined}
          title={task.text}
          data-testid="team-card-task"
        >
          {task.text}
        </span>
      </div>
      <div className="card-budget">
        <span className="card-meter" data-level={percent >= BUDGET_ATTENTION_PERCENT ? "high" : "normal"} aria-hidden="true">
          <span className="card-meter-fill" style={{ width: `${percent}%` }} />
        </span>
        <div className="card-meta">
          <span className="card-meta-label" id={`${id}-budget`} data-testid="team-card-budget">
            {budgetText(agent)}
          </span>
          <span className="card-meta-model">{agent.model ?? `model ${rosterModel(agent)}`}</span>
        </div>
        <div className="card-meta">
          <span className="card-meta-label" id={`${id}-sessions`} data-testid="team-card-sessions">
            {agentSessionsText(agent)}
          </span>
          <span className="team-card-status" id={`${id}-status`} data-status={agent.status} data-testid="team-card-status">
            {agent.status}
          </span>
        </div>
        {isUsage(agent.usage) ? (
          <div className="card-meta" id={`${id}-usage`}>
            <UsageBadge usage={agent.usage} window={usageWindow} testId="team-card-usage" />
          </div>
        ) : null}
        {reach === undefined ? null : (
          <div className="card-meta" id={`${id}-reach`} data-testid="team-card-reach">
            <Badge tone="attention">{reach}</Badge>
          </div>
        )}
      </div>
    </div>
  );
}

// ---- Rename --------------------------------------------------------------------------------

function RenameDialog({ api, agent, onClose }: { readonly api: StudioBridge; readonly agent: RosterEntry; readonly onClose: () => void }) {
  const [name, setName] = useState(agent.display_name);
  const [error, setError] = useState<string | undefined>(undefined);
  const busy = useRef(false);
  const submit = async () => {
    if (busy.current) return;
    busy.current = true;
    setError(undefined);
    try {
      const outcome = await renameAgent(api, agent.id, name);
      if (outcome.ok) onClose();
      else setError(outcome.message);
    } finally {
      busy.current = false;
    }
  };
  return (
    <Dialog
      kind="decision"
      title={`Rename ${agent.display_name}`}
      description="The new name is used in chat, the menu bar and the handoff notes. Memory files keep their folder."
      action={{ label: "Rename", onAction: () => void submit(), kbd: "⏎", keyshortcuts: "Enter" }}
      onCancel={onClose}
    >
      <TextField
        label="Name"
        value={name}
        error={error}
        autoComplete="off"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
    </Dialog>
  );
}

// ---- The screen ------------------------------------------------------------------------------

function errorText(error: ResourceError): string {
  if (error.kind === "refused") return typeof error.body.message === "string" ? `${error.body.error}: ${error.body.message}` : error.body.error;
  if (error.kind === "not_connected") return error.connection.state === "not_installed" ? "The kernel isn't installed." : `Couldn't reach the kernel (${error.connection.reason}).`;
  return "The request did not reach the kernel.";
}

export interface TeamViewProps {
  readonly api: StudioBridge;
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
}

type Notice = { readonly kind: "ok" | "error"; readonly text: string } | undefined;

export function TeamView({ api, registry = commandRegistry }: TeamViewProps) {
  // hk-1: archived members are left out by the kernel unless asked for; the toggle reads the other resource.
  const [showArchived, setShowArchived] = useKept("team:archived", false);
  const agents = useResource(showArchived ? "archivedAgents" : "agents", api);
  const approvals = useResource("approvals", api);
  const messages = useResource("messages", api);
  const sessions = useResource("sessions", api);
  const roster = orderRoster(agents?.data?.agents ?? []);
  const usageWindow = agents?.data?.usage_window;
  const shared = sharedNames(roster);
  const crew = crewIds(roster);
  const details = useAgentDetails(api, crew, useRosterEventId(api));
  const connectors = useConnectors(api, useConnectorEventId(api));

  const [selectedId, setSelectedId] = useKept<string | undefined>("team:selected", undefined);
  const [focusSet, setFocusSet] = useState(0);
  const [creating, setCreating] = useKept("team:creating", false);
  // An id, not a roster snapshot: the dialog reads the live roster entry, and closes if it leaves.
  const [renamingId, setRenamingId] = useState<string | undefined>(undefined);
  const [wrightSet, setWrightSet] = useState<WrightSetValues>({});
  const [notice, setNotice] = useState<Notice>(undefined);

  const newButton = useRef<HTMLButtonElement>(null);
  const cards = useRef(new Map<string, HTMLDivElement>());
  /** Where focus goes after the next commit (a closed inspector's card, the New crew member button). */
  const pendingFocus = useRef<(() => HTMLElement | null | undefined) | undefined>(undefined);
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === undefined) return;
    pendingFocus.current = undefined;
    target()?.focus();
  });

  const selected = selectedId === undefined ? undefined : roster.find((a) => a.id === selectedId);
  const renaming = renamingId === undefined ? undefined : roster.find((a) => a.id === renamingId);
  const renameGone = renamingId !== undefined && renaming === undefined;
  useEffect(() => {
    // The agent left the roster: the dialog is gone, and does not come back if the id does.
    if (renameGone) setRenamingId(undefined);
  }, [renameGone]);

  // Wright's effort and delegation depth are known only from this session's set answers. Once the
  // roster says wright.json does not read ok, those answers are dropped: a later file may say otherwise.
  const wright = roster.find(isWright);
  const wrightUnread = wright !== undefined && !settingsRead(wright);
  useEffect(() => {
    if (wrightUnread) setWrightSet((w) => (Object.keys(w).length === 0 ? w : {}));
  }, [wrightUnread]);

  const open = (agent: RosterEntry) => {
    setCreating(false);
    setFocusSet(0);
    setSelectedId(agent.id);
  };
  /** The id the last `#/team/<id>` route selected, until the roster answers (see the focus effect below). */
  const routedId = useRef<string | undefined>(undefined);
  // A `#/team/<id>` route (an approval's Open in Team) selects that member, on mount and on each hashchange,
  // with no roster check: the roster loads after the screen mounts. `selected` opens the inspector once the
  // roster has the id, and shows nothing for an id it never has. Selection only: nothing is written.
  useEffect(() => {
    const selectFromHash = (event?: Event): void => {
      // D191: a return shows the member that was open there.
      if (event === undefined ? navigation.arrival === "return" && navigation.has("team:selected") : navigation.isReturn(event)) return;
      const id = memberIdFromHash(window.location.hash);
      if (id === undefined) return;
      routedId.current = id;
      setCreating(false);
      setFocusSet(0);
      setSelectedId(id);
    };
    selectFromHash();
    window.addEventListener("hashchange", selectFromHash);
    return () => window.removeEventListener("hashchange", selectFromHash);
  }, [setCreating, setSelectedId]);
  // D191: Back to a member who has left the roster lands on the crew, and says so.
  useGoneAfterReturn(agents?.data === undefined ? "reading" : selectedId !== undefined && selected === undefined ? "gone" : "here", () => {
    setSelectedId(undefined);
    navigation.fallBack("#/team", "That crew member is no longer on the team, so this is the whole crew.");
  });
  usePlaceName(creating ? "New crew member" : selected === undefined ? undefined : selected.display_name);
  const closeInspector = () => {
    const id = selectedId;
    setSelectedId(undefined);
    if (id !== undefined) pendingFocus.current = () => cards.current.get(id);
  };
  const newCrewMember = () => {
    setSelectedId(undefined);
    setNotice(undefined);
    setCreating(true);
  };
  const cancelNew = () => {
    setCreating(false);
    pendingFocus.current = () => newButton.current;
  };
  const created = (name: string) => {
    setCreating(false);
    setNotice({ kind: "ok", text: `${name || "The crew member"} was created. Its card appears as soon as the kernel's feed reports it.` });
    pendingFocus.current = () => newButton.current;
  };
  const turn = async (agent: RosterEntry, to: "on" | "off") => {
    const outcome = await turnAgent(api, agent.id, to);
    setNotice(outcome.ok ? { kind: "ok", text: `${agent.display_name}: ${outcome.body.changed ? `turned ${to}` : `already ${to}`}.` } : { kind: "error", text: `${agent.display_name}: ${outcome.message}` });
  };

  // The row changes only from the feed's `agent_*` refetch of the roster, never from this answer.
  const changeGrant = async (agent: RosterEntry, level: GithubLevel) => {
    const outcome = await changeGithubGrant(api, agent, level);
    setNotice(outcome.ok ? { kind: "ok", text: outcome.text } : { kind: "error", text: `${agent.display_name}: ${outcome.text}` });
  };

  useTeamCommands(registry, roster, {
    newCrewMember,
    rename: (agent) => {
      open(agent);
      setRenamingId(agent.id);
    },
    setField: (agent) => {
      setCreating(false);
      setSelectedId(agent.id);
      setFocusSet((n) => n + 1);
    },
    turn,
    openThread: (agent) => {
      window.location.hash = threadHash(agent.id);
    },
    setGithub: changeGrant,
  }, githubLevels(roster, details));

  const loading = agents === undefined || (agents.data === undefined && agents.error === undefined);
  const failed = agents?.data === undefined && agents?.error !== undefined ? agents.error : undefined;
  // Undefined until read: a loading or refused approvals / messages / sessions read is never "nothing
  // pending, nothing running" (every card idle). The task line says so instead, and a refusal is an alert.
  const approvalList = approvals?.data?.approvals;
  const messageList = messages?.data?.messages;
  const sessionList = sessions?.data?.sessions;
  const approvalsError = approvalList === undefined ? approvals?.error : undefined;
  const messagesError = messageList === undefined ? messages?.error : undefined;
  const sessionsError = sessionList === undefined ? sessions?.error : undefined;
  const taskUnread = approvalsError !== undefined || messagesError !== undefined || sessionsError !== undefined ? TASK_UNAVAILABLE : TASK_LOADING;
  const tasksFailed = [
    ...(approvalsError === undefined ? [] : [`approvals: ${errorText(approvalsError)}`]),
    ...(messagesError === undefined ? [] : [`messages: ${errorText(messagesError)}`]),
    ...(sessionsError === undefined ? [] : [`sessions: ${errorText(sessionsError)}`]),
  ];
  const inspectorOpen = selected !== undefined && !creating;
  // A routed id the answered roster lacks opens no inspector (which takes focus itself): when focus fell to <body>
  // with the link's screen, it lands on the first card, once per route, so a later refetch never takes it.
  useEffect(() => {
    const id = routedId.current;
    if (id === undefined || loading) return;
    routedId.current = undefined;
    if (roster.some((a) => a.id === id) || !focusLost()) return;
    const first = roster[0];
    (first === undefined ? newButton.current : cards.current.get(first.id))?.focus();
  });
  const taskOf = (agent: RosterEntry): TaskLine => taskLineFor(agent.id, approvalList, messageList, sessionList, taskUnread);

  let body;
  if (creating) {
    body = <NewCrewMember api={api} onCancel={cancelNew} onCreated={created} />;
  } else if (failed !== undefined) {
    body = (
      <div className="team-state" role="alert" data-testid="team-error">
        <p className="team-state-title">Couldn't load the team</p>
        <p className="team-state-note">{errorText(failed)}</p>
      </div>
    );
  } else if (loading) {
    body = (
      <>
        <p className="team-sr-only" role="status">
          Loading the team…
        </p>
        <div className="card-grid" aria-hidden="true" data-testid="team-loading">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card team-skeleton">
              <span className="team-skel team-skel-avatar" />
              <span className="team-skel team-skel-line" />
              <span className="team-skel team-skel-line team-skel-short" />
            </div>
          ))}
        </div>
      </>
    );
  } else {
    body = (
      <>
        {tasksFailed.length === 0 ? null : (
          <p className="team-notice team-notice-error" role="alert" data-testid="team-tasks-error">
            Couldn't read what the agents are doing ({tasksFailed.join("; ")})
          </p>
        )}
        <CardGrid label="Agents">
          {roster.map((agent) => {
            const detail = details.get(agent.id);
            // A detail that answered with no readable persona is unavailable, not blank like one still loading.
            const role = roleOf(agent, detail?.status === "ok" ? detail.detail : undefined) ?? (detail?.status === "error" || detail?.status === "ok" ? "Role unavailable" : undefined);
            return (
              <TeamCard
                key={agent.id}
                agent={agent}
                role={role}
                task={taskOf(agent)}
                idShown={shared.has(agent.id)}
                selected={agent.id === selectedId}
                onOpen={() => open(agent)}
                cardRef={(el) => {
                  if (el === null) cards.current.delete(agent.id);
                  else cards.current.set(agent.id, el);
                }}
                usageWindow={usageWindow}
              />
            );
          })}
        </CardGrid>
        {crew.length === 0 ? (
          <p className="team-empty" data-testid="team-empty">
            No crew members yet. Create one from a charter, or ask Wright to propose one from a duty.
          </p>
        ) : null}
      </>
    );
  }

  return (
    <div className={inspectorOpen ? "team with-inspector" : "team"} data-testid="screen-team">
      <div className="team-main">
        <div className="team-toolbar">
          <span className="team-count">{loading || failed !== undefined ? "" : `${roster.length} ${roster.length === 1 ? "agent" : "agents"}`}</span>
          <label className="team-archived-toggle" title={windowText(usageWindow)}>
            <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} data-testid="team-show-archived" /> Show archived
          </label>
          <Button ref={newButton} size="row" variant="secondary" onClick={newCrewMember} disabled={creating}>
            New crew member
          </Button>
        </div>
        {notice === undefined ? null : (
          <p className={notice.kind === "error" ? "team-notice team-notice-error" : "team-notice"} role={notice.kind === "error" ? "alert" : "status"} data-testid="team-notice">
            {notice.text}
          </p>
        )}
        {body}
      </div>
      {inspectorOpen ? (
        <Inspector
          key={`${selected.id}:${focusSet}`}
          api={api}
          agent={selected}
          avatar={avatarFor(selected, taskOf(selected))}
          detail={isWright(selected) ? undefined : details.get(selected.id)}
          wrightSet={wrightSet}
          connectors={connectors}
          onWrightSet={(field: WrightSetField, value: string) => setWrightSet((w) => ({ ...w, [field]: value }))}
          onRename={() => setRenamingId(selected.id)}
          onClose={closeInspector}
          focusSet={focusSet > 0}
          onArchived={(text) => setNotice({ kind: "ok", text })}
        />
      ) : null}
      {renaming === undefined ? null : <RenameDialog key={renaming.id} api={api} agent={renaming} onClose={() => setRenamingId(undefined)} />}
    </div>
  );
}
