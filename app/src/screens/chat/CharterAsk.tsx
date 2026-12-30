// The charter card's Ask or change box and its workspace question (phase 8
// item 18d Parts C and D; docs/DESIGN.md §"Charter card (phase 8 item 18a)",
// the owner's 2026-11-11 decisions 2 and 3). Shared by Chat's charter card and
// the Approvals screen's.
//
// Both post a Reply into the thread the charter was drafted in: `POST /ask`
// with `continues` set to the drafting message (`draftingMessage`: the agent
// message whose `session_id` is the approval's `requesting_session`), so Wright
// answers there and, for a change, holds a new version (the kernel withdraws
// the older one). When that message is not among the loaded thread items the
// box says so and sends nothing: never a guessed thread (AC7).
//
// The workspace question (shown by Chat's card when the kernel's readiness
// block flags a missing workspace) offers the saved workspaces whose remote
// matches a repo the charter names (`GET /workspaces?repo=`), Choose folder…
// (the 18c picker, then `POST /workspaces`; a refusal such as
// `protected_folder` is shown in the kernel's words and nothing is posted) and
// Clone it for me (posts the request; cloning is not built yet, decision 2).
// Nothing changes until the owner approves the new version Wright proposes.
//
// Once a Reply is sent (from the box or the workspace question), the box's
// confirmation line follows it: "Go to the reply" (`#/chat?reply=<message_id>`,
// which Chat's thread scrolls to, loading earlier pages until found), the row's
// state in the thread's own words, and "Wright answered · View" once it is
// `replied`. The sent Reply is kept per approval outside the component, so the
// line survives a re-render, a remount and a new version drafted in that Reply.
//
// Every kernel string (titles, paths, refusal messages) is untrusted data,
// rendered as a React text child only; a path is shown through
// `formatHomePath`, never built into markup.
import { ReadSentence, type Unread } from "../../components/Failure/ReadFailure";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { Approval, AskResponse, SaveWorkspaceResponse, SavedWorkspace, SavedWorkspacesResponse, StudioBridge, ThreadFigures, ThreadItem } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Icon } from "../../components/IconButton/IconButton";
import { formatHomePath } from "../../shell/home-path";
import { useHomeDir } from "../../shell/useHomeDir";
import { useResource } from "../../store/react";
import { threadResource } from "../../store/resources";
import { printable } from "../approvals/printable";
import { askBodyOf, draftingMessage, refusalWords, summarizedInto, threadTitle } from "./continuity";
import type { DraftingTarget } from "./continuity";
import { useCardAction } from "./cardActions";
import { focusLost, messageHash, messageUnfound, READ_THREAD, THREAD_DOWN, rehashIfCurrent, subscribeUnfound, unfoundSnapshot, write } from "./model";
import { RowStateText } from "./RowState";
import "./chat.css";
import type { MessagePart, WriteOutcome } from "./model";
import { LoadingLine } from "../../components/Loader/Loader";
import { useDraft } from "../../shell/navigation";

/** The box's label. */
export const ASK_LABEL = "Ask or change";

/** How the owner's words are marked, so Wright and the thread show they came from the card. */
export const ASK_PREFIX = "From the card's Ask or change";

/** The `POST /ask` text the box sends for approval `id`. */
export function askText(id: number, words: string): string {
  return `${ASK_PREFIX} (approval ${id}): ${words}`;
}

/** What the box says when the drafting message is not among the loaded items: nothing is sent. */
export const NOT_LOADED = "The message Wright drafted this in isn't in the part of the thread that's loaded, so nothing can be sent from here yet. Load earlier in the thread to find it.";

/** The same, on the Approvals screen, which reads only the thread's latest page and has no Load earlier. */
export const NOT_LOADED_HERE = "The message Wright drafted this in isn't among the thread's latest messages, so nothing can be sent from here. Open the thread in Chat and load earlier messages to find it.";

/** What the box says when the requesting agent's thread could not be read (the Approvals screen): nothing is sent. */
export const READ_FAILED = "Couldn't read the thread Wright drafted this in, so nothing can be sent from here.";

/** What the card says once Clone it for me posted (the owner's decision 2: the clone is a follow-up item). */
export const CLONE_NOT_BUILT = "Cloning isn't built yet; nothing was cloned. Wright has your request.";

/** What the card says once a folder was sent to Wright (AC5). */
export const WORKSPACE_SENT = "Sent to Wright. It proposes a new version with this folder; nothing changes until you approve it.";

