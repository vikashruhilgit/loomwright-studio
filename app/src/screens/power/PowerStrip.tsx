// D222, parts 4 and 5: the strip on the Lanes and Runs pages and in System health. It says one thing, the most pressing
// the owner has not closed, and goes by itself once the kernel no longer says it. With nothing to warn of, it is where the
// kernel's offer to keep the Mac awake shows, once per run.
import { type ReactNode, useState } from "react";
import type { PowerWarning, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { stripText } from "./model";
import { type KeepAwakeControl, useKeepAwake } from "./useKeepAwake";
import { usePower } from "./usePower";
import "./power.css";
import { WORDS } from "../../platform/words";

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

const Glyph = ({ kind }: { readonly kind: PowerWarning["kind"] }) => (
  <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {GLYPHS[kind]}
  </svg>
);

/** Shown while the choice is off; either answer settles it for the runs at work. */
function Offer({ control }: { readonly control: KeepAwakeControl }) {
  return (
    <section className="power-strip" aria-label="Keep awake" data-testid="keep-awake-offer" data-kind="offer">
      <Glyph kind="slept" />
      <div>
        <p>
          <strong>Keep this {WORDS.computer} awake while a run is working?</strong>
        </p>
        <p>If you step away, it may go to sleep and the run stops moving. The lid must stay open.</p>
        {control.problem === null ? null : (
          <p className="power-strip-problem" role="alert">
            {control.problem}
          </p>
        )}
      </div>
      <div className="power-strip-acts">
        <Button size="row" variant="primary" onClick={() => control.change({ choice: "run" })}>
          Keep it awake
        </Button>
        <Button size="row" variant="ghost" onClick={() => control.change({ offer: "declined" })}>
          No thanks
        </Button>
      </div>
    </section>
  );
}

export function PowerStrip({ api }: { readonly api: StudioBridge }) {
  const polled = usePower(api);
  const keepAwake = useKeepAwake(api, polled);
  const body = polled.read.lastOk;
  const view = body?.power;
  const [, redraw] = useState(0);
  const power = view?.power;
  const warning = view?.warnings?.find((w) => !closed.has(w.key));
  if (power == null || warning === undefined) return keepAwake.keep?.offer === true ? <Offer control={keepAwake} /> : null;
  const kept = view?.run_working === false && keepAwake.keep !== undefined && body !== undefined ? { on_battery: keepAwake.keep.on_battery, low_percent: body.alerts.low_percent } : null;
  const { title, text, close } = stripText(warning, power, kept);
  return (
    <section className="power-strip" aria-label="Power" data-testid="power-strip" data-kind={warning.kind}>
      <Glyph kind={warning.kind} />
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
