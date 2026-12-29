// The Edit form's "Writing in other chats" (D273): in whose existing chats this agent may write, with what the owner should
// know before turning it on.
import { useId } from "react";
import type { RosterEntry } from "../../api/contract";
import { Option } from "./BrowserFields";
import { type OtherChatsAccess, type OtherChatsForm, otherChatsOf, otherChatsText } from "./other-chats";

export interface OtherChatsFieldsProps {
  readonly form: OtherChatsForm;
  readonly set: (patch: OtherChatsForm) => void;
  readonly name: string;
  /** Every other agent, Wright too. */
  readonly others: readonly RosterEntry[];
  /** Why the kernel refused it. */
  readonly error: string | undefined;
}

export function OtherChatsFields({ form, set, name, others, error }: OtherChatsFieldsProps) {
  const group = useId();
  const { access, agents } = otherChatsOf(form);
  const pick = (next: OtherChatsAccess) => (): void => set({ otherChats: otherChatsText({ access: next, agents }) });
  // One that was ticked and is not in the crew shown (archived since) can still be taken off.
  const gone = agents.filter((id) => !others.some((a) => a.id === id)).map((id) => ({ id, display_name: id }));
  return (
    <fieldset className="team-new-group" data-testid="team-other-chats">
      <legend className="team-new-legend">Writing in other chats</legend>
      <div className="crew-box">
        <Option group={group} value="off" checked={access === "off"} onPick={pick("off")} title="Off">
          {name} can't write in a chat that another agent already has. If its tools allow it, it can still start a new one, as today.
        </Option>
        <Option group={group} value="only" checked={access === "only"} onPick={pick("only")} title="Only in the chats of">
          {name} can ask them something in a chat that already exists, and gets the answer back.
        </Option>
        {access !== "only" ? null : (
          <div className="crew-opt-more team-checks" role="group" aria-label={`Whose chats ${name} may write in`}>
            {[...others, ...gone].map((a) => (
              <label key={a.id} className="team-check">
                <input
                  type="checkbox"
                  checked={agents.includes(a.id)}
                  onChange={(e) => set({ otherChats: otherChatsText({ access, agents: e.target.checked ? [...agents, a.id] : agents.filter((id) => id !== a.id) }) })}
                />
                {a.display_name}
              </label>
            ))}
          </div>
        )}
        <Option group={group} value="every" checked={access === "every"} onPick={pick("every")} title="In every chat">
          {name === "Wright" ? "Every member's, also members you add later." : "Wright's and every member's, also members you add later."}
        </Option>
      </div>
      {error === undefined ? null : <div className="field-hint field-error">{error}</div>}
      <p className="team-new-hint">
        {name} sees the names of those chats, which are often the first line you wrote, but not what is in them. The answer it gets can hold private things from that chat. {name}'s words are always marked as {name}'s, never as yours.
      </p>
    </fieldset>
  );
}