/** The words a workspace pick posts. `path` is the folder's absolute path, as Wright needs it. */
export function folderText(path: string, member: string): string {
  return `Use the workspace at ${path} for ${member} (from the card's workspace question)`;
}

/** The words Clone it for me posts. */
export function cloneText(repo: string | undefined, member: string): string {
  return `Clone ${repo ?? "the repo"} for ${member} (from the card's workspace question)`;
}

/** The thread a link names in Chat: Wright's is `#/chat`, any other agent's `#/chat/<id>`. */
export function chatHash(agent: string): string {
  return agent === "wright" ? "#/chat" : `#/chat/${encodeURIComponent(agent)}`;
}

/** The link that scrolls the chat to the owner's Reply. */
export const GO_TO_REPLY = "Go to the reply";

/** The line once the Reply's row is `replied`, before its View link. */
export const WRIGHT_ANSWERED = "Wright answered";

/** The confirmation's opening sentence for a Reply sent into the thread titled `title` (kept verbatim: CharterCard.test.tsx pins it). */
export function sentText(title: string): string {
  return `Sent to Wright in “${printable(title)}”. Wright answers there; a change comes back as a new version of this card.`;
}

/** What replaces the link when the Reply's row cannot be found (the thread is gone, or its cursor ran out). */
export function answersInText(title: string): string {
  return `Wright answers in “${printable(title)}”.`;
}

// ---- the sent Reply, per approval -----------------------------------------------------------

/** A Reply the box or the workspace question sent: the row `POST /ask` made, and the thread it went to. */
export interface SentReply {
  /** The drafting agent: the row is in its thread. */
  readonly agent: string;
  /** `POST /ask`'s `message_id`: the Reply's `data-message` row. */
  readonly message: number;
  /** The drafting thread's title, as the box named it when it sent. */
  readonly title: string;
}

// Per bridge for the app's lifetime (like `summarizedInto`), keyed by approval id: a card that re-renders or remounts
// (a thread switch, a refetch) reads it back, so the link never depends on the component's own state.
const sentReplies = new WeakMap<StudioBridge, Map<number, SentReply>>();
const sentListeners = new Set<() => void>();
let sentVersion = 0;

/** Record the Reply sent for approval `approvalId`; the newest send wins. */
export function rememberSentReply(api: StudioBridge, approvalId: number, sent: SentReply): void {
  let map = sentReplies.get(api);
  if (map === undefined) {
    map = new Map();
    sentReplies.set(api, map);
  }
  map.set(approvalId, sent);
  sentVersion += 1;
  for (const listener of [...sentListeners]) listener();
}

/**
 * The Reply sent for `approval`: its own, else (a new version replaced the card) the one whose row this version was
 * drafted in. Wright drafts the new version while answering that Reply, so the new card's drafting message is it.
 */
export function sentReplyFor(api: StudioBridge, approvalId: number, drafting: DraftingTarget | undefined): SentReply | undefined {
  const map = sentReplies.get(api);
  const own = map?.get(approvalId);
  if (own !== undefined || drafting === undefined) return own;
  for (const sent of map?.values() ?? []) if (sent.message === drafting.message && sent.agent === drafting.agent) return sent;
  return undefined;
}

function subscribeSent(listener: () => void): () => void {
  sentListeners.add(listener);
  return () => {
    sentListeners.delete(listener);
  };
}

/** Re-render on a sent Reply or an unfound row anywhere (both are rare writes). */
function subscribeReplyLine(listener: () => void): () => void {
  const offSent = subscribeSent(listener);
  const offUnfound = subscribeUnfound(listener);
  return () => {
    offSent();
    offUnfound();
  };
}

function replyLineSnapshot(): string {
  return `${sentVersion} ${unfoundSnapshot()}`;
}

/** A link that only navigates: following the current hash again says it again (`rehashIfCurrent`), so the thread scrolls again. */
function ThreadLink({ agent, message, part, children, testId }: { readonly agent: string; readonly message: number; readonly part: MessagePart; readonly children: ReactNode; readonly testId: string }) {
  const href = messageHash(agent, message, part);
  return (
    <a className="charter-ask-link" href={href} data-testid={testId} onClick={() => rehashIfCurrent(href)}>
      {children}
    </a>
  );
}

/**
 * Where the sent Reply stands, after the confirmation sentence: in the thread's own words (Thread.tsx's row outcomes),
 * with the link to the Reply; "Wright answered · View" once replied; plain words when the row cannot be found.
 */
