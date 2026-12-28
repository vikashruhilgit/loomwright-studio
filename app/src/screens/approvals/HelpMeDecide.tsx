// D206: "Help me decide" on a question card: the button, the check's help, and until when LW Manager waits.
//
// The owner presses it; the kernel starts one read-only check of that question and holds the card from the Manager for a
// time (`POST /approvals/:id/help`). Nothing here answers: every answer is still a press on one of the card's own
// options, sent by the surface as before.
//
// - One hook per card (`useCardHelp`) and two parts: `HelpBody` (inside `CardAdvicePanel`) and `HelpHoldLine` (under the
//   card's own buttons). Approvals, crew chat, the Lanes tab and the Queue tab draw the same ones.
// - Read only for a card help was asked for (`approval.help`, or this press). Every 2 seconds while a check runs; after
//   that once a minute while the card is on screen, so its end time and "out of date" stay true.
// - The steps are the calls Studio recorded the check making, never a guess at what it does next.
// - Every sentence of the check is model text: rendered as React text through `printable`.
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { Approval, CardAdvice, CardAdvicePick, CardCheckResult, CardHelp, CardHelpResponse, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { Loader, WAIT_STEP_S } from "../../components/Loader/Loader";
import { timeText } from "../../components/format";
import { liveStoreFor } from "../../store/react";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import { printable } from "./printable";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

const RUNNING_POLL_MS = 2_000;
const IDLE_READ_MS = 60_000;

export interface CardHelpState {
  /** The kernel's view; `undefined` while none was asked for, or not read yet. */
  readonly help: CardHelp | undefined;
  /** Asked for, and not read yet. */
  readonly reading: boolean;
  /** Why the last press started nothing. */
  readonly refused: Failure | undefined;
  readonly busy: "help" | "stop" | "hold" | "release" | null;
  readonly start: () => void;
  readonly stop: () => void;
  readonly keep: () => void;
  readonly release: () => void;
}

const NONE = "";

/** The help on card `approval` (nothing is read while the owner never asked for any). */
const POST_WORDS = { help: "Ask for help to decide", stop: "Stop the help check", hold: "Leave a question for me", release: "Let auto mode answer a question" } as const;

export function useCardHelp(api: StudioBridge, approval: Approval | undefined): CardHelpState {
  const id = approval?.id;
  const [posted, setPosted] = useState<{ readonly id: number; readonly help: CardHelp } | undefined>(undefined);
  const [refused, setRefused] = useState<{ readonly id: number; readonly failure: Failure } | undefined>(undefined);
  const [busy, setBusy] = useState<CardHelpState["busy"]>(null);
  const asked = id !== undefined && (approval?.help !== undefined || posted?.id === id);
  const { read, reload } = usePolledRead<CardHelpResponse>(
    asked ? `card-help:${id}` : NONE,
    () => send<CardHelpResponse>(api, { method: "GET", path: "/approvals/:id/help", params: { id: id as number } }),
    (body) => body.help?.check.status === "running",
    RUNNING_POLL_MS,
    IDLE_READ_MS,
  );
  // The card changed (a check began or ended, the hold moved, it was decided): read it again now.
  const mark = `${id}:${approval?.help}:${approval?.status}:${approval?.owner_hold?.held_at}`;
  const [seen, setSeen] = useState(mark);
  useEffect(() => {
    if (seen === mark) return;
    setSeen(mark);
    if (asked) reload();
  }, [mark, seen, asked, reload]);
  // The list and this card are read apart. This card can see a check end and the next one begin before the list says
  // either, and then the list's word never changes. So whenever a newly read list and the help read last disagree on
  // whether a check runs, the help is read again: once per change of either, never in a loop.
  const checking = read.lastOk?.help == null ? undefined : read.lastOk.help.check.status === "running";
  useEffect(() => {
    if (approval?.help !== undefined && checking !== undefined && (approval.help === "checking") !== checking) reload();
  }, [approval, checking, reload]);

  const latest = asked ? (read.lastOk?.help ?? undefined) : undefined;
  const mine = posted?.id === id ? posted?.help : undefined;
  const help = mine !== undefined && (latest === undefined || latest.check.id < mine.check.id) ? mine : latest;

  const post = useCallback(
    async (what: Exclude<CardHelpState["busy"], null>, path: "/approvals/:id/help" | "/approvals/:id/help/stop" | "/approvals/:id/hold" | "/approvals/:id/release") => {
      if (id === undefined) return;
      setBusy(what);
      setRefused(undefined);
      const reply = await send<CardHelpResponse>(api, { method: "POST", path, params: { id } });
      setBusy(null);
      if (reply.kind === "ok") {
        if (what === "help" && reply.body.help !== null && reply.body.help !== undefined) setPosted({ id, help: reply.body.help });
        reload();
      } else setRefused({ id, failure: replyFailed(reply, { action: POST_WORDS[what], request: `POST ${path}`, undone: "nothing was changed", check: "Look at the card before you press it again." }) });
      liveStoreFor(api).refetch("approvals");
    },
    [api, id, reload],
  );
  return {
    help,
    reading: asked && help === undefined && read.latest === undefined,
    refused: refused?.id === id ? refused?.failure : undefined,
    busy,
    start: () => void post("help", "/approvals/:id/help"),
    stop: () => void post("stop", "/approvals/:id/help/stop"),
    keep: () => void post("hold", "/approvals/:id/hold"),
    release: () => void post("release", "/approvals/:id/release"),
  };
}

// ---- Words ---------------------------------------------------------------------------------------------------------

/** "17:01", in the owner's clock. */
export function clock(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : timeText(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** "4 min", "1 h 7 min". Pure. */
export function waitText(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 1) return "less than a minute";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`;
}

/** What a check used: "used 30k tokens", or that nobody measured it. Pure. */
export function tokensText(tokens: number | null): string {
  if (tokens === null) return "tokens not measured";
  return tokens < 1000 ? `${tokens} tokens` : `${Math.round(tokens / 1000)}k tokens`;
}

const samePick = (a: CardAdvicePick | null | undefined, b: CardAdvicePick | null | undefined): boolean =>
  a?.label === b?.label && [...(a?.findings ?? [])].sort((x, y) => x - y).join() === [...(b?.findings ?? [])].sort((x, y) => x - y).join();

export type HelpView = "before" | "reading" | "checking" | "failed" | "outdated" | "gone" | "no_pick" | "check_only" | "agree" | "disagree";

/** The state card `help` is in, beside the Manager's `advice` for the same questions. Pure. */
export function helpViewOf(help: CardHelp | undefined, reading: boolean, advice: CardAdvice | undefined): HelpView {
  if (help === undefined) return reading ? "reading" : "before";
  const { check } = help;
  if (!help.pending) return "gone";
  if (check.status === "running") return "checking";
  if (check.result === null) return "failed";
  if (check.out_of_date !== null) return "outdated";
  const picks = check.result.questions.map((q) => q.recommended);
  if (picks.some((p) => p === null)) return "no_pick";
  const theirs = advice?.by === "manager" && advice.questions.length === picks.length ? advice.questions.map((q) => q.recommended) : [];
  if (theirs.length === 0 || theirs.some((p) => p === null)) return "check_only";
  return picks.every((p, i) => samePick(p, theirs[i])) ? "agree" : "disagree";
}

// ---- Icons ---------------------------------------------------------------------------------------------------------

const Look = () => (
  <Glyph className="help-glyph">
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4.5 4.5" />
  </Glyph>
);
const MARKS: Readonly<Record<"true" | "false" | "partly" | "unknown", { readonly word: string; readonly path: ReactNode }>> = {
  true: { word: "True", path: <path d="m5 12.5 4.5 4.5L19 7.5" /> },
  false: { word: "Not true", path: <path d="M6.5 6.5l11 11m0-11-11 11" /> },
  partly: { word: "Partly true", path: <path d="M5 12h14" /> },
  unknown: { word: "Not confirmed", path: <path d="M9 9a3 3 0 1 1 4.2 2.8c-.8.4-1.2 1-1.2 1.9M12 17.2v.01" /> },
};

// ---- Parts ---------------------------------------------------------------------------------------------------------

/** The button. `H` presses it on the Approvals screen (`shortcut`). */
export function HelpButton({ state, disabled, shortcut, again = false }: { readonly state: CardHelpState; readonly disabled: boolean; readonly shortcut: boolean; readonly again?: boolean }) {
  return (
    <Button
      variant="secondary"
      size={again ? "row" : "standalone"}
      icon={<Look />}
      loading={state.busy === "help"}
      disabled={disabled || (state.busy !== null && state.busy !== "help")}
      onClick={state.start}
      data-testid="help-start"
      {...(shortcut ? { kbd: "H", "aria-keyshortcuts": "H" } : {})}
    >
      {again ? "Check again" : "Help me decide"}
    </Button>
  );
}

/** Whole steps of `WAIT_STEP_S` since `iso`, so the count changes as rarely as the loaders' own. */
function useSecondsSince(iso: string): number {
  const read = (): number => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000 / WAIT_STEP_S) * WAIT_STEP_S);
  const [seconds, setSeconds] = useState(read);
  useEffect(() => {
    setSeconds(read());
    const timer = setInterval(() => setSeconds(read()), WAIT_STEP_S * 1000);
    return () => clearInterval(timer);
  }, [iso]);
  return seconds;
}

/** While the check runs: what it has read, how long it has run, and Stop. */
export function HelpChecking({ help, state }: { readonly help: CardHelp; readonly state: CardHelpState }) {
  const seconds = useSecondsSince(help.check.started_at);
  return (
    <section className="help-part" aria-busy="true" data-testid="help-checking">
      <div className="help-line">
        <Loader turns={3} />
        <b role="status">Checking the facts…</b>
        {seconds === 0 ? null : <span className="help-quiet help-num" aria-hidden="true">{`${seconds} s`}</span>}
        <Button variant="ghost" size="row" loading={state.busy === "stop"} disabled={state.busy !== null && state.busy !== "stop"} onClick={state.stop} data-testid="help-stop">
          Stop the check
        </Button>
      </div>
      {help.steps.length === 0 ? null : (
        <ul className="help-steps" aria-label="What it has read so far">
          {help.steps.map((s) => (
            <li key={s}>
              <Glyph className="help-glyph">{MARKS.true.path}</Glyph>
              {printable(s)}
            </li>
          ))}
        </ul>
      )}
      <p className="help-quiet">You can leave this card or answer it now. The help will be here, and everywhere this question shows.</p>
    </section>
  );
}

/** Who a piece of advice is from. */
export function Who({ who, note }: { readonly who: "manager" | "check" | "both"; readonly note?: string }) {
  return (
    <p className="help-who">
      {who === "manager" ? null : <Look />}
      {who === "manager" ? "LW Manager" : who === "check" ? "The check" : "LW Manager and the check agree"}
      {note === undefined ? null : <span>{note}</span>}
    </p>
  );
}

/** What the check looked at, what it could not confirm, what would change its pick, and what it used. */
export function HelpFacts({ help, result }: { readonly help: CardHelp; readonly result: CardCheckResult }) {
  const { check } = help;
  const sources = [...new Set(result.checked.map((c) => c.source))];
  const took = check.ended_at === null ? "" : ` · ${Math.max(1, Math.round((Date.parse(check.ended_at) - Date.parse(check.started_at)) / 1000))} s`;
  const facts = [
    ...result.checked.map((c) => ({ mark: MARKS[c.result], kind: c.result as string, claim: c.claim, found: c.found })),
    ...result.not_confirmed.map((n) => ({ mark: MARKS.unknown, kind: "unknown", claim: n.what, found: n.why })),
  ];
  return (
    <section className="help-part" data-testid="help-facts">
      <h3>What the check looked at</h3>
      {facts.length === 0 ? <p className="help-quiet">It recorded nothing it could check.</p> : (
        <ul className="help-facts">
          {facts.map((f, i) => (
            <li key={`${i}:${f.claim}`} data-result={f.kind}>
              <Glyph className="help-glyph">{f.mark.path}</Glyph>
              <b>{f.mark.word}</b>
              <div>
                <b>{printable(f.claim)}</b>
                <p>{printable(f.found)}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {result.would_change === "" || result.questions.some((q) => q.recommended === null) ? null : (
        <p>
          <b>What would change this:</b> {printable(result.would_change)}
        </p>
      )}
      {sources.length === 0 ? null : (
        <details className="approvals-advice-details">
          <summary>Where it looked</summary>
          <ul className="help-sources">
            {sources.map((s) => (
              <li key={s}>{printable(s)}</li>
            ))}
          </ul>
        </details>
      )}
      <p className="help-quiet help-num" data-testid="help-cost">{`Checked ${clock(check.ended_at ?? check.started_at)}${took} · ${tokensText(check.tokens)}. It only read. It didn't run any tests.`}</p>
    </section>
  );
}

/** A line with a heading and an action, in the tone of what it says. */
export function HelpBand({ tone, title, children, action, testId }: { readonly tone: "attention" | "danger" | "neutral"; readonly title: string; readonly children: ReactNode; readonly action?: ReactNode; readonly testId: string }) {
  return (
    <div className="help-band" data-tone={tone} role="status" data-testid={testId}>
      <div>
        <b>{title}</b>
        <p>{children}</p>
      </div>
      {action}
    </div>
  );
}

const ENDED: Readonly<Record<string, string>> = {
  took_too_long: "It was stopped after 3 minutes without an answer.",
  studio_stopped: "Studio stopped while it was running.",
  nothing_recorded: "It ended without an answer.",
  out_of_date: "The question changed while it was checking.",
};

/** A check that brought no help: why, and what it used. */
export function failedText(help: CardHelp): string {
  const { status, outcome, tokens } = help.check;
  const why = status === "stopped" ? "You stopped it before it had an answer." : (ENDED[outcome ?? ""] ?? "Something went wrong while it was checking.");
  return `${why} ${tokens === null ? "What it used wasn't measured." : `It used ${tokensText(tokens)}.`}`;
}

/** Why the help no longer speaks for the card. */
export function outdatedText(help: CardHelp): string {
  const at = clock(help.check.ended_at ?? help.check.started_at);
  return help.check.out_of_date === "question_changed" ? `The question changed after the check at ${at}, so its answer is for the old one.` : `The pull request changed after the check at ${at}, so the facts below may be wrong now.`;
}

// ---- Until when ----------------------------------------------------------------------------------------------------

/** Now, read again every half minute: the wait is shown in minutes. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Under the card's buttons once help was asked for: who may answer it and when, and how long the lane has waited. */
export function HelpHoldLine({ state, disabled }: { readonly state: CardHelpState; readonly disabled: boolean }) {
  const now = useNow();
  const { help } = state;
  if (help === undefined || !help.pending) return null;
  const waited = `${help.lane === null ? "The run" : `Lane ${printable(help.lane)}`} has waited ${waitText(now - Date.parse(help.asked_at))}.`;
  const off = disabled || state.busy !== null;
  const keep = (
    <Button variant="secondary" size="row" loading={state.busy === "hold"} disabled={off && state.busy !== "hold"} onClick={state.keep} data-testid="help-keep">
      Keep it for me
    </Button>
  );
  const release = (label: string) => (
    <Button variant={help.kept ? "secondary" : "ghost"} size="row" loading={state.busy === "release"} disabled={off && state.busy !== "release"} onClick={state.release} data-testid="help-release">
      {label}
    </Button>
  );
  const mode = help.kept ? "kept" : !help.manager_may_answer ? "yours" : help.hold === null ? "ended" : "held";
  return (
    <div className="help-hold" data-testid="help-hold" data-hold={mode}>
      <p className="help-quiet">
        {mode === "kept" ? (
          <>
            <Badge tone="attention">Held for you</Badge> It stays yours until you answer.
          </>
        ) : mode === "yours" ? (
          "LW Manager left this one to you, so nobody else will answer it."
        ) : mode === "ended" ? (
          "LW Manager may answer this again."
        ) : (
          <>
            LW Manager won&apos;t answer while you read this. After <b className="help-num">{clock(help.hold?.until ?? "")}</b> it may again.
          </>
        )}{" "}
        {waited}
      </p>
      {mode === "yours" ? null : (
        <div className="help-hold-actions">
          {mode === "kept" ? null : keep}
          {mode === "ended" ? null : release(mode === "kept" ? "Let LW Manager answer" : "Let LW Manager answer now")}
        </div>
      )}
    </div>
  );
}
