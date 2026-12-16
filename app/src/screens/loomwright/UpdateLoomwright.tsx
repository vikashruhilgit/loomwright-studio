// D62: Update Loomwright, one panel on the Loomwright page (the overview and every project page: the install is the
// owner's user-scope one, shared by every project). It reads `GET /loomwright/plugin-update` (the installed and
// marketplace versions, the two commands, what blocks an update now, and the current or last update) and reads it
// again while an update runs. The update is the owner's `POST`, sent only from the confirm step, which names both
// commands and lists the paused and stranded runs that would resume on a new version; the press is the consent (D62). After an update the panel says plainly whether Studio has a cockpit pin
// for the new version and links the version watcher's note. D66: the owner's unattended switch (off by default) lets the
// kernel run the same update on its own at a safe point; the panel shows it and sends its one PUT. D93: while something
// runs, Update when ready… asks Studio to bring the run to a quiet point: it holds new work, lists what it still waits
// for (a session only waiting on the owner can be stopped here, one click each, and its run resumes after), installs,
// lifts the hold and resumes. The panel says what keeps running. Kernel text renders as React text only.
import { useEffect, useState } from "react";
import type { InstallCockpit, PluginUpdateHoldSession, PluginUpdateHoldView, PluginUpdateResponse, PluginUpdateRun, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { cancelUpdateHold, readPluginUpdate, replyProblem, setUnattendedUpdate, startPluginUpdate, startUpdateHold, stopForUpdateHold, usePolledRead } from "./cockpit-api";
import { workspaceLink } from "./route";

/** The note's path from `memory/` on (the Memory screen's tree), or the path as given. Pure. */
export function notePathText(path: string): string {
  const at = path.lastIndexOf("/memory/");
  return at === -1 ? path : path.slice(at + 1);
}

/** The panel's one line: the installed version and what the marketplace last offered. Pure. */
export function updateSummary(body: Pick<PluginUpdateResponse, "installed" | "marketplace">): string {
  const installed = body.installed.version;
  const offered = body.marketplace.version;
  if (installed === null) return `Loomwright's installed version can't be read${body.installed.reason === null ? "" : `: ${body.installed.reason}`}.`;
  if (offered === null || offered === installed) return `Loomwright ${installed} is installed.`;
  return `Loomwright ${installed} is installed; the marketplace last offered ${offered}.`;
}

/** One workspace's paused and stranded runs, and its waiting and parked lanes, as the panel lists them. Pure. */
export function waitingText(w: PluginUpdateResponse["waiting"][number]): string {
  const parts = [
    ...(w.stranded.length === 0 ? [] : [`stranded (no run holds the lock): ${w.stranded.join(", ")}`]),
    ...(w.paused.length === 0 ? [] : [`paused: ${w.paused.join(", ")}`]),
    ...(w.lanes_awaiting_input.length === 0 ? [] : [`lanes awaiting your answer (they relaunch on the version installed then): ${w.lanes_awaiting_input.join(", ")}`]),
    // D97: a run whose lanes are parked is a parallel run between its coordinator's turns, never "stranded".
    ...((w.lanes_parked ?? []).length === 0 ? [] : [`lanes parked, waiting on their run's coordinator (it carries them on on the version installed then): ${(w.lanes_parked ?? []).join(", ")}`]),
  ];
  return `${w.path}: ${parts.join("; ")}.`;
}

const STEP_WORDS: Readonly<Record<"marketplace" | "plugin", string>> = Object.freeze({ marketplace: "Updating the atelier marketplace…", plugin: "Updating loomwright@atelier…" });

/** An instant as `YYYY-MM-DD HH:MM UTC`, or the text as given when it is no ISO instant. Pure. */
export function minuteText(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m === null ? iso : `${m[1]} ${m[2]} UTC`;
}

/**
 * S7: whether the marketplace's version read now differs from the one the ended `run` saw. The kernel keeps the last
 * update's record until the next one, while `marketplace` is read fresh on every view, so a record from an earlier click
 * can name a version the marketplace no longer offers. Pure.
 */
export function offeredSince(run: PluginUpdateRun, now: Pick<PluginUpdateResponse, "marketplace">): string | null {
  const offered = now.marketplace.version;
  return run.state !== "running" && offered !== null && run.marketplace !== null && offered !== run.marketplace ? offered : null;
}

/** The result line of an update, dated once it ended, and what the marketplace offers since (`now`, the fresh read). Pure. */
export function runResultText(run: PluginUpdateRun, now?: Pick<PluginUpdateResponse, "marketplace">): string {
  if (run.state === "running") return run.step === null ? "Updating…" : STEP_WORDS[run.step];
  const when = run.finished_at === null ? "" : ` (${minuteText(run.finished_at)})`;
  const since = now === undefined ? null : offeredSince(run, now);
  const after = since === null ? "" : ` Since then the marketplace offers ${since}: Update Loomwright again to install it.`;
  switch (run.state) {
    case "updated":
      return `Updated${run.by === "unattended" ? " on its own" : ""}${when}: Loomwright ${run.before ?? "(unknown)"} → ${run.after ?? "(unknown)"}. Sessions already running keep the old version until they restart.${after}`;
    case "up_to_date":
      return `Up to date when last checked${when}: the marketplace offered ${run.marketplace ?? "the installed version"}, which was installed. The plugin update did not run.${after}`;
    default:
      return `${run.message ?? "The update did not finish."}${when === "" ? "" : ` ${when.trim()}`}${after}`;
  }
}

/** D93: what one live session in a saved workspace waits on, as the hold lists it. Pure. */
export function holdSessionText(s: PluginUpdateHoldSession): string {
  const who = `Session #${s.id} (${s.agent})`;
  const since = s.since === null ? "" : ` since ${minuteText(s.since)}`;
  switch (s.waiting) {
    case "question":
      return `${who} has waited on your answer${since}${s.card === null ? "" : `: card #${s.card.id}, ${s.card.action}`}.`;
    case "background":
      return `${who} ended its turn${since}; only its own background work (such as Loomwright's lane-wait) keeps it open.`;
    default:
      return `${who} is working: the update waits for its turn to end.`;
  }
}

/** D93: how the last hold ended. Pure. */
export function holdLastText(last: NonNullable<PluginUpdateHoldView["last"]>): string {
  const resumed = last.resumed.length === 0 ? "" : ` Resumed: ${last.resumed.map((r) => `${r.run_id} (stopped session #${r.session})`).join(", ")}.`;
  return `Update when ready ended (${minuteText(last.at)}): ${last.message}${resumed}`;
}

/** D93: what the hold stops from starting, and what it can't stop. Shown on the confirm step and while it holds. */
export const HOLD_HOLDS_TEXT =
  "Studio holds new work in every saved project: coordinator wakes, the stuck-lane watchdog, the Manager's wakes and answers, Loomwright's auto-resume scan, lane answers' delivery and new run sessions all wait in the queue. Sessions already working finish their turn.";
export const HOLD_KEEPS_RUNNING_TEXT =
  "Still running, which Studio can't hold: Loomwright's lanes already running (their own processes; the update waits for them to stop at their next step), Loomwright's own wave watcher (it can resume a run when a wave PR merges), and any run started outside Studio. Your own answers on lane cards reach their lanes after the update.";

/** A click whose answer ran past its deadline: the update may have started; its own record says how it ended. */
export const UPDATE_CLICK_SLOW_TEXT = "The kernel took too long to answer the click. The update may have started; how it ends shows here once the kernel answers.";

export interface UpdateLoomwrightProps {
  readonly api: StudioBridge;
  readonly pollMs: number;
  /** Called once an update the owner started here ends, so the page reads its reports and pin again. */
  readonly onUpdated?: () => void;
}

/**
 * D104: where Studio reads an updated version's cockpit from, for every pair of effects and sections. It mirrors the
 * kernel's `cockpitLine` (`kernel/src/loomwright/plugin-update.ts`). Only `unread` effects make every command outward,
 * and only `unchecked` sections make project pages fall back to Catch up. Exported for its test.
 */
export function cockpitText(version: string, c: InstallCockpit): string {
  if (c.effects === "declared" && c.sections === "declared") return `Loomwright ${version} declares its own command effects and cockpit, so Studio reads them from its contract (no pin is needed).`;
  if (c.effects === "pinned" && c.sections === "pinned") return `Studio has a cockpit pin for Loomwright ${version}.`;
  const effects =
    c.effects === "declared"
      ? `Loomwright ${version} declares its own command effects, so Studio reads them from its contract`
      : c.effects === "pinned"
        ? `Studio has a cockpit pin for Loomwright ${version}'s command effects`
        : `Studio has no cockpit pin for Loomwright ${version}'s command effects, and its contract declares none, so every Loomwright command counts as outward until one is written`;
  const sections =
    c.sections === "declared"
      ? "its reports, actions and signals come from its contract"
      : c.sections === "pinned"
        ? "its reports, actions and signals come from Studio's pin"
        : "it declares no reports, actions or signals and Studio pins none, so project pages fall back to Catch up";
  return `${effects}; ${sections}.`;
}

export function UpdateLoomwright({ api, pollMs, onUpdated }: UpdateLoomwrightProps) {
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /**
   * Watching an update the owner started here: the `started_at` of the run shown when they clicked (null: none), so
   * an earlier run's outcome is never taken for this one's. False when not watching.
   */
  const [watching, setWatching] = useState<string | null | false>(false);
  const [switching, setSwitching] = useState(false);
  const [holdConfirming, setHoldConfirming] = useState(false);
  const [holdSending, setHoldSending] = useState<string | null>(null);
  const { read, reload } = usePolledRead(
    "plugin-update",
    () => readPluginUpdate(api),
    // While watching, read on until the update's own record says how it ended (a click that timed out included). D93:
    // and while Studio holds for an update, until the hold lifts.
    (body) => body.run?.state === "running" || watching !== false || body.hold.hold !== null,
    pollMs,
  );
  const body = read.lastOk;
  const run = body?.run ?? null;
  const ended = watching !== false && run !== null && run.state !== "running" && run.started_at !== watching;
  useEffect(() => {
    if (!ended) return;
    setWatching(false);
    // The update's own record now says how it ended: the slow click's "may have started" no longer applies.
    setProblem((p) => (p === UPDATE_CLICK_SLOW_TEXT ? null : p));
    onUpdated?.();
  }, [ended, onUpdated]);
  if (body === undefined) {
    const latest = read.latest;
    if (latest === undefined || latest.kind === "ok") return null;
    return (
      <p className="loomwright-update loomwright-quiet" data-testid="loomwright-update">
        Update Loomwright: {replyProblem("GET /loomwright/plugin-update", latest)}
      </p>
    );
  }

  const running = run?.state === "running";
  const blocked = body.blockers.length > 0;
  const noBinary = body.binary === null;
  const start = async (): Promise<void> => {
    const shownBefore = run?.started_at ?? null;
    setSending(true);
    setProblem(null);
    const reply = await startPluginUpdate(api);
    setSending(false);
    setConfirming(false);
    if (reply.kind === "ok") setWatching(shownBefore);
    else if (reply.kind === "unreachable" && reply.timedOut === true) {
      // The kernel starts the update before it answers, so a slow answer may still have started it (2026-12-09: 18.12.0
      // installed while this said "the kernel could not be reached"). Watch the update's own record for how it ended.
      setWatching(shownBefore);
      setProblem(UPDATE_CLICK_SLOW_TEXT);
    } else setProblem(reply.kind === "refused" ? (reply.message ?? reply.error) : replyProblem("POST /loomwright/plugin-update", reply));
    reload();
  };

  /** D93: one of the hold's three owner acts; `key` names the button that shows its spinner. */
  const holdAct = async (key: string, act: () => ReturnType<typeof startUpdateHold>, route: string): Promise<void> => {
    setHoldSending(key);
    setProblem(null);
    const reply = await act();
    setHoldSending(null);
    setHoldConfirming(false);
    if (reply.kind !== "ok") setProblem(reply.kind === "refused" ? (reply.message ?? reply.error) : replyProblem(route, reply));
    reload();
  };

  const toggleUnattended = async (enabled: boolean): Promise<void> => {
    setSwitching(true);
    setProblem(null);
    const reply = await setUnattendedUpdate(api, enabled);
    setSwitching(false);
    if (reply.kind !== "ok") setProblem(reply.kind === "refused" ? (reply.message ?? reply.error) : replyProblem("PUT /loomwright/plugin-update/unattended", reply));
    reload();
  };

  const hold = body.hold.hold;
  return (
    <details
      className="loomwright-update"
      data-testid="loomwright-update"
      open={running || confirming || holdConfirming || hold !== null || (run !== null && (run.state !== "up_to_date" || offeredSince(run, body) !== null)) || problem !== null}
    >
      <summary>
        <span className="loomwright-ready-title">Update Loomwright</span> <span data-testid="loomwright-update-summary">{updateSummary(body)}</span>{" "}
        {body.installed_pinned === false ? <Badge tone="attention">No cockpit pin</Badge> : null}{" "}
        {body.unattended.enabled ? <Badge>Updates on its own</Badge> : null}{" "}
        {hold === null ? null : <Badge tone="attention">Holding for the update</Badge>}
      </summary>
      {body.configured_dir === null ? null : (
        <p className="loomwright-quiet" data-testid="loomwright-update-configured">
          Studio runs the Loomwright folder set in Settings ({body.configured_dir}), so an update here changes the user install only, not what Studio runs.
        </p>
      )}
      {hold === null ? null : (
        <HoldStatus
          view={body.hold}
          blockers={body.blockers}
          sending={holdSending}
          onStop={(id) => void holdAct(`stop-${id}`, () => stopForUpdateHold(api, id), "POST /loomwright/plugin-update/hold/stop")}
          onCancel={() => void holdAct("cancel", () => cancelUpdateHold(api), "POST /loomwright/plugin-update/hold/cancel")}
        />
      )}
      {blocked && hold === null ? (
        <div data-testid="loomwright-update-blockers">
          <p>Not while Loomwright is running: its next step would start on the new version.</p>
          <ul>
            {body.blockers.map((b, i) => (
              <li key={i}>{b.text}</li>
            ))}
          </ul>
          {body.unattended.enabled ? (
            <p className="loomwright-quiet" data-testid="loomwright-update-unattended-waits">
              Unattended updates are on: a newer version installs on its own once nothing is running.
            </p>
          ) : null}
          {holdConfirming ? (
            <div className="loomwright-update-confirm" data-testid="loomwright-update-hold-confirm">
              <p>Studio brings Loomwright to a quiet point, then runs the same two commands as Update Loomwright, then lets everything start again.</p>
              <p>{HOLD_HOLDS_TEXT}</p>
              <p>A session that is only waiting on you (a question or approval card, or its own background work) keeps the update waiting too. The panel lists each one with a Stop button: stopping withdraws its card, and its run resumes where it stopped once the update is in.</p>
              <p className="loomwright-quiet">{HOLD_KEEPS_RUNNING_TEXT}</p>
              <div className="loomwright-ready-foot">
                <Button
                  size="row"
                  variant="primary"
                  loading={holdSending === "start"}
                  onClick={() => void holdAct("start", () => startUpdateHold(api), "POST /loomwright/plugin-update/hold")}
                  data-testid="loomwright-update-hold-confirm-run"
                >
                  Hold and update when ready
                </Button>
                <Button size="row" variant="ghost" onClick={() => setHoldConfirming(false)} data-testid="loomwright-update-hold-cancel-confirm">
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="loomwright-ready-foot">
              <Button size="row" variant="secondary" disabled={noBinary || running} onClick={() => setHoldConfirming(true)} data-testid="loomwright-update-hold-start">
                Update when ready…
              </Button>
            </div>
          )}
        </div>
      ) : null}
      {hold === null && body.hold.last !== null ? (
        <p className="loomwright-quiet" data-testid="loomwright-update-hold-last">
          {holdLastText(body.hold.last)}
        </p>
      ) : null}
      <label className="loomwright-quiet" data-testid="loomwright-update-unattended-label">
        <input
          type="checkbox"
          checked={body.unattended.enabled}
          disabled={switching}
          onChange={(e) => void toggleUnattended(e.currentTarget.checked)}
          data-testid="loomwright-update-unattended"
        />{" "}
        Install newer versions on its own, when nothing is running. Studio runs the same two commands as Update Loomwright, installs only a newer version, and notifies you of each one. Off until you turn it on.
      </label>
      {noBinary ? (
        <p className="loomwright-problem" data-testid="loomwright-update-nobinary">
          No claude command was found on this Mac, so Studio can't run the update.
        </p>
      ) : null}
      {confirming ? (
        <div className="loomwright-update-confirm" data-testid="loomwright-update-confirm">
          <p>This runs, in order, and changes the Loomwright install every session on this Mac uses:</p>
          <ol>
            {body.commands.map((c, i) => (
              <li key={c}>
                <code>{c}</code>
                {i === 1 ? " (only if the marketplace offers a different version)" : null}
              </li>
            ))}
          </ol>
          {/* Only here: before the marketplace update Studio can't know a newer version exists, so on the panel itself
              this list read as a warning even when Loomwright was up to date. */}
          {body.waiting.length === 0 ? null : (
            <div data-testid="loomwright-update-waiting">
              <p>These runs aren't running now, so they don't stop an update. If it installs a new version, whichever resumes runs on it; retire one in Queue if it shouldn't.</p>
              <ul>
                {body.waiting.map((w) => (
                  <li key={w.workspace_id}>
                    {waitingText(w)}{" "}
                    <a className="loomwright-link" href={workspaceLink(w.workspace_id, "queue")} data-testid="loomwright-update-waiting-queue">
                      Open Queue
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="loomwright-ready-foot">
            <Button size="row" variant="primary" loading={sending} onClick={() => void start()} data-testid="loomwright-update-confirm-run">
              Update now
            </Button>
            <Button size="row" variant="ghost" onClick={() => setConfirming(false)} data-testid="loomwright-update-cancel">
              Cancel
            </Button>
          </div>
        </div>
      ) : hold !== null ? null : (
        <div className="loomwright-ready-foot">
          <Button size="row" variant="secondary" loading={running} disabled={blocked || noBinary} onClick={() => setConfirming(true)} data-testid="loomwright-update-start">
            Update Loomwright…
          </Button>
        </div>
      )}
      {problem === null ? null : (
        <p role="alert" className="loomwright-problem" data-testid="loomwright-update-problem">
          {problem}
        </p>
      )}
      {run === null ? null : <RunResult run={run} now={body} />}
    </details>
  );
}

interface HoldStatusProps {
  readonly view: PluginUpdateHoldView;
  readonly blockers: PluginUpdateResponse["blockers"];
  readonly sending: string | null;
  readonly onStop: (session: number) => void;
  readonly onCancel: () => void;
}

/** D93: the hold while it is on: since when, what it still waits for, the per-session Stop, and Cancel. */
function HoldStatus({ view, blockers, sending, onStop, onCancel }: HoldStatusProps) {
  const hold = view.hold;
  if (hold === null) return null;
  const installing = hold.phase === "installing";
  // A blocker that is a kernel session is listed with its session below; the rest (a run lock, lanes, a cockpit action) as given.
  const others = blockers.filter((b) => !/ kernel sessions? running \(/.test(b.text));
  return (
    <div className="loomwright-update-hold" data-testid="loomwright-update-hold" data-phase={hold.phase}>
      <p role="status" data-testid="loomwright-update-hold-status">
        {hold.unreadable
          ? "Studio is holding for an update, but its hold file can't be read. Cancel the hold to lift it."
          : installing
            ? `Holding since ${minuteText(hold.held_at)}: nothing else runs now, so the update is installing.`
            : `Holding for the update since ${minuteText(hold.held_at)}. It installs as soon as nothing runs.`}
      </p>
      {installing ? null : (
        <>
          {view.sessions.length + others.length === 0 ? null : <p>Still waiting for:</p>}
          <ul data-testid="loomwright-update-hold-waits">
            {view.sessions.map((s) => (
              <li key={s.id} data-testid="loomwright-update-hold-session" data-waiting={s.waiting}>
                {holdSessionText(s)}{" "}
                {s.stoppable ? (
                  <Button size="row" variant="secondary" loading={sending === `stop-${s.id}`} onClick={() => onStop(s.id)} data-testid="loomwright-update-hold-stop">
                    Stop it; resume after the update
                  </Button>
                ) : s.waiting === "working" ? null : (
                  <span className="loomwright-quiet">({s.why_not})</span>
                )}
              </li>
            ))}
            {others.map((b, i) => (
              <li key={`b${i}`}>{b.text}</li>
            ))}
          </ul>
          {view.sessions.some((s) => s.stoppable) ? (
            <p className="loomwright-quiet" data-testid="loomwright-update-hold-stop-note">
              Stopping withdraws its card and leaves its lanes running. When the update is in, Studio resumes its run where it stopped, and the run asks again if it still needs your answer.
            </p>
          ) : null}
        </>
      )}
      {hold.stopped.length === 0 ? null : (
        <p data-testid="loomwright-update-hold-stopped">Resumes after the update: {hold.stopped.map((x) => `${x.run_id} (session #${x.session})`).join(", ")}.</p>
      )}
      <p className="loomwright-quiet">{HOLD_HOLDS_TEXT}</p>
      <p className="loomwright-quiet" data-testid="loomwright-update-hold-keeps">
        {HOLD_KEEPS_RUNNING_TEXT}
      </p>
      {installing ? null : (
        <div className="loomwright-ready-foot">
          <Button size="row" variant="ghost" loading={sending === "cancel"} onClick={onCancel} data-testid="loomwright-update-hold-cancel">
            Cancel the hold
          </Button>
        </div>
      )}
    </div>
  );
}

function RunResult({ run, now }: { readonly run: PluginUpdateRun; readonly now: Pick<PluginUpdateResponse, "marketplace"> }) {
  const ended = run.state !== "running";
  const tone = run.state === "failed" || run.state === "refused" ? "loomwright-problem" : "loomwright-note";
  return (
    <div className="loomwright-update-result" data-testid="loomwright-update-result" data-state={run.state}>
      <p className={ended ? tone : "loomwright-quiet"} role={ended ? "status" : undefined} data-testid="loomwright-update-result-text">
        {runResultText(run, now)}
      </p>
      {run.state === "updated" && run.pinned === false ? (
        <p className="loomwright-problem" data-testid="loomwright-update-nopin">
          {run.cockpit != null && run.cockpit.sections !== "unchecked"
            ? `${cockpitText(run.after ?? "(unknown)", run.cockpit)} Each start asks as an outward one would.`
            : `Studio has no cockpit pin for Loomwright ${run.after ?? "(unknown)"}, and its contract declares no command effects. Until one is written, project pages fall back to Catch up, and every Loomwright command counts as outward (the strongest effect), so each start asks as an outward one would.`}
        </p>
      ) : null}
      {run.state === "updated" && run.pinned === true ? (
        <p className="loomwright-quiet" data-testid="loomwright-update-pinned">
          {cockpitText(run.after ?? "(unknown)", run.cockpit ?? { effects: "pinned", sections: "pinned" })}
        </p>
      ) : null}
      {run.state === "updated" ? (
        <p data-testid="loomwright-update-note">
          {run.note?.path === null || run.note?.path === undefined ? (
            "The version note will appear in Memory under shared/loomwright-updates within a minute."
          ) : (
            <>
              What changed:{" "}
              <a className="loomwright-link" href="#/memory" data-testid="loomwright-update-note-link">
                {notePathText(run.note.path)}
              </a>{" "}
              (in Memory).
            </>
          )}
        </p>
      ) : null}
      {run.steps.length === 0 ? null : (
        <details data-testid="loomwright-update-output">
          <summary>What the commands printed</summary>
          {run.steps.map((s) => (
            <div key={s.step}>
              <p>
                <code>{s.command}</code> {s.timed_out ? "timed out" : s.exit === null ? "did not run" : `exited ${s.exit}`}
              </p>
              {s.output === "" ? null : <pre className="loomwright-update-pre">{s.output}</pre>}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