function ReplyState({ api, sent, items }: { readonly api: StudioBridge; readonly sent: SentReply; readonly items: readonly ThreadItem[] | undefined }) {
  if (messageUnfound(api, sent.message)) return <span data-testid="charter-ask-reply">{answersInText(sent.title)}</span>;
  const row = items?.find((item): item is Extract<ThreadItem, { readonly type: "message" }> => item.type === "message" && item.id === sent.message);
  const go = (
    <ThreadLink agent={sent.agent} message={sent.message} part="reply" testId="charter-ask-go">
      {GO_TO_REPLY}
    </ThreadLink>
  );
  if (row?.status === "replied") {
    return (
      <span data-testid="charter-ask-reply">
        {WRIGHT_ANSWERED} ·{" "}
        <ThreadLink agent={sent.agent} message={sent.message} part="answer" testId="charter-ask-view">
          View
        </ThreadLink>
      </span>
    );
  }
  // The thread's own words for the row (`RowStateText`, which Thread.tsx's row renders too); none while it is unloaded.
  // Called, not mounted: a status it has no words for gives `null`, and then no separator either.
  const state = row === undefined ? null : RowStateText({ item: row, name: "Wright" });
  return (
    <span data-testid="charter-ask-reply" data-status={row?.status}>
      {state === null ? null : <>{state} · </>}
      {go}
    </span>
  );
}

/** Where a held charter's requests go, read from the loaded thread. */
export interface DraftingRead {
  /** `undefined` while the thread is unread, when its read failed, or when the message is not loaded (`loaded` / `failed` say which). */
  readonly drafting: DraftingTarget | undefined;
  /** The thread was read and the drafting message looked for (found or not). A failed read is never `loaded`. */
  readonly loaded: boolean;
  /** The thread read that failed, when it did and no items were given; otherwise `undefined`. */
  readonly failed: Unread | undefined;
  /** The drafting thread's title, as the kernel names it. */
  readonly title: string | undefined;
  /** The thread the drafting one was summarized into, if any. */
  readonly summarizedInto: number | undefined;
  /** The thread items the drafting message was looked for in (the sent Reply's row is read from them too). */
  readonly items: readonly ThreadItem[] | undefined;
}

/**
 * The drafting message for `approval`, from `items` when given (Chat passes
 * every loaded page), else from the requesting agent's thread as the live
 * store reads it (the Approvals screen).
 */
export function useDrafting(api: StudioBridge, approval: Approval, items?: readonly ThreadItem[], threads?: readonly ThreadFigures[]): DraftingRead {
  const resource = useResource(threadResource(approval.requesting_agent), api);
  const shown = items ?? resource?.data?.items;
  const figures = threads ?? resource?.data?.threads;
  const drafting = shown === undefined ? undefined : draftingMessage(shown, approval);
  const own = drafting === undefined ? undefined : figures?.find((t) => t.id === drafting.thread);
  const title = drafting === undefined ? undefined : threadTitle(own, drafting.thread, drafting.item.session_title);
  return {
    drafting,
    // A successful read that lacks the message is a miss; a failed read is its own state, never shown as a miss.
    // Either way the message is not known, so nothing is sent.
    loaded: shown !== undefined,
    failed: shown === undefined && resource?.error !== undefined ? resource.error : undefined,
    title,
    summarizedInto: drafting === undefined ? undefined : summarizedInto(api, drafting.agent, drafting.thread, own),
    items: shown,
  };
}

/** One Reply into the drafting thread. */
export async function postToDrafting(api: StudioBridge, drafting: DraftingTarget, text: string): Promise<WriteOutcome<AskResponse>> {
  return write<AskResponse>(api, "/ask", undefined, askBodyOf({ text, agent: drafting.agent, continues: drafting.message }), [`thread:${drafting.agent}`, "messages"]);
}

/** Keep a sent Reply for `approvalId`'s card line, when the kernel answered a usable `message_id`. */
function keepSent(api: StudioBridge, approvalId: number, drafting: DraftingTarget, title: string | undefined, answer: AskResponse): void {
  const message = (answer as { readonly message_id?: unknown } | undefined)?.message_id;
  if (typeof message !== "number" || !Number.isSafeInteger(message) || message <= 0) return;
  rememberSentReply(api, approvalId, { agent: drafting.agent, message, title: title ?? "" });
}

