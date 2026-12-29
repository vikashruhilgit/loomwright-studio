// The header of a card that waits on the owner: its number in Approvals, next to what the card asks, then "Waiting on
// you" at the end while it does. One place, so a number reads the same on every card. A card with no number there shows none.
import type { ReactNode } from "react";
import "./EventCard.css";

/** How a card's number is written wherever the owner reads it: "Card 394". */
export const cardName = (id: number | string): string => `Card ${id}`;

/** "Card 394 · <what it is>", for a card's accessible name and for one-line places; the words alone when it has no number. */
export const cardTitle = (id: number | string | undefined, what: string): string => (id === undefined ? what : `${cardName(id)} · ${what}`);

export function CardHeader({ id, title, icon, settled = false }: { readonly id: number | string | undefined; readonly title: string | undefined; readonly icon?: ReactNode; readonly settled?: boolean }) {
  return (
    <div className="eventcard-approval-header">
      {icon}
      <span className="card-header-title">
        {id === undefined ? null : <span className="card-header-number">{cardName(id)}</span>}
        {id === undefined || title === undefined ? null : " · "}
        {title}
      </span>
      {settled ? null : <span className="card-header-state">Waiting on you</span>}
    </div>
  );
}
