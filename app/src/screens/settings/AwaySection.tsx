// Settings → Away (D51): the owner's away setting, a section beside Workspaces with the same `api`/`offline` props, so
// the 324-line `SettingsScreen.tsx` does not grow (rejected). Off by default: the kernel ships no threshold
// (invariant 1), so the switch is off until the owner turns it on, types two whole numbers (days of no owner act before
// the one ask, hours from the ask to Pause all; each at least 1) and presses Save. Nothing is stored until Save. While
// an ask is pending the section shows its pause time and Keep running (`POST /away/keep`); while an away pause holds it
// says so (`pauseOriginOf`, read from the kernel's `pause_origin`, never inferred). Only Unpause or Resume releases a
// pause: nothing here releases one.
//
// Data. `GET /away` (`useAwayRead`) on mount, again when the kernel answers after being unreachable, and when an away
// or pause event arrives on the live feed. Every write's answer is the same `{away}` body and replaces the shown state.
// Writes are the owner's routes only (the bearer token is the main process's): `PUT /away {after_days, wait_hours}`,
// `POST /away/off`, `POST /away/keep`. A `400` is the kernel's own sentence, shown as text. Every kernel value is
// shape-checked (`parseAway`) and renders as a React text child.
//
// The two fields are the only inputs on Settings and hold numbers only: no secret, no sign-in (invariants 6 and 7).
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { ApiRequest, AwayResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { useLiveStore, useResource } from "../../store/react";
import { type Reply, replyOf, whenLabel, replyFailed } from "../schedules/model";
import { useFeedRefetch } from "../schedules/useSchedule";
import { AWAY_PAUSE_LINE, pauseOriginOf } from "../menubar/state";
import { isRecord, safe } from "./model";
import { Skeleton, Switch, WarnGlyph } from "./parts";
import { useAwayRead } from "./useSettings";
import { useDraft } from "../../shell/navigation";
import { FailureLine } from "../../components/Failure/Failure";
import { ReadFailure, isDown, untold } from "../../components/Failure/ReadFailure";
import { type FailureReport, type ReadStep, asSentence } from "../../components/Failure/failure-model";

const READ: ReadStep = { action: "Read the away setting", request: "GET /away" };

/** The ids the unit tests target. */
export const AWAY_TEST_IDS = {
  section: "settings-away",
  loading: "settings-away-loading",
  unknown: "settings-away-unknown",
  error: "settings-away-error",
  errorDetail: "settings-away-error-detail",
  retry: "settings-away-retry",
  toggle: "settings-away-toggle",
  summary: "settings-away-summary",
  days: "settings-away-days",
  hours: "settings-away-hours",
  save: "settings-away-save",
  cancel: "settings-away-cancel",
  pending: "settings-away-pending",
  keep: "settings-away-keep",
  paused: "settings-away-paused",
  notice: "settings-away-notice",
} as const;

const IDS = AWAY_TEST_IDS;

/** The kernel's bounds (`MAX_AFTER_DAYS`, `MAX_WAIT_HOURS` in `kernel/src/console/away.ts`): validity, not defaults. */
export const MAX_AFTER_DAYS = 3_650;
export const MAX_WAIT_HOURS = 8_760;

/** The kinds whose arrival reads `GET /away` again: the setting, its ask, and a pause beginning or ending. */
const AWAY_EVENT_KINDS: ReadonlySet<string> = new Set(["away_setting_changed", "away_ask_posted", "pause_engaged", "pause_released"]);

/** The away setting as the section holds it: the contract's fields, every time already a string. */
export interface AwayView {
  readonly afterDays: number;
  readonly waitHours: number;
  readonly seenAt: string | null;
  /** The pending ask's pause time, or `null` when no ask is pending. */
  readonly pauseAt: string | null;
}

const isCount = (value: unknown, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;

/** `{away}`'s state: `null` when the setting is off, the view when on, `undefined` when the body is not the contract's. */
export function parseAway(body: unknown): AwayView | null | undefined {
  if (!isRecord(body) || !("away" in body)) return undefined;
  const away = body.away;
  if (away === null) return null;
  if (!isRecord(away) || !isCount(away.after_days, MAX_AFTER_DAYS) || !isCount(away.wait_hours, MAX_WAIT_HOURS)) return undefined;
  const seenAt = typeof away.seen_at === "string" && away.seen_at !== "" ? safe(away.seen_at) : null;
  const ask = away.pending_ask;
  const pauseAt = isRecord(ask) && typeof ask.pause_at === "string" && ask.pause_at !== "" ? safe(ask.pause_at) : null;
  return { afterDays: away.after_days, waitHours: away.wait_hours, seenAt, pauseAt };
}

/** A field's text as a whole number from 1 to `max`, else `undefined` (empty, a sign, a decimal point, an exponent, too big). */
export function countOf(text: string, max: number): number | undefined {
  const trimmed = text.trim();
  if (!/^[0-9]{1,9}$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  return n >= 1 && n <= max ? n : undefined;
}

/** What Save would send, or each field's error: both must be whole numbers of at least 1. */
export function awayDraft(days: string, hours: string): { readonly ok: true; readonly after_days: number; readonly wait_hours: number } | { readonly ok: false; readonly days?: string; readonly hours?: string } {
  const afterDays = countOf(days, MAX_AFTER_DAYS);
  const waitHours = countOf(hours, MAX_WAIT_HOURS);
  if (afterDays !== undefined && waitHours !== undefined) return { ok: true, after_days: afterDays, wait_hours: waitHours };
  return {
    ok: false,
    ...(afterDays === undefined ? { days: `A whole number of days from 1 to ${MAX_AFTER_DAYS}.` } : {}),
    ...(waitHours === undefined ? { hours: `A whole number of hours from 1 to ${MAX_WAIT_HOURS}.` } : {}),
  };
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The on state in words: the two numbers and when the owner was last seen. */
export function awaySummary(view: AwayView, now: Date): string {
  const seen = view.seenAt === null ? "not yet recorded" : whenLabel(view.seenAt, now);
  return `On: asks after ${plural(view.afterDays, "day", "days")} without you, then pauses scheduled work ${plural(view.waitHours, "hour", "hours")} later. Last seen ${seen}.`;
}

async function send(api: StudioBridge, request: ApiRequest): Promise<Reply<AwayResponse>> {
  try {
    return replyOf(await api.request<AwayResponse>(request));
  } catch {
    return replyOf<AwayResponse>(undefined);
  }
}

interface Notice {
  readonly report?: FailureReport;
  readonly tone: "attention" | "danger";
  readonly text: string;
}

/** Why a write failed: a value the kernel refused is worth a second look, everything else is a failure. */
function writeFailure(action: string, request: string, reply: Exclude<Reply<unknown>, { readonly kind: "ok" }>): Notice {
  const failure = replyFailed(reply, { action, request, undone: "nothing was changed", check: "Look at the away setting before you change it again." });
  return { tone: reply.kind === "refused" && reply.status === 400 ? "attention" : "danger", ...failure };
}

export interface AwaySectionProps {
  readonly api: StudioBridge;
  /** The kernel is unreachable (the screen's own flag): nothing is read or written, and the held state stays. */
  readonly offline: boolean;
}

export function AwaySection({ api, offline }: AwaySectionProps) {
  const { latest, refetch } = useAwayRead(api, offline);
  const { eventLog } = useLiveStore(api);
  const status = useResource("status", api);
  // `undefined` until a readable answer: then `null` (off) or the view, kept through a later failed read.
  const [away, setAway] = useState<AwayView | null | undefined>(undefined);
  const [drafting, setDrafting] = useDraft("away:drafting", false);
  const [days, setDays] = useDraft("away:days", "");
  const [hours, setHours] = useDraft("away:hours", "");
  /** The stored numbers the boxes were last filled from: on a return, boxes that differ from them hold unsaved typing. */
  const [filled, setFilled] = useDraft("away:filled", "/");
  const [errors, setErrors] = useState<{ readonly days?: string; readonly hours?: string }>({});
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const mounted = useRef(true);
  const inflight = useRef(false);
  const section = useRef<HTMLElement>(null);
  // The test id to focus after an action whose control unmounts or is disabled mid-write (the WorkspacesSection pattern).
  const focusNext = useRef<string | undefined>(undefined);
  // This render's form state, so a read answer landing later compares against what the owner sees now, never a stale
  // closure's copy.
  const form = useRef({ away, drafting, days, hours, filled });
  form.current = { away, drafting, days, hours, filled };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Focus moves somewhere explicit after an action: the summary after Save or Keep running, the switch after Cancel or
  // turning off, and the control that was pressed after a write fails. Any of those targets can be gone or disabled by
  // the time this runs (the kernel dropped, so the switch, Save and Keep running are disabled; the pending ask cleared,
  // so Keep running is gone), and a disabled button refuses focus, which would leave it on <body>. So a target that is
  // absent or disabled, or where focus did not land, falls back to the summary (tabIndex -1, never disabled, present whenever a control is). One
  // attempt per action: the target is cleared either way, so a later unrelated render never moves focus.
  useEffect(() => {
    const target = focusNext.current;
    if (target === undefined) return;
    focusNext.current = undefined;
    const root = section.current;
    if (root === null) return;
    const landed = (id: string): boolean => {
      const el = root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      // A disabled control is not a destination even if it still holds focus from before it was disabled.
      if (el === null || el.matches(":disabled")) return false;
      el.focus();
      return document.activeElement === el;
    };
    if (!landed(target) && target !== IDS.summary) landed(IDS.summary);
  });

  let newest = 0;
  for (let i = eventLog.length - 1; i >= 0; i -= 1) {
    const e = eventLog[i];
    if (e !== undefined && AWAY_EVENT_KINDS.has(e.kind)) {
      newest = e.id;
      break;
    }
  }
  useFeedRefetch(newest, refetch);

  const parsed = latest?.kind === "ok" ? parseAway(latest.body) : undefined;
  const unread = latest?.kind === "ok" ? (parsed === undefined ? latest : undefined) : untold(latest);

  // A readable answer (or a write's) becomes the shown state. The fields follow the stored numbers unless the owner is
  // mid-edit (an open draft, or numbers that differ from the shown setting): then only the summary and the pending line
  // move, so a feed-triggered read never replaces what is being typed. `replace` (a Save or turn-off answer) always
  // replaces the fields, which is what ends an edit.
  const show = (next: AwayView | null, replace = false): void => {
    const cur = form.current;
    const editing = cur.away === null || cur.away === undefined ? cur.drafting || (cur.away === undefined && `${cur.days}/${cur.hours}` !== cur.filled) : cur.days !== String(cur.away.afterDays) || cur.hours !== String(cur.away.waitHours);
    setAway(next);
    // Boxes that already read as stored hold nothing unsaved (a Save that was answered after the owner had left).
    const stored = next !== null && cur.days === String(next.afterDays) && cur.hours === String(next.waitHours);
    if (editing && !stored && !replace) {
      // Turned off elsewhere mid-edit: keep the form open as a draft so the typed numbers stay on screen.
      if (next === null) setDrafting(true);
      return;
    }
    setDays(next === null ? "" : String(next.afterDays));
    setHours(next === null ? "" : String(next.waitHours));
    setFilled(next === null ? "/" : `${next.afterDays}/${next.waitHours}`);
    setErrors({});
    setDrafting(false);
  };
  const shownKey = parsed === undefined ? undefined : JSON.stringify(parsed);
  useEffect(() => {
    if (shownKey !== undefined) show(JSON.parse(shownKey) as AwayView | null);
  }, [shownKey]);

  /** One owner write. `focus` is where focus goes once it succeeds; on a failure it returns to the control pressed. */
  const write = async (key: string, what: string, request: ApiRequest, label: string, focus: { readonly ok: string; readonly fail: string }, replace: boolean): Promise<boolean> => {
    if (offline || inflight.current) return false;
    inflight.current = true;
    setBusy(key);
    try {
      const reply = await send(api, request);
      if (!mounted.current) return false;
      if (reply.kind !== "ok") {
        setNotice(writeFailure(what, label, reply));
        focusNext.current = focus.fail;
        return false;
      }
      const next = parseAway(reply.body);
      setNotice(undefined);
      if (next === undefined) refetch();
      else show(next, replace);
      focusNext.current = focus.ok;
      return true;
    } finally {
      inflight.current = false;
      if (mounted.current) setBusy(undefined);
    }
  };

  const save = (event?: FormEvent): void => {
    event?.preventDefault();
    const draft = awayDraft(days, hours);
    if (!draft.ok) {
      setErrors({ ...(draft.days === undefined ? {} : { days: draft.days }), ...(draft.hours === undefined ? {} : { hours: draft.hours }) });
      return;
    }
    setErrors({});
    void write("save", "Save the away setting", { method: "PUT", path: "/away", body: { after_days: draft.after_days, wait_hours: draft.wait_hours } }, "PUT /away", { ok: IDS.summary, fail: IDS.save }, true);
  };

  const keep = (): void => {
    void write("keep", "Keep work running", { method: "POST", path: "/away/keep" }, "POST /away/keep", { ok: IDS.summary, fail: IDS.keep }, false);
  };

  const on = away !== null && away !== undefined;
  const toggle = (): void => {
    if (on) void write("off", "Turn the away setting off", { method: "POST", path: "/away/off" }, "POST /away/off", { ok: IDS.toggle, fail: IDS.toggle }, true);
    else if (drafting) {
      // Cancel (or the switch) closes the draft: the fields go back to empty and focus lands on the switch, which stays.
      setDrafting(false);
      setDays("");
      setHours("");
      setFilled("/");
      setErrors({});
      focusNext.current = IDS.toggle;
    } else {
      setNotice(undefined);
      setDrafting(true);
    }
  };

  const awayPaused = status?.data !== undefined && pauseOriginOf(status.data) === "away";
  const now = new Date();
  const disabled = offline || busy !== undefined;

  let body: ReactNode;
  if (away === undefined) {
    if (unread !== undefined) {
      body = (
        <div className="settings-fail" role="alert" data-testid={IDS.error}>
          <div className="settings-fail-head">
            <WarnGlyph />
            <h3 className="settings-title">Couldn't read the away setting</h3>
          </div>
          <ReadFailure latest={unread} step={READ}>{(why) => <p data-testid={IDS.errorDetail}>{`${asSentence(why)} Nothing was changed.`}</p>}</ReadFailure>
          <div>
            <Button size="row" variant="secondary" disabled={offline} onClick={refetch} data-testid={IDS.retry}>
              Try again
            </Button>
          </div>
        </div>
      );
    } else if (offline || isDown(latest)) {
      body = (
        <p className="settings-text" data-testid={IDS.unknown}>
          Unknown until the kernel answers.
        </p>
      );
    } else body = <Skeleton testId={IDS.loading} what="the away setting" rows={1} />;
  } else {
    const showFields = on || drafting;
    body = (
      <>
        {unread === undefined ? null : (
          <ReadFailure latest={unread} step={READ}>
            {(why) => (
              <p className="settings-notice" data-tone="danger" role="alert">
                {`Couldn't refresh the away setting: ${why}. What is shown is the last read.`}
              </p>
            )}
          </ReadFailure>
        )}
        <ul className="settings-box" aria-label="Away">
          <li>
            <span className="settings-ttext">
              <b>Ask, then pause, when I'm away</b>
              <span className="settings-cap" tabIndex={-1} data-testid={IDS.summary}>
                {on ? awaySummary(away, now) : drafting ? "Off until you press Save." : "Off. Scheduled work never pauses because you are away."}
              </span>
            </span>
            <Switch checked={showFields} label={`Away pause is ${on ? "on" : "off"}`} busy={busy === "off"} disabled={disabled} testId={IDS.toggle} onToggle={toggle} />
          </li>
        </ul>
        {showFields ? (
          <form className="settings-away-form" onSubmit={save} noValidate>
            <TextField
              label="Ask after (days without you)"
              inputMode="numeric"
              autoComplete="off"
              value={days}
              error={errors.days}
              disabled={disabled}
              onChange={(event) => setDays(event.target.value)}
              data-testid={IDS.days}
            />
            <TextField
              label="Then pause after (hours from the ask)"
              inputMode="numeric"
              autoComplete="off"
              value={hours}
              error={errors.hours}
              disabled={disabled}
              onChange={(event) => setHours(event.target.value)}
              data-testid={IDS.hours}
            />
            <div>
              <Button type="submit" size="row" variant="primary" disabled={disabled} loading={busy === "save"} data-testid={IDS.save}>
                Save
              </Button>{" "}
              {on ? null : (
                <Button size="row" variant="secondary" disabled={busy !== undefined} onClick={toggle} data-testid={IDS.cancel}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        ) : null}
        {on && away.pauseAt !== null ? (
          <div className="settings-notice" data-tone="attention" role="status" data-testid={IDS.pending}>
            <span>{`Asked: scheduled work pauses ${whenLabel(away.pauseAt, now)} unless you act first.`}</span>{" "}
            <Button size="row" variant="secondary" disabled={disabled} loading={busy === "keep"} onClick={keep} data-testid={IDS.keep}>
              Keep running
            </Button>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <section ref={section} className="settings-blk" aria-labelledby="settings-h-away" data-testid={IDS.section}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-away">
          Away
        </h2>
        <span className="settings-cap">Kept by the kernel, off unless you turn it on</span>
      </div>
      <p className="settings-text">
        When you haven't been seen for the days you set, the kernel asks you once. If you don't act within the hours you set, it pauses scheduled work, as Pause all does. Only Unpause or Resume releases it. Any action in this app counts as seen; from the studio command, only approval decisions, chat messages, pause, unpause and resume do.
      </p>
      {awayPaused ? (
        <p className="settings-notice" data-tone="attention" role="status" data-testid={IDS.paused}>
          {AWAY_PAUSE_LINE}
        </p>
      ) : null}
      {body}
      {notice === undefined ? null : (
        <FailureLine report={notice.report}>
          <p className="settings-notice" data-tone={notice.tone} role={notice.tone === "danger" ? "alert" : "status"} data-testid={IDS.notice}>
            {notice.text}
          </p>
        </FailureLine>
      )}
    </section>
  );
}
