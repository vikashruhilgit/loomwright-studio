// Playbooks (phase 7 item 04): every playbook, its policy with who set each value,
// its runs and versions, and per-field edits, built to the approved GUI v2 mockup
// (`docs/design/mockups/gui-v2.html`, the Playbooks views).
//
// Data: the live store's `playbooks`, `triggers`, `approvals` and `agents` resources, plus
// screen-local reads (`./useHistory.ts`): each playbook's newest run and the tokens counted
// today for the list, and the open playbook's runs and versions. hk-1 adds one store resource,
// `archivedPlaybooks` (`?archived=1`), read only while "Show archived" is on; no other is added to
// the store. The title bar's count line and slug are `./subtitle.tsx`. A feed
// event of a kind this screen shows (`playbook_*`, `session_*`, `event_*`) refreshes
// them in place: every read keeps the last answer until a newer one lands, so rows keep
// their size and no spinner replaces loaded content.
//
// Writes: Turn off (`POST /playbooks/:id/off`), Run now (`/run`) and one field per Set
// (`/set`), each through one in-flight guard and `chat/model`'s `write`, whose refusal
// text is the kernel's own words. Nothing shown changes until the kernel answers (no
// optimistic update). There is NO route here that turns a playbook on: the switch in
// the off position only reveals the held `kernel_playbook_enable` approval and links to
// it (invariant 3). "Edit in English" and "Ask Wright for the dry run and enable" hand a line to
// Wright's composer and send nothing. The card's Mode control Sets `mode` through the same `/set`
// (Live only after its confirm, whose open state lives here so the ⌘K command can open it).
//
// Every string from the kernel (name, intent, slug, item_ref, a refusal's message) is
// untrusted data: a React text child, never markup.
import { ReadSentence } from "../../components/Failure/ReadFailure";
import type { ResourceError } from "../../store/store";
import { FailureLine } from "../../components/Failure/Failure";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { PlaybookChangeResponse, PlaybookListing, PlaybookRunResponse, StudioBridge, Trigger, UsageWindow } from "../../api/contract";
import { getBridge } from "../../api/bridge";
import { isComposingKey, isEditableTarget } from "../../commands/keyboard";
import { commandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Icon } from "../../components/icons";
import { FilterBar, type FilterChoice, ShowMore, finds, useShown } from "../../components/FilterBar/FilterBar";
import { UsageBadge, windowText } from "../../components/UsageBadge";
import type { KernelPolicyField } from "../../components/PlaybookPolicy/PlaybookPolicy";
import { KernelBand } from "../../shell/KernelStates";
import { useKernelReach } from "../../shell/last-known";
import { liveStoreFor, useLiveStore, useResource } from "../../store/react";
import { PLAYBOOKS_HASH } from "../automations/route";
import { needsOwner, playbookStart, playbookStatus, startWords } from "../automations/rows";
import { handOffComposerText } from "../chat/handoff";
import { WRIGHT, agentAvatarState, inFlightGuard, navigate, requestComposerFocus, threadHash, write } from "../chat/model";
import type { InFlightGuard, WriteOutcome } from "../chat/model";
import { PlaybookAtLimit } from "./PlaybookAtLimit";
import { usePlaybooksCommands } from "./commands";
import { LastRunCell, TokensTodayCell } from "./cells";
import {
  PLAYBOOKS_TEST_IDS as IDS,
  dedupeText,
  draftsOf,
  dryRunEnableLine,
  handoffLine,
  isOn,
  newestRelevantEventId,
  pendingEnableApproval,
  safe,
  safeBlock,
  shortModel,
  stateOf,
  triggerText,
  setValueOrNotSet,
} from "./model";
import { Breakable, type Notice, type PlaybookActions, PlaybookCrumb, PlaybookSwitch, SetBy, Skeleton, TurnOnNote } from "./parts";
import { PlaybookDetail } from "./PlaybookDetail";
import { PlaybookEdit } from "./PlaybookEdit";
import { PlaybookHistory } from "./PlaybookHistory";
import { usePublishSubtitle } from "./subtitle";
import { type LastRun, type Read, useLastRuns, useRuns, useTokensToday, useVersions } from "./useHistory";
import "./playbooks.css";
import { navigation, useGoneAfterReturn, useKept, usePlaceName } from "../../shell/navigation";

