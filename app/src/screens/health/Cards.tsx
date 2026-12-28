// What System health's cards are made of: a label with About beside it, the answer, and the quiet lines under it. The
// Mac's page (`./HealthScreen.tsx`) and the Windows one (`./PcMachine.tsx`) draw with the same ones.
import { type ReactNode, useId } from "react";
import { useKept } from "../../shell/navigation";

/** The About button beside a card's label (D139: the same toggle as a Loomwright setting's). */
export function AboutToggle({ open, controls, onToggle, title, testId }: { readonly open: boolean; readonly controls: string; readonly onToggle: () => void; readonly title?: string; readonly testId: string }) {
  return (
    <button type="button" className="health-about-toggle" aria-expanded={open} aria-controls={controls} title={title} onClick={onToggle} data-testid={testId}>
      <svg className="health-about-glyph" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M12 11v5M12 8h.01" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      About
    </button>
  );
}

/** One card: its label with About beside it (when it has one), the answer, then whatever explains it. */
export function Stat({ label, value, about, testId, children }: { readonly label: string; readonly value: string; readonly about?: { readonly key: string; readonly testId: string; readonly lines: readonly string[] }; readonly testId: string; readonly children?: ReactNode }) {
  const [open, setOpen] = useKept(about?.key ?? `health:${testId}`, false);
  const aboutId = useId();
  return (
    <div className="health-stat" data-testid={testId}>
      <div className="health-stat-head">
        <p className="health-label">{label}</p>
        {about === undefined ? null : <AboutToggle open={open} controls={aboutId} onToggle={() => setOpen((o) => !o)} testId={about.testId} />}
      </div>
      <p className="health-value">{value}</p>
      {children}
      {about === undefined ? null : (
        <div id={aboutId} className="health-stat-about" hidden={!open}>
          {about.lines.map((line) => (
            <p key={line} className="health-text">
              {line}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** One dial with its words beside it (D227): the label with About, the answer, then the quiet lines. */
export function DialCard({ label, value, about, testId, dial, children }: { readonly label: string; readonly value: string; readonly about: { readonly key: string; readonly testId: string; readonly lines: readonly string[] }; readonly testId: string; readonly dial: ReactNode; readonly children?: ReactNode }) {
  const [open, setOpen] = useKept(about.key, false);
  const aboutId = useId();
  return (
    <div className="health-stat health-dial" data-testid={testId}>
      {dial}
      <div className="health-dial-words">
        <div className="health-stat-head">
          <p className="health-label">{label}</p>
          <AboutToggle open={open} controls={aboutId} onToggle={() => setOpen((o) => !o)} testId={about.testId} />
        </div>
        <p className="health-dial-value">{value}</p>
        {children}
      </div>
      <div id={aboutId} className="health-stat-about" hidden={!open}>
        {about.lines.map((line) => (
          <p key={line} className="health-text">
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}

/** Beside an old reading's grey dial: its age, and that a newer one is not here yet. */
export function OldLine({ old }: { readonly old: string }) {
  return (
    <p className="health-detail">
      <strong className="health-old">{`Read ${old} ago.`}</strong> Studio has no newer reading yet. It will try again.
    </p>
  );
}
