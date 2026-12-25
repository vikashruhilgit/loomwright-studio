// The owner's notes to one lane and where each stands, as Loomwright reports them (`lane-status --json` `notes`, read by
// `kernel/src/loomwright/lane-page.ts`): waiting, read, or closed before the lane read it. Studio keeps no state of its
// own for a note. A note still open, or handed over and not reported back on, holds the lane's own merge: that is said
// only when Loomwright says so (`holds_merge`), and never for a merge by hand or a wave's PR, which it does not hold.
import type { LaneDetail, LaneOwnerNote } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import type { BadgeTone } from "../../components/Badge/Badge";
import { safe } from "../settings/model";
import { timeText } from "./model";

const STATE: Readonly<Record<LaneOwnerNote["state"], { readonly words: string; readonly tone: BadgeTone }>> = Object.freeze({
  waiting: { words: "waiting", tone: "accent" },
  read: { words: "read", tone: "ok" },
  closed_unread: { words: "not read", tone: "neutral" },
});

/** What a lane does with a note it has not read yet, by where the lane stands. */
function waitingWords(lane: string, state: LaneDetail["kernel_state"]): string {
  if (state === "running" || state === "resuming") return `${lane} reads it when its current step ends.`;
  if (state === "awaiting_input") return `${lane} reads it when it goes on after your answer.`;
  if (state === "stopped") return `${lane} stopped before reading it, and reads it when it starts again.`;
  return `${lane} has not read it yet.`;
}

/** Where one note stands, in the owner's words. Pure. */
export function noteStandsText(lane: Pick<LaneDetail, "lane" | "kernel_state" | "wave">, note: LaneOwnerNote): string {
  const l = safe(lane.lane);
  const until = note.state === "read" ? "until it does" : "before then";
  const held = !note.holds_merge ? "" : ` Its PR won't merge on its own ${until}${lane.wave === null ? "" : ", but the wave's PR doesn't wait for it"}.`;
  if (note.state === "waiting") return `${waitingWords(l, lane.kernel_state)}${held}`;
  if (note.state === "closed_unread") return `${l} ended before reading it${note.closed_at === null ? "" : `, at ${timeText(note.closed_at)}`}.`;
  const at = note.read_at === null ? "" : ` at ${timeText(note.read_at)}`;
  return note.holds_merge ? `${l} was handed it${at} and has not reported back yet.${held}` : `${l} was handed it${at}. That does not mean it did what you asked.`;
}

function NoteRow({ lane, note }: { readonly lane: LaneDetail; readonly note: LaneOwnerNote }) {
  const { words, tone } = STATE[note.state];
  return (
    <li className="lanes-note" data-testid="lanes-note" data-state={note.state} data-holds={note.holds_merge ? "true" : undefined}>
      <p className="lanes-note-head">
        <Badge tone={tone}>{words}</Badge>
        <span className="loomwright-quiet">{note.queued_at === null ? "Sent" : `Sent at ${timeText(note.queued_at)}`}</span>
      </p>
      <p className="lanes-note-text">{note.text === null ? <span className="loomwright-quiet">Its words are not on this page: it was not sent from Studio.</span> : safe(note.text.trim())}</p>
      <p className="loomwright-quiet" data-testid="lanes-note-stands">
        {noteStandsText(lane, note)}
      </p>
    </li>
  );
}

/** The lane's notes, newest first: every one that holds the merge and the newest in view, the rest folded. Nothing for a lane with none. */
export function LaneNotes({ lane }: { readonly lane: LaneDetail }) {
  const { notes } = lane;
  if (notes === undefined || (notes !== null && notes.length === 0)) return null;
  const newest = notes === null ? [] : [...notes].sort((a, b) => (b.queued_at ?? "").localeCompare(a.queued_at ?? ""));
  const inView = newest.filter((n, i) => i === 0 || n.holds_merge);
  const earlier = newest.filter((n) => !inView.includes(n));
  return (
    <section className="lanes-section" data-testid="lanes-notes" aria-label={`Your notes to ${safe(lane.lane)}`}>
      <h4 className="lanes-heading">{notes !== null && notes.length === 1 ? "Your note" : "Your notes"}</h4>
      {notes === null ? (
        <p className="loomwright-quiet" data-testid="lanes-notes-unread">
          {`Where your notes to ${safe(lane.lane)} stand can't be read right now. A note it hasn't read still keeps its PR from merging on its own.`}
        </p>
      ) : (
        <ul className="lanes-notes">
          {inView.map((n) => (
            <NoteRow key={n.id} lane={lane} note={n} />
          ))}
        </ul>
      )}
      {earlier.length === 0 ? null : (
        <details className="lanes-more" data-testid="lanes-notes-earlier">
          <summary>{`Earlier notes (${earlier.length})`}</summary>
          <ul className="lanes-notes lanes-more-body">
            {earlier.map((n) => (
              <NoteRow key={n.id} lane={lane} note={n} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
