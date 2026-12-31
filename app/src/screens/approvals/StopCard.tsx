// The card that asks before a process that looks stuck is stopped (D227 part 5, D318), in Approvals and in the chat:
// docs/design/evidence/stop-and-model-cards/. The plain words first, the program's facts one press away, and "What is this?" to ask
// Wright before deciding. Wright's answer only informs: the two buttons are the one way to answer, by a press.
//
// A question goes to Wright as an ordinary message that names this card (D216's place), and a further one continues that chat.
// What a process is called comes from its command, so it is a React text child.
import { useEffect, useId, useRef, useState } from "react";
import type { Approval, ApprovalDecisionResponse, AskResponse, HealthResponse, StuckCardPayload, StudioBridge, ThreadItem } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { ChatBubble } from "../../components/ChatBubble/ChatBubble";
import { FailureText } from "../../components/Failure/Failure";
import { failed } from "../../components/Failure/failure-log";
import { type Failure, alreadyAnswered } from "../../components/Failure/failure-model";
import { dateTimeText, timeText } from "../../components/format";
import { WORDS } from "../../platform/words";
import { useDraft } from "../../shell/navigation";
import { TalkInBox } from "../../shell/TalkInBox";
import { useHomeDir } from "../../shell/useHomeDir";
import { liveStoreFor, useReplyText, useResource } from "../../store/react";
import { threadResource } from "../../store/resources";
import { askBodyOf, refusalWords } from "../chat/continuity";
import { write } from "../chat/model";
import { RowStateText } from "../chat/RowState";
import { STOP_LEFT, STOP_LOSES, stopDetails, stopOutcome, stopWhy } from "./stop-card";
import "./stop-card.css";

const WRIGHT = "wright";
const FIRST = "What is this?";
/** How often a settled card asks what became of it, until it is known. */
const SETTLE_MS = 2_000;

const clock = (iso: string): string => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : timeText(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
};

const startedText = (iso: string): string => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "At an unknown time";
  const time = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  return at.toDateString() === new Date().toDateString() ? `Today at ${timeText(at, time)}` : dateTimeText(at, { day: "numeric", month: "short", ...time });
};

