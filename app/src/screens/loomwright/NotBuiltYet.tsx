// The one line every Loomwright cockpit area shows until lc-3 builds it (lc-1's screen skeleton).

export interface NotBuiltYetProps {
  /** The area's id; the test id is `loomwright-<id>`. */
  readonly id: string;
  /** The area's name, as the tab strip shows it. */
  readonly name: string;
}

/** "<name> is not built yet.", one line. */
export function NotBuiltYet({ id, name }: NotBuiltYetProps) {
  return (
    <p className="loomwright-not-built" data-testid={`loomwright-${id}`}>
      {name} is not built yet.
    </p>
  );
}
