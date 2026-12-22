// D118's lane fill record, as Loomwright's `lane-status --json` writes it (`fill`): running K of N lanes, and why each other
// slot runs none. A leaf module, so the Lanes page (`./lane-page.ts`) and the workspace lanes read (`./lane-view.ts`, which
// the plan rows of the Automate runs tab read, D170) parse it alike. Every value is Loomwright text: bounded, one line,
// shown as data, never followed.
import { isLaneName } from "./lanes.js";

/** D118: one slot of Loomwright's last lane fill (`lane-status --json` `fill.slots[]`) that runs no lane. */
export interface LaneFillSlot {
  readonly slot: number;
  /** Loomwright's kind (`hold`, `owner_card`, `closing`, `same_files`, …), shown only as Loomwright words it. */
  readonly kind: string;
  readonly text: string;
  readonly fixable: boolean;
  readonly fix: string | null;
  readonly item: string | null;
  readonly lane: string | null;
}

/** D118: Loomwright's last lane fill: running K of N lanes, and why each other slot runs none. */
export interface LaneFill {
  readonly at: string | null;
  readonly running: number;
  readonly max: number;
  readonly slots: readonly LaneFillSlot[];
}

/** Text from Loomwright, one line, bounded; `-`, empty or not a string reads `null`. */
function text(value: unknown, max = 300): string | null {
  if (typeof value !== "string") return null;
  const t = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t === "" || t === "-" ? null : t.slice(0, max);
}

const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const intOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

/**
 * D118: `lane-status --json`'s `fill` (Loomwright's `lane-fill --write` record, schema_version 1), checked; `null` for
 * anything else, so no K of N and no reason Loomwright did not give is shown. Its words are data. Pure.
 */
export function laneFillOf(v: unknown): LaneFill | null {
  const f = rec(v);
  if (f.schema_version !== 1 || !Array.isArray(f.slots)) return null;
  const running = intOrNull(f.running);
  const max = intOrNull(f.max);
  if (running === null || max === null || max === 0) return null;
  const slots: LaneFillSlot[] = [];
  for (const raw of (f.slots as unknown[]).slice(0, 20)) {
    const o = rec(raw);
    const slot = intOrNull(o.slot);
    const kind = text(o.kind, 40);
    const said = text(o.text, 300);
    if (slot === null || kind === null || said === null) continue;
    slots.push({ slot, kind, text: said, fixable: o.fixable === true, fix: text(o.fix, 300), item: text(o.item, 200), lane: isLaneName(o.lane) ? o.lane : null });
  }
  return { at: text(f.at, 40), running, max, slots };
}
