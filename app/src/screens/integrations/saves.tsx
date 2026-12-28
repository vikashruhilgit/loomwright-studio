// A change to one agent, saved straight away: Slack, ClickUp and Jira's tick boxes (`./ticks.tsx`) and GitHub's levels
// (`./GithubLevels.tsx`). Between the kernel's yes and the roster's next answer the value just saved is what is shown, so a
// second change builds on the first and never undoes it. One agent's saves go one at a time, in the order made. A refused
// one goes back to what the kernel last took, with the kernel's reason.
import { useCallback, useEffect, useRef, useState } from "react";
import type { RosterEntry } from "../../api/contract";
import { ToastStack } from "../../components/Toast/Toast";
import { clockText } from "../tasks/model";
import type { GrantOutcome } from "../team/Connectors";
import type { FailureReport } from "../../components/Failure/failure-model";

export interface SaveFailure<V, M> {
  readonly agent: RosterEntry;
  readonly value: V;
  readonly what: M;
  readonly message: string;
  readonly report?: FailureReport;
}

export interface Saved<M> {
  readonly key: number;
  /** When the kernel said yes. */
  readonly at: string;
  readonly agent: RosterEntry;
  readonly what: M;
}

export interface Saves<V, M> {
  /** What `agent` has, with the changes just saved; `undefined` is unknown. */
  readonly valueOf: (agent: RosterEntry) => V | undefined;
  /** The same, read at the moment of a click: what the next change builds on. */
  readonly latest: (agent: RosterEntry) => V | undefined;
  readonly change: (agent: RosterEntry, value: V, what: M) => void;
  readonly failure: SaveFailure<V, M> | undefined;
  readonly saved: Saved<M> | undefined;
}

/** What a failed save says: the choice wasn't saved only when Studio knows that. */
export function SaveFailed({ failure, choice }: { readonly failure: Pick<SaveFailure<unknown, unknown>, "message" | "report">; readonly choice: string }) {
  return (
    <span>
      <b>{failure.report?.happened === "unknown" ? `${choice} may not be saved.` : `${choice} wasn't saved.`}</b> {`${failure.message.charAt(0).toUpperCase()}${failure.message.slice(1)}`}
    </span>
  );
}

/** The kernel's own sentence, without the error code `outcomeOf` puts before it; a code alone is said in words. */
function plainReason(text: string): string {
  const words = text.replace(/^[a-z]+(?:_[a-z]+)+(?:: |$)/, "");
  return words === "" ? "Studio could not save it." : `${words.charAt(0).toUpperCase()}${words.slice(1)}${/[.!?]$/.test(words) ? "" : "."}`;
}

/** How long a saved value stands over the roster's: the feed's `agent_settings_set` has the roster read again well within it. */
export const SAVED_HOLD_MS = 5_000;

/** `held` reads what the roster says an agent has; `send` makes the one call that saves `value`. */
export function useSaves<V, M>(held: (agent: RosterEntry) => V | undefined, send: (agent: RosterEntry, value: V, what: M) => Promise<GrantOutcome>): Saves<V, M> {
  /** What is shown for each agent while its saves run and until the roster has caught up. */
  const [shown, setShown] = useState<ReadonlyMap<string, { readonly value: V }>>(() => new Map());
  const [failure, setFailure] = useState<SaveFailure<V, M> | undefined>(undefined);
  const [saved, setSaved] = useState<Saved<M> | undefined>(undefined);
  const wanted = useRef(new Map<string, { readonly value: V }>());
  /** The last value the kernel said yes to, while it stands over the roster's: what a refused change goes back to. */
  const confirmed = useRef(new Map<string, { readonly value: V }>());
  const chains = useRef(new Map<string, Promise<void>>());
  const timers = useRef(new Map<string, number>());
  const count = useRef(0);
  const gone = useRef(false);

  const want = useCallback((id: string, next: { readonly value: V } | undefined) => {
    window.clearTimeout(timers.current.get(id));
    if (next === undefined) {
      wanted.current.delete(id);
      confirmed.current.delete(id);
    } else wanted.current.set(id, next);
    if (!gone.current) setShown(new Map(wanted.current));
  }, []);

  useEffect(() => {
    gone.current = false;
    const running = timers.current;
    return () => {
      gone.current = true;
      for (const timer of running.values()) window.clearTimeout(timer);
    };
  }, []);

  const change = (agent: RosterEntry, value: V, what: M) => {
    const next = { value };
    want(agent.id, next);
    setFailure(undefined);
    const before = chains.current.get(agent.id) ?? Promise.resolve();
    const run = before.then(async () => {
      const outcome = await send(agent, value, what);
      if (gone.current) return;
      const newest = wanted.current.get(agent.id) === next;
      if (!outcome.ok) {
        // Back to what the kernel last took. A later change already on its way carries this one with it and says its own outcome.
        if (newest) {
          want(agent.id, confirmed.current.get(agent.id));
          setFailure({ agent, value, what, ...(outcome.report === undefined ? { message: plainReason(outcome.text) } : { message: outcome.text, report: outcome.report }) });
        }
      } else {
        confirmed.current.set(agent.id, next);
        count.current += 1;
        setSaved({ key: count.current, at: new Date().toISOString(), agent, what });
      }
      if (newest && confirmed.current.has(agent.id)) timers.current.set(agent.id, window.setTimeout(() => want(agent.id, undefined), SAVED_HOLD_MS));
    });
    chains.current.set(agent.id, run);
  };

  return {
    valueOf: (agent) => shown.get(agent.id)?.value ?? held(agent),
    latest: (agent) => wanted.current.get(agent.id)?.value ?? held(agent),
    change,
    failure,
    saved,
  };
}

/** "Saved", with what changed in words, until it is dismissed or the next one lands. */
export function SavedToast({ saved, words }: { readonly saved: { readonly key: number; readonly at: string } | undefined; readonly words: string }) {
  const [dismissed, setDismissed] = useState(0);
  return (
    <ToastStack
      toasts={saved === undefined || saved.key === dismissed ? [] : [{ id: `saved-${saved.key}`, status: { state: "ok", label: "Saved", verified: { at: clockText(saved.at) } }, title: "Saved", body: words }]}
      onDismiss={() => setDismissed(saved?.key ?? 0)}
    />
  );
}
