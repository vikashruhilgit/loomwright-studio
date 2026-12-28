// Budget & audit's "Unusual use" section (D161), `#/budget/unusual`: the kernel's open usage alerts, each with its
// evidence and the owner's actions, and the owner's checks. The checks are the owner's: with none set the rows hold
// Wright's draft from the owner's own week, marked as proposed, and "Turn these on" saves them as the owner's file
// (`PUT /budget/usage-checks`). D164: each check is one setting row (D139) whose numbers the owner edits in place, the
// repeat-wake limit (D162) sits under the rule it answers, and the explanation is behind About (D130).
// Nothing here stops anything: "Pause the run" opens the run's Lanes page, where the owner's Stop is.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiRequest, StudioBridge, UsageAlert, UsageAlertsResponse, UsageChecks, UsageRule, WakeStopResponse } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { dateTimeText } from "../../components/format";
import { formatEstimate } from "../../components/formatEstimate";
import { About, SettingRow } from "../loomwright/parts";
import { BUDGET_TEST_IDS as IDS, usageRuleLabel } from "./model";
import { USAGE_FIELDS, USAGE_RULE_ORDER, checksFromDraft, compactNumbersIn, compactTokens, draftFromChecks, readRule, RULE_MEANING, sameDraft, type UsageDraft } from "./usage-form";
import { send } from "./useUsage";
import { useDraft } from "../../shell/navigation";
import { FailureLine, FailureText } from "../../components/Failure/Failure";
import { type FailedReply, ReadFailure, untold } from "../../components/Failure/ReadFailure";
import type { Failure, Told } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

