// D135: one conversation with Loomwright's `/product-owner` (`?thread=<id>` on the Requirements tab). The owner's
// messages and the product-owner's replies, the questions and held steps its sessions are waiting on (the chat's own
// `ApprovalCard`, so a question is answered and a publish is approved exactly as in Chat), the requirement files the
// conversation wrote with a rendered preview, and a reply box.
//
// Every reply is untrusted text: rendered by `Markdown`, which builds elements only and never a link. Studio never
// writes the files or the meta branch; Publish is the product-owner's own `meta-publish` step, held by Loomwright's
// declared approval step until the owner approves its card here.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { RequirementThreadFile, RequirementThreadResponse, RequirementTurn, StudioBridge } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { ChatBubble } from "../../components/ChatBubble/ChatBubble";
import { Icon } from "../../components/icons";
import { Composer } from "../../components/Input/Input";
import { choicesOf } from "../../components/SuggestedReply/choices";
import { useSuggestedReply } from "../../components/SuggestedReply/SuggestedReply";
import { ApprovalCard } from "../chat/cards";
import { Markdown } from "./Markdown";
import { usePolledRead } from "./cockpit-api";
import { timeText } from "./model";
import { Note, ReadNote } from "./parts";
import { MAX_REQUIREMENT_TEXT, RequirementPreview } from "./RequirementPreview";
import { closeRequirementThread, readRequirementThread, reopenRequirementThread, replyRequirementThread, stopRequirementTurn } from "./requirements-api";
import { workspaceLink } from "./route";
import { ThreadDrafts } from "./ThreadDrafts";
import { useReadSoon, useWaitingCards } from "./waiting-cards";
import { draftCount } from "./requirement-groups";
import { TalkInBox, TalkingBox, useTalkingHere } from "../../shell/TalkInBox";
import { requirementDraft, talkOf } from "../../shell/TalkView";
import { navigation, useDraft, useGoneAfterReturn, useKept } from "../../shell/navigation";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** The agent the conversation's sessions run as (the cockpit's run agent). */
export const REQUIREMENT_AGENT = "wright";

const WRIGHT_AVATAR = <Avatar agent={{ id: REQUIREMENT_AGENT, name: "Wright" }} state="idle" size={24} />;

/** A recorded end without the codes before its words ("session_error: …"), and without a session's bare status. */
function endWords(outcome: string | null): string {
  const words = (outcome ?? "").replace(/^(?:[a-z0-9]+(?:_[a-z0-9]+)+(?:: |$))+/, "").trim();
  return /^the session ended [a-z_]+$/.test(words) ? "" : words;
}

/** A turn that ended without a reply, in words. */
export function turnEndWords(turn: RequirementTurn): string | null {
  if (turn.status === "stopped") return "Stopped before it answered.";
  if (turn.status === "lost") return "This turn's session ended without a record (Studio restarted while it ran).";
  if (turn.status === "failed") {
    const why = endWords(turn.outcome);
    return `It stopped with a problem${why === "" ? "" : `: ${why.replace(/[.]+$/, "")}`}.`;
  }
  return null;
}

/** The product-owner's reply, as a left bubble with the reply rendered as markdown. */
function ReplyBubble({ turn }: { readonly turn: RequirementTurn }) {
  const time = timeText(turn.ended_at ?? turn.started_at);
  return (
    <article className="chat-bubble chat-bubble--left lw-req-reply" data-from="wright" data-side="left" aria-label={`Product owner, ${time}`} data-testid="lw-req-reply">
      <div className="chat-bubble__avatar">{WRIGHT_AVATAR}</div>
      <div className="chat-bubble__column">
        <div className="chat-bubble__meta">
          <span className="chat-bubble__speaker">Product owner</span>
          <span className="chat-bubble__time">{time}</span>
        </div>
        <div className="chat-bubble__bubble lw-req-reply-body">
          <Markdown text={turn.reply ?? ""} />
        </div>
      </div>
    </article>
  );
}

function Turn({ turn }: { readonly turn: RequirementTurn }) {
  const end = turnEndWords(turn);
  return (
    <li className="lw-req-turn" data-testid="lw-req-turn" data-status={turn.status}>
      <ChatBubble speaker="You" from="user" time={timeText(turn.started_at)} body={turn.text} />
      {turn.status === "running" ? (
        <p className="lw-req-working" role="status" data-testid="lw-req-working">
          <span className="lw-req-pulse" aria-hidden="true" />
          The product owner is working on it.
        </p>
      ) : null}
      {turn.status === "done" && turn.reply !== null && turn.reply.trim() !== "" ? <ReplyBubble turn={turn} /> : null}
      {end === null ? null : (
        <p className="lw-req-turn-end" data-testid="lw-req-turn-end">
          {end}
        </p>
      )}
    </li>
  );
}