/** A `POST /workspaces` refusal in the kernel's own words (its `message`), else `refusalOf`'s text. */
function folderRefusal(outcome: Extract<WriteOutcome<unknown>, { ok: false }>): string {
  const message = typeof outcome.body === "object" && outcome.body !== null ? (outcome.body as { message?: unknown }).message : undefined;
  return `Not used: ${printable(typeof message === "string" && message !== "" ? message : outcome.text)}. Nothing was sent to Wright; choose another folder.`;
}

function sendRefusal(outcome: Extract<WriteOutcome<unknown>, { ok: false }>): string {
  return refusalWords(outcome);
}

export interface CharterAskProps {
  readonly api: StudioBridge;
  readonly approval: Approval;
  /** The loaded thread items (Chat); omitted, the box reads the requesting agent's thread itself. */
  readonly items?: readonly ThreadItem[];
  readonly threads?: readonly ThreadFigures[];
  /** The Approvals screen: a link to the drafting thread in Chat. */
  readonly linkToThread?: boolean;
}

/** The Ask or change box: the owner's words go to Wright as a Reply in the charter's drafting thread. */
export function CharterAsk({ api, approval, items, threads, linkToThread = false }: CharterAskProps) {
  const fieldId = useId();
  const noteId = useId();
  const [text, setText] = useDraft(`charter-ask:${approval.id}`, "");
  const [outcome, setOutcome] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);
  const { busy, act } = useCardAction();
  const { drafting, loaded, failed, title, summarizedInto: into, items: shown } = useDrafting(api, approval, items, threads);
  useSyncExternalStore(subscribeReplyLine, replyLineSnapshot);
  const sent = sentReplyFor(api, approval.id, drafting);
  const words = text.trim();
  const sentRef = useRef<HTMLParagraphElement>(null);
  /** The line's link the owner last focused (Go to the reply, View). */
  const lineLink = useRef<HTMLElement | null>(null);
  // The focused link left the line (the row was answered: View replaces Go to the reply; or it could not be found:
  // words replace the link), leaving focus on <body>: keep it on the line, on its link if it still has one. Focus the
  // owner moved anywhere else stays. Runs after every render.
  useLayoutEffect(() => {
    const last = lineLink.current;
    if (last === null || last.isConnected) return;
    lineLink.current = null;
    if (!focusLost()) return;
    const line = sentRef.current;
    (line?.querySelector<HTMLElement>("a") ?? line)?.focus({ preventScroll: true });
  });

  const send = (): void => {
    // Never a guessed thread (AC7): no drafting message, nothing is sent.
    if (drafting === undefined || words === "") return;
    const target = drafting;
    act("send", async () => {
      const answer = await postToDrafting(api, target, askText(approval.id, words));
      if (answer.ok) {
        setText((now) => (now.trim() === words ? "" : now));
        keepSent(api, approval.id, target, title, answer.body);
        setOutcome({ ok: true, text: sentText(title ?? "") });
      } else {
        setOutcome({ ok: false, text: sendRefusal(answer) });
      }
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // ⏎ sends; ⇧⏎ is a new line. Never while composing (an IME's Enter confirms the text).
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };

  let where: string;
  if (failed !== undefined) where = READ_FAILED;
  else if (!loaded) where = "Finding the thread Wright drafted this in…";
  else if (drafting === undefined) where = linkToThread ? NOT_LOADED_HERE : NOT_LOADED;
  else {
    where = `Goes to Wright as a Reply in “${printable(title ?? "")}”, the thread it drafted this version in.`;
    if (into !== undefined) where += ` That thread was summarized into thread #${into}; this version was drafted before that, so the Reply continues it there.`;
  }
  const href = chatHash(approval.requesting_agent);
  return (
    <div className="charter-ask" data-testid="charter-ask">
      <label className="approvals-label charter-ask-label" htmlFor={fieldId}>
        {ASK_LABEL}
      </label>
      <p className="charter-ask-where" id={noteId} data-testid="charter-ask-where">
        {where}
      </p>
      {failed === undefined ? null : (
        // The read's failure, in words; the kernel's message in it is untrusted, shown as text only.
        <ReadSentence latest={failed} step={READ_THREAD} of={approval.requesting_agent} down={THREAD_DOWN}>
          {(why) => (
            <p className="chat-card-refusal" role="alert" data-testid="charter-ask-read-failed">
              {why}
            </p>
          )}
        </ReadSentence>
      )}
      <textarea
        id={fieldId}
        className="charter-ask-field"
        rows={2}
        maxLength={8000 - askText(approval.id, "").length}
        value={text}
        aria-describedby={noteId}
        placeholder="Ask about it, or say what to change"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="charter-ask-actions">
        <Button variant="secondary" size="row" loading={busy === "send"} disabled={drafting === undefined} onClick={send}>
          Send
        </Button>
        {linkToThread && (loaded || failed !== undefined) ? (
          // A link, not a button: it only navigates. Shown when the drafting message isn't loaded, or the read
          // failed, too: this screen has no Load earlier, so Chat is where the owner finds it.
          <a className="approvals-link" href={href} data-testid="charter-ask-thread" onClick={() => rehashIfCurrent(href)}>
            Open the thread in Chat
          </a>
        ) : null}
      </div>
      {outcome !== null && !outcome.ok ? (
        <p className="chat-card-refusal" role="alert" data-testid="charter-ask-outcome">
          {outcome.text}
        </p>
      ) : sent !== undefined || outcome !== null ? (
        // The sentence the send said (or, after a remount or a new version, the kept Reply's), then where that Reply stands.
        <p
          ref={sentRef}
          className="charter-ask-sent"
          role="status"
          data-testid="charter-ask-outcome"
          tabIndex={-1}
          onFocus={(event) => {
            if (event.target instanceof HTMLAnchorElement) lineLink.current = event.target;
          }}
        >
          {sent === undefined ? outcome?.text : sentText(sent.title)}
          {sent === undefined ? null : (
            <>
              {" "}
              <ReplyState api={api} sent={sent} items={shown} />
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}

// ---- the workspace question ---------------------------------------------------------------

type Lookup = { readonly state: "loading" } | { readonly state: "error"; readonly text: string } | { readonly state: "done"; readonly rows: readonly SavedWorkspace[] };

export interface WorkspaceQuestionProps {
  readonly api: StudioBridge;
  readonly approval: Approval;
  /** The crew member's id, as the requests name it. */
  readonly member: string;
  /** The `owner/repo` names the charter's own text gives (`repoCandidates`). */
  readonly repos: readonly string[];
  readonly items?: readonly ThreadItem[];
  readonly threads?: readonly ThreadFigures[];
  /** Not now, or Esc: close, and return focus to Choose workspace. */
  readonly onClose: () => void;
}

/** "Where's your copy of <repo>?": the saved workspaces that match, Choose folder… and Clone it for me. */
export function WorkspaceQuestion({ api, approval, member, repos, items, threads, onClose }: WorkspaceQuestionProps) {
  const headingId = useId();
  const home = useHomeDir(api);
  const [lookup, setLookup] = useState<Lookup>(() => (repos.length === 0 ? { state: "done", rows: [] } : { state: "loading" }));
  const [refusal, setRefusal] = useState("");
  const [sent, setSent] = useState("");
  const { busy, act } = useCardAction();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { drafting, loaded, failed, title } = useDrafting(api, approval, items, threads);
  const repoKey = repos.join(" ");

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  useEffect(() => {
    if (repoKey === "") return;
    let live = true;
    void (async () => {
      const found = new Map<number, SavedWorkspace>();
      for (const repo of repoKey.split(" ")) {
        let answer;
        try {
          answer = await api.request<SavedWorkspacesResponse>({ method: "GET", path: "/workspaces", query: { repo } });
        } catch {
          answer = undefined;
        }
        if (!live) return;
        if (answer?.ok !== true) {
          setLookup({ state: "error", text: "The saved workspaces couldn't be read, so none can be offered. Choose a folder instead, or try again later." });
          return;
        }
        for (const row of answer.body.workspaces) if (row.state === "ready") found.set(row.id, row);
      }
      setLookup({ state: "done", rows: [...found.values()] });
    })();
    return () => {
      live = false;
    };
  }, [api, repoKey]);

  const shown = (path: string): string => printable(formatHomePath(path, home));
  const post = async (target: DraftingTarget, text: string, after: string): Promise<void> => {
    const answer = await postToDrafting(api, target, text);
    if (!answer.ok) {
      setRefusal(sendRefusal(answer));
      return;
    }
    // The card's Ask or change line follows this Reply too (Go to the reply, then Wright answered · View).
    keepSent(api, approval.id, target, title, answer.body);
    setRefusal("");
    setSent(after);
  };

  // Never a guessed thread (AC7): no drafting message, nothing is sent.
  const useFolder = (row: SavedWorkspace): void => {
    if (drafting === undefined) return;
    const target = drafting;
    act(`use:${row.id}`, () => post(target, folderText(row.path, member), WORKSPACE_SENT));
  };
  const chooseFolder = (): void => {
    if (api.chooseFolder === undefined || drafting === undefined) return;
    const target = drafting;
    act("choose", async () => {
      let chosen: string | null | undefined;
      try {
        chosen = await api.chooseFolder?.();
      } catch {
        setRefusal("Couldn't open the folder picker. Nothing was sent to Wright.");
        return;
      }
      if (typeof chosen !== "string" || chosen === "") return;
      const saved = await write<SaveWorkspaceResponse>(api, "/workspaces", undefined, { path: chosen }, []);
      // The kernel's own words (a protected folder says why, D31); nothing is proposed.
      setRefusal(saved.ok ? "" : folderRefusal(saved));
      if (!saved.ok) return;
      await post(target, folderText(saved.body.workspace.path, member), WORKSPACE_SENT);
    });
  };
  const clone = (): void => {
    if (drafting === undefined) return;
    const target = drafting;
    act("clone", () => post(target, cloneText(repos[0], member), CLONE_NOT_BUILT));
  };

  const repo = repos[0];
  const rows = lookup.state === "done" ? lookup.rows : [];
  const off = drafting === undefined || busy !== null;
  return (
    <section
      className="charter-wsq"
      aria-labelledby={headingId}
      data-testid="charter-workspace-question"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}
    >
      <h4 className="charter-wsq-title" id={headingId} ref={headingRef} tabIndex={-1}>
        {repo === undefined ? "Where's its copy of the repo?" : `Where's your copy of ${printable(repo)}?`}
      </h4>
      {repo === undefined ? <p className="charter-wsq-note">The charter names no repo, so no saved folder can be matched to it.</p> : null}
      {lookup.state === "loading" ? (
        <LoadingLine text="Looking for saved folders…" className="charter-wsq-note" />
      ) : lookup.state === "error" ? (
        <p className="chat-card-refusal" role="alert">
          {lookup.text}
        </p>
      ) : rows.length === 0 ? (
        repo === undefined ? null : <p className="charter-wsq-note">No saved folder is a copy of {printable(repo)}.</p>
      ) : (
        <ul className="charter-wsq-rows" aria-label="Saved folders" data-testid="charter-wsq-rows">
          {rows.map((row) => (
            <li key={row.id} className="charter-wsq-row">
              <span className="charter-wsq-path">{shown(row.path)}</span>
              <Button variant="secondary" size="row" aria-label={`Use this folder: ${shown(row.path)}`} loading={busy === `use:${row.id}`} disabled={off && busy !== `use:${row.id}`} onClick={() => useFolder(row)}>
                Use this folder
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="charter-wsq-offers" role="group" aria-label="Other ways" data-testid="charter-wsq-offers">
        {api.chooseFolder === undefined ? null : (
          <Button variant="secondary" size="row" icon={<Icon name="folder" />} loading={busy === "choose"} disabled={off && busy !== "choose"} onClick={chooseFolder}>
            Choose folder…
          </Button>
        )}
        <Button variant="secondary" size="row" icon={<Icon name="download" />} loading={busy === "clone"} disabled={off && busy !== "clone"} onClick={clone}>
          Clone it for me
        </Button>
      </div>
      <div className="charter-wsq-actions">
        <Button variant="ghost" size="row" onClick={onClose}>
          Not now
        </Button>
      </div>
      {failed !== undefined ? (
        <ReadSentence latest={failed} step={READ_THREAD} of={approval.requesting_agent} down={THREAD_DOWN}>
          {(why) => (
            <p className="chat-card-refusal" role="alert" data-testid="charter-wsq-read-failed">
              {`${READ_FAILED} ${why}`}
            </p>
          )}
        </ReadSentence>
      ) : loaded && drafting === undefined ? (
        <p className="charter-wsq-note">{NOT_LOADED}</p>
      ) : null}
      {refusal === "" ? null : (
        <p className="chat-card-refusal" role="alert" data-testid="charter-wsq-refusal">
          {refusal}
        </p>
      )}
      {sent === "" ? null : (
        <p className="charter-ask-sent" role="status" data-testid="charter-wsq-sent">
          {sent}
        </p>
      )}
    </section>
  );
}
