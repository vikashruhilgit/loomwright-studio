// What passes between two agents, as each one's chat shows it (D273, docs/architecture/delegation.md):
//
// - `Asked`: in the chat that asked, one kernel line saying who was asked and where, with the question folded away.
// - `FromAgent`: in the chat it arrives in, the other agent's words with who sent them. Never the owner's bubble.
// - `ChainStopped`: Studio's fixed stop, and what the owner can do about it.
//
// Names, titles and texts are other agents' words: React text children only (invariant 3). A link is built from ids.
import type { ReactNode } from "react";
import type { ChatName, RosterEntry } from "../../api/contract";
import type { MessageItem } from "./continuity";
import { clock, messageHash } from "./model";

type NameOf = (id: string) => string;

const HUES: readonly string[] = ["teal", "berry", "sky", "olive", "slate"];
/** The sender's own colour, for the edge of its words. */
function hueOf(agent: RosterEntry | undefined): string {
  const hue = agent?.avatar.hue.replace(/^crew-/, "") ?? "";
  return hue === "accent" ? "var(--accent)" : `var(--crew-${HUES.includes(hue) ? hue : "slate"})`;
}

/** The chat, opened at this message. */
function ChatLink({ chat, message }: { readonly chat: ChatName; readonly message: number }) {
  return (
    <a className="chat-between-link" href={messageHash(chat.agent, message, "reply")}>
      {chat.title}
    </a>
  );
}

/** What has come of a request so far. */
function progress(item: MessageItem, to: string): string {
  if (item.status === "replied") return `answered ${clock(item.updated_at)}`;
  if (item.status === "failed") return `not finished, ${clock(item.updated_at)}`;
  if (item.status === "running") return `${to} is working on it`;
  if (item.status === "parked") return "paused";
  return "waiting";
}

export function Asked({ item, nameOf }: { readonly item: MessageItem; readonly nameOf: NameOf }) {
  const [from, to] = [nameOf(item.from_agent ?? ""), nameOf(item.agent)];
  const into = item.between?.into ?? null;
  return (
    <section className="chat-kernel" aria-label={`${from} asked ${to}`} data-source={item.source}>
      <p className="chat-kernel-label">
        Kernel · <time dateTime={item.created_at}>{clock(item.created_at)}</time>
      </p>
      <p className="chat-kernel-text">
        {from} asked {to} in {into === null ? <a className="chat-between-link" href={messageHash(item.agent, item.id, "reply")}>a new chat</a> : <ChatLink chat={into} message={item.id} />}
      </p>
      {into !== null && item.status === "queued" ? <p className="chat-between-note">Waiting for its turn: after what {to} is doing in that chat, and after anything you write there.</p> : null}
      <details className="chat-kernel-report chat-between-asked">
        <summary>
          What {from} asked · {progress(item, to)}
        </summary>
        <p className="chat-kernel-text">{item.text}</p>
      </details>
    </section>
  );
}

export function FromAgent({ item, agent, roster, nameOf }: { readonly item: MessageItem; readonly agent: string; readonly roster: readonly RosterEntry[] | undefined; readonly nameOf: NameOf }) {
  const from = nameOf(item.from_agent ?? "");
  const askedIn = item.between?.asked_in ?? null;
  const unfinished = item.between?.finished === false;
  return (
    <blockquote className="chat-quote" data-from-agent={item.from_agent} data-unfinished={unfinished || undefined} style={unfinished ? undefined : { borderLeftColor: hueOf(roster?.find((a) => a.id === item.from_agent)) }}>
      <p className="chat-quote-label">
        From {from}, not from you{item.agent === agent ? null : ` · to ${nameOf(item.agent)}`} · <time dateTime={item.created_at}>{clock(item.created_at)}</time>
      </p>
      {unfinished ? <p className="chat-quote-text">{from} did not finish this:</p> : null}
      <p className="chat-quote-text">{item.text}</p>
      {unfinished ? <p className="chat-between-note">{nameOf(item.agent)} is told that it isn't done.</p> : null}
      {askedIn === null ? null : (
        <p className="chat-between-note">
          Asked in {nameOf(askedIn.agent)}'s chat <ChatLink chat={askedIn} message={item.id} />
        </p>
      )}
    </blockquote>
  );
}

export function ChainStopped({ summary, at, agent, name }: { readonly summary: string; readonly at: string; readonly agent: string; readonly name: string }): ReactNode {
  const said = summary.startsWith(`Studio stopped ${agent}:`) ? summary.replace(agent, () => name) : summary;
  return (
    <section className="chat-kernel" data-tone="attention" aria-label="Requests stopped" data-testid="chat-chain-stopped">
      <p className="chat-kernel-label">
        Kernel · <time dateTime={at}>{clock(at)}</time>
      </p>
      <p className="chat-kernel-text">{said}.</p>
      <p className="chat-between-note">
        Write here and {name} can go on. To allow more or fewer, change “Requests in a row” in {name}'s settings.
      </p>
    </section>
  );
}