type View = { readonly kind: "list" } | { readonly kind: "detail" | "edit" | "history"; readonly id: number };

const LIST_VIEW: View = { kind: "list" };

export interface PlaybooksScreenProps {
  /** Defaults to `window.api`. */
  readonly api?: StudioBridge;
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
  /** Opened by its own address (D326), from a row elsewhere: start on this playbook, and go up to the list's address. */
  readonly opened?: OpenedAt;
  /** The list, come up to from such an address: the row it was, and what an action there just did. */
  readonly came?: CameFrom;
}

export interface OpenedAt {
  readonly id: number;
  readonly onUp: (notice?: Notice) => void;
}
export interface CameFrom {
  readonly id: number;
  readonly notice?: Notice;
}

type Filter = "all" | "on" | "off" | "needs";
const FILTERS: readonly FilterChoice<Filter>[] = [
  { id: "all", label: "All" },
  { id: "on", label: "On" },
  { id: "off", label: "Off" },
  { id: "needs", label: "Needs you" },
];

/**
 * The screen. The shell hands screens no bridge, so this reads `window.api` itself and calls
 * no store hook before that check: with no bridge (the shell's own unit tests) it renders a
 * plain state, never a throw.
 */
export function PlaybooksScreen({ api, registry = commandRegistry, opened, came }: PlaybooksScreenProps) {
  const bridge = api ?? (getBridge() as StudioBridge | undefined);
  if (bridge === undefined) {
    return (
      <div className="pb-nobridge" data-testid={IDS.screen} data-state="no-bridge">
        <p className="pb-nobridge-title">Playbooks</p>
        <p className="pb-nobridge-note">This window has no connection to the kernel, so there is nothing to show.</p>
      </div>
    );
  }
  return <PlaybooksView api={bridge} registry={registry} opened={opened} came={came} />;
}

interface ListProps {
  readonly playbooks: readonly PlaybookListing[];
  readonly lastRuns: ReadonlyMap<number, LastRun>;
  /** Tokens counted today, by slug. */
  readonly tokensToday: Read<ReadonlyMap<string, number>>;
  /** The kernel cannot be asked: a cell keeps its last answer, marked "last known". */
  readonly offline: boolean;
  readonly actions: PlaybookActions;
  readonly triggerOf: (playbook: PlaybookListing) => Trigger | undefined;
  readonly onOpen: (playbook: PlaybookListing) => void;
  /** hk-1: the window each row's usage state reads against, for its tooltip. */
  readonly usageWindow?: UsageWindow | undefined;
}

/** hk-1: an Archive or Restore answer above the list (done, or the kernel's refusal). */
function ArchiveNotice({ notice }: { readonly notice: Notice }) {
  return (
    <FailureLine report={notice.report}>
      <p className="pb-notice" data-tone={notice.tone} role={notice.tone === "danger" ? "alert" : "status"} data-testid="pb-archive-notice">
        {notice.text}
      </p>
    </FailureLine>
  );
}