function ThreadFile({ api, workspace, file }: { readonly api: StudioBridge; readonly workspace: number; readonly file: RequirementThreadFile }) {
  const [open, setOpen] = useKept(`requirement-file:${workspace}:${file.path}`, false);
  const previewId = useId();
  return (
    <li className="lw-req-file" data-testid="lw-req-thread-file" data-path={file.path} data-published={file.published ? "true" : "false"}>
      <div className="lw-req-file-row">
        <div className="lw-req-file-name">
          <Icon name="file" className="lw-req-glyph" />
          <span className="loomwright-mono">{file.path}</span>
        </div>
        <div className="lw-req-file-state">
          <Badge tone={file.published ? "ok" : "attention"}>{file.published ? "Published" : "Draft"}</Badge>
          <span className="loomwright-quiet">{file.change === "created" ? "New" : "Changed"}</span>
        </div>
        <div className="lw-req-file-actions">
          <Button size="row" variant="ghost" aria-expanded={open} aria-controls={previewId} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Preview"}
          </Button>
        </div>
      </div>
      <div id={previewId} className="lw-req-preview" hidden={!open}>
        {open ? <RequirementPreview api={api} workspace={workspace} file={{ path: file.path, place: "checkout" }} /> : null}
      </div>
    </li>
  );
}

/**
 * The reply box: the one message box (D279), with Stop while a turn runs. D272: while it is empty, the choice the newest
 * answer recommends waits in it in grey and the others stand under it; pressing one only fills the box.
 */
function ReplyBox({ api, workspace, thread, last, running, liveSession, onSent }: { readonly api: StudioBridge; readonly workspace: number; readonly thread: number; readonly last: RequirementTurn | undefined; readonly running: boolean; readonly liveSession: number | null; readonly onSent: () => void }) {
  const [text, setText] = useDraft(requirementDraft(thread), "");
  const [busy, setBusy] = useState(false);
  /** The session Stop was pressed for: pressed until its turn is over. */
  const [stopping, setStopping] = useState<number | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  // A ref, not state: two presses in one tick must not both pass.
  const inFlight = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  // The turn that was answered from here: until its next turn is read, the old answer is still the newest one on show.
  const [answered, setAnswered] = useState<number | null>(null);
  const reply = last?.status === "done" ? last.reply : null;
  const choices = useMemo(() => (reply === null ? undefined : choicesOf(reply)), [reply]);
  const suggested = useSuggestedReply({ choices: running || busy || last?.id === answered ? undefined : choices, about: last?.id ?? 0, text, onFill: setText, box });
  const send = (): void => {
    const words = text.trim();
    if (words === "" || inFlight.current || running) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    void replyRequirementThread(api, thread, words).then((r) => {
      inFlight.current = false;
      setBusy(false);
      if (r.kind === "ok") {
        // Only what was sent: words written meanwhile are the next message.
        setText((now) => (now.trim() === words ? "" : now));
        setAnswered(last?.id ?? null);
        onSent();
      } else setProblem(replyFailed(r, { action: "Send a reply in a requirement chat", request: "POST /loomwright/requirement-threads/:id/turns", undone: "nothing was sent", check: "Read the chat before you send it again." }));
    });
  };
  const stop = (): void => {
    if (liveSession === null || inFlight.current) return;
    inFlight.current = true;
    setStopping(liveSession);
    setProblem(null);
    void stopRequirementTurn(api, liveSession).then((r) => {
      inFlight.current = false;
      if (r.kind !== "ok") setStopping(null);
      if (r.kind !== "ok") setProblem(replyFailed(r, { action: "Stop a session", request: "POST /sessions/:id/stop", undone: "nothing was stopped", check: "Look at the session before you press it again." }));
      onSent();
    });
  };
  // D281: during a talk in this chat the box shows the talk, and gives the cursor back after it.
  const talking = useTalkingHere(api, thread, onSent);
  const talked = useRef(false);
  useEffect(() => {
    if (talked.current && !talking && (document.activeElement === null || document.activeElement === document.body)) box.current?.focus({ preventScroll: true });
    talked.current = talking;
  }, [talking]);
  if (talking) {
    return (
      <div className="lw-req-replybox" role="group" aria-label="Reply">
        <TalkingBox api={api} stop={running && liveSession !== null && stopping !== liveSession ? stop : undefined} />
        <FailureText failure={problem} className="loomwright-problem" testId="lw-req-reply-problem" />
      </div>
    );
  }
  return (
    <div className="lw-req-replybox" role="group" aria-label="Reply">
      <Composer
        aria-label="Your reply"
        ref={box}
        value={text}
        maxLength={MAX_REQUIREMENT_TEXT}
        placeholder={suggested.grey ?? (running ? "The product owner is working. Write your next message…" : "Answer, push back, or ask for a change.")}
        aria-describedby={suggested.describedBy}
        onValueChange={setText}
        onKeyDown={(e) => void suggested.onKeyDown(e)}
        onSend={send}
        sending={busy}
        scrollsWithPage
        send={{ testId: "lw-req-send" }}
        // One turn at a time: the kernel takes the next message once this answer is there.
        note="You can send this when the answer is there."
        stop={running ? { onStop: stop, stopping: stopping !== null && stopping === liveSession, disabled: liveSession === null, label: "Stop the product owner's answer", testId: "lw-req-stop" } : undefined}
        tool={<TalkInBox api={api} chat={{ workspace, thread }} />}
        suggested={{ shown: suggested.grey !== undefined, hint: suggested.hint }}
        data-testid="lw-req-reply-text"
      />
      {suggested.others}
      <FailureText failure={problem} className="loomwright-problem" testId="lw-req-reply-problem" />
    </div>
  );
}

