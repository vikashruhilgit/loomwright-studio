// D327: Studio's quiet messages about token limits, first on Budget & audit: a number that was reached, and a better
// number from what the work really used. The kernel finds both, with no model, and changes no number without a press.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiRequest, StudioBridge, TokenLimitNotice, TokenLimitsResponse, TokenLimitSuggestion } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureLine } from "../../components/Failure/Failure";
import { ReadFailure, type FailedReply, untold } from "../../components/Failure/ReadFailure";
import type { Told } from "../../components/Failure/failure-model";
import { countText } from "../../components/format";
import { handOffComposerText } from "../chat/handoff";
import { WRIGHT, navigate, threadHash } from "../chat/model";
import { replyFailed } from "../schedules/model";
import { type CardWords, canStart, noticeQuestion, noticeWords, suggestionQuestion, suggestionWords } from "./limit-words";
import { budgetSectionFromHash } from "./model";
import { send } from "./useUsage";

/** Puts the question in Wright's message box. Nothing is sent until the owner sends it. */
function ask(text: string): void {
  handOffComposerText(WRIGHT, text);
  navigate(threadHash(WRIGHT));
}

/** What was used against the number. */
function Bar({ used, limit }: { readonly used: number; readonly limit: number }) {
  const end = Math.max(used, limit) * 1.1;
  const at = (limit / end) * 100;
  return (
    <div className="limit-bar" role="img" aria-label={`Used ${countText(used)}. The number is ${countText(limit)}.`}>
      <div className="limit-bar-track">
        <div className="limit-bar-used" style={{ width: `${(used / end) * 100}%` }} />
        <div className="limit-bar-mark" style={{ left: `${at}%` }} />
      </div>
      <span className="limit-bar-label" style={at > 50 ? { right: `${100 - at}%` } : { left: `${at}%` }}>
        Recommended {countText(limit)}
      </span>
    </div>
  );
}

function Words({ words, bar }: { readonly words: CardWords; readonly bar?: TokenLimitNotice }) {
  const [first, ...rest] = words.lines;
  return (
    <>
      <h3>{words.title}</h3>
      <p>{first}</p>
      {bar === undefined ? null : <Bar used={bar.used} limit={bar.limit} />}
      {rest.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </>
  );
}

export function LimitMessages({ api, refreshKey }: { readonly api: StudioBridge; readonly refreshKey: unknown }) {
  const [data, setData] = useState<TokenLimitsResponse | undefined>(undefined);
  const [unread, setUnread] = useState<FailedReply | null>(null);
  const [refused, setRefused] = useState<Told | null>(null);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const acted = useRef(false);

  const load = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    void send<TokenLimitsResponse>(api, { method: "GET", path: "/budget/limits" }).then((reply) => {
      if (generation.current !== mine) return;
      if (reply.kind === "ok") {
        setData(reply.body);
        setUnread(null);
      } else if (reply.kind === "refused" && reply.status === 404) setData(undefined);
      else setUnread(untold(reply) ?? null);
    });
  }, [api]);
  useEffect(() => load(), [load, refreshKey]);

  const act = (request: ApiRequest): void => {
    setBusy(true);
    void send(api, request).then((reply) => {
      setBusy(false);
      setRefused(reply.kind === "ok" ? null : replyFailed(reply, { action: "Answer a message about a token limit", request: `${request.method} ${request.path}`, undone: "nothing was changed", check: "Look at the number before you change it again." }));
      acted.current = true;
      load();
    });
  };

  const notices = data?.notices ?? [];
  const suggestion = data?.suggestion ?? null;
  const any = notices.length > 0 || suggestion !== null;
  // A card goes with its button, so the keyboard goes to the heading, or to the next one when this was the last card.
  useEffect(() => {
    if (!acted.current) return;
    acted.current = false;
    (heading.current ?? document.getElementById("budget-day-h"))?.focus();
  }, [data]);
  // The Dock's way here can be faster than the read.
  useEffect(() => {
    if (!any || budgetSectionFromHash(window.location.hash) !== "messages") return;
    heading.current?.scrollIntoView?.({ block: "start" });
    heading.current?.focus({ preventScroll: true });
  }, [any]);
  if (!any && unread === null && refused === null) return null;
  const answer = (s: TokenLimitSuggestion, say: "set" | "keep"): void => act({ method: "POST", path: "/budget/limits/suggestion", body: { scope: s.scope, key: s.key, number: s.number, suggested: s.suggested, answer: say } });
  return (
    <section className="budget-blk" aria-labelledby="budget-messages-h" data-testid="limit-messages">
      <h2 className="budget-label" id="budget-messages-h" ref={heading} tabIndex={-1}>
        Token limits
      </h2>
      {refused === null ? null : (
        <FailureLine report={refused.report}>
          <p className="budget-notice" data-tone="danger" role="alert">
            {refused.text}
          </p>
        </FailureLine>
      )}
      {unread === null ? null : (
        <ReadFailure latest={unread} step={{ action: "Read the token limits", request: "GET /budget/limits" }}>
          {(why) => (
            <p className="budget-notice" data-tone="danger" role="alert">
              {`Couldn't read the token limits: ${why}.`}
            </p>
          )}
        </ReadFailure>
      )}
      <div className="limit-cards">
        {notices.map((n) => (
          <article key={n.id} className="limit-card" data-testid="limit-notice">
            <Words words={noticeWords(n)} bar={n} />
            <div className="limit-card-actions">
              {canStart(n) ? (
                <Button size="row" variant="primary" disabled={busy} onClick={() => act({ method: "POST", path: "/budget/limits/notices/:id/start", params: { id: n.id } })}>
                  Start now
                </Button>
              ) : null}
              {n.state === "asks" ? (
                <Button size="row" variant="primary" onClick={() => (window.location.hash = "#/approvals")}>
                  Open Approvals
                </Button>
              ) : null}
              {/* What waits keeps its message: it is where Start now is. */}
              {canStart(n) || n.state === "asks" ? null : (
                <Button size="row" variant="primary" disabled={busy} onClick={() => act({ method: "POST", path: "/budget/limits/notices/:id/ok", params: { id: n.id } })}>
                  OK
                </Button>
              )}
              <Button size="row" onClick={() => ask(noticeQuestion(n))}>
                Why so much?
              </Button>
            </div>
          </article>
        ))}
        {suggestion === null ? null : (
          <article className="limit-card" data-testid="limit-suggestion">
            <Words words={suggestionWords(suggestion)} />
            <div className="limit-card-actions">
              <Button size="row" variant="primary" disabled={busy} onClick={() => answer(suggestion, "set")}>
                {`Set to ${countText(suggestion.suggested)}`}
              </Button>
              <Button size="row" disabled={busy} onClick={() => answer(suggestion, "keep")}>
                {suggestion.number === null ? "Keep it without one" : `Keep ${countText(suggestion.number)}`}
              </Button>
              <Button size="row" onClick={() => ask(suggestionQuestion(suggestion))}>
                Ask Wright
              </Button>
            </div>
          </article>
        )}
      </div>
    </section>
  );
}