function PlaybookTable({ playbooks, lastRuns, tokensToday, offline, actions, triggerOf, onOpen, usageWindow }: ListProps) {
  return (
    <div className="pb-tablewrap">
      <table className="pb-table" data-testid={IDS.list}>
        <caption className="pb-vh">Playbooks</caption>
        <colgroup>
          <col />
          <col className="pb-c-trigger" />
          <col className="pb-c-dedupe" />
          <col className="pb-c-priority" />
          <col className="pb-c-model" />
          <col className="pb-c-mode" />
          <col className="pb-c-last" />
          <col className="pb-c-tokens" />
          <col className="pb-c-on" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Playbook</th>
            <th scope="col">Trigger</th>
            <th scope="col">Dedupe key</th>
            <th scope="col">Priority</th>
            <th scope="col">Model</th>
            <th scope="col">Mode</th>
            <th scope="col">Last run</th>
            <th scope="col">Tokens today</th>
            <th scope="col">On</th>
          </tr>
        </thead>
        <tbody data-nav-group="">
          {playbooks.map((playbook) => {
            const state = stateOf(playbook);
            const trigger = triggerOf(playbook);
            const watch = trigger?.watch;
            return (
              <tr key={playbook.id} data-nav-row="" data-testid={IDS.row} data-playbook={playbook.id} data-state={state}>
                <td>
                  <button type="button" className="pb-plink" data-nav="" data-pb-open={playbook.id} data-testid={IDS.open} onClick={() => onOpen(playbook)}>
                    <b>{safe(playbook.name)}</b>
                    <span className="pb-intent">{safeBlock(playbook.intent)}</span>
                  </button>
                  {state === "draft" ? <Badge tone="attention">draft · waiting on you</Badge> : null}
                  <UsageBadge usage={playbook.usage} window={usageWindow} testId="pb-row-usage" />
                </td>
                <td>
                  <span className="pb-cap pb-start" data-watch={watch === undefined ? undefined : "true"} title={triggerText(trigger, playbook)}>
                    <Breakable text={playbookStart(trigger, playbook, new Date())} />
                  </span>
                  {watch?.failed === true ? <span className="pb-cap pb-look-failed">the last look failed</span> : null}
                </td>
                <td>
                  <div className="pb-cell">
                    <span className="pb-mono">
                      <Breakable text={dedupeText(playbook.dedupe_key_spec)} />
                    </span>
                    <SetBy compact setBy={playbook.dedupe_key_spec === null ? null : playbook.dedupe_key_set_by} />
                  </div>
                </td>
                <td>
                  <div className="pb-cell">
                    <span>
                      <Badge tone={playbook.priority === "high" ? "attention" : "neutral"}>{setValueOrNotSet(playbook.priority, playbook.priority_set_by)}</Badge>
                    </span>
                    <SetBy compact setBy={playbook.priority_set_by} />
                  </div>
                </td>
                <td>
                  <div className="pb-cell">
                    <span title={playbook.model === null ? undefined : safe(playbook.model)}>{shortModel(playbook.model)}</span>
                    <SetBy compact setBy={playbook.model === null ? null : playbook.model_set_by} />
                  </div>
                </td>
                <td>
                  <div className="pb-cell">
                    <span>
                      <Badge>{setValueOrNotSet(playbook.mode, playbook.mode_set_by)}</Badge>
                    </span>
                    <SetBy compact setBy={playbook.mode_set_by} />
                  </div>
                </td>
                <td>
                  <LastRunCell read={lastRuns.get(playbook.id)} offline={offline} />
                </td>
                <td>
                  <TokensTodayCell playbook={playbook} read={tokensToday} offline={offline} />
                </td>
                <td>
                  <PlaybookSwitch playbook={playbook} actions={actions} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The line under the list's count when playbooks wait on the owner (a draft is off until an approval turns it on). */
function WaitingBand({ drafts, onReview }: { readonly drafts: readonly PlaybookListing[]; readonly onReview: (playbook: PlaybookListing) => void }) {
  const first = drafts[0];
  if (first === undefined) return null;
  const names = drafts.slice(0, 3).map((p) => safe(p.name));
  const text =
    drafts.length === 1
      ? `1 playbook waits on you: ${names[0] ?? ""} is a draft. It stays off until you approve turning it on.`
      : `${drafts.length} playbooks wait on you: ${names.join(", ")}${drafts.length > names.length ? " and more" : ""}. Each is a draft and stays off until you approve turning it on.`;
  return (
    <div className="pb-band" role="status" data-testid={IDS.band}>
      <span>{text}</span>
      <Button variant="secondary" size="row" data-testid={IDS.bandReview} onClick={() => onReview(first)}>
        Review
      </Button>
    </div>
  );
}

function EmptyState({ offline, onAsk }: { readonly offline: boolean; readonly onAsk: () => void }) {
  return (
    <div className="pb-empty" data-testid={IDS.empty}>
      <h2>No playbooks yet.</h2>
      <p>Studio ships none. A playbook is behaviour Wright writes with you in plain English: when it runs, what it does, how much it may spend. Every value Wright chooses is a proposal you can change.</p>
      <Button variant="primary" size="standalone" data-testid={IDS.askWright} disabled={offline} title={offline ? "Needs the kernel" : undefined} onClick={onAsk}>
        Ask Wright for the first one
      </Button>
    </div>
  );
}

function ErrorCard({ error, onRetry }: { readonly error: ResourceError; readonly onRetry: () => void }) {
  return (
    <div className="pb-fail" role="alert" data-testid={IDS.error}>
      <h2>Couldn't load playbooks</h2>
      <ReadSentence latest={error} step={{ action: "Read the playbooks", request: "GET /playbooks" }} down="The kernel is not reachable, so the playbooks can't load.">
        {(why) => <p>{`${why} Nothing on this screen was changed.`}</p>}
      </ReadSentence>
      <div className="pb-fail-actions">
        <Button variant="secondary" size="standalone" data-testid={IDS.retry} onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  );
}

/** The key that moves focus between a group's rows: J down, K up, as the mockup's. Typing in a field is never taken. */
export function useRowKeys(rootRef: { readonly current: HTMLElement | null }): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key !== "j" && event.key !== "k") return;
      if (isComposingKey(event) || isEditableTarget(event.target)) return;
      // Nothing runs behind an open dialog or the ⌘K palette.
      if (document.querySelector('[aria-modal="true"], [data-testid="command-palette"]') !== null) return;
      const root = rootRef.current;
      if (root === null) return;
      const active = document.activeElement;
      const group = (active instanceof Element ? active.closest("[data-nav-group]") : null) ?? root.querySelector("[data-nav-group]");
      if (group === null || !root.contains(group)) return;
      const items = Array.from(group.querySelectorAll<HTMLElement>("[data-nav]"));
      if (items.length === 0) return;
      const rowOf = (el: Element): Element => el.closest("[data-nav-row]") ?? el;
      const here = active instanceof Element && group.contains(active) ? rowOf(active) : null;
      const at = here === null ? -1 : items.findIndex((el) => rowOf(el) === here);
      const next = items[Math.min(items.length - 1, Math.max(0, at + (event.key === "j" ? 1 : -1)))];
      if (next === undefined) return;
      event.preventDefault();
      next.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rootRef]);
}

interface Tagged {
  readonly id: number;
  readonly notice: Notice;
}

function PlaybooksView({ api, registry, opened, came }: { readonly api: StudioBridge; readonly registry: CommandRegistry; readonly opened: OpenedAt | undefined; readonly came: CameFrom | undefined }) {
  const snapshot = useLiveStore(api);
  // hk-1: the kernel leaves archived playbooks out unless asked; "Show archived" reads the resource that has them.
  const [showArchived, setShowArchived] = useKept("playbooks:archived", false);
  const shownResource = showArchived ? "archivedPlaybooks" : "playbooks";
  const playbooksRead = useResource(shownResource, api);
  const triggersRead = useResource("triggers", api);
  const approvalsRead = useResource("approvals", api);
  const agentsRead = useResource("agents", api);
  // The shell's contract (`shell/last-known.ts`): the shell draws the one band while the kernel does not answer, and
  // `connecting` is the first attempt, not a loss. The screen keeps its last data under the band and turns writes off.
  const reach = useKernelReach(api);
  const offline = reach.offline;
  const live = snapshot.connection.state === "live";
  const eventId = newestRelevantEventId(snapshot.eventLog);

  const playbooks = playbooksRead?.data?.playbooks;
  const usageWindow = playbooksRead?.data?.usage_window;
  const triggers = triggersRead?.data?.triggers;
  const approvals = approvalsRead?.data?.approvals;
  const roster = agentsRead?.data?.agents;
  const triggerOf = (playbook: PlaybookListing): Trigger | undefined => (playbook.trigger_id === null ? undefined : triggers?.find((t) => t.id === playbook.trigger_id));

  const rootRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useKept<View>("playbooks:view", opened === undefined ? LIST_VIEW : { kind: "detail", id: opened.id });
  const openId = view.kind === "list" ? undefined : view.id;
  const current = openId === undefined ? undefined : playbooks?.find((p) => p.id === openId);
  const runs = useRuns(api, openId, eventId, live);
  const versions = useVersions(api, openId, eventId, live);
  const lastRuns = useLastRuns(api, view.kind === "list" ? (playbooks ?? []).map((p) => p.id) : [], eventId, live);
  const tokensToday = useTokensToday(api, eventId, live, view.kind === "list");
  const owner = current === undefined ? undefined : roster?.find((agent) => agent.id === current.owning_agent);
  // The title bar shows the count line on the list and the slug on a playbook's detail; the other views show nothing.
  usePublishSubtitle(view.kind === "list" ? { kind: "list" } : view.kind === "detail" && current !== undefined ? { kind: "detail", slug: current.slug } : { kind: "none" });

  const place = view.kind === "list" ? undefined : (current?.slug ?? `playbook #${view.id}`);
  usePlaceName(place === undefined || view.kind === "list" || view.kind === "detail" ? place : `${view.kind === "edit" ? "Edit" : "History"} of ${place}`, undefined, openId === undefined ? undefined : { kind: "playbook", id: openId });
  // D191: Back or Forward to a playbook the kernel no longer lists lands on the list, and says so.
  useGoneAfterReturn(view.kind === "list" || current !== undefined ? "here" : playbooks === undefined ? "reading" : "gone", () => {
    if (opened === undefined) setView(LIST_VIEW);
    navigation.fallBack(PLAYBOOKS_HASH, "That playbook is no longer in the kernel's list, so this is the list of playbooks.");
  });

  const [turnOn, setTurnOn] = useState<number | undefined>(undefined);
  const [offNotice, setOffNotice] = useState<Tagged | undefined>(undefined);
  const [runNotice, setRunNotice] = useState<Tagged | undefined>(undefined);
  // hk-1: Archive / Restore's answer. A refusal stays on the playbook's card; a done archive goes back to the list
  // (an archived playbook leaves it unless archived ones are shown), so its notice is shown there too.
  const [archiveNotice, setArchiveNotice] = useState<Tagged | undefined>(came?.notice === undefined ? undefined : { id: came.id, notice: came.notice });
  // The playbook whose card has its Live confirm open: nothing is sent while it is.
  const [liveAsk, setLiveAsk] = useState<number | undefined>(undefined);
  const [pending, setPending] = useState<string | null>(null);
  const guard = useRef<InFlightGuard | null>(null);
  guard.current ??= inFlightGuard();

  // A view change unmounts the control the owner used: say which control takes focus.
  const focusAfter = useRef<string | null>(null);
  // Come up from a playbook's own address: its row takes the focus, once the list is there.
  const owed = useRef(came === undefined ? undefined : `[data-pb-open="${came.id}"]`);
  const listed = playbooks !== undefined;
  useLayoutEffect(() => {
    if (!listed || owed.current === undefined) return;
    rootRef.current?.querySelector<HTMLElement>(owed.current)?.focus({ preventScroll: true });
    owed.current = undefined;
  }, [listed]);
  useLayoutEffect(() => {
    const selector = focusAfter.current;
    if (selector === null) return;
    focusAfter.current = null;
    rootRef.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }, [view]);
  const show = (next: View, focus: string): void => {
    focusAfter.current = focus;
    // A confirm belongs to the card it was opened on: leaving the view drops it (the Live command sets it again after).
    setLiveAsk(undefined);
    if (next.kind === "list" && opened !== undefined) {
      opened.onUp();
      return;
    }
    // D191: a playbook, its edit form and its history are steps of their own: up goes back along them, a new one is added.
    const step = next.kind === "list" ? "" : `${next.kind}:${next.id}`;
    if (navigation.up(step)) return;
    navigation.open(step);
    setView(next);
  };
  const back = (): void => {
    if (view.kind === "list") return;
    if (view.kind === "detail") show({ kind: "list" }, `[data-pb-open="${view.id}"]`);
    else show({ kind: "detail", id: view.id }, view.kind === "edit" ? `[data-testid="${IDS.editFields}"]` : `[data-testid="${IDS.history}"]`);
  };

  /** One write at a time: a second while one is pending is dropped, and resolves `undefined`. */
  const guarded = async <T,>(key: string, fn: () => Promise<T>): Promise<T | undefined> => {
    let result: T | undefined;
    await guard.current?.run(async () => {
      setPending(key);
      try {
        result = await fn();
      } finally {
        setPending(null);
      }
    });
    return result;
  };

  const askWright = (): void => {
    navigate(threadHash(WRIGHT));
    requestComposerFocus(WRIGHT);
  };
  const editInEnglish = (playbook: PlaybookListing): void => {
    // The thread takes this line once when it mounts, into the composer, and sends nothing.
    handOffComposerText(WRIGHT, handoffLine(playbook));
    navigate(threadHash(WRIGHT));
  };
  const askDryRunEnable = (playbook: PlaybookListing): void => {
    // The thread takes this line once when it mounts, into the composer, and sends nothing.
    handOffComposerText(WRIGHT, dryRunEnableLine(playbook));
    navigate(threadHash(WRIGHT));
  };
  const turnOff = (playbook: PlaybookListing): void => {
    void guarded(`off:${playbook.id}`, async () => {
      const outcome = await write(api, "/playbooks/:id/off", { id: playbook.id }, undefined, ["playbooks", "triggers"]);
      setOffNotice(outcome.ok ? undefined : { id: playbook.id, notice: { tone: "danger", text: `Turn off: ${outcome.text}`, report: outcome.failure.report } });
      if (outcome.ok) setTurnOn(undefined);
    });
  };
  const runNow = (playbook: PlaybookListing): void => {
    void guarded(`run:${playbook.id}`, async () => {
      const outcome = await write<PlaybookRunResponse>(api, "/playbooks/:id/run", { id: playbook.id }, undefined, ["playbooks", "triggers"]);
      setRunNotice({
        id: playbook.id,
        notice: outcome.ok
          ? { tone: "ok", text: outcome.body.created ? `Run queued (#${outcome.body.queue_id}).` : `That run was already queued (#${outcome.body.queue_id}).` }
          : { tone: "danger", text: `Run now: ${outcome.text}`, report: outcome.failure.report },
      });
      if (outcome.ok) runs.refetch();
    });
  };
  const setField = (playbook: PlaybookListing, field: KernelPolicyField, value: string): Promise<WriteOutcome<PlaybookChangeResponse> | undefined> =>
    guarded(`set:${playbook.id}:${field}`, async () => {
      const outcome = await write<PlaybookChangeResponse>(api, "/playbooks/:id/set", { id: playbook.id }, { field, value }, ["playbooks", "triggers"]);
      if (outcome.ok) {
        runs.refetch();
        versions.refetch();
      }
      return outcome;
    });
  const open = (playbook: PlaybookListing): void => show({ kind: "detail", id: playbook.id }, "[data-pb-back]");
  /** The ⌘K Live command: the card, with its confirm open. Sends nothing. */
  const askLive = (playbook: PlaybookListing): void => {
    show({ kind: "detail", id: playbook.id }, "[data-pb-back]");
    setLiveAsk(playbook.id);
  };
  /** The ⌘K Draft command: `mode draft` at once, from any view; a refusal shows on the card's status line. */
  const setModeDraft = (playbook: PlaybookListing): void => {
    void setField(playbook, "mode", "draft").then((outcome) => {
      if (outcome !== undefined && !outcome.ok) setRunNotice({ id: playbook.id, notice: { tone: "danger", text: `Set mode draft: ${outcome.text}`, report: outcome.failure.report } });
    });
  };

  const archive = (playbook: PlaybookListing, to: "archive" | "restore"): void => {
    void guarded(`archive:${playbook.id}`, async () => {
      const outcome = await write<PlaybookChangeResponse>(api, to === "archive" ? "/playbooks/:id/archive" : "/playbooks/:id/restore", { id: playbook.id }, undefined, [
        "playbooks",
        "archivedPlaybooks",
        "triggers",
      ]);
      if (!outcome.ok) {
        setArchiveNotice({ id: playbook.id, notice: { tone: "danger", text: `${to === "archive" ? "Archive" : "Restore"}: ${outcome.text}`, report: outcome.failure.report } });
        return;
      }
      const name = safe(playbook.name);
      const text = !outcome.body.changed
        ? `${name} was ${to === "archive" ? "already archived" : "not archived"}.`
        : to === "archive"
          ? `${name} was archived: turned off, its versions and runs kept.`
          : `${name} was restored. It is still off.`;
      if (to === "archive" && opened !== undefined) {
        opened.onUp({ tone: "ok", text });
        return;
      }
      setArchiveNotice({ id: playbook.id, notice: { tone: "ok", text } });
      if (to === "archive" && !showArchived) show({ kind: "list" }, `[data-testid="${IDS.list}"]`);
    });
  };

  const actions: PlaybookActions = { offline, pending, turnOff, revealTurnOn: (p) => setTurnOn(p.id), runNow, editInEnglish, archive };

  usePlaybooksCommands(
    registry,
    { playbooks: playbooks ?? [], current: view.kind === "list" ? undefined : current, offline },
    {
      askWright,
      open,
      editInEnglish,
      editFields: (p) => show({ kind: "edit", id: p.id }, "[data-pb-back]"),
      showHistory: (p) => show({ kind: "history", id: p.id }, "[data-pb-back]"),
      askLive,
      setModeDraft,
      askDryRunEnable,
    },
  );
  useRowKeys(rootRef);

  // An archived playbook opened by its address (a past run's) is in the other list.
  const elsewhere = opened !== undefined && view.kind !== "list" && playbooks !== undefined && current === undefined && !showArchived;
  useEffect(() => {
    if (elsewhere) setShowArchived(true);
  }, [elsewhere, setShowArchived]);

  // D326: the search, the filter and the pages of the list.
  const [query, setQuery] = useKept("playbooks:find", "");
  const [filter, setFilter] = useKept<Filter>("playbooks:filter", "all");
  const { shown, more } = useShown("playbooks:shown", `${filter}|${query}`);
  const now = new Date();
  const found = (playbooks ?? []).filter((p) => {
    if (!finds(query, [safe(p.name), p.slug, safeBlock(p.intent), p.owning_agent, p.model, startWords(triggerOf(p), now), triggerText(triggerOf(p), p)])) return false;
    if (filter === "needs") return needsOwner(p, playbookStatus(p, triggerOf(p), approvals, lastRuns.get(p.id)?.data, now));
    return filter === "all" || (filter === "on") === isOn(p);
  });

  const error = playbooksRead?.error;
  let body: ReactNode;
  let state: string;
  if (view.kind !== "list") {
    state = view.kind;
    if (current === undefined) {
      body = (
        <div className="pb-main">
          <PlaybookCrumb parent="Playbooks" current={`playbook #${view.id}`} onBack={back} />
          {playbooks === undefined ? (
            error === undefined ? (
              <Skeleton rows={2} what="this playbook" />
            ) : (
              <ErrorCard error={error} onRetry={() => liveStoreFor(api).refetch(shownResource)} />
            )
          ) : (
            <p className="pb-cap" role="status">
              This playbook is not in the kernel's playbook list.
            </p>
          )}
        </div>
      );
    } else if (view.kind === "detail") {
      body = (
        <PlaybookDetail
          // Per-playbook local state (the Mode note, the Wright offer) must not follow the owner to another playbook (the open command can switch with the card open).
          key={current.id}
          playbook={current}
          trigger={triggerOf(current)}
          owner={owner === undefined ? undefined : { agent: owner, state: agentAvatarState(owner, approvals) }}
          approval={pendingEnableApproval(approvals, current)}
          runs={runs}
          actions={actions}
          turnOnOpen={turnOn === current.id}
          offNotice={offNotice?.id === current.id ? offNotice.notice : undefined}
          runNotice={runNotice?.id === current.id ? runNotice.notice : undefined}
          onBack={back}
          onEdit={() => show({ kind: "edit", id: current.id }, "[data-pb-back]")}
          onHistory={() => show({ kind: "history", id: current.id }, "[data-pb-back]")}
          liveAskOpen={liveAsk === current.id}
          onAskLive={(p) => setLiveAsk(p.id)}
          onCancelLive={() => setLiveAsk(undefined)}
          onSet={setField}
          onAskDryRunEnable={askDryRunEnable}
          archiveNotice={archiveNotice?.id === current.id ? archiveNotice.notice : undefined}
          usageWindow={usageWindow}
        />
      );
    } else if (view.kind === "edit") {
      body = <PlaybookEdit playbook={current} actions={actions} onSet={setField} onBack={back} atLimit={<PlaybookAtLimit key={current.id} api={api} id={current.id} number={current.token_limit_per_day} />} />;
    } else {
      body = <PlaybookHistory playbook={current} versions={versions} onBack={back} />;
    }
  } else if (playbooks === undefined) {
    if (error === undefined) {
      state = "loading";
      body = (
        <Skeleton rows={3} what="playbooks" testId={IDS.loading} />
      );
    } else {
      state = "error";
      body = <ErrorCard error={error} onRetry={() => liveStoreFor(api).refetch(shownResource)} />;
    }
  } else if (playbooks.length === 0) {
    state = offline ? "unreachable" : "empty";
    body = (
      <>
        {archiveNotice === undefined ? null : <ArchiveNotice notice={archiveNotice.notice} />}
        <EmptyState offline={offline} onAsk={askWright} />
      </>
    );
  } else {
    const drafts = draftsOf(playbooks);
    state = offline ? "unreachable" : drafts.length > 0 ? "waiting" : "populated";
    const revealed = turnOn === undefined ? undefined : playbooks.find((p) => p.id === turnOn);
    body = (
      <>
        <WaitingBand drafts={drafts} onReview={open} />
        {archiveNotice === undefined ? null : <ArchiveNotice notice={archiveNotice.notice} />}
        {found.length === 0 ? <p className="pb-cap" role="status">No playbook matches.</p> : <PlaybookTable playbooks={found.slice(0, shown)} lastRuns={lastRuns} tokensToday={tokensToday} offline={offline} actions={actions} triggerOf={triggerOf} onOpen={open} usageWindow={usageWindow} />}
        <ShowMore total={found.length} shown={shown} onMore={more} />
        {offNotice === undefined ? null : (
          <FailureLine report={offNotice.notice.report}>
            <p className="pb-notice" data-tone={offNotice.notice.tone} role="alert" data-testid={IDS.notice}>
              {offNotice.notice.text}
            </p>
          </FailureLine>
        )}
        {revealed === undefined || stateOf(revealed) === "on" ? null : <TurnOnNote playbook={revealed} approval={pendingEnableApproval(approvals, revealed)} actions={actions} />}
        <p className="pb-cap" data-testid="playbooks-foot">{`${found.length === playbooks.length ? playbooks.length : `${found.length} of ${playbooks.length}`} ${playbooks.length === 1 ? "playbook" : "playbooks"}. Press one for what it does, its limits, versions and runs.`}</p>
      </>
    );
  }

  const showToolbar = view.kind === "list" && playbooks !== undefined && playbooks.length > 0;
  // hk-1: the toggle shows whenever the list has answered, also when it is empty (every playbook may be archived).
  const showToggle = view.kind === "list" && playbooks !== undefined;
  return (
    <div className="playbooks" ref={rootRef} data-testid={IDS.screen} data-state={state} data-offline={offline ? "true" : undefined}>
      {offline && !reach.shellBand ? <KernelBand testId={IDS.kernelBand} /> : null}
      {showToggle ? (
        <div className="pb-tbar">
          {showToolbar ? <FilterBar find="Find a playbook" query={query} onQuery={setQuery} filters={FILTERS} filter={filter} onFilter={setFilter} testId="playbooks-filter" /> : null}
          <label className="pb-archived-toggle" title={windowText(usageWindow)}>
            <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} data-testid="pb-show-archived" /> Show archived
          </label>
          {showToolbar ? (
            <Button variant="secondary" size="standalone" data-testid={IDS.askWright} icon={<Icon name="chat" className="pb-glyph" />} disabled={offline} title={offline ? "Needs the kernel" : undefined} onClick={askWright}>
              Ask Wright for a playbook
            </Button>
          ) : null}
        </div>
      ) : null}
      {body}
    </div>
  );
}
