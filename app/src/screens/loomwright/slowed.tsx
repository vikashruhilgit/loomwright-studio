// D222, part 3: a lane or a run at work says when the Mac's sleep is why it got little done. The kernel decides when
// (`kernel/src/loomwright/slowed.ts`); this only words it.
import type { Slowed } from "../../api/contract";
import { WORDS } from "../../platform/words";

/** Time asleep in whole minutes: `45 min`, `7 h`, `7 h 17 min`. */
export function asleepText(ms: number): string {
  const min = Math.floor(ms / 60_000);
  const h = Math.floor(min / 60);
  return h === 0 ? `${min} min` : min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`;
}

/** The row's line, or nothing. */
export function SlowedLine({ slowed }: { readonly slowed: Slowed | null | undefined }) {
  if (slowed == null) return null;
  return (
    <p className="lw-slowed" data-testid="loomwright-slowed">
      <strong>Slowed:</strong> {`the ${WORDS.computer} was asleep for ${asleepText(slowed.asleep_ms)} of the last ${asleepText(slowed.of_ms)}.`}
    </p>
  );
}
