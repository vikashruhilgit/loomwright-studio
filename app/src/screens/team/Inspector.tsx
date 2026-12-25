// Team's 320px inspector (`--inspector-width`): one agent, shown and edited
// through the owner's routes (AC3-AC5).
//
// - A crew member: its role (the charter persona, unclamped), duties, and its
//   prose boundaries labelled guidance; then, visibly apart and labelled
//   enforced, its permissions: what it may do as catalogue job labels, in the order
//   the held charter card groups them (`GET /agents/:id` `jobs`, phase 8 item 21b),
//   "Other tools" by name for a granted tool no job lists, and, collapsed under
//   "Kernel tool names, as enforced", the kernel-enforced lists read from its
//   settings file (allowed tools, Bash prefixes) and its `never` list unchanged; then model, limits,
//   workspaces and the memory files as plain paths. Rename, Set a field, Off
//   and On call `POST /agents/:id/rename|set|off|on`. hk-1: Archive calls
//   `POST /agents/:id/archive` (its refusal shown here with its reason); an
//   archived member shows Restore (`/restore`) instead of Turn on.
// - Wright: only the `WrightSetField` fields are offered (`POST
//   /agents/wright/set`, item 07). Its permission mode and tool policy are
//   shown read-only with "edit wright.json". `GET /agents/wright` is never
//   called (the kernel refuses it `409 reserved`). Its model is the roster's
//   live read. Its delegation depth reads "not reported" unless set
//   this session, when the value is marked "set this session" (no route reads
//   it back), and "unknown" while the roster says wright.json does not read ok.
// - Both: a Connectors row (phase 6 item 08) with the GitHub grant and the
//   connector's state (`GET /connectors`, read by the screen), changed through
//   `POST /agents/:id/set`: a crew member's None, Read or Write (phase 8 item 20,
//   read from its `GET /agents/:id` `settings.content.connectors`), Wright's
//   roster-based Grant GitHub or Revoke; plus, per connected MCP kind (Jira,
//   ClickUp), what the agent holds (the same `connectors`) as a list of capabilities
//   in words (raw tool names when the kernel sent none), unknown for Wright.
// - D115: under Workspaces, the projects the member serves as Manager (`serves`) and each folder it reaches that no
//   listed workspace holds (`workspace_mismatches`: a Manager slot, sessions started there), in the kernel's words.
//   "Add to charter…" opens a draft (the workspaces list as it would be, the new path marked), and only its "Add
//   workspace" calls `POST /agents/:id/workspaces/add`: nothing is added without the owner's confirm.
// - The header avatar carries the card's state (`avatar`, from the task line),
//   never a fixed one.
//
// A refusal's `error: message` is shown as text. A change reaches the card
// through the feed (`agent_*` events refetch `agents`), never a local edit.
// Every kernel string is a React text child (invariant 3).
import { type FormEvent, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import type { AgentDetailResponse, AgentSetField, DetectedModel, McpCapability, McpConnectionKind, RosterEntry, StudioBridge, WorkspaceMismatch, WrightSetField } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import type { AvatarState } from "../../components/Avatar/Avatar";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { formatTokens } from "../../components/Card/Card";
import { SelectField, TextField } from "../../components/Input/Input";
import { UsageBadge } from "../../components/UsageBadge";
import { addAgentWorkspace, archiveAgent, setAgentField, turnAgent } from "./actions";
import { EffortField, PickField, effortNote, effortOptions, modelOptions, useDetectedModels } from "./pickers";
import { Connectors, type GithubLevel, changeCapabilityGrant, changeGithubGrant, changeMcpGrant, githubLevel, mcpGrantRows } from "./Connectors";
import {
  CLEAR_VALUE,
  CREW_SET_FIELDS,
  FIELD_LABELS,
  NO_LIMIT,
  PERMISSION_MODES,
  WRIGHT_SET_FIELDS,
  type ConnectorsState,
  acceptedSettings,
  agentSessionsText,
  charterProse,
  enforcedToolPolicy,
  githubGranted,
  isRecord,
  isWright,
  mcpToolsHeld,
  rosterModel,
  settingText,
  settingsRead,
  threadHash,
  tokensLimitWords,
  UNKNOWN,
} from "./model";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { useDraft } from "../../shell/navigation";

/** A crew member's `GET /agents/:id`, as the screen holds it. */
export type DetailState =
  | { readonly status: "loading" }
  | { readonly status: "ok"; readonly detail: AgentDetailResponse }
  | { readonly status: "error"; readonly message: string };

/** Wright's values the owner set this session (`AgentSetResponse.new`): no route reports its delegation depth. */
export type WrightSetValues = Partial<Record<WrightSetField, string>>;

/** The avatar's state and label action, as the agent's card shows them (TeamView's `avatarFor`). */
export interface AvatarLook {
  readonly state: AvatarState;
  readonly action?: string;
}

/** The words that mark a value known only from this session's `set` answer: no route reads it back. */
export const SET_THIS_SESSION = "set this session";

export interface InspectorProps {
  readonly api: StudioBridge;
  readonly agent: RosterEntry;
  /** The header avatar's state, the same as the agent's card. */
  readonly avatar: AvatarLook;
  /** A crew member's detail; always undefined for Wright (never fetched). */
  readonly detail: DetailState | undefined;
  readonly wrightSet: WrightSetValues;
  /** `GET /connectors`, as the screen holds it: the GitHub connector's state. */
  readonly connectors: ConnectorsState;
  readonly onWrightSet: (field: WrightSetField, value: string) => void;
  /** Open the rename dialog (crew only). */
  readonly onRename: () => void;
  readonly onClose: () => void;
  /** Move focus to the Set a field control on open (the ⌘K "Set a field" command). */
  readonly focusSet?: boolean;
  /**
   * hk-1: an archive or restore succeeded. The member may leave the roster the screen shows (and this inspector
   * with it), so the screen shows the words, not this inspector. A refusal stays here, in place.
   */
  readonly onArchived?: (text: string) => void;
}

type Notice = { readonly kind: "ok" | "error"; readonly text: string } | undefined;

/** A charter section that does not parse: not read, never "None stated". */
const CHARTER_UNREAD = "Not read: the charter does not parse.";

function Section({ title, note, testId, children }: { readonly title: string; readonly note?: string; readonly testId?: string; readonly children: ReactNode }) {
  const id = useId();
  return (
    <section className="team-insp-sec" aria-labelledby={id} data-testid={testId}>
      <h3 className="team-insp-label" id={id}>
        {title}
        {note === undefined ? null : <span className="team-insp-note"> · {note}</span>}
      </h3>
      {children}
    </section>
  );
}

function List({ items, empty, mono = false, testId }: { readonly items: readonly string[]; readonly empty: string; readonly mono?: boolean; readonly testId?: string }) {
  if (items.length === 0) return <p className="team-insp-empty" data-testid={testId}>{empty}</p>;
  return (
    <ul className={mono ? "team-insp-list team-insp-mono" : "team-insp-list"} data-testid={testId}>
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

/** D115: the heading over the folders a member reaches that its charter doesn't list. */
export const REACH_HEADING = "Works outside its charter";

/** A served project's name: its repo's, else its folder's. */
function projectName(path: string, repo: string | null): string {
  const from = repo !== null && repo !== "" ? repo : path;
  return from.split("/").filter((s) => s !== "").pop() ?? from;
}

/**
 * D115: the projects the member serves as Manager, then each folder it reaches that no listed workspace holds, each
 * with "Add to charter…" (when the kernel says it can be a workspace). The draft shows the list as it would be; only
 * its "Add workspace" sends. Nothing for a kernel before D115 (no `serves`), and nothing invented when the workspaces
 * are unknown (`null`).
 */
function Reach({ detail, busy, onAdd }: { readonly detail: AgentDetailResponse; readonly busy: boolean; readonly onAdd: (path: string) => void }) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const serves = detail.serves ?? [];
  const mismatches: readonly WorkspaceMismatch[] = detail.workspace_mismatches ?? [];
  // A draft whose path is no longer flagged (added, or the kernel stopped flagging it) closes.
  const open = draft !== undefined && mismatches.some((m) => m.path === draft) ? draft : undefined;
  return (
    <>
      {serves.length === 0 ? null : (
        <p className="team-insp-empty" data-testid="team-insp-serves">
          Serves as Manager: {serves.map((p) => `${projectName(p.path, p.repo)}${p.listed === false ? " (not in its charter)" : ""}`).join(", ")}
        </p>
      )}
      {mismatches.length === 0 ? null : (
        <div className="team-insp-sub team-insp-reach" data-testid="team-insp-reach">
          <span className="team-insp-subhead">
            <Badge tone="attention">{REACH_HEADING}</Badge>
          </span>
          <ul className="team-insp-list">
            {mismatches.map((m) => (
              <li key={m.path} data-testid="team-insp-reach-line">
                {m.line}{" "}
                {m.blocked !== null || open === m.path ? null : (
                  <Button size="row" variant="secondary" disabled={busy} onClick={() => setDraft(m.path)}>
                    Add to charter…
                  </Button>
                )}
                {open !== m.path ? null : (
                  <div className="team-insp-draft" role="group" aria-label="Draft: add this workspace to the charter" data-testid="team-insp-reach-draft">
                    <span className="team-insp-subhead">Draft · its workspaces would be</span>
                    <ul className="team-insp-list team-insp-mono">
                      {(detail.workspaces ?? []).map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                      <li data-testid="team-insp-reach-new">+ {m.path}</li>
                    </ul>
                    <div className="team-insp-draft-actions">
                      <Button size="row" variant="primary" loading={busy} onClick={() => onAdd(m.path)}>
                        Add workspace
                      </Button>
                      <Button size="row" variant="ghost" disabled={busy} onClick={() => setDraft(undefined)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function tokensLine(agent: RosterEntry): string {
  if (agent.tokens_per_day === null) return `${formatTokens(agent.tokens_today)} tokens today · ${tokensLimitWords(agent)}`;
  return `${formatTokens(agent.tokens_today)} of ${formatTokens(agent.tokens_per_day)} tokens today`;
}

/** The collapsed section's title: the raw kernel tool names, apart from the job labels above it. */
export const RAW_TOOL_NAMES_SUMMARY = "Kernel tool names, as enforced";

/** The heading over the ticket duties' tracker access that is still open (item 21b). */
export const TRACKER_OPEN_HEADING = "Ticket access still open";

/**
 * A ticket duty's missing tracker access, named as open (item 21b, AC16): every `tracker_access` entry
 * whose `status` is not `granted`, in the kernel's own words (`line`), read from the same check the held
 * charter card used. Nothing when the kernel sent none (an older kernel), the settings file was refused
 * (`null`: the grant is unknown, never "open") or every ticket duty can read its tracker.
 */
function TrackerOpen({ access }: { readonly access: AgentDetailResponse["tracker_access"] }) {
  const open = (access ?? []).filter((entry) => entry.status !== "granted");
  if (open.length === 0) return null;
  return (
    <div className="team-insp-sub" data-testid="team-tracker-open">
      <span className="team-insp-subhead">{TRACKER_OPEN_HEADING}</span>
      <ul className="team-insp-list">
        {open.map((entry, i) => (
          <li key={i} data-testid="team-tracker-open-line" data-status={entry.status}>
            {entry.line}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The line when the kernel sent no `jobs` (an older kernel, or no catalogue): the raw names stay in the collapsed section. */
const JOBS_UNAVAILABLE = "The plain list of jobs is unavailable. The kernel's own tool names are below.";

/** The line for a member holding no kernel job. */
const NO_JOBS = "No kernel jobs granted.";

/** What a crew member may do, as catalogue job labels, then "Other tools" by name (a granted tool no job lists: never hidden). */
function Jobs({ jobs }: { readonly jobs: AgentDetailResponse["jobs"] }) {
  if (jobs === undefined || jobs === null) {
    return (
      <p className="team-insp-empty" data-testid="team-enforced-jobs-unavailable">
        {JOBS_UNAVAILABLE}
      </p>
    );
  }
  if (jobs.length === 0) {
    return (
      <p className="team-insp-empty" data-testid="team-enforced-jobs-none">
        {NO_JOBS}
      </p>
    );
  }
  return (
    <ul className="team-insp-list" aria-label="What it may do" data-testid="team-enforced-jobs">
      {jobs.map((group) => (
        <li key={group.job ?? "other"} data-testid={group.job === null ? "team-enforced-job-other" : `team-enforced-job-${group.job}`}>
          {group.label}
          {group.job === null ? (
            <ul className="team-insp-list team-insp-mono" aria-label="Other tools">
              {group.tools.map((tool) => (
                <li key={tool}>{tool}</li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * The permissions block of a crew member. Above, what it may do in the catalogue's words
 * (`jobs`); below, collapsed, the kernel-enforced lists unchanged: the settings file's tool
 * policy and the `never` list. No raw tool name is shown above the collapsed section except
 * "Other tools", which are named so none is hidden.
 */
function Enforced({ detail }: { readonly detail: AgentDetailResponse }) {
  // Only a file the kernel accepted is shown as enforced: a refused one arrives as parsed content too.
  const policy = enforcedToolPolicy(acceptedSettings(detail));
  const unreadable = detail.settings.error !== null || policy === null;
  return (
    <Section title="Permissions" note="enforced by the kernel" testId="team-enforced">
      {unreadable ? (
        <p className="team-insp-error" data-testid="team-settings-unreadable">
          settings file unreadable{detail.settings.error === null ? "" : `: ${detail.settings.error.message}`}
        </p>
      ) : (
        <Jobs jobs={detail.jobs} />
      )}
      <details className="team-raw-names" data-testid="team-enforced-raw">
        <summary>{RAW_TOOL_NAMES_SUMMARY}</summary>
        {unreadable ? null : (
          <>
            <div className="team-insp-sub" data-testid="team-enforced-tools">
              <span className="team-insp-subhead">
                Allowed tools <Badge tone="accent">enforced</Badge>
              </span>
              <List items={policy.allowedTools} empty="None" mono />
            </div>
            <div className="team-insp-sub" data-testid="team-enforced-bash">
              <span className="team-insp-subhead">
                Bash prefixes <Badge tone="accent">enforced</Badge>
              </span>
              <List items={policy.allowedBashPrefixes} empty="None" mono />
            </div>
          </>
        )}
        <div className="team-insp-sub" data-testid="team-enforced-never">
          <span className="team-insp-subhead">
            Never <Badge tone="accent">enforced</Badge>
          </span>
          {detail.never === null ? (
            <p className="team-insp-empty">Not read: the settings file does not read ok.</p>
          ) : (
            <List items={detail.never} empty="Nothing extra" mono />
          )}
        </div>
      </details>
    </Section>
  );
}

/** The Set a field form: a field, a value, and Set. Wright's offer is `WRIGHT_SET_FIELDS` only. */
function SetField({
  agent,
  fields,
  busy,
  onSet,
  selectRef,
  models,
  model,
}: {
  /** Whose field: what is typed is kept for this member only. */
  readonly agent: string;
  readonly fields: readonly AgentSetField[];
  /** D143: the models this Mac's provider offers, for the Model and Effort values; none: typed fields. */
  readonly models: readonly DetectedModel[];
  /** The agent's model now: Effort offers its levels. */
  readonly model: string;
  readonly busy: boolean;
  readonly onSet: (field: AgentSetField, value: string) => Promise<boolean>;
  readonly selectRef: RefObject<HTMLSelectElement | null>;
}) {
  // One draft for both: a value is never shown, or sent, under another field than the one it was typed for.
  const [draft, setDraft] = useDraft<{ readonly field: AgentSetField; readonly value: string } | null>(`team-set:${agent}`, null);
  const { field, value } = draft ?? { field: fields[0] ?? "model", value: "" };
  const setValue = (next: string): void => setDraft({ field, value: next });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    // What the owner sees is what is sent: a level the model list has since ruled out shows as none picked.
    const hidden = field === "effort" && value !== CLEAR_VALUE && !effortOptions(models, model).some((o) => o.value === value);
    // The field stays picked. Words typed since (the owner left and came back) are not the ones this Set sent.
    if (await onSet(field, hidden ? "" : value)) setDraft((now) => (now?.field === field && now.value === value ? { field, value: "" } : now));
  };
  const clears = field !== "model" && field !== "permission_mode";
  return (
    <form className="team-insp-set" onSubmit={(e) => void submit(e)} aria-label="Set a field">
      <SelectField
        ref={selectRef}
        label="Field"
        value={field}
        onChange={(e) => setDraft({ field: e.target.value as AgentSetField, value: "" })}
        data-testid="team-set-field"
      >
        {fields.map((f) => (
          <option key={f} value={f}>
            {FIELD_LABELS[f]}
          </option>
        ))}
      </SelectField>
      {field === "permission_mode" ? (
        <SelectField label="Value" value={value} onChange={(e) => setValue(e.target.value)} data-testid="team-set-value">
          <option value="">Pick a mode</option>
          {PERMISSION_MODES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </SelectField>
      ) : field === "effort" ? (
        <EffortField
          label="Value"
          value={value}
          onChange={setValue}
          models={models}
          model={model}
          blank="Pick a level"
          extra={[{ value: CLEAR_VALUE, label: "Clear: the model's default" }]}
          testId="team-set-value"
        />
      ) : field === "model" ? (
        <PickField
          key={field}
          label="Value"
          value={value}
          onChange={setValue}
          options={modelOptions(models)}
          blank="Pick a model"
          testId="team-set-value"
        />
      ) : (
        <TextField
          label="Value"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          hint={clears ? `${CLEAR_VALUE} clears it` : undefined}
          data-testid="team-set-value"
        />
      )}
      <Button type="submit" size="row" variant="secondary" loading={busy}>
        Set
      </Button>
    </form>
  );
}

export function Inspector({ api, agent, avatar, detail, wrightSet, connectors, onWrightSet, onRename, onClose, focusSet = false, onArchived }: InspectorProps) {
  const lead = isWright(agent);
  const archived = typeof agent.archived_at === "string";
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(undefined);
  const models = useDetectedModels(api);

  // On open, focus moves into the inspector: its Set a field control when a command asked for it, else its heading.
  useEffect(() => {
    if (focusSet) selectRef.current?.focus();
    else headingRef.current?.focus();
  }, [focusSet]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  };

  const onSet = async (field: AgentSetField, value: string): Promise<boolean> => {
    setBusy(true);
    setNotice(undefined);
    try {
      const outcome = await setAgentField(api, agent.id, field, value);
      if (!outcome.ok) {
        setNotice({ kind: "error", text: outcome.message });
        return false;
      }
      const shown = outcome.body.new === null ? "cleared" : `set to ${String(outcome.body.new)}`;
      // D197: a session already running keeps the level it started with.
      const when = field !== "effort" ? "" : outcome.body.new === null ? " The next session runs at the model's default." : " The next session on its own model uses it; a playbook's run doesn't.";
      setNotice({ kind: "ok", text: outcome.body.changed ? `${FIELD_LABELS[field]} ${shown}.${when}` : `${FIELD_LABELS[field]} was already ${outcome.body.new === null ? "unset" : String(outcome.body.new)}.` });
      if (lead) onWrightSet(field as WrightSetField, outcome.body.new === null ? CLEAR_VALUE : String(outcome.body.new));
      return true;
    } finally {
      setBusy(false);
    }
  };

  const onTurn = async (to: "on" | "off") => {
    setBusy(true);
    setNotice(undefined);
    try {
      const outcome = await turnAgent(api, agent.id, to);
      if (!outcome.ok) setNotice({ kind: "error", text: outcome.message });
      else setNotice({ kind: "ok", text: outcome.body.changed ? `Turned ${to}.` : `Already ${to}.` });
    } finally {
      setBusy(false);
    }
  };

  // hk-1: Archive or Restore. The kernel's refusal (Wright, an enabled playbook uses it, a live session) is shown
  // here with its reason; a success goes to the screen, since an archived member leaves the default roster.
  const onArchive = async (to: "archive" | "restore") => {
    setBusy(true);
    setNotice(undefined);
    try {
      const outcome = await archiveAgent(api, agent.id, to);
      if (!outcome.ok) setNotice({ kind: "error", text: outcome.message });
      else if (!outcome.body.changed) setNotice({ kind: "ok", text: to === "archive" ? "Already archived." : "Not archived." });
      else onArchived?.(to === "archive" ? `${agent.display_name} was archived: turned off, its history kept.` : `${agent.display_name} was restored. It is still off.`);
    } finally {
      setBusy(false);
    }
  };

  // A GitHub level change posts the owner's route; the row changes only when the feed's `agent_*` event refetches the roster and detail.
  const onGrant = async (level: GithubLevel) => {
    setBusy(true);
    setNotice(undefined);
    try {
      const outcome = await changeGithubGrant(api, agent, level);
      setNotice({ kind: outcome.ok ? "ok" : "error", text: outcome.text });
    } finally {
      setBusy(false);
    }
  };

  // A per-tool MCP grant: the same route as GitHub's, one kind's tool list at a time.
  const onMcpGrant = async (kind: McpConnectionKind, tools: readonly string[]) => {
    setBusy(true);
    setNotice(undefined);
    try {
      const outcome = await changeMcpGrant(api, agent, kind, tools);
      setNotice({ kind: outcome.ok ? "ok" : "error", text: outcome.text });
    } finally {
      setBusy(false);
    }
  };

  // One capability tick or untick: the kind's whole next tool set, posted through the same route as a tool's checkbox.
  const onCapabilityGrant = async (kind: McpConnectionKind, capability: McpCapability, on: boolean) => {
    setBusy(true);
    setNotice(undefined);
    try {
      const outcome = await changeCapabilityGrant(api, agent, kind, capability, mcpToolsHeld(mcpSettings, kind), on);
      setNotice({ kind: outcome.ok ? "ok" : "error", text: outcome.text });
    } finally {
      setBusy(false);
    }
  };

  const onAddWorkspace = async (path: string) => {
    setBusy(true);
    setNotice(undefined);
    try {
      const outcome = await addAgentWorkspace(api, agent.id, path);
      setNotice(outcome.ok ? { kind: "ok", text: `Added ${path} to ${agent.display_name}'s workspaces.` } : { kind: "error", text: outcome.message });
    } finally {
      setBusy(false);
    }
  };

  const ok = detail?.status === "ok" ? detail.detail : undefined;
  const prose = ok === undefined ? undefined : charterProse(ok);
  // A charter list that does not parse is null: shown as not read, never as "None stated".
  const duties = prose?.duties ?? null;
  const boundaries = prose?.boundaries ?? null;
  // A setting reads "unknown" unless the detail answered and the kernel accepted its settings file:
  // loading, a refused detail and a file the kernel refused (even one that parses) never read as a
  // value, "no limit" or "not set". The model falls back to the roster's own read of the same file,
  // which says itself whether it read ok.
  const content = ok === undefined ? undefined : acceptedSettings(ok);
  // Wright has no detail route, so its per-tool MCP grant is unknown (undefined), never "not granted".
  const mcpSettings = lead ? undefined : content;
  const value = (field: AgentSetField, absent: string): string => settingText(content, field, absent);
  const model = isRecord(content) ? value("model", "not set") : rosterModel(agent);
  // Wright's delegation depth: no route reports it, so a value is shown only as this
  // session's set answer, marked so, and only while the roster says wright.json reads ok.
  const wrightValue = (field: WrightSetField): string => {
    if (!settingsRead(agent)) return UNKNOWN;
    const set = wrightSet[field];
    return set === undefined ? "not reported" : `${set} · ${SET_THIS_SESSION}`;
  };
  // D197: a member's effort from its settings, Wright's from the roster (undefined: an older kernel sent none). The
  // note says when the saved level is not used, and why; there is none while the level itself is not known.
  const effortText = !lead ? value("effort", "not set") : !settingsRead(agent) ? UNKNOWN : agent.effort === undefined ? "not reported" : (agent.effort ?? "not set");
  const effortSaved = effortText === UNKNOWN || effortText === "not reported" ? undefined : effortText === "not set" ? null : effortText;
  const effortSays = effortSaved === undefined ? undefined : effortNote(models ?? [], agent.model, effortSaved);

  return (
    <aside className="team-insp" aria-labelledby={headingId} data-testid="team-inspector" onKeyDown={onKeyDown}>
      <div className="team-insp-head">
        <Avatar agent={{ id: agent.id, name: agent.display_name, shape: agent.avatar.shape, hue: agent.avatar.hue }} state={avatar.state} size={36} action={avatar.action} live={agent.status !== "off"} />
        <div className="team-insp-title">
          <h2 className="team-insp-name" id={headingId} ref={headingRef} tabIndex={-1}>
            {agent.display_name}
          </h2>
          <div className="team-insp-kind">{lead ? "Lead agent" : `Crew member · ${agent.status}${archived ? " · archived" : ""}`}</div>
          <UsageBadge usage={agent.usage} testId="team-insp-usage" />
        </div>
        {lead ? null : (
          <Button size="row" variant="ghost" onClick={onRename}>
            Rename
          </Button>
        )}
        <Button size="row" variant="ghost" onClick={onClose} aria-label="Close inspector">
          ×
        </Button>
      </div>

      {notice === undefined ? null : (
        <p className={notice.kind === "error" ? "team-insp-error" : "team-insp-ok"} role={notice.kind === "error" ? "alert" : "status"} data-testid="team-insp-notice">
          {notice.text}
        </p>
      )}

      {lead ? null : detail === undefined || detail.status === "loading" ? (
        <Loading text={`Loading ${agent.display_name}…`}>
          <SkeletonLines shape="text" />
        </Loading>
      ) : detail.status === "error" ? (
        <p className="team-insp-error" role="alert" data-testid="team-detail-error">
          {detail.message}
        </p>
      ) : (
        <>
          <Section title="Role">
            <p className="team-insp-prose" data-testid="team-insp-role">
              {prose?.persona ?? "The charter does not parse."}
            </p>
          </Section>
          <Section title="Duties">
            {duties === null ? <p className="team-insp-empty">{CHARTER_UNREAD}</p> : <List items={duties} empty="None stated" />}
            {ok === undefined ? null : <TrackerOpen access={ok.tracker_access} />}
          </Section>
          <Section title="Boundaries" note="guidance, not enforced" testId="team-guidance">
            {boundaries === null ? (
              <p className="team-insp-empty">{CHARTER_UNREAD}</p>
            ) : (
              <List items={boundaries} empty="None stated. The kernel's fixed rails still apply." />
            )}
          </Section>
          {ok === undefined ? null : <Enforced detail={ok} />}
        </>
      )}

      <Section title="Model and limits" testId="team-insp-limits">
        <dl className="team-insp-kv">
          <dt>Model</dt>
          <dd>{lead ? rosterModel(agent) : model}</dd>
          <dt>Effort</dt>
          <dd>
            {effortText}
            {effortSaved === undefined || effortSays === undefined ? null : (
              <span className="team-insp-note" data-testid="team-effort-note">
                {` · ${effortSays}`}
              </span>
            )}
          </dd>
          <dt>Today</dt>
          <dd className="team-tabular">{tokensLine(agent)}</dd>
          <dt>Sessions</dt>
          <dd className="team-tabular">{agentSessionsText(agent)}</dd>
          <dt>Delegation</dt>
          <dd>{lead ? wrightValue("limits.delegation_depth") : value("limits.delegation_depth", NO_LIMIT)}</dd>
          <dt>Permission</dt>
          <dd>{lead ? <span data-testid="team-wright-readonly">read-only · edit <code className="team-code">wright.json</code></span> : value("permission_mode", "not set")}</dd>
          {lead ? (
            <>
              <dt>Tool policy</dt>
              <dd>
                read-only · edit <code className="team-code">wright.json</code>
              </dd>
            </>
          ) : null}
        </dl>
        {agent.settings_error === null ? null : <p className="team-insp-error">Settings: {agent.settings_error}</p>}
        <SetField agent={agent.id} fields={lead ? WRIGHT_SET_FIELDS : CREW_SET_FIELDS} busy={busy} onSet={onSet} selectRef={selectRef} models={models ?? []} model={agent.model ?? ""} />
      </Section>

      <Section title="Connectors" note="granted per agent" testId="team-insp-connectors">
        <Connectors
          granted={githubGranted(agent)}
          lead={lead}
          level={lead ? undefined : githubLevel(content, agent)}
          state={connectors}
          busy={busy}
          onChange={(level) => void onGrant(level)}
          mcp={mcpGrantRows(connectors, mcpSettings)}
          onMcpChange={(kind, tools) => void onMcpGrant(kind, tools)}
          onCapabilityChange={(kind, capability, on) => void onCapabilityGrant(kind, capability, on)}
        />
      </Section>

      {ok === undefined ? null : (
        <>
          <Section title="Workspaces" testId="team-insp-workspaces">
            {ok.workspaces === null ? <p className="team-insp-empty">Not read: the settings file does not read ok.</p> : <List items={ok.workspaces} empty="None" mono testId="team-insp-workspace-list" />}
            <Reach detail={ok} busy={busy} onAdd={(path) => void onAddWorkspace(path)} />
          </Section>
          <Section title="Memory" note="plain files" testId="team-insp-memory">
            <ul className="team-insp-list team-insp-mono">
              <li>{ok.settings.file}</li>
              {ok.memory.files.map((f) => (
                <li key={f.path}>
                  {f.path}
                  {f.present ? null : <span className="team-insp-note"> (missing)</span>}
                </li>
              ))}
            </ul>
          </Section>
        </>
      )}

      <div className="team-insp-actions">
        <a className="btn team-link" data-variant="secondary" data-size="row" href={threadHash(agent.id)}>
          <span className="btn-label">Open thread</span>
        </a>
        {lead ? null : archived ? (
          // hk-1: an archived member is never turned on from here; it is restored first, and comes back off.
          <Button size="row" variant="secondary" loading={busy} onClick={() => void onArchive("restore")}>
            Restore
          </Button>
        ) : agent.status === "off" ? (
          <Button size="row" variant="secondary" loading={busy} onClick={() => void onTurn("on")}>
            Turn on
          </Button>
        ) : agent.status === "active" ? (
          <Button size="row" variant="ghost" loading={busy} onClick={() => void onTurn("off")}>
            Turn off
          </Button>
        ) : null}
        {lead || archived ? null : (
          <Button size="row" variant="ghost" loading={busy} onClick={() => void onArchive("archive")}>
            Archive
          </Button>
        )}
      </div>
    </aside>
  );
}
