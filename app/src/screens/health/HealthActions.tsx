// System health's actions (D70): the guarded kill of a leftover, the kills already asked for, the Optimise list and
// Hold/Release of a Loomwright run. None of them acts on its own:
//
// - "Kill…" on a leftover, in its opened line, only asks (`POST /health/kill`): the kernel re-checks the pid and holds one approval
//   card naming the process; nothing is signalled until the owner approves that card in Approvals, and the kernel
//   re-checks again before it signals.
// - The Optimise list is facts with who may act: leftovers point at their line's Kill, storage rows are measured only on
//   the owner's press, and a row Studio can't clear says so. A Loomwright row links to Cleanup in the project's Settings, where
//   janitor's guarded helper clears what the owner ticks.
// - Hold and Release call Loomwright's automate-hold.sh through the kernel (`POST /health/hold`), shown only when the
//   active Loomwright has it.
// Every string from the kernel is a React text child, never markup.
import { useState } from "react";
import type { ApiResult, HealthHoldResponse, HealthHoldRun, HealthKillRecord, HealthKillResponse, HealthProcess, HealthReading, HealthStorageResponse, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { ClippedValue } from "../../components/CopyValue/CopyValue";
import { formatHomePath } from "../../shell/home-path";
import { HEALTH_TEST_IDS as IDS, formatMb, killOutcomeText, storageActionText } from "./model";
import { FailureLine, FailureText } from "../../components/Failure/Failure";
import type { Failure, Told } from "../../components/Failure/failure-model";
import { failed } from "../../components/Failure/failure-log";

async function ask<T>(api: StudioBridge, req: Parameters<StudioBridge["request"]>[0]): Promise<ApiResult<T> | undefined> {
  try {
    return await api.request<T>(req);
  } catch {
    return undefined;
  }
}

type KillState = { readonly kind: "idle" } | { readonly kind: "asking" } | { readonly kind: "card"; readonly id: number } | { readonly kind: "refused"; readonly failure: Failure };

/** The process a "Kill…" is for: a leftover, or (`stuck`) one that looks stuck. */
type KillTarget = Pick<HealthProcess, "pid" | "started_at" | "cmd_hash"> & { readonly stuck?: true };

/** A leftover's "Kill…": asks for the approval card, then points at it. */
export function KillControl({ api, p, onAsked }: { readonly api: StudioBridge; readonly p: KillTarget; readonly onAsked: () => void }) {
  const [state, setState] = useState<KillState>({ kind: "idle" });
  if (state.kind === "card") {
    return (
      <span className="health-detail" data-testid={IDS.killAsked}>
        {"Card "}
        <a href={`#/approvals/${state.id}`}>{`#${state.id}`}</a>
        {p.stuck === true ? " waits in Approvals. Nothing is stopped until you say yes there." : " is waiting in Approvals. Nothing is signalled until you approve it."}
      </span>
    );
  }
  // As its card says it: "Stop it".
  const word = p.stuck === true ? "Stop" : "Kill";
  const press = (): void => {
    setState({ kind: "asking" });
    void (async () => {
      const result = await ask<HealthKillResponse>(api, { method: "POST", path: "/health/kill", body: { pid: p.pid, started_at: p.started_at, cmd_hash: p.cmd_hash, ...(p.stuck === true ? { stuck: true } : {}) } });
      if (result?.ok === true && typeof result.body?.approval_id === "number") setState({ kind: "card", id: result.body.approval_id });
      else setState({ kind: "refused", failure: failed(result, { action: "Ask to end a process", request: "POST /health/kill", undone: "nothing was asked", check: "Look in Approvals for its card before you press it again." }) });
      onAsked();
    })();
  };
  return (
    <span className="health-kill">
      <Button size="row" variant="secondary" loading={state.kind === "asking"} onClick={press} data-testid={IDS.kill} aria-label={`${word} process ${p.pid}…`}>
        {word}…
      </Button>
      {state.kind === "refused" ? (
        <FailureLine report={state.failure.report}>
          <span className="health-detail" role="alert">
            {state.failure.text}
          </span>
        </FailureLine>
      ) : null}
    </span>
  );
}

/** The kill cards asked for from this page, newest first, with what the kernel did. */
export function RecentKills({ kills }: { readonly kills: readonly HealthKillRecord[] }) {
  if (kills.length === 0) return null;
  return (
    <section className="health-section" aria-label="Kills asked for" data-testid={IDS.kills}>
      <h2 className="health-heading">Kills asked for</h2>
      <ul className="health-list">
        {kills.map((k) => (
          <li key={k.approval_id} className="health-kill-row" data-testid={IDS.killRow} data-outcome={k.outcome ?? k.status}>
            <a href={`#/approvals/${k.approval_id}`}>{`Card #${k.approval_id}`}</a>
            <span className="health-num">{k.stuck === undefined ? `PID ${k.pid}` : `${k.stuck}, ID ${k.pid}`}</span>
            <span className="health-detail">{killOutcomeText(k)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

type StorageState = { readonly kind: "unmeasured" } | { readonly kind: "measuring"; readonly last?: HealthStorageResponse["storage"] } | { readonly kind: "measured"; readonly storage: HealthStorageResponse["storage"] } | { readonly kind: "failed"; readonly failure: Failure };

function cleanupLink(workspaceId: number | null): string {
  return workspaceId === null ? "#/loomwright" : `#/loomwright/${encodeURIComponent(String(workspaceId))}/cleanup`;
}

/** Optimise: leftovers first (their kill is on their row), then storage, measured on the owner's press. */
export function Optimise({ api, processes, home }: { readonly api: StudioBridge; readonly processes: readonly HealthProcess[]; readonly home: string | undefined }) {
  const [state, setState] = useState<StorageState>({ kind: "unmeasured" });
  const leftovers = processes.filter((p) => p.kill.offered);
  const measure = (): void => {
    const fresh = state.kind === "measured";
    setState({ kind: "measuring", ...(state.kind === "measured" ? { last: state.storage } : {}) });
    void (async () => {
      const result = await ask<HealthStorageResponse>(api, { method: "GET", path: "/health/storage", ...(fresh ? { query: { fresh: "1" } } : {}) });
      if (result?.ok === true && typeof result.body?.storage === "object" && result.body.storage !== null) setState({ kind: "measured", storage: result.body.storage });
      else setState({ kind: "failed", failure: failed(result, { action: "Measure storage", request: "GET /health/storage", undone: "nothing was measured", check: "Measure it again." }) });
    })();
  };
  const storage = state.kind === "measured" ? state.storage : state.kind === "measuring" ? state.last : undefined;
  return (
    <section className="health-section" aria-label="Optimise" data-testid={IDS.optimise}>
      <h2 className="health-heading">Optimise</h2>
      <p className="health-text" data-testid={IDS.leftovers}>
        {leftovers.length === 0
          ? "No leftover processes among the heaviest."
          : `${leftovers.length === 1 ? "1 leftover process" : `${leftovers.length} leftover processes`} (PID ${leftovers.map((p) => p.pid).join(", ")}): open ${leftovers.length === 1 ? "its line" : "their lines"} above for Kill…, which asks for an approval card. Nothing is signalled until you approve it.`}
      </p>
      <div className="health-tbar-inline">
        <p className="health-detail">
          {storage === undefined
            ? "Storage is measured only when you ask: it reads folder sizes, which takes a moment."
            : `${formatMb(storage.total_mb)} across the folders Studio knows. Nothing here deletes: each row says who can clear it.`}
        </p>
        <Button size="row" variant="secondary" loading={state.kind === "measuring"} onClick={measure} data-testid={IDS.measure}>
          {state.kind === "measured" ? "Measure again" : "Measure storage"}
        </Button>
      </div>
      {state.kind === "failed" ? (
        <FailureText failure={state.failure} className="health-problem" />
      ) : null}
      {storage === undefined || storage.rows.length === 0 ? null : (
        <table className="health-table health-storage">
          <thead>
            <tr>
              <th scope="col">Folder</th>
              <th scope="col">Size</th>
              <th scope="col">Who can clear it</th>
            </tr>
          </thead>
          <tbody>
            {storage.rows.map((r) => (
              <tr key={r.id} className="health-row" data-testid={IDS.storageRow} data-id={r.id} data-action={r.action}>
                <td className="health-cmd">
                  <span>{r.what}</span>
                  <ClippedValue value={r.path} display={formatHomePath(r.path, home)} what="path" mono className="health-detail" />
                </td>
                <td className="health-num">{r.size_mb === null ? "not measured" : formatMb(r.size_mb)}</td>
                <td>
                  <span className="health-owner">{storageActionText(r.action)}</span>
                  <span className="health-detail">{r.why}</span>
                  {r.action === "janitor" ? <a href={cleanupLink(r.workspace_id)}>Open Cleanup</a> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function holdWord(run: HealthHoldRun): string {
  if (run.hold === undefined) return run.status_note ?? "Loomwright's hold status could not be read.";
  if (run.hold === null) return "Not held.";
  const by = run.hold.by === null ? "" : ` by ${run.hold.by}`;
  const why = run.hold.reason === null ? "" : `: ${run.hold.reason}`;
  return `${run.hold.state}${by}${why}`;
}

/** Hold and Release, per linked parallel run, through Loomwright's automate-hold.sh. Shown only when Loomwright has it. */
export function HoldControls({ api, reading, holds, home, onDone }: { readonly api: StudioBridge; readonly reading: HealthReading; readonly holds: readonly HealthHoldRun[]; readonly home: string | undefined; readonly onDone: () => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [said, setSaid] = useState<{ readonly run: number; readonly told: Told; readonly failed: boolean } | null>(null);
  if (!reading.loomwright.hold) return null;
  const send = (run: HealthHoldRun, verb: "hold" | "release"): void => {
    setBusy(run.lane_run);
    void (async () => {
      const result = await ask<HealthHoldResponse>(api, { method: "POST", path: "/health/hold", body: { lane_run: run.lane_run, verb } });
      const done = result?.ok === true;
      const told = done ? { text: (result.body.output === "" ? (verb === "hold" ? "Held." : "Released.") : result.body.output) } : failed(result, { action: verb === "hold" ? "Hold a run" : "Release a run", request: "POST /health/hold", undone: "nothing was changed", check: "Look at the run here before you press it again." });
      setSaid({ run: run.lane_run, failed: !done, told });
      setBusy(null);
      onDone();
    })();
  };
  return (
    <div className="health-holds" data-testid={IDS.holds}>
      {holds.length === 0 ? (
        <p className="health-detail">No parallel Loomwright run is linked in Studio right now. A run started outside Studio isn't listed: hold it with Loomwright's own automate-hold.sh.</p>
      ) : (
        <ul className="health-list">
          {holds.map((run) => {
            // Loomwright's states: `held`, or `releasing` (a release waiting for calm). A releasing run offers no button:
            // its release is already under way, in Loomwright's hands.
            const state = run.hold === undefined || run.hold === null ? null : run.hold.state;
            const held = state === "held";
            const releasing = state === "releasing";
            return (
              <li key={run.lane_run} className="health-hold-row" data-testid={IDS.holdRow} data-run={run.run_id} data-held={held ? "yes" : releasing ? "releasing" : "no"}>
                <span className="health-mono">{run.run_id}</span>
                <span className="health-detail">{formatHomePath(run.checkout, home)}</span>
                {held ? <Badge tone="neutral">held</Badge> : null}
                <span className="health-detail">{holdWord(run)}</span>
                {releasing ? null : (
                  <Button size="row" variant="secondary" loading={busy === run.lane_run} disabled={busy !== null && busy !== run.lane_run} onClick={() => send(run, held ? "release" : "hold")} data-testid={IDS.holdButton}>
                    {held ? "Release" : "Hold run"}
                  </Button>
                )}
                {said?.run === run.lane_run ? (
                  <FailureLine report={said.told.report}>
                    <span className="health-detail" role={said.failed ? "alert" : "status"}>
                      {said.told.text}
                    </span>
                  </FailureLine>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