export function StopForm({ api, approval: a, card, onAnswered }: { readonly api: StudioBridge; readonly approval: Approval; readonly card: StuckCardPayload; readonly onAnswered: (approval: Approval) => void }) {
  const home = useHomeDir(api);
  const [busy, setBusy] = useState<"once" | "deny" | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  // The chat about this card, by its first message; kept while the window is open.
  const [asked, setAsked] = useDraft<number | null>(`stop-asked:${a.id}`, null);
  const [asking, setAsking] = useState(false);
  const [unsent, setUnsent] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const decide = async (decision: "once" | "deny"): Promise<void> => {
    if (busy !== null) return;
    setBusy(decision);
    setFailure(null);
    const path = decision === "deny" ? "/approvals/:id/deny" : "/approvals/:id/approve";
    const result = await api.request<ApprovalDecisionResponse>({ method: "POST", path, params: { id: a.id }, ...(decision === "deny" ? {} : { body: { decision } }) }).catch(() => undefined);
    liveStoreFor(api).refetch("approvals");
    if (!alive.current) return;
    setBusy(null);
    if (result?.ok === true) onAnswered(result.body.approval);
    else setFailure(failed(result, { action: decision === "deny" ? "Leave a program running" : "Stop a program", request: `POST ${path}`, undone: "this answer changed nothing", check: "Look at the card again before you press a second time.", refused: (code, _status, body) => alreadyAnswered(code, body, true) }));
  };

  /** One question to Wright about this card. Answers whether it was sent. */
  const ask = async (text: string, continues: number | undefined): Promise<boolean> => {
    if (asking) return false;
    setAsking(true);
    setUnsent(null);
    const sent = await write<AskResponse>(api, "/ask", undefined, askBodyOf({ text, agent: WRIGHT, ...(continues === undefined ? {} : { continues }), place: { screen: "approvals", item: { kind: "approval", id: String(a.id) } } }), [threadResource(WRIGHT), "messages"]);
    if (sent.ok && continues === undefined) setAsked(sent.body.message_id);
    if (!alive.current) return sent.ok;
    setAsking(false);
    if (!sent.ok) setUnsent(refusalWords(sent));
    return sent.ok;
  };

  return (
    <div className="stop-card" data-testid="stop-card">
      <p>{stopWhy(card, WORDS.computer)}</p>
      <dl>
        <dt>If you stop it</dt>
        <dd>{STOP_LOSES}</dd>
        <dt>If you don't</dt>
        <dd>{STOP_LEFT}</dd>
      </dl>
      <details>
        <summary>Details: program, folder, start time</summary>
        <dl>
          {stopDetails(card, home, startedText(card.started_at)).map(([name, text]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </details>
      {asked === null ? null : <Talk api={api} root={asked} asking={asking} onAsk={ask} />}
      <div className="stop-card-actions">
        <Button variant="primary" loading={busy === "once"} disabled={busy === "deny"} onClick={() => void decide("once")}>
          Stop it
        </Button>
        <Button variant="secondary" loading={busy === "deny"} disabled={busy === "once"} onClick={() => void decide("deny")}>
          Leave it
        </Button>
        {asked === null ? (
          <Button variant="ghost" className="stop-card-ask" loading={asking} onClick={() => void ask(FIRST, undefined)}>
            {FIRST}
          </Button>
        ) : null}
      </div>
      {unsent === null ? null : (
        <p className="stop-card-failure" role="alert">
          {unsent}
        </p>
      )}
      {failure === null ? null : <FailureText failure={failure} className="stop-card-failure" />}
    </div>
  );
}

type Asked = Extract<ThreadItem, { readonly type: "message" }>;

/** What was asked about this card and what Wright said, with a box for more. */
function Talk({ api, root, asking, onAsk }: { readonly api: StudioBridge; readonly root: number; readonly asking: boolean; readonly onAsk: (text: string, continues: number) => Promise<boolean> }) {
  const field = useId();
  const [text, setText] = useDraft(`stop-ask:${root}`, "");
  const items = useResource(threadResource(WRIGHT), api)?.data?.items ?? [];
  const mine = items.filter((i): i is Asked => i.type === "message" && i.source === "ask" && (i.id === root || i.thread_id === root)).sort((x, y) => x.id - y.id);
  const last = mine.at(-1);
  const waits = last === undefined || last.status === "queued" || last.status === "running";
  const send = async (): Promise<void> => {
    const words = text.trim();
    if (words === "" || waits || last === undefined) return;
    if (await onAsk(words, last.id)) setText("");
  };
  return (
    <section className="stop-card-talk" aria-label="Ask Wright about this">
      {last === undefined ? <p role="status">Asking Wright…</p> : null}
      {mine.map((m) => (
        <div key={m.id}>
          <ChatBubble speaker="You" from="user" time={clock(m.created_at)} body={m.text} />
          {m.status === "replied" ? <ChatBubble speaker="Wright" from="wright" time={clock(m.updated_at)} body={m.reply_text ?? ""} /> : m.status === "running" ? <Writing api={api} item={m} /> : <p role="status"><RowStateText item={m} name="Wright" /></p>}
        </div>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label htmlFor={field}>Ask something else</label>
        <input id={field} className="stop-card-field" value={text} maxLength={2000} autoComplete="off" placeholder="Ask something else" onChange={(e) => setText(e.target.value)} />
        <TalkInBox api={api} />
        <Button type="submit" size="row" variant="secondary" loading={asking} disabled={waits || text.trim() === ""}>
          Ask
        </Button>
      </form>
    </section>
  );
}

function Writing({ api, item }: { readonly api: StudioBridge; readonly item: Asked }) {
  const text = useReplyText(item.id, api);
  return text === undefined || text.trim() === "" ? <p role="status"><RowStateText item={item} name="Wright" /></p> : <ChatBubble speaker="Wright" from="wright" time="" body={text} streaming />;
}

/** A settled card: what the owner said, and what the kernel then did. */
export function StopOutcome({ api, approval: a }: { readonly api: StudioBridge; readonly approval: Approval }) {
  const [read, setRead] = useState<HealthResponse["kills"]>(undefined);
  const record = read?.find((k) => k.approval_id === a.id);
  // Words come before the end, too: "Studio asked it to end and waits for that."
  const known = a.status === "denied" || record?.outcome != null || (read !== undefined && record === undefined);
  useEffect(() => {
    if (known) return;
    let live = true;
    let tries = 0;
    const look = async (): Promise<void> => {
      tries += 1;
      const result = await api.request<HealthResponse>({ method: "GET", path: "/health" }).catch(() => undefined);
      if (live && result?.ok === true) setRead(result.body.kills);
    };
    void look();
    // A minute: the kernel gives up on a process it lost sight of by then.
    const timer = setInterval(() => (tries < 40 ? void look() : clearInterval(timer)), SETTLE_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, a.id, known]);
  return (
    <p role="status" data-testid="stop-outcome">
      {stopOutcome(a, record, read !== undefined)}
    </p>
  );
}
