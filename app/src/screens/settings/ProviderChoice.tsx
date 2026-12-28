// D42: the owner chooses which auth provider every session runs on, and stores an API key.
//
// - "Use for all sessions" sends `PUT /settings/auth-provider`. The kernel refuses while a
//   session runs (switching restarts it), while a flag or env var picks the provider, or
//   while the chosen provider has no usable credential. On success it restarts on the new
//   choice and this window reconnects on its own; the screen reads again on the event.
// - The API key field sends the key once, in `PUT /settings/api-key`; the kernel stores it
//   in the Keychain and never sends it back. The field clears as soon as Save is pressed.
//   There is still no field for the subscription token: that token is made in the owner's
//   own terminal (D27), and a distributed Studio never holds one (D29, invariant 6).
import { useId, useRef, useState } from "react";
import type { ApiRequest, ApiResult, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { timedOutResult } from "../schedules/model";
import { API_KEY_KEYCHAIN_ITEM, API_KEY_PROVIDER, SETTINGS_TEST_IDS as IDS, type SettingsView, healthViewOf, isRecord, providerName, providerReady } from "./model";
import { Dot } from "./parts";
import { WORDS } from "../../platform/words";
import { FailureLine } from "../../components/Failure/Failure";
import type { Told } from "../../components/Failure/failure-model";
import { failed } from "../../components/Failure/failure-log";

/** A note under the list or the field: what happened, in the owner's words. */
interface Note extends Told {
  readonly tone: "ok" | "danger";
}

/** The words for the kernel's answer to a switch; `undefined` is a call that never left the app. */
export function choiceNote(result: ApiResult<unknown> | undefined, provider: string): Note {
  const name = providerName(provider);
  if (result?.ok === true && result.status === 202 && isRecord(result.body)) {
    return result.body.restarting === true
      ? { tone: "ok", text: `Switching to the ${name}. The kernel is restarting, and this window reconnects on its own.` }
      : { tone: "ok", text: `Chose the ${name}. It applies the next time the kernel starts.` };
  }
  if (result?.ok === true && result.status === 200) return { tone: "ok", text: `The ${name} stays in use, and is now your recorded choice.` };
  const body: unknown = result !== undefined && "body" in result ? result.body : undefined;
  const refused = (code: string): string | undefined => {
    if (code === "sessions_running") {
      const count = isRecord(body) && typeof body.count === "number" ? body.count : undefined;
      return `${count === undefined ? "Sessions are" : `${count} session${count === 1 ? " is" : "s are"}`} running. Switching restarts the kernel, so switch once they finish.`;
    }
    if (code === "provider_not_ready") return provider === API_KEY_PROVIDER ? "Save an API key first: the kernel has none to run sessions on." : `The ${name} has no usable credential, so every session would fail on it.`;
    if (code === "provider_overridden") return "The kernel was started with a provider set on its command line or in STUDIO_AUTH_PROVIDER, which wins over this choice.";
    return undefined;
  };
  // A switch restarts the kernel: an answer that ran past its deadline may still have switched (2026-12-10, a slow kernel).
  return { tone: "danger", ...failed(result, { action: "Choose what sessions run on", request: "PUT /settings/auth-provider", undone: "nothing was changed", check: "The list here is read again to show what happened.", refused }) };
}

/** What became of the old key when the key store refused the new one (23u: the kernel deletes the old item before the add). */
function storeRefusedText(body: unknown): string {
  const previous = isRecord(body) ? body.previous_key : undefined;
  if (previous === "removed") return `The ${WORDS.keyStore} refused the new key, and the old one could not be put back: there is no API key now. Enter the key again.`;
  if (previous === "none") return `The ${WORDS.keyStore} refused the write. No key was stored.`;
  return `The ${WORDS.keyStore} refused the write. Your previous key is still in place.`;
}

/** The words for the kernel's answer to a saved key; `undefined` is a call that never left the app. */
export function keyNote(result: ApiResult<unknown> | undefined): Note {
  if (result?.ok === true && result.status === 200) return { tone: "ok", text: `Stored in the ${WORDS.keyStore} as ${API_KEY_KEYCHAIN_ITEM}. Studio never shows it again.` };
  const failure = failed(result, {
    action: "Save the API key",
    request: "PUT /settings/api-key",
    undone: "no key was stored",
    check: "Check the API key's status here before entering it again.",
    refused: (code) => (code === "invalid_key" ? "That isn't a whole API key: it starts sk-ant-, is longer than 80 characters, and has no spaces. A subscription token (sk-ant-oat…) can't go here. Nothing was stored." : undefined),
  });
  // The kernel knows what its key store did, so this 5xx is not one nobody can tell about.
  if (failure.report.code !== "keychain_write_failed" || result === undefined || !("body" in result)) return { tone: "danger", ...failure };
  const text = storeRefusedText(result.body);
  return { tone: "danger", text, report: { ...failure.report, result: text } };
}

/**
 * How long after a `restarting: true` answer the screen reads the settings again. A restart drops the connection and the
 * screen reads again on reconnect; a deferred one (a session started in its delay, 23u) never does, so this read is what
 * shows it as pending instead of leaving "restarting" up.
 */
export const RESTART_CHECK_MS = 5_000;

export interface ProviderChoiceProps {
  readonly api: StudioBridge;
  readonly view: SettingsView;
  readonly offline: boolean;
  /** Read the settings again (after a stored key, so the API key's health updates at once). */
  readonly onChanged: () => void;
}

export function ProviderChoice({ api, view, offline, onChanged }: ProviderChoiceProps) {
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<Note | undefined>(undefined);
  const [saved, setSaved] = useState<Note | undefined>(undefined);
  const [filled, setFilled] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const hintId = useId();
  if (view.providers.length === 0) return null;

  const overridden = view.providerSource === "flag" || view.providerSource === "env";
  // 23u: a choice whose restart was deferred, shown with a way to keep the provider in use instead.
  const pending = view.pendingProvider ?? undefined;
  const inUse = view.providers.find((p) => p.inUse)?.id;
  const hasApiKey = view.providers.some((p) => p.id === API_KEY_PROVIDER);

  const ask = async (request: ApiRequest): Promise<ApiResult<unknown> | undefined> => {
    try {
      return await api.request<unknown>(request);
    } catch {
      return undefined;
    }
  };
  const choose = async (provider: string): Promise<void> => {
    setBusy(true);
    const res = await ask({ method: "PUT", path: "/settings/auth-provider", body: { provider } });
    const slow = res !== undefined && timedOutResult(res);
    setChoice(choiceNote(res, provider));
    if (res?.status === 200) onChanged();
    if (slow || (res?.ok === true && res.status === 202 && isRecord(res.body) && res.body.restarting === true)) {
      setTimeout(() => {
        setChoice(undefined);
        onChanged();
      }, RESTART_CHECK_MS);
    }
    setBusy(false);
  };

  const save = async (): Promise<void> => {
    const field = input.current;
    if (field === null) return;
    const key = field.value.trim();
    // Cleared before the request: the key is never held by the screen past this point.
    field.value = "";
    setFilled(false);
    if (key === "") return;
    setBusy(true);
    const res = await ask({ method: "PUT", path: "/settings/api-key", body: { key } });
    setSaved(keyNote(res));
    if (res !== undefined && (res.status === 200 || timedOutResult(res))) onChanged();
    setBusy(false);
  };

  return (
    <div className="settings-choice" data-testid={IDS.choice}>
      <h3 className="settings-title">Sessions run on</h3>
      {overridden ? (
        <p className="settings-cap" data-tone="danger" data-testid={IDS.choiceOverridden}>
          The kernel was started with {view.providerSource === "flag" ? "--auth-provider" : "STUDIO_AUTH_PROVIDER"}, which wins over the choice here.
        </p>
      ) : null}
      <ul className="settings-choice-list">
        {view.providers.map((p) => {
          const health = healthViewOf(p.health, offline);
          const ready = providerReady(p.health);
          return (
            <li key={p.id} className="settings-row" data-testid={IDS.choiceRow} data-provider={p.id}>
              <span>{providerName(p.id)}</span>
              <Dot tone={health.tone} />
              <span className="settings-cap" data-tone={health.tone}>
                {health.label}
              </span>
              {p.inUse ? (
                <span data-testid={IDS.choiceInUse}>
                  <Badge tone="ok">in use</Badge>
                </span>
              ) : (
                <Button
                  size="row"
                  variant="secondary"
                  disabled={busy || offline || overridden || !ready}
                  title={!ready ? (p.id === API_KEY_PROVIDER ? "Save an API key first" : "No usable credential") : offline ? "Needs the kernel" : undefined}
                  data-testid={IDS.choiceUse}
                  onClick={() => void choose(p.id)}
                >
                  Use for all sessions
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {pending === undefined ? null : (
        <div className="settings-choice-pending" data-testid={IDS.choicePending}>
          <p className="settings-cap" data-tone="attention">
            You chose the {providerName(pending)}, but the kernel has not restarted onto it{inUse === undefined ? "" : `, so sessions still run on the ${providerName(inUse)}`}. It applies at the next kernel start.
          </p>
          {inUse === undefined ? null : (
            <Button size="row" variant="secondary" disabled={busy || offline} data-testid={IDS.choiceKeep} onClick={() => void choose(inUse)}>
              Keep the {providerName(inUse)}
            </Button>
          )}
        </div>
      )}
      {choice === undefined ? null : (
        <FailureLine report={choice.report}>
          <p className="settings-cap" data-tone={choice.tone} role="status" data-testid={IDS.choiceNote}>
            {choice.text}
          </p>
        </FailureLine>
      )}
      <p className="settings-cap">Switching restarts the kernel, so it waits until no session is running.</p>
      {hasApiKey ? (
        <form
          className="field-group"
          data-testid={IDS.apiKey}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="field-label" htmlFor={fieldId}>
            Anthropic API key
          </label>
          <div className="field" data-variant="text">
            <input
              ref={input}
              id={fieldId}
              className="field-control"
              type="password"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              disabled={busy || offline}
              placeholder="sk-ant-api03-…"
              aria-describedby={hintId}
              data-testid={IDS.apiKeyInput}
              onChange={(event) => setFilled(event.currentTarget.value.trim() !== "")}
            />
            <Button size="row" variant="primary" type="submit" disabled={busy || offline || !filled} data-testid={IDS.apiKeySave}>
              Save key
            </Button>
          </div>
          <div className="field-hint" id={hintId}>
            Kept in the {WORDS.system} {WORDS.keyStore} as {API_KEY_KEYCHAIN_ITEM}. Studio never shows it again, and this field clears the moment you press Save. Sessions on the API key are billed to your Anthropic account.
          </div>
          {saved === undefined ? null : (
            <FailureLine report={saved.report}>
              <p className="settings-cap" data-tone={saved.tone} role="status" data-testid={IDS.apiKeyNote}>
                {saved.text}
              </p>
            </FailureLine>
          )}
        </form>
      ) : null}
    </div>
  );
}
