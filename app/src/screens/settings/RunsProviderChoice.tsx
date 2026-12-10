// lq8 (D60): which account Loomwright's work bills to. Studio's own sessions (Wright, crew, the Manager's answers) run on
// the provider chosen above; every kernel-launched Loomwright run, and so its lanes, runs on this one. The CLI
// login is the Mac's own login, made in the owner's terminal: Studio never signs in or holds its token (invariant 6),
// and a distributed build has no such option (D29). "Same as Studio's sessions" clears the choice. Choosing restarts the
// kernel, as the switch above does. `PUT /settings/runs-auth-provider`.
import { useState } from "react";
import type { StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { NO_ANSWER_TEXT, timedOutResult } from "../schedules/model";
import { type SettingsView, healthViewOf, isRecord, providerName, providerReady, safe } from "./model";
import { Dot } from "./parts";

/** The kernel's answer to a run-provider choice, in words. */
export function runsChoiceNote(status: number, body: unknown, provider: string | null, timedOut = false): { readonly tone: "ok" | "danger"; readonly text: string } {
  const name = provider === null ? "same provider as Studio's sessions" : providerName(provider);
  // A change restarts the kernel: an answer that ran past its deadline may still have made it.
  if (status === 0 && timedOut) return { tone: "danger", text: `The kernel took too long to answer. It may still be changing Loomwright runs to the ${name}; this reads the settings again to show what happened.` };
  if (status === 0) return { tone: "danger", text: "The kernel did not answer, so nothing was changed." };
  if (status === 202 && isRecord(body)) {
    return body.restarting === true
      ? { tone: "ok", text: `Loomwright runs now use the ${name}. The kernel is restarting, and this window reconnects on its own.` }
      : { tone: "ok", text: `Chose the ${name} for Loomwright runs. It applies the next time the kernel starts.` };
  }
  if (status === 200) return { tone: "ok", text: `Loomwright runs already use the ${name}.` };
  const code = isRecord(body) && typeof body.error === "string" ? safe(body.error) : undefined;
  if (code === "sessions_running") return { tone: "danger", text: "Sessions are running. Changing this restarts the kernel, so change it once they finish." };
  if (code === "provider_not_ready") return { tone: "danger", text: `The ${name} isn't ready: sign in to the CLI in your own terminal first.` };
  return { tone: "danger", text: `The kernel refused the change (${status}${code === undefined ? "" : `, ${code}`}). Nothing was changed.` };
}

export function RunsProviderChoice({ api, view, offline, onChanged }: { readonly api: StudioBridge; readonly view: SettingsView; readonly offline: boolean; readonly onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<ReturnType<typeof runsChoiceNote> | undefined>(undefined);
  const runs = view.runsProvider;
  if (runs === undefined || runs === null) return null;
  const sessionProvider = view.providers.find((p) => p.inUse)?.id ?? view.provider.id;
  const choose = async (provider: string | null): Promise<void> => {
    setBusy(true);
    try {
      const res = await api.request({ method: "PUT", path: "/settings/runs-auth-provider", body: { provider } });
      const slow = timedOutResult(res);
      setNote(runsChoiceNote(res.status, "body" in res ? res.body : undefined, provider, slow));
      if (res.status === 200 || res.status === 202 || slow) onChanged();
    } catch {
      setNote({ tone: "danger", text: NO_ANSWER_TEXT });
    } finally {
      setBusy(false);
    }
  };
  const others = view.providers.filter((p) => p.id !== sessionProvider);
  return (
    <div className="settings-choice" data-testid="settings-runs-choice">
      <h3 className="settings-title">Loomwright runs bill to</h3>
      <p className="settings-cap">Runs started from the Loomwright page or a playbook, and their parallel lanes, use this account. Studio's own sessions keep the provider above.</p>
      <ul className="settings-choice-list">
        <li className="settings-row" data-testid="settings-runs-row" data-provider="">
          <span>{`Same as Studio's sessions (${providerName(sessionProvider)})`}</span>
          {runs.inUse === null ? (
            <Badge tone="ok">in use</Badge>
          ) : (
            <Button size="row" variant="secondary" disabled={busy || offline} data-testid="settings-runs-use" onClick={() => void choose(null)}>
              Use for Loomwright runs
            </Button>
          )}
        </li>
        {others.map((p) => {
          const health = healthViewOf(p.health, offline);
          return (
            <li key={p.id} className="settings-row" data-testid="settings-runs-row" data-provider={p.id}>
              <span>{providerName(p.id)}</span>
              <Dot tone={health.tone} />
              <span className="settings-cap" data-tone={health.tone}>
                {health.label}
              </span>
              {runs.inUse === p.id ? (
                <Badge tone="ok">in use</Badge>
              ) : (
                <Button size="row" variant="secondary" disabled={busy || offline || !providerReady(p.health)} data-testid="settings-runs-use" onClick={() => void choose(p.id)}>
                  Use for Loomwright runs
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {runs.chosen !== runs.inUse ? (
        <p className="settings-cap" data-tone="attention" data-testid="settings-runs-pending">
          {`You chose the ${runs.chosen === null ? "same provider as Studio's sessions" : providerName(runs.chosen)} for Loomwright runs; it applies at the next kernel start.`}
        </p>
      ) : null}
      {note === undefined ? null : (
        <p className="settings-cap" data-tone={note.tone} role="status" data-testid="settings-runs-note">
          {note.text}
        </p>
      )}
    </div>
  );
}
