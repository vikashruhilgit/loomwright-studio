// D62: Update Loomwright, one panel on the Loomwright page (the overview and every project page: the install is the
// owner's user-scope one, shared by every project). It reads `GET /loomwright/plugin-update` (the installed and
// marketplace versions, the two commands, what blocks an update now, and the current or last update) and reads it
// again while an update runs. The update is the owner's `POST`, sent only from the confirm step, which names both
// commands and lists the paused and stranded runs that would resume on a new version; the press is the consent (D62). After an update the panel says plainly whether Studio has a cockpit pin
// for the new version and links the version watcher's note. D66: the owner's unattended switch (off by default) lets the
// kernel run the same update on its own at a safe point; the panel shows it and sends its one PUT. Kernel text renders
// as React text only.
import { useEffect, useState } from "react";
import type { PluginUpdateResponse, PluginUpdateRun, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { readPluginUpdate, replyProblem, setUnattendedUpdate, startPluginUpdate, usePolledRead } from "./cockpit-api";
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

/** One workspace's paused and stranded runs, as the panel lists them. Pure. */
export function waitingText(w: PluginUpdateResponse["waiting"][number]): string {
  const parts = [
    ...(w.stranded.length === 0 ? [] : [`stranded (no run holds the lock): ${w.stranded.join(", ")}`]),
    ...(w.paused.length === 0 ? [] : [`paused: ${w.paused.join(", ")}`]),
    ...(w.lanes_awaiting_input.length === 0 ? [] : [`lanes awaiting your answer (they relaunch on the version installed then): ${w.lanes_awaiting_input.join(", ")}`]),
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

/** A click whose answer ran past its deadline: the update may have started; its own record says how it ended. */
export const UPDATE_CLICK_SLOW_TEXT = "The kernel took too long to answer the click. The update may have started; how it ends shows here once the kernel answers.";

export interface UpdateLoomwrightProps {
  readonly api: StudioBridge;
  readonly pollMs: number;
  /** Called once an update the owner started here ends, so the page reads its reports and pin again. */
  readonly onUpdated?: () => void;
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
  const { read, reload } = usePolledRead(
    "plugin-update",
    () => readPluginUpdate(api),
    // While watching, read on until the update's own record says how it ended (a click that timed out included).
    (body) => body.run?.state === "running" || watching !== false,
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

  const toggleUnattended = async (enabled: boolean): Promise<void> => {
    setSwitching(true);
    setProblem(null);
    const reply = await setUnattendedUpdate(api, enabled);
    setSwitching(false);
    if (reply.kind !== "ok") setProblem(reply.kind === "refused" ? (reply.message ?? reply.error) : replyProblem("PUT /loomwright/plugin-update/unattended", reply));
    reload();
  };

  return (
    <details className="loomwright-update" data-testid="loomwright-update" open={running || confirming || (run !== null && (run.state !== "up_to_date" || offeredSince(run, body) !== null)) || problem !== null}>
      <summary>
        <span className="loomwright-ready-title">Update Loomwright</span> <span data-testid="loomwright-update-summary">{updateSummary(body)}</span>{" "}
        {body.installed_pinned === false ? <Badge tone="attention">No cockpit pin</Badge> : null}{" "}
        {body.unattended.enabled ? <Badge>Updates on its own</Badge> : null}
      </summary>
      {body.configured_dir === null ? null : (
        <p className="loomwright-quiet" data-testid="loomwright-update-configured">
          Studio runs the Loomwright folder set in Settings ({body.configured_dir}), so an update here changes the user install only, not what Studio runs.
        </p>
      )}
      {blocked ? (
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
        </div>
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
      ) : (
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
          Studio has no cockpit pin for Loomwright {run.after}. Until one is written, project pages fall back to Catch up, and every Loomwright command counts as outward (the strongest effect), so each start asks as an outward one would.
        </p>
      ) : null}
      {run.state === "updated" && run.pinned === true ? (
        <p className="loomwright-quiet" data-testid="loomwright-update-pinned">
          Studio has a cockpit pin for Loomwright {run.after}.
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
