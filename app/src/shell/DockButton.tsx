// One icon of the bottom bar (`Dock.tsx`), its words on hover, with a count when something is open.
import type { ReactNode } from "react";
import { Glyph } from "../components/Glyph";

export function DockButton({ tip, label, disabled, onClick, icon, badge, badgeTone }: { readonly tip: string; readonly label: string; readonly disabled?: boolean; readonly onClick: () => void; readonly icon: ReactNode; readonly badge?: number; readonly badgeTone?: "attention" | "danger" }) {
  return (
    <button type="button" className={badge === undefined ? "dock-btn" : "dock-btn dock-btn-badge"} data-tip={tip} aria-label={label} disabled={disabled} onClick={onClick}>
      <Glyph className="dock-glyph">{icon}</Glyph>
      {badge === undefined ? null : <span className="dock-badge" data-tone={badgeTone}>{badge}</span>}
    </button>
  );
}
