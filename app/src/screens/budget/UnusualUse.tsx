// Budget & audit's "Unusual use" section (D161), `#/budget/unusual`: the kernel's open usage alerts, each with its
// evidence and the owner's actions, and the owner's checks. The checks are the owner's: with none set the section shows
// Wright's draft from the owner's own week and "Use these" saves it as the owner's file (`PUT /budget/usage-checks`).
// Nothing here stops anything: "Pause the run" opens the run's Lanes page, where the owner's Stop is.
import { useCallback, useEffect, useRef, useState } from "react";
import type { StudioBridge, UsageAlert, UsageAlertsResponse, WakeStopResponse } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { dateTimeText } from "../../components/format";
import { formatEstimate } from "../../components/formatEstimate";
import { BUDGET_TEST_IDS as IDS, formatTokens, usageRuleLabel, usageRuleLine } from "./model";
import { send } from "./useUsage";

const RULE_ORDER = ["heavy_session", "repeat_wake", "overhead_share", "idle_burn", "rate_spike"] as const;

function alertTime(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : dateTimeText(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const CLEARED_BY: Readonly<Record<string, string>> = { owner_dismissed: "dismissed", owner_muted: "rule muted", cause_stopped: "cause stopped" };

/** `refreshKey`: the screen's last usage answer; each new one (a live read, the kernel back) reads the alerts again. */
export function UnusualUse({ api, refreshKey }: { readonly api: StudioBridge; readonly refreshKey: unknown }) {
  const [data, setData] = useState<UsageAlertsResponse | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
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
        setNotice(null);
        setAbsent(false);
      } else if (reply.kind === "refused" && reply.status === 404) setAbsent(true);
      // A kernel that is unreachable, or a bridge call that failed, is the shell's band (the screen draws none of its
      // own); the last read stays, with no notice. Only a kernel that answered and refused is said here.
      else if (reply.kind === "refused") setNotice(`Couldn't read the unusual-use alerts (${reply.error}). What is shown is the last read.`);
    });
  }, [api]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const act = (path: string, method: "POST" | "PUT", body?: unknown): void => {
    setBusy(true);
    void send(api, { method, path, ...(body === undefined ? {} : { body }) }).then((reply) => {
      setBusy(false);
      if (reply.kind !== "ok") setNotice("The kernel didn't take that. Nothing changed.");
      load();
    });
  };

  // Nothing until the first answer: a kernel older than D161, or one not reached yet, shows no empty section.
  if (absent || (data === undefined && notice === null)) return null;
  const setting = data?.setting;
  const alerts = data?.alerts ?? [];
  return (
    <section className="budget-blk" aria-labelledby="budget-unusual-h" id="budget-unusual" data-testid={IDS.unusual}>
      <div className="budget-sech">
        <h2 className="budget-label" id="budget-unusual-h" tabIndex={-1}>
          Unusual use
        </h2>
      </div>
      {notice === null ? null : (
        <p className="budget-notice" data-tone="danger" role="alert" data-testid={IDS.unusualNotice}>
          {notice}
        </p>
      )}
      {data === undefined ? null : alerts.length === 0 ? (
        <p className="budget-cap" data-testid={IDS.unusualNone}>
          {setting?.state === "set" ? "Nothing unusual right now." : setting?.state === "invalid" ? `Your usage checks file can't be read (${setting.reason ?? "invalid"}), so no check runs.` : "No usage checks are set, so none runs."}
        </p>
      ) : (
        <ul className="budget-alerts">
          {alerts.map((a) => (
            <AlertRow key={a.id} alert={a} busy={busy} onDismiss={() => act(`/budget/alerts/${a.id}/dismiss`, "POST")} onMute={() => act(`/budget/alerts/${a.id}/mute`, "POST")} />
          ))}
        </ul>
      )}
      {data === undefined ? null : setting?.state === "set" && setting.checks !== null ? (
        <p className="budget-cap">
          {"Your checks, every "}
          {setting.checks.every_minutes}
          {" min: "}
          {RULE_ORDER.filter((r) => setting.checks?.[r] !== undefined)
            .map((r) => `${usageRuleLabel(r)}${setting.checks?.muted?.includes(r) === true ? " (muted)" : ""}: ${usageRuleLine(r, setting.checks?.[r])}`)
            .join(" · ") || "no rule"}
          {". Alerts never stop anything."}
        </p>
      ) : (
        <div className="budget-proposal" data-testid={IDS.unusualProposal}>
          <p className="budget-cap">{`Wright's draft from your last 7 days (${data.proposal.sessions_read} sessions). Nothing runs until you save it; edit config/usage-checks.json after to change any value.`}</p>
          <ul className="budget-cap">
            {data.proposal.basis.map((b) => (
              <li key={b.rule}>{`${usageRuleLabel(b.rule)}: ${usageRuleLine(b.rule, data.proposal.checks[b.rule])} (${b.basis})`}</li>
            ))}
          </ul>
          <Button size="row" variant="secondary" disabled={busy} onClick={() => act("/budget/usage-checks", "PUT", { checks: data.proposal.checks })} data-testid={IDS.unusualUse}>
            Use these
          </Button>
        </div>
      )}
      <WakeStop api={api} />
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

function AlertRow({ alert, busy, onDismiss, onMute }: { readonly alert: UsageAlert; readonly busy: boolean; readonly onDismiss: () => void; readonly onMute: () => void }) {
  const ev = alert.evidence;
  const session = ev?.sessions.at(-1);
  const estimate = ev === null || ev.cost_usd === null ? null : formatEstimate(ev.cost_usd);
  const lanes = alert.workspace_id === null || ev?.run_id === undefined ? null : `#/loomwright/${alert.workspace_id}/lanes?run=${encodeURIComponent(ev.run_id)}`;
  return (
    <li className="budget-alert" data-testid={IDS.unusualRow} data-rule={alert.rule} data-severity={alert.severity}>
      <div className="budget-alert-head">
        <span className="budget-alert-sev">{alert.severity === "burning" ? "Burning now" : "Unusual"}</span>
        <span className="budget-alert-title">{alert.title}</span>
      </div>
      <p className="budget-cap">
        {usageRuleLabel(alert.rule)}
        {" · since "}
        {alertTime(alert.opened_at)}
        {ev === null ? null : ` · ${formatTokens(ev.tokens)} tokens${estimate === null ? "" : `, ${estimate}`}`}
        {ev?.wake_key === undefined ? null : ` · key "${ev.wake_key}"`}
      </p>
      {ev === null ? null : <p className="budget-cap">{`${ev.detail}. Rule: ${ev.threshold}.${ev.sessions.length > 0 ? ` Sessions: ${ev.sessions.slice(-12).join(", ")}${ev.sessions.length > 12 ? " …" : ""}.` : ""}`}</p>}
      <div className="budget-alert-actions">
        {session === undefined ? null : (
          <Button size="row" variant="ghost" onClick={() => { window.location.hash = `#/sessions/${session}`; }}>
            Open session
          </Button>
        )}
        {lanes === null ? null : (
          <Button size="row" variant="ghost" onClick={() => { window.location.hash = lanes; }}>
            Pause the run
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
 * kernel older than D162.
 */
function WakeStop({ api }: { readonly api: StudioBridge }) {
  const [setting, setSetting] = useState<WakeStopResponse["setting"] | undefined>(undefined);
  const [draft, setDraft] = useState("3");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void send<WakeStopResponse>(api, { method: "GET", path: "/automate/wake-stop" }).then((reply) => {
      if (!live || reply.kind !== "ok") return;
      setSetting(reply.body.setting);
      if (reply.body.setting.times !== null) setDraft(String(reply.body.setting.times));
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
        setNote(null);
      } else setNote(reply.kind === "refused" ? (reply.message ?? reply.error) : "The kernel didn't take that. Nothing changed.");
    });
  };
  const n = Number(draft);
  const valid = Number.isInteger(n) && n >= 2 && n <= 100;
  return (
    <div className="budget-wake-stop" data-testid={IDS.wakeStop}>
      <p className="budget-cap" data-testid={IDS.wakeStopState}>
        {setting.state === "invalid"
          ? `Repeating wakes: your limit file can't be read (${setting.reason ?? "invalid"}), so there is no limit. Save a count, or No limit to remove the file.`
          : setting.times === null
          ? "Repeating wakes: no limit. A key that keeps waking a run's coordinator with nothing changing goes on waking it."
          : `Repeating wakes: after ${setting.times} wakes of one key with the run unchanged, the kernel stops waking for it and tells you once.`}
      </p>
      <TextField
        label="Stop after (wakes, 2 to 100)"
        inputMode="numeric"
        autoComplete="off"
        value={draft}
        error={draft === "" || valid ? undefined : "A whole number from 2 to 100"}
        onChange={(e) => setDraft(e.target.value)}
        data-testid={IDS.wakeStopInput}
      />
      <Button size="row" variant="secondary" disabled={busy || !valid} onClick={() => save(n)} data-testid={IDS.wakeStopSave}>
        Save
      </Button>
      {setting.state === "unset" ? null : (
        <Button size="row" variant="ghost" disabled={busy} onClick={() => save(null)} data-testid={IDS.wakeStopOff}>
          No limit
        </Button>
      )}
      {note === null ? null : <p className="budget-cap">{note}</p>}
    </div>
  );
}
