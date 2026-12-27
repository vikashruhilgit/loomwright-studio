// D222, part 4: the strip on the Lanes and Runs pages and in System health. It says one thing, the most pressing the
// owner has not closed, and goes by itself once the kernel no longer says it.
import { type ReactNode, useState } from "react";
import type { PowerWarning, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { stripText } from "./model";
import { usePower } from "./usePower";
import "./power.css";

/** What the owner closed, on every page, until Studio is opened again. Each key is one event, so the next one shows. */
const closed = new Set<string>();

const GLYPHS: Readonly<Record<PowerWarning["kind"], ReactNode>> = {
  unplugged: <path d="M7 2.5v4M13 2.5v4M4.5 6.5h11v3a5.5 5.5 0 0 1-11 0zM10 15v2.5" />,
  low: (
    <>
      <rect x="2" y="6" width="14" height="8" rx="2" />
      <path d="M18 9v2M5 9v2" />
    </>
  ),
  slept: <path d="M16.5 12.2A7 7 0 0 1 7.8 3.5a7 7 0 1 0 8.7 8.7z" />,
};

export function PowerStrip({ api }: { readonly api: StudioBridge }) {
  const view = usePower(api).read.lastOk?.power;
  const [, redraw] = useState(0);
  const power = view?.power;
  const warning = view?.warnings?.find((w) => !closed.has(w.key));
  if (power == null || warning === undefined) return null;
  const { title, text, close } = stripText(warning, power);
  return (
    <section className="power-strip" aria-label="Power" data-testid="power-strip" data-kind={warning.kind}>
      <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {GLYPHS[warning.kind]}
      </svg>
      <div>
        <p>
          <strong>{title}</strong>
        </p>
        <p>{text}</p>
      </div>
      {close === null ? null : (
        <Button
          size="row"
          variant="ghost"
          onClick={() => {
            closed.add(warning.key);
            redraw((n) => n + 1);
          }}
          data-testid="power-strip-close"
        >
          {close}
        </Button>
      )}
    </section>
  );
}