/** How high the project's tab strip is now: it wraps in a narrow window, and the chat's row sticks right under it. */
function useTabsHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const tabs = document.querySelector(".loomwright-tabs");
    if (tabs === null || typeof ResizeObserver === "undefined") return undefined;
    const measure = (): void => setHeight(Math.floor(tabs.getBoundingClientRect().height));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(tabs);
    return () => watch.disconnect();
  }, []);
  return height;
}

/** The row under the tabs: the way back and what this is, and at its end what can be done with the chat. It stays while the chat scrolls. */
function ChatBar({ parent, title, problem, children }: { readonly parent: string; readonly title?: string; readonly problem?: Failure | null; readonly children?: ReactNode }) {
  return (
    <div className="lw-req-bar" style={{ top: useTabsHeight() }} data-testid="lw-req-bar">
      <nav className="lw-req-trail" aria-label="Breadcrumb">
        <a className="lw-req-back" href={parent}>
          Requirements
        </a>
        <span aria-hidden="true">/</span>
        {title === undefined ? (
          <span aria-current="page">Chat</span>
        ) : (
          <h3 className="lw-req-conv-title" aria-current="page" title={title} data-testid="lw-req-thread-title">
            {title}
          </h3>
        )}
      </nav>
      {children === undefined ? null : <div className="lw-req-bar-end">{children}</div>}
      {/* In the row: the button can be pressed far down the chat, where the page's top is out of sight. */}
      <FailureText failure={problem ?? null} className="loomwright-problem" />
    </div>
  );
}

