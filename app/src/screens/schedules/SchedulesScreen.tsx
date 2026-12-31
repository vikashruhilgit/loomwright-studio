// Schedules & triggers (phase 7 items 05 and 16): a tab of Automations since D326. The list is every schedule and trigger
// with what it waits for, what it starts, when it last looked and when it is next, and its switch; beside it is what is
// coming up ("Upcoming · Today", then "Later"). One of them opened is a page of its own: all its details, and every time
// it fired with what came of it (`../automations/HistoryList.tsx`). The count line ("5 upcoming · 4 triggers on") is the
// title bar's (`./Subtitle.tsx`).
//
// Data. `GET /schedule` is read here, on mount and again when a `trigger_*`, `wakeup_*` or `playbook_*` event arrives on
// the live feed (throttled to one read per `REFETCH_THROTTLE_MS`). The trigger list is the live store's own `triggers`
// resource (`GET /triggers?all=1`, disabled ones too) and playbook names and status come from its `playbooks` resource
// (`all=1`, the ones that are off too); this screen edits no shared store file. A trigger whose playbook is off
// (`isPlaybookOff`: the kernel's own gate) says so on its row and in the upcoming list. A refetch
// keeps the rows on screen until the answer lands (no skeleton, rows keyed by id), so a live update
// moves nothing already shown. A status 0 answer is "kernel unreachable", never "nothing
// scheduled": the screen keeps its last data (held per bridge in `./last-read.ts`, so leaving and coming back
// keeps it too), marks it "last known" and disables every control that needs the kernel; the shell
// draws the shared band above it.
//
// Writes. A switch calls `POST /triggers/:id/on|off`. A `409 needs_confirmation` (a
// `once` whose time has passed) asks first and resends with `{"confirm": true}` only
// after the owner confirms; any other refusal shows the kernel's `error` code in the
// row. The screen reads the result through the same routes as ever, never a local edit.
//
// Keys. Everything is reachable by Tab, Enter and Space; J and K move between the rows
// of the trigger list and of the history; Escape closes the confirm and focus returns
// to the switch that opened it (or, if it is gone, to the trigger's row).
//
// Every string from the kernel (a trigger's text, a wake-up's reason, a playbook's name,
// a fire's reason) is untrusted data: a React text child, never markup.
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { PlaybookListing, ScheduleEntry, StudioBridge, Trigger } from "../../api/contract";
import { commandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { KernelBand } from "../../shell/KernelStates";
import { useKernelReach } from "../../shell/last-known";
import { liveStoreFor, useLiveStore, useResource } from "../../store/react";
import { cancelWakeup, removeTrigger, setTriggerEnabled } from "./actions";
import { SCHEDULES_OWNER, schedulesCommands } from "./commands";
import {
  type EndKind,
  SCHEDULES_TEST_IDS as IDS,
  endFailure,
  entryName,
  iconOf,
  isCancellable,
  isPlaybookOff,
  lastResultWords,
  newestScheduleEventId,
  safe,
  specLine,
  splitUpcoming,
  timelineTime,
  offlineToggle,
  toggleOutcome,
  triggerName,
  whenLabel,
  wakeupNote,
} from "./model";
import { KindIcon, PlaybookOffNote, RefreshGlyph, Skeleton, WarnGlyph } from "./parts";
import { useFeedRefetch, useScheduleRead } from "./useSchedule";
import "./schedules.css";
import { useKept, usePlaceName } from "../../shell/navigation";
import { Crumb, useCrumbFocus } from "../../shell/Crumb";
import { FilterBar, type FilterChoice, ShowMore, finds, useShown } from "../../components/FilterBar/FilterBar";
import { HistoryList } from "../automations/HistoryList";
import { MISSED_HASH, SCHEDULES_NAME, playbookHash } from "../automations/route";
import { startWords } from "../automations/rows";
import { FailureLine } from "../../components/Failure/Failure";
import { ReadFailure, isDown, untold } from "../../components/Failure/ReadFailure";
import { type Failure, type ReadStep, asSentence } from "../../components/Failure/failure-model";

function isEditable(target: HTMLElement): boolean {
  return target.isContentEditable || target.matches("input, textarea, select");
}

// ---- Parts ------------------------------------------------------------------------------------------

interface TimelineProps {
  readonly entries: readonly ScheduleEntry[];
  readonly triggers: readonly Trigger[] | undefined;
  readonly playbooks: readonly PlaybookListing[] | undefined;
  readonly now: Date;
  readonly offline: boolean;
  readonly onOpen: (triggerId: number) => void;
  readonly onCancel: (entry: ScheduleEntry, name: string) => void;
}

/** One list of upcoming entries (the Today list or the Later one), named by the heading `labelledBy`. */
function Entries({ entries, triggers, playbooks, now, offline, onOpen, onCancel, labelledBy }: TimelineProps & { readonly labelledBy: string }) {
  return (
    <ul className="schedules-tl" aria-labelledby={labelledBy}>
      {entries.map((entry) => {
        // A trigger entry's kind and spec come from the trigger's own row; until it is loaded, a generic icon and no spec.
        const row = entry.kind === "trigger" ? triggers?.find((t) => t.id === entry.id) : undefined;
        const spec = entry.kind === "wakeup" ? wakeupNote(entry) : row === undefined ? "" : startWords(row, now);
        const name = entryName(entry, playbooks);
        return (
          <li key={`${entry.kind}-${entry.id}`} data-testid={IDS.entry} data-kind={entry.kind} data-id={entry.id}>
            <time className="schedules-cap schedules-tn" dateTime={entry.at}>
              {timelineTime(entry.at, now)}
            </time>
            <span className="schedules-rail">
              <span className="schedules-pip">
                <KindIcon kind={entry.kind === "wakeup" ? "wakeup" : iconOf(row?.kind)} />
              </span>
            </span>
            <div className="schedules-item">
              {/* Up to two lines; one still too long ends in an ellipsis and carries its full text as a tooltip. */}
              {row === undefined ? (
                <b className="schedules-clip schedules-clamp" data-testid={IDS.entryName} title={name}>
                  {name}
                </b>
              ) : (
                <button type="button" className="schedules-select schedules-clip schedules-clamp" data-testid={IDS.entryName} title={name} onClick={() => onOpen(row.id)}>
                  {name}
                </button>
              )}
              <span className="schedules-cap schedules-clip schedules-clamp" title={spec === "" ? undefined : spec} data-testid={IDS.entrySpec}>
                {spec}
              </span>
              {entry.kind === "trigger" && isPlaybookOff(entry.playbook, playbooks) ? <PlaybookOffNote /> : null}
            </div>
            {isCancellable(entry) ? (
              <Button size="row" variant="ghost" aria-label={`Cancel ${name}`} disabled={offline} title={offline ? "Needs the kernel" : undefined} onClick={() => onCancel(entry, name)} data-testid={IDS.cancelWakeup}>
                Cancel
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The region under the "Upcoming · Today" heading: the entries due on `now`'s local day, then, under "Later", the rest, so
 * nothing the route sent is hidden. The region is the one `IDS.timeline` element; every entry is an `IDS.entry`.
 */
function Timeline(props: TimelineProps) {
  const { today, later } = splitUpcoming(props.entries, props.now);
  return (
    <div className="schedules-tlr" data-testid={IDS.timeline}>
      {today.length === 0 ? (
        <p className="schedules-cap schedules-pad" data-testid={IDS.todayEmpty}>
          Nothing else is due today.
        </p>
      ) : (
        <Entries {...props} entries={today} labelledBy="schedules-upcoming-h" />
      )}
      {later.length === 0 ? null : (
        <>
          <h3 className="schedules-label" id="schedules-later-h" data-testid={IDS.laterHeading}>
            Later
          </h3>
          <Entries {...props} entries={later} labelledBy="schedules-later-h" />
        </>
      )}
    </div>
  );
}

/** What a trigger's `last_result` says beside its last time, when that isn't a plain fire. */
function lastNote(trigger: Trigger): string | undefined {
  if (trigger.watch?.failed === true) return "the look failed";
  // The column says "Last looked" already.
  if (trigger.last_result === "nothing_new") return "nothing new";
  return trigger.last_result === null || trigger.last_result === "fired" ? undefined : lastResultWords(trigger.last_result);
}

/** When it last looked, for one that says so; else when it last fired. */
function lastTime(trigger: Trigger, now: Date): string {
  const at = trigger.watch?.looked_at ?? trigger.last_fired_at;
  return at === null ? "Not yet" : whenLabel(at, now);
}

type Filter = "all" | "times" | "events" | "off";
const FILTERS: readonly FilterChoice<Filter>[] = [
  { id: "all", label: "All" },
  { id: "times", label: "Times" },
  { id: "events", label: "Events" },
  { id: "off", label: "Off" },
];
const isTime = (trigger: Trigger): boolean => trigger.kind === "cron" || trigger.kind === "once";

function Detail({ trigger, name, playbook, now, offline, onDelete }: { readonly trigger: Trigger; readonly name: string; readonly playbook: PlaybookListing | undefined; readonly now: Date; readonly offline: boolean; readonly onDelete: () => void }) {
  const { watch } = trigger;
  const spec = specLine(trigger, now);
  const next = trigger.next_fire_at === null ? (trigger.enabled ? "not scheduled" : "not scheduled while off") : whenLabel(trigger.next_fire_at, now);
  return (
    <section className="schedules-detail" aria-labelledby="schedules-detail-h" data-testid={IDS.detail} data-id={trigger.id}>
      <div className="schedules-dhead">
        <h2 id="schedules-detail-h" className="schedules-title" data-testid={IDS.detailName}>
          {name}
        </h2>
        <Badge>{safe(trigger.kind)}</Badge>
        <Badge tone={trigger.enabled ? "ok" : "neutral"}>{trigger.enabled ? "on" : "off"}</Badge>
        <span className="schedules-spacer" />
        <Button size="row" variant="ghost" disabled={offline} title={offline ? "Needs the kernel" : undefined} onClick={onDelete} data-testid={IDS.remove}>
          Delete
        </Button>
      </div>
      <dl className="schedules-kv">
        <dt>Waits for</dt>
        <dd>{startWords(trigger, now)}</dd>
        <dt>Starts</dt>
        <dd>
          {playbook === undefined ? (
            name
          ) : (
            <a className="schedules-link schedules-link-body" href={playbookHash(playbook.id)}>
              {safe(playbook.name)}
            </a>
          )}
          {trigger.enabled && playbook !== undefined && isPlaybookOff(trigger.playbook, [playbook]) ? <PlaybookOffNote /> : null}
        </dd>
        {watch === undefined ? (
          <>
            <dt>Fires on</dt>
            <dd>{spec}</dd>
          </>
        ) : (
          <>
            <dt>What counts</dt>
            <dd>{safe(watch.counts)}</dd>
            <dt>When it looks</dt>
            <dd>{safe(watch.looks)}</dd>
          </>
        )}
        <dt>{watch === undefined ? "Next fire" : "Next look"}</dt>
        <dd data-testid={IDS.detailNext}>{next}</dd>
        {watch === undefined ? (
          <>
            <dt>Last time</dt>
            <dd>{lastTime(trigger, now)}</dd>
            <dt>Last result</dt>
            <dd>{lastResultWords(trigger.last_result)}</dd>
          </>
        ) : (
          <>
            <dt>Last look</dt>
            <dd data-testid={IDS.lastLook}>{watch.looked_at === null ? "It hasn't looked yet." : `${whenLabel(watch.looked_at, now)}. ${watch.failed ? "It failed. " : ""}${safe(watch.found ?? "")}`}</dd>
            <dt>Last start</dt>
            <dd>{watch.started_at === null ? "none yet" : whenLabel(watch.started_at, now)}</dd>
          </>
        )}
        <dt>Owner</dt>
        <dd>{safe(trigger.owning_agent)}</dd>
        <dt>Set up by</dt>
        <dd>{`${safe(trigger.created_by)}, ${whenLabel(trigger.created_at, now)}`}</dd>
      </dl>
    </section>
  );
}

// ---- The screen ---------------------------------------------------------------------------------------

const READ: ReadStep = { action: "Read the schedule", request: "GET /schedule" };

export interface SchedulesScreenProps {
  readonly api: StudioBridge;
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
  /** The open one, when the address says which (D326). Without it the screen keeps its own. */
  readonly address?: { readonly id: number | undefined; readonly open: (id: number | undefined) => void };
}

interface Confirm {
  readonly id: number;
  readonly name: string;
}

/** What the owner is asked about before it ends for good (D322). */
interface Ending extends Confirm {
  readonly kind: EndKind;
  /** What ends with it. */
  readonly consequence: string;
}

export function SchedulesScreen({ api, registry = commandRegistry, address }: SchedulesScreenProps) {
  const { connection, eventLog } = useLiveStore(api);
  const triggersRes = useResource("triggers", api);
  const playbooksRes = useResource("playbooks", api);
  const { read, refetch: refetchSchedule } = useScheduleRead(api);

  const triggers = triggersRes?.data?.triggers;
  const playbooks = playbooksRes?.data?.playbooks;
  const [ownId, setOwnId] = useKept<number | undefined>("schedules:selected", undefined);
  const selectedId = address === undefined ? ownId : address.id;
  const setSelectedId = address === undefined ? setOwnId : address.open;
  const selected = triggers?.find((t) => t.id === selectedId);
  usePlaceName(undefined, undefined, selected === undefined ? undefined : { kind: "trigger", id: selected.id });
  const [query, setQuery] = useKept("schedules:find", "");
  const [filter, setFilter] = useKept<Filter>("schedules:show", "all");
  const { shown, more } = useShown("schedules:shown", `${filter}|${query}`);
  /** The open one's history reads again when the owner presses Refresh. */
  const [again, setAgain] = useState(0);

  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const [rowErrors, setRowErrors] = useState<Readonly<Record<number, Failure>>>({});
  const [confirm, setConfirm] = useState<Confirm | undefined>(undefined);
  const [ending, setEnding] = useState<Ending | undefined>(undefined);
  const [endError, setEndError] = useState<Failure | undefined>(undefined);
  const inFlight = useRef(new Set<number>());
  const openId = useRef(selectedId);
  openId.current = selectedId;
  const switchRefs = useRef(new Map<number, HTMLButtonElement>());
  const selectRefs = useRef(new Map<number, HTMLButtonElement>());
  const refreshButton = useRef<HTMLButtonElement>(null);
  // "Try again" is replaced by the schedule when the read lands; focus follows to Refresh, only if that click armed it.
  const retried = useRef(false);

  // The shell draws the one band while the store reads `reconnecting` or `unreachable`; this screen draws it only
  // when its own read answered status 0 before the store noticed, so exactly one band is on screen.
  const reach = useKernelReach(api);
  const scheduleUnreachable = isDown(read.latest);
  const offline = reach.offline || scheduleUnreachable;

  // What the owner presses also asks for the triggers and the playbooks: their own reads can be the one that failed.
  const refreshAll = useCallback(() => {
    liveStoreFor(api).refetch("triggers");
    liveStoreFor(api).refetch("playbooks");
    refetchSchedule();
    setAgain((n) => n + 1);
  }, [api, refetchSchedule]);
  const refetchRef = useRef(refreshAll);
  refetchRef.current = refreshAll;

  useFeedRefetch(newestScheduleEventId(eventLog), refetchSchedule);

  // "It may be restarting; this window reconnects on its own": once the feed is live again, ask again.
  const live = connection.state === "live";
  const scheduleUnanswered = read.latest?.kind === "unreachable" || read.latest?.kind === "failed";
  useEffect(() => {
    if (live && scheduleUnanswered) refetchSchedule();
  }, [live, scheduleUnanswered, refetchSchedule]);

  // Palette commands: registered while mounted, read through a ref so they are registered once.
  const commandState = useRef({ offline });
  commandState.current = { offline };
  useEffect(
    () =>
      registry.register(
        SCHEDULES_OWNER,
        schedulesCommands(
          () => ({ offline: commandState.current.offline }),
          () => ({
            showMissed: () => {
              window.location.hash = MISSED_HASH;
            },
            refresh: () => refetchRef.current(),
          }),
        ),
      ),
    [registry],
  );

  // Going up unmounts the button that was pressed: focus goes back to the row that opened that trigger.
  const returnTo = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (selectedId !== undefined || returnTo.current === undefined) return;
    const id = returnTo.current;
    returnTo.current = undefined;
    selectRefs.current.get(id)?.focus();
  }, [selectedId]);

  // The confirm is gone: focus is back on the switch that opened it (the dialog restores it); if that is gone, on the trigger's switch.
  const confirmedId = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (confirm !== undefined) {
      confirmedId.current = confirm.id;
      return;
    }
    const id = confirmedId.current;
    confirmedId.current = undefined;
    if (id === undefined) return;
    const active = document.activeElement;
    if (active === null || active === document.body) switchRefs.current.get(id)?.focus();
  }, [confirm]);

  const toggle = async (id: number, name: string, enabled: boolean, confirmed: boolean) => {
    if (inFlight.current.has(id)) return;
    // Offline, the switch is disabled, but a confirm dialog opened before the kernel dropped can still ask: say so in the row.
    if (offline) {
      setRowErrors((prev) => ({ ...prev, [id]: offlineToggle(enabled) }));
      return;
    }
    inFlight.current.add(id);
    setBusy(new Set(inFlight.current));
    setRowErrors((prev) => {
      const { [id]: _gone, ...rest } = prev;
      return rest;
    });
    const reply = await setTriggerEnabled(api, id, enabled, confirmed);
    inFlight.current.delete(id);
    setBusy(new Set(inFlight.current));
    const outcome = toggleOutcome(reply, confirmed, enabled);
    if (outcome.kind === "done") {
      // The kernel's `trigger_toggled` event would bring the same answer; asking now keeps the screen from waiting on the feed.
      refetchRef.current();
    } else if (outcome.kind === "confirm") setConfirm({ id, name });
    else setRowErrors((prev) => ({ ...prev, [id]: outcome.failure }));
  };

  const end = async ({ kind, id }: Ending) => {
    setEnding(undefined);
    setEndError(undefined);
    const failure = endFailure(await (kind === "trigger" ? removeTrigger(api, id) : cancelWakeup(api, id)), kind);
    if (failure !== undefined) setEndError(failure);
    // The owner may have gone on to another one while the kernel answered.
    else if (kind === "trigger" && openId.current === id) setSelectedId(undefined);
    refetchRef.current();
    // The control that was pressed goes with what it ended.
    refreshButton.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key !== "j" && key !== "k") return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || isEditable(target)) return;
    const group = target.closest<HTMLElement>("[data-nav-group]");
    if (group === null) return;
    const rows = [...group.querySelectorAll<HTMLElement>("[data-nav-row]")];
    const at = rows.findIndex((row) => row.contains(target));
    if (at < 0) return;
    const next = rows[Math.min(rows.length - 1, Math.max(0, at + (key === "j" ? 1 : -1)))];
    event.preventDefault();
    (next?.querySelector<HTMLElement>("[data-nav-focus]") ?? next)?.focus();
  };

  const crumb = useCrumbFocus(selectedId);
  const now = new Date();
  const entries = read.lastOk?.entries;
  const hasData = entries !== undefined;
  const latest = read.latest;
  const failed = untold(latest);
  const triggersLoaded = triggers !== undefined;
  const nothingScheduled = hasData && entries.length === 0 && triggersLoaded && triggers.length === 0;

  const refresh = (
    <Button ref={refreshButton} size="row" variant="ghost" icon={<RefreshGlyph />} disabled={offline} title={offline ? "Needs the kernel" : undefined} onClick={refreshAll}>
      Refresh
    </Button>
  );
  let body: ReactNode;
  if (!hasData) {
    if (failed !== undefined) {
      body = (
        <div className="schedules-fail" role="alert" data-testid={IDS.error}>
          <div className="schedules-fail-head">
            <WarnGlyph />
            <h2 className="schedules-title">Couldn't load the schedule</h2>
          </div>
          <ReadFailure latest={failed} step={READ}>{(why) => <p data-testid={IDS.errorDetail}>{`${asSentence(why)} Nothing on this screen was changed.`}</p>}</ReadFailure>
          <div>
            <Button size="row" variant="secondary" disabled={offline} onClick={() => {
                retried.current = true;
                refetchSchedule();
              }}
              data-testid={IDS.retry}
            >
              Try again
            </Button>
          </div>
        </div>
      );
    } else if (isDown(latest) || (latest === undefined && reach.offline)) {
      body = (
        <div className="schedules-empty" data-testid={IDS.unknown}>
          <h2 className="schedules-title">Status unknown</h2>
          <p>Studio can't tell what is scheduled until the kernel answers.</p>
        </div>
      );
    } else body = <Skeleton testId={IDS.loading} what="the schedule" />;
  } else if (nothingScheduled) {
    body = (
      <>
        <div className="schedules-empty" data-testid={IDS.empty}>
          <h2 className="schedules-title">Nothing is scheduled.</h2>
          <p>No triggers and no wake-ups. A playbook gets a trigger when you and Wright set one up: a poll, a cron time or a single moment. Studio ships none.</p>
          <Button
            variant="primary"
            onClick={() => {
              window.location.hash = "#/chat";
            }}
            data-testid={IDS.emptyAsk}
          >
            Ask Wright to schedule something
          </Button>
        </div>
        <div className="schedules-tbar">{refresh}</div>
      </>
    );
  } else {
    const up = () => {
      returnTo.current = selectedId;
      setSelectedId(undefined);
    };
    const playbookOf = (t: Trigger) => (t.playbook === null ? undefined : playbooks?.find((p) => p.slug === t.playbook));
    const found = (triggers ?? []).filter(
      (t) =>
        (filter === "all" || (filter === "off" ? !t.enabled : (filter === "times") === isTime(t))) &&
        finds(query, [triggerName(t, playbooks), startWords(t, now), specLine(t, now), t.playbook, t.text, t.owning_agent]),
    );
    body =
      selectedId !== undefined ? (
        <div className="schedules-pad schedules-one">
          <div className="schedules-tbar">
            <Crumb ref={crumb} className="auto-crumb" parent={SCHEDULES_NAME} current={selected === undefined ? `Trigger #${selectedId}` : triggerName(selected, playbooks)} onBack={up} testId={IDS.allTriggers} />
            {refresh}
          </div>
          {selected !== undefined ? (
            <>
              <Detail
                trigger={selected}
                name={triggerName(selected, playbooks)}
                playbook={playbookOf(selected)}
                now={now}
                offline={offline}
                onDelete={() =>
                  setEnding({
                    kind: "trigger",
                    id: selected.id,
                    name: triggerName(selected, playbooks),
                    consequence: selected.playbook === null ? "It never fires again. Its past fires stay in History." : "This playbook no longer starts by itself. The playbook stays: you can still run it, and Wright can give it a new schedule.",
                  })
                }
              />
              <h3 className="schedules-label">Each time it fired</h3>
              <HistoryList key={selected.id} api={api} trigger={selected.id} triggers={triggers} playbooks={playbooks} offline={offline} again={again} />
            </>
          ) : triggers === undefined && triggersRes?.error === undefined ? (
            <Skeleton testId={IDS.triggersLoading} what="the triggers" />
          ) : triggers === undefined ? null : (
            <p className="schedules-cap" role="status">
              This one is no longer there. What it did is still in History.
            </p>
          )}
        </div>
      ) : (
        <div className="schedules-split" data-testid={IDS.list}>
          <div className="schedules-main">
            <h2 className="schedules-sr-only" data-testid={IDS.triggersHeading}>
              {triggers === undefined ? "Triggers" : `Triggers · ${triggers.length}`}
            </h2>
            <FilterBar find="Find a schedule or trigger" query={query} onQuery={setQuery} filters={FILTERS} filter={filter} onFilter={setFilter} testId="schedules-show">
              {refresh}
            </FilterBar>
            {triggers === undefined ? (
              triggersRes?.error === undefined ? (
                <Skeleton testId={IDS.triggersLoading} what="the triggers" />
              ) : (
                <ReadFailure latest={triggersRes.error} step={{ action: "Read the triggers", request: "GET /triggers" }}>
                  {(why) => (
                    <p className="schedules-notice" data-tone="danger" role="alert">
                      {`Couldn't read the triggers: ${why}.`}
                    </p>
                  )}
                </ReadFailure>
              )
            ) : found.length === 0 ? (
              <p className="schedules-cap" role="status">
                {triggers.length === 0 ? "There is no schedule or trigger yet." : "No schedule or trigger matches."}
              </p>
            ) : (
              <table className="auto-table schedules-triggers" data-testid={IDS.triggers} data-nav-group="triggers">
                <caption className="schedules-sr-only">Triggers</caption>
                <thead>
                  <tr>
                    <th scope="col" className="schedules-col-waits">What it waits for</th>
                    <th scope="col">Starts</th>
                    <th scope="col" className="schedules-col-time">Last looked</th>
                    <th scope="col" className="schedules-col-time">Next</th>
                    <th scope="col" className="schedules-col-on">On</th>
                  </tr>
                </thead>
                <tbody>
                  {found.slice(0, shown).map((t) => {
                    const name = triggerName(t, playbooks);
                    const rowError = rowErrors[t.id];
                    const onOff = t.enabled ? "on" : "off";
                    // Off triggers fire nothing, so only a trigger that is on has fires to skip.
                    const playbookOff = t.enabled && isPlaybookOff(t.playbook, playbooks);
                    const note = lastNote(t);
                    return (
                      <tr key={t.id} data-testid={IDS.trigger} data-id={t.id} data-enabled={t.enabled} data-nav-row="">
                        <td>
                          <button
                            type="button"
                            className="schedules-select schedules-clip schedules-clamp"
                            aria-describedby={playbookOff ? `schedules-spec-${t.id} schedules-off-${t.id}` : `schedules-spec-${t.id}`}
                            title={specLine(t, now)}
                            data-nav-focus=""
                            data-testid={IDS.select}
                            ref={(node) => {
                              if (node) selectRefs.current.set(t.id, node);
                              else selectRefs.current.delete(t.id);
                            }}
                            onClick={() => setSelectedId(t.id)}
                          >
                            {startWords(t, now)}
                          </button>
                          {rowError === undefined ? null : (
                            <FailureLine report={rowError.report}>
                              <span className="schedules-cap" data-tone="danger" role="alert" data-testid={IDS.rowError}>
                                {rowError.text}
                              </span>
                            </FailureLine>
                          )}
                        </td>
                        <td>
                          <span id={`schedules-spec-${t.id}`} className="schedules-clip schedules-clamp" title={name}>
                            {name}
                          </span>
                          {playbookOff ? <PlaybookOffNote id={`schedules-off-${t.id}`} /> : null}
                        </td>
                        <td>
                          {lastTime(t, now)}
                          {note === undefined ? null : <span className="schedules-cap schedules-note">{note}</span>}
                        </td>
                        <td>{t.next_fire_at === null ? "" : whenLabel(t.next_fire_at, now)}</td>
                        <td>
                          <button
                            type="button"
                            role="switch"
                            className="schedules-sw"
                            aria-checked={t.enabled}
                            aria-label={`${name} trigger is ${onOff}`}
                            aria-busy={busy.has(t.id) ? "true" : undefined}
                            disabled={offline}
                            title={offline ? "Needs the kernel" : undefined}
                            data-testid={IDS.toggle}
                            ref={(node) => {
                              if (node) switchRefs.current.set(t.id, node);
                              else switchRefs.current.delete(t.id);
                            }}
                            onClick={() => void toggle(t.id, name, !t.enabled, false)}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <ShowMore total={found.length} shown={shown} onMore={more} />
            {triggers === undefined || triggers.length === 0 ? null : (
              <p className="schedules-cap" data-testid="schedules-foot">
                {`${found.length === triggers.length ? `${triggers.length} in all` : `${found.length} of ${triggers.length}`}. Press one to see each time it fired and what came of it.`}
              </p>
            )}
          </div>
          <div className="schedules-lsec">
            <h2 className="schedules-label" id="schedules-upcoming-h" data-testid={IDS.todayHeading}>
              Upcoming · Today
            </h2>
            {entries.length === 0 ? (
              <p className="schedules-cap schedules-pad" data-testid={IDS.timelineEmpty}>
                Nothing is due. A trigger that is on appears here with its next fire.
              </p>
            ) : (
              <Timeline entries={entries} triggers={triggers} playbooks={playbooks} now={now} offline={offline} onOpen={setSelectedId} onCancel={(entry, name) => setEnding({ kind: "wakeup", id: entry.id, name, consequence: `${wakeupNote(entry)}. Nothing starts at that time any more.` })} />
            )}
          </div>
        </div>
      );
  }

  useEffect(() => {
    if (!retried.current) return;
    if (!hasData) return;
    retried.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) refreshButton.current?.focus();
  }, [hasData]);

  return (
    <div className="schedules" data-testid={IDS.screen} data-offline={offline ? "true" : undefined} onKeyDown={onKeyDown}>
      {scheduleUnreachable && !reach.shellBand ? <KernelBand testId={IDS.band} /> : null}
      {hasData && failed !== undefined ? (
        <ReadFailure latest={failed} step={READ}>
          {(why) => (
            <p className="schedules-notice" data-tone="danger" role="alert" data-testid={IDS.notice}>
              {`Couldn't refresh the schedule: ${why}. What is shown is the last read.`}
            </p>
          )}
        </ReadFailure>
      ) : null}
      {endError === undefined ? null : (
        <FailureLine report={endError.report}>
          <p className="schedules-notice" data-tone="danger" role="alert" data-testid={IDS.endError}>
            {endError.text}
          </p>
        </FailureLine>
      )}
      {body}
      {ending === undefined ? null : (
        <Dialog
          kind="confirm"
          title={ending.kind === "trigger" ? "Delete this trigger?" : "Cancel this wake-up?"}
          description={
            <>
              <b>{ending.name}</b>. {ending.consequence} This can't be undone.
            </>
          }
          action={{ label: ending.kind === "trigger" ? "Delete" : "Cancel the wake-up", onAction: () => void end(ending) }}
          cancelLabel={ending.kind === "trigger" ? undefined : "Keep it"}
          onCancel={() => setEnding(undefined)}
        />
      )}
      {confirm === undefined ? null : (
        <Dialog
          kind="decision"
          title="Turn on and fire now?"
          description={
            <>
              <b>{confirm.name}</b> was set for a moment that has passed. Turning it on would fire it at once.
            </>
          }
          action={{
            label: "Turn on and fire now",
            onAction: () => {
              setConfirm(undefined);
              void toggle(confirm.id, confirm.name, true, true);
            },
          }}
          onCancel={() => setConfirm(undefined)}
        />
      )}
    </div>
  );
}