function alertTime(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : dateTimeText(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const CLEARED_BY: Readonly<Record<string, string>> = { owner_dismissed: "dismissed", owner_muted: "rule muted", cause_stopped: "cause stopped" };

const ABOUT = (
  <>
    <p>
      Studio's kernel runs these checks on your numbers, with no model involved. An alert opens here, as the badge on the dock&apos;s Budget group, and as a
      notification. It clears when you act on it or when its cause stops, never just with time.
    </p>
    <p>An alert never stops, pauses or kills anything. To stop a run, use Pause the run on the alert, which opens the run's Lanes page.</p>
    <p>
      Overhead is the tokens spent on coordinator wakes, Manager checks and messages between sessions, as opposed to the work itself. Your checks are kept in
      config/usage-checks.json and the wake limit in config/wake-stop.json, in Studio&apos;s data folder, where you can read them.
    </p>
  </>
);

/** `refreshKey`: the screen's last usage answer; each new one (a live read, the kernel back) reads the alerts again. */
export function UnusualUse({ api, refreshKey }: { readonly api: StudioBridge; readonly refreshKey: unknown }) {
  const [data, setData] = useState<UsageAlertsResponse | undefined>(undefined);
  /** The last read's refusal: the next good read clears it. */
  const [readNotice, setReadNotice] = useState<FailedReply | null>(null);
  /** The last action's refusal: it outlives the reload after it, until an action succeeds. */
  const [actNotice, setActNotice] = useState<Told | null>(null);
  const notice = actNotice ?? readNotice;
  const [busy, setBusy] = useState(false);
  /** A kernel older than D161 has no alerts route: the section is left out, never shown as a failure. */
  const [absent, setAbsent] = useState(false);
  const generation = useRef(0);

  const load = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    void send<UsageAlertsResponse>(api, { method: "GET", path: "/budget/alerts" }).then((reply) => {
      if (generation.current !== mine) return;
      if (reply.kind === "ok") {
        setData(reply.body);
        setReadNotice(null);
        setAbsent(false);
      } else if (reply.kind === "refused" && reply.status === 404) setAbsent(true);
      // A kernel that is down is the shell's band (the screen draws none of its own); the last read stays, with no notice.
      else setReadNotice(untold(reply) ?? null);
    });
  }, [api]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const act = (request: ApiRequest): void => {
    setBusy(true);
    void send(api, request).then((reply) => {
      setBusy(false);
      if (reply.kind === "ok") setActNotice(null);
      else setActNotice(replyFailed(reply, { action: "Change the unusual use checks", request: `${request.method} ${request.path}`, undone: "nothing was changed", check: "Look at the checks here before you change them again." }));
      load();
    });
  };

  // Nothing until the first answer: a kernel older than D161, or one not reached yet, shows no empty section.
  if (absent || (data === undefined && notice === null)) return null;
  const setting = data?.setting;
  const alerts = data?.alerts ?? [];
  const set = setting?.state === "set" && setting.checks !== null ? setting.checks : null;
  const burning = alerts.filter((a) => a.severity === "burning").length;
  const status =
    setting === undefined
      ? null
      : setting.state === "invalid"
      ? `Your usage checks file can't be read (${setting.reason ?? "invalid"}), so no check runs. Save the checks below to replace it.`
      : set === null
      ? "Off. No checks are set, so none runs."
      : alerts.length === 0
      ? `On, every ${set.every_minutes} min. Nothing unusual right now.`
      : `On, every ${set.every_minutes} min. ${alerts.length} open${burning > 0 ? `, ${burning} burning now` : ""}.`;
  return (
    <section className="budget-blk budget-unusual" aria-labelledby="budget-unusual-h" id="budget-unusual" data-testid={IDS.unusual}>
      <div className="budget-sech budget-unusual-head">
        <h2 className="budget-label" id="budget-unusual-h" tabIndex={-1}>
          Unusual use
        </h2>
        <About testId="budget-unusual-about">{ABOUT}</About>
      </div>
      {status === null ? null : (
        <div className="budget-unusual-staterow">
          <p className="budget-unusual-state" data-state={set === null ? "off" : alerts.length > 0 ? "alerts" : "on"} data-testid={IDS.unusualNone}>
            {status}
          </p>
          {/* D165: one Dismiss for every open alert, once there is more than one. */}
          {alerts.length < 2 ? null : (
            <Button size="row" variant="ghost" disabled={busy} onClick={() => act({ method: "POST", path: "/budget/alerts/dismiss-all" })} data-testid="budget-unusual-dismiss-all">
              {`Dismiss all ${alerts.length}`}
            </Button>
          )}
        </div>
      )}
      {actNotice === null ? null : (
        <FailureLine report={actNotice.report}>
          <p className="budget-notice" data-tone="danger" role="alert" data-testid={IDS.unusualNotice}>
            {actNotice.text}
          </p>
        </FailureLine>
      )}
      {actNotice !== null || readNotice === null ? null : (
        <ReadFailure latest={readNotice} step={{ action: "Read the unusual use alerts", request: "GET /budget/alerts" }}>
          {(why) => (
            <p className="budget-notice" data-tone="danger" role="alert" data-testid={IDS.unusualNotice}>
              {`Couldn't read the unusual-use alerts: ${why}.${data === undefined ? "" : " What is shown is the last read."}`}
            </p>
          )}
        </ReadFailure>
      )}
      {alerts.length === 0 ? null : (
        <ul className="budget-alerts" aria-label="Open alerts">
          {alerts.map((a) => (
            <AlertRow
              key={a.id}
              alert={a}
              busy={busy}
              onDismiss={() => act({ method: "POST", path: "/budget/alerts/:id/dismiss", params: { id: a.id } })}
              onMute={() => act({ method: "POST", path: "/budget/alerts/:id/mute", params: { id: a.id } })}
            />
          ))}
        </ul>
      )}
      {data === undefined ? null : <Checks data={data} busy={busy} onSave={(checks) => act({ method: "PUT", path: "/budget/usage-checks", body: { checks } })} api={api} />}
      {data === undefined || data.recent.length === 0 ? null : (
        <p className="budget-cap">
          {"Cleared lately: "}
          {data.recent
            .slice(0, 5)
            .map((a) => `${a.title} (${CLEARED_BY[a.cleared_by ?? ""] ?? "cleared"})`)
            .join(" · ")}
        </p>
      )}
    </section>
  );
}

/** The five checks as setting rows: the owner's numbers when set, else Wright's draft, marked proposed (D4). */
function Checks({ data, busy, onSave, api }: { readonly data: UsageAlertsResponse; readonly busy: boolean; readonly onSave: (checks: UsageChecks | null) => void; readonly api: StudioBridge }) {
  const stored = data.setting.state === "set" ? data.setting.checks : null;
  const base: UsageChecks = stored ?? data.proposal.checks;
  const origin = useMemo(() => draftFromChecks(base), [base]);
  // What was typed counts only over the numbers it was typed over: a save or a mute resets the boxes to the new ones.
  const from = JSON.stringify(origin);
  const [typed, setTyped] = useDraft<{ readonly from: string; readonly draft: UsageDraft } | null>("budget:usage-checks", null);
  const outdated = typed !== null && typed.from !== from;
  // Forgotten, not only hidden: the same numbers coming back later must not bring old typing with them.
  useEffect(() => {
    if (outdated) setTyped(null);
  }, [outdated, setTyped]);
  const draft = typed !== null && typed.from === from ? typed.draft : origin;
  const setDraft = (next: (d: UsageDraft) => UsageDraft): void => setTyped((now) => ({ from, draft: next(now !== null && now.from === from ? now.draft : origin) }));
  const proposed = stored === null;
  const basis = new Map(data.proposal.basis.map((b) => [b.rule, b.basis]));
  const dirty = !sameDraft(draft, origin);
  const built = checksFromDraft(draft, base);
  const muted = new Set(stored?.muted ?? []);
  const edit = (rule: UsageRule, key: string, text: string): void => setDraft((d) => ({ ...d, [rule]: { ...d[rule], [key]: text } }));
  const unmute = (rule: UsageRule): void => {
    if (stored === null) return;
    const rest = (stored.muted ?? []).filter((r) => r !== rule);
    const { muted: _drop, ...without } = stored;
    onSave(rest.length > 0 ? { ...without, muted: rest } : without);
  };

  return (
    <div className="budget-checks" data-testid={proposed ? IDS.unusualProposal : "budget-unusual-checks"}>
      <p className="budget-checks-head">
        {proposed ? (
          <>
            <Badge tone="accent">proposed</Badge>
            {` Wright's draft from your last 7 days (${data.proposal.sessions_read} sessions): Studio would alert you when any of these happens. Change any number, then turn them on.`}
          </>
        ) : (
          "Studio alerts you when any of these happens. Empty a rule's boxes to turn it off."
        )}
      </p>
      <div className="budget-checks-rows">
        {USAGE_RULE_ORDER.map((rule) => {
          const read = readRule(rule, draft[rule]);
          const why = basis.get(rule);
          const isMuted = muted.has(rule);
          return (
            <div key={rule} className="budget-check-wrap">
              <SettingRow
                title={usageRuleLabel(rule)}
                testId={`budget-check-${rule}`}
                state={read.value === undefined ? "off" : isMuted ? "muted" : "on"}
                status={
                  <p className="budget-check-now">
                    {isMuted ? (
                      <>
                        {"Muted. "}
                        <button type="button" className="loomwright-inline-action" disabled={busy} onClick={() => unmute(rule)} data-testid={`budget-check-${rule}-unmute`}>
                          Unmute
                        </button>
                        {" · "}
                      </>
                    ) : null}
                    {read.value === undefined && Object.keys(read.errors).length === 0 ? "Off. Fill in a value to turn it on." : RULE_MEANING[rule]}
                    {proposed && why !== undefined ? <span className="budget-check-basis">{`Your week: ${compactNumbersIn(why)}.`}</span> : null}
                  </p>
                }
                control={
                  <div className="loomwright-setting-pair budget-check-fields">
                    {USAGE_FIELDS[rule].map((f) => (
                      <span key={f.key} className="loomwright-setting-unit">
                        <TextField
                          label={f.label}
                          inputMode="decimal"
                          autoComplete="off"
                          value={draft[rule][f.key] ?? ""}
                          error={read.errors[f.key]}
                          onChange={(e) => edit(rule, f.key, e.target.value)}
                          data-testid={`budget-check-${rule}-${f.key}`}
                        />
                        <span aria-hidden="true">{f.unit}</span>
                      </span>
                    ))}
                  </div>
                }
              />
              {rule === "repeat_wake" ? <WakeStop api={api} /> : null}
            </div>
          );
        })}
      </div>
      <div className="budget-checks-actions">
        {proposed ? (
          <Button variant="primary" disabled={busy || built === undefined} onClick={() => built !== undefined && onSave(built)} data-testid={IDS.unusualUse}>
            Turn these on
          </Button>
        ) : (
          <>
            <Button variant="primary" disabled={busy || !dirty || built === undefined} onClick={() => built !== undefined && onSave(built)} data-testid="budget-unusual-save">
              Save changes
            </Button>
            {dirty ? (
              <Button variant="ghost" disabled={busy} onClick={() => setTyped(null)} data-testid="budget-unusual-discard">
                Discard
              </Button>
            ) : null}
            <span className="budget-spacer" />
            <Button variant="ghost" disabled={busy} onClick={() => onSave(null)} data-testid="budget-unusual-off">
              Turn all checks off
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function AlertRow({ alert, busy, onDismiss, onMute }: { readonly alert: UsageAlert; readonly busy: boolean; readonly onDismiss: () => void; readonly onMute: () => void }) {
  const ev = alert.evidence;
  const session = ev?.sessions.at(-1);
  const estimate = ev === null || ev.cost_usd === null ? null : formatEstimate(ev.cost_usd);
  const lanes = alert.workspace_id === null || ev?.run_id === undefined ? null : `#/loomwright/${alert.workspace_id}/lanes?run=${encodeURIComponent(ev.run_id)}`;
  const burning = alert.severity === "burning";
  return (
    <li className="budget-alert" data-testid={IDS.unusualRow} data-rule={alert.rule} data-severity={alert.severity}>
      <div className="budget-alert-head">
        <Badge tone={burning ? "danger" : "attention"}>{burning ? "Burning now" : "Unusual"}</Badge>
        <span className="budget-alert-title">{compactNumbersIn(alert.title)}</span>
        <span className="budget-alert-meta">
          {ev === null ? null : `${compactTokens(ev.tokens)} tokens${estimate === null ? "" : ` · ${estimate}`}`}
        </span>
      </div>
      <p className="budget-cap">
        {usageRuleLabel(alert.rule)}
        {" · since "}
        {alertTime(alert.opened_at)}
        {ev?.wake_key === undefined ? null : ` · key "${ev.wake_key}"`}
      </p>
      {ev === null ? null : <p className="budget-cap">{`${compactNumbersIn(ev.detail)}. Rule: ${compactNumbersIn(ev.threshold)}.${ev.sessions.length > 0 ? ` Sessions: ${ev.sessions.slice(-12).join(", ")}${ev.sessions.length > 12 ? " …" : ""}.` : ""}`}</p>}
      <div className="budget-alert-actions">
        {lanes === null ? null : (
          <Button size="row" variant="secondary" onClick={() => { window.location.hash = lanes; }}>
            Pause the run
          </Button>
        )}
        {session === undefined ? null : (
          <Button size="row" variant="ghost" onClick={() => { window.location.hash = `#/sessions/${session}`; }}>
            Open session
          </Button>
        )}
        <Button size="row" variant="ghost" disabled={busy} onClick={onMute}>
          Mute this rule
        </Button>
        <Button size="row" variant="ghost" disabled={busy} onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </li>
  );
}

/**
 * D162: the owner's limit on a repeating coordinator wake (`config/wake-stop.json`): after this many wakes of one key
 * with the run unchanged, the kernel stops waking for it and says so once. Off (no file) is no limit. Hidden for a
 * kernel older than D162. D164: one setting row under Repeating wake, with Save beside its box while it differs.
 */
function WakeStop({ api }: { readonly api: StudioBridge }) {
  const [setting, setSetting] = useState<WakeStopResponse["setting"] | undefined>(undefined);
  // As above: typed over the stored number, and gone once that changes.
  const [typed, setTyped] = useDraft<{ readonly from: string; readonly text: string } | null>("budget:wake-stop", null);
  const from = setting === undefined || setting.times === null ? "" : String(setting.times);
  const draft = typed !== null && typed.from === from ? typed.text : from;
  const setDraft = (text: string): void => setTyped({ from, text });
  const [note, setNote] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void send<WakeStopResponse>(api, { method: "GET", path: "/automate/wake-stop" }).then((reply) => {
      if (!live || reply.kind !== "ok") return;
      setSetting(reply.body.setting);
    });
    return () => {
      live = false;
    };
  }, [api]);

  if (setting === undefined) return null;
  const save = (times: number | null): void => {
    setBusy(true);
    void send<WakeStopResponse>(api, { method: "PUT", path: "/automate/wake-stop", body: { times } }).then((reply) => {
      setBusy(false);
      if (reply.kind === "ok") {
        setSetting(reply.body.setting);
        setTyped(null);
        setNote(null);
      } else setNote(replyFailed(reply, { action: "Save when a repeating wake stops", request: "PUT /automate/wake-stop", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    });
  };
  const n = Number(draft);
  const valid = draft.trim() !== "" && Number.isInteger(n) && n >= 2 && n <= 100;
  const changed = draft.trim() !== (setting.times === null ? "" : String(setting.times));
  return (
    <SettingRow
      title="Stop a repeating wake"
      testId={IDS.wakeStop}
      state={setting.state}
      status={
        <p className="budget-check-now" data-testid={IDS.wakeStopState}>
          {setting.state === "invalid"
            ? `Your limit file can't be read (${setting.reason ?? "invalid"}), so there is no limit. Save a count, or `
            : setting.times === null
            ? "No limit: a key that keeps waking a run with nothing changing goes on waking it."
            : "The kernel stops waking for a key after this many wakes with the run unchanged, and tells you once. "}
          {setting.state === "unset" ? null : (
            <button type="button" className="loomwright-inline-action" disabled={busy} onClick={() => save(null)} data-testid={IDS.wakeStopOff}>
              {setting.state === "invalid" ? "remove the file" : "No limit"}
            </button>
          )}
          {setting.state === "invalid" ? "." : null}
        </p>
      }
      control={
        <span className="budget-check-fields budget-wake-stop-control">
          <span className="loomwright-setting-unit">
          <TextField
            label="Stop after this many wakes, 2 to 100"
            inputMode="numeric"
            autoComplete="off"
            placeholder="off"
            value={draft}
            error={draft.trim() === "" || valid ? undefined : "A whole number, 2 to 100"}
            onChange={(e) => setDraft(e.target.value)}
            data-testid={IDS.wakeStopInput}
          />
          <span aria-hidden="true">wakes</span>
          </span>
          {changed ? (
            <Button size="standalone" variant="secondary" disabled={busy || !valid} onClick={() => save(n)} data-testid={IDS.wakeStopSave}>
              Save
            </Button>
          ) : null}
        </span>
      }
    >
      <FailureText failure={note} className="budget-cap" />
    </SettingRow>
  );
}