export function RequirementThread({ api, workspace, thread, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly thread: number; readonly pollMs: number }) {
  const soon = useReadSoon();
  const polled = usePolledRead(`requirement-thread:${thread}`, () => readRequirementThread(api, thread), (b) => b.thread.live_session !== null || b.thread.closing_drafts === true || soon.due(), pollMs);
  const waiting = useWaitingCards(api, polled.read.lastOk?.thread.session_ids ?? [], polled.lastOkSeq, () => {
    soon.start();
    polled.reload();
  });
  const [changing, setChanging] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const data: RequirementThreadResponse | undefined = polled.read.lastOk;
  const turns = data?.thread.turns_list.length ?? 0;
  const lastStatus = data?.thread.turns_list.at(-1)?.status;
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [turns, lastStatus]);
  const parent = workspaceLink(workspace, "requirements");
  // D191: Back or Forward to a conversation the kernel no longer has lands on Requirements, and says so.
  const missing = data === undefined && polled.read.latest?.kind === "refused" && polled.read.latest.status === 404;
  useGoneAfterReturn(data !== undefined ? "here" : missing ? "gone" : "reading", () => navigation.fallBack(parent, "That conversation is no longer there, so this is the project's Requirements."));
  if (data === undefined) {
    const latest = polled.read.latest;
    return (
      <div className="loomwright-area lw-req" data-testid="lw-req-thread-view">
        <ChatBar parent={parent} />
        <ReadNote testId="lw-req-thread-state" latest={latest} reading="Reading the conversation…" failed="The conversation can't be read" route="GET /loomwright/requirement-threads/:id" of={thread} shape="text" onRetry={polled.reload} />
      </div>
    );
  }
  const t = data.thread;
  if (t.workspace_id !== workspace) return <Note testId="lw-req-thread-state">This conversation belongs to another project.</Note>;
  const running = t.live_session !== null || t.last_turn === "running";
  const closed = t.status === "closed";
  const change = (): void => {
    setChanging(true);
    setProblem(null);
    void (closed ? reopenRequirementThread : closeRequirementThread)(api, thread).then((r) => {
      setChanging(false);
      if (r.kind === "ok") {
        const talk = talkOf(api);
        if (!closed && talk.snapshot().chat?.thread === thread) talk.stop();
        polled.reload();
      } else if (closed) setProblem(replyFailed(r, { action: "Reopen a requirement chat", request: "POST /loomwright/requirement-threads/:id/reopen", undone: "the chat is still closed", check: "Look at the chat before you press it again." }));
      else setProblem(replyFailed(r, { action: "Close a requirement chat", request: "POST /loomwright/requirement-threads/:id/close", undone: "nothing was closed", check: "Look at the chat before you press it again." }));
    });
  };
  return (
    <div className="loomwright-area lw-req lw-req-conv" data-testid="lw-req-thread-view" data-thread={t.id}>
      <ChatBar parent={parent} title={t.title} problem={problem}>
        {running ? (
          <span className="lw-req-working" data-testid="lw-req-bar-working">
            <span className="lw-req-pulse" aria-hidden="true" />
            Working
          </span>
        ) : null}
        {closed ? <Badge tone="neutral">Closed</Badge> : null}
        {/* One button, so the keyboard stays on it when the chat closes or opens. */}
        <Button size="row" onClick={change} loading={changing} disabled={running} title={running ? "You can close the chat when the answer is there, or after you stop it." : undefined} data-testid={closed ? "lw-req-reopen" : "lw-req-close"}>
          {closed ? "Reopen" : "Close chat"}
        </Button>
      </ChatBar>
      <p className="loomwright-quiet lw-req-about">
        {(t.drafts ?? []).length > 0 ? `From ${draftCount((t.drafts ?? []).length)}` : t.refines === null ? "A new requirement" : (
          <>
            {"Refining "}
            <span className="loomwright-mono">{t.refines}</span>
          </>
        )}
        {` · /product-owner${t.brainstorm ? " --brainstorm" : ""} · started ${timeText(t.created_at)}`}
      </p>
      {t.files.length === 0 ? null : (
        <section className="lw-req-section lw-req-conv-files" aria-label="Files from this conversation">
          <h4 className="lw-req-heading">
            Files from this conversation
            <span className="lw-req-count">{t.files.length}</span>
          </h4>
          <ul className="lw-req-files">
            {t.files.map((f) => (
              <ThreadFile key={f.path} api={api} workspace={workspace} file={f} />
            ))}
          </ul>
          {t.files.some((f) => !f.published) ? <p className="lw-req-fine">A draft is published when the product owner asks to publish it and you approve that card. Ask it to publish when the draft reads right.</p> : null}
        </section>
      )}
      <ThreadDrafts api={api} workspace={workspace} thread={t.id} drafts={t.drafts ?? []} closing={t.closing_drafts === true} running={running} onSent={polled.reload} />
      <ol className="lw-req-turns" aria-label="Conversation">
        {t.turns_list.map((turn) => (
          <Turn key={turn.id} turn={turn} />
        ))}
      </ol>
      {waiting.cards.length === 0 ? null : (
        <section className="lw-req-cards" aria-label="Waiting on you" data-testid="lw-req-cards">
          {waiting.cards.map((a) => (
            <ApprovalCard key={a.id} api={api} approval={a} agent={REQUIREMENT_AGENT} playbooks={undefined} onAnswered={() => waiting.answered(a.id)} />
          ))}
        </section>
      )}
      <div ref={end} />
      {closed ? (
        <Note testId="lw-req-closed">This chat is closed. Reopen it to go on.</Note>
      ) : (
        <ReplyBox api={api} workspace={workspace} thread={t.id} last={t.turns_list.at(-1)} running={running} liveSession={t.live_session?.id ?? null} onSent={polled.reload} />
      )}
    </div>
  );
}
