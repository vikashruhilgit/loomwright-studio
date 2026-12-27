// One classic dial (D227): the scale with its limits written on it, a needle, and the measured number under it. The
// needle turns once when a new value arrives (a CSS transition, none under reduced motion); nothing runs between
// readings. An old reading keeps its number on a grey dial with an outlined needle; a missing one has neither.
import { type GaugeView, angleOf, gaugeText } from "./gauge-model";

const CX = 84;
const CY = 80;

const point = (r: number, deg: number): string => {
  const t = (deg * Math.PI) / 180;
  return `${(CX + r * Math.sin(t)).toFixed(1)} ${(CY - r * Math.cos(t)).toFixed(1)}`;
};
const arc = (r: number, from: number, to: number): string => `M${point(r, from)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${point(r, to)}`;

const FACE = `${arc(59, -128, 128)}Z`;
/** A zone's stroke, thicker as it gets worse, so the zones differ without their colour. */
const WIDTH = { none: 4, ok: 5, attention: 8, danger: 10 } as const;
/** The gap left between two zones, in degrees each side. */
const GAP = 1.6;

export function Gauge({ gauge, words, old, testId }: { readonly gauge: GaugeView; readonly words: string; readonly old: string | null; readonly testId: string }) {
  const { value, max, zones, marks } = gauge;
  const text = gaugeText(gauge, words, old);
  const state = value === null ? "none" : old === null ? "now" : "old";
  const role = value === null ? { role: "img", "aria-label": text } : { role: "meter", "aria-label": gauge.label, "aria-valuemin": 0, "aria-valuemax": max, "aria-valuenow": Math.min(value, max), "aria-valuetext": text };
  return (
    <svg className="health-gauge" viewBox="0 0 168 147" data-state={state} data-testid={testId} {...role}>
      <path className="health-gauge-face" d={FACE} />
      {zones.map((z, i) => {
        const w = WIDTH[z.zone];
        return <path key={z.from} className="health-gauge-zone" data-zone={z.zone} strokeWidth={w} d={arc(56 - w / 2, angleOf(z.from, max) + (i === 0 ? 0 : GAP), angleOf(z.to, max) - (i === zones.length - 1 ? 0 : GAP))} />;
      })}
      {marks.map((m) => {
        const deg = angleOf(m.at, max);
        const [x, y] = point(70, deg).split(" ");
        return (
          <g key={m.at}>
            {zones.length > 1 ? null : <path className="health-gauge-tick" d={`M${point(48, deg)}L${point(56, deg)}`} />}
            <text className="health-gauge-mark" x={x} y={Number(y) + 4}>
              {m.text}
            </text>
          </g>
        );
      })}
      {value === null ? (
        <text className="health-gauge-missing" x={CX} y={84}>
          No reading
        </text>
      ) : (
        <>
          <g className="health-gauge-needle" style={{ transform: `rotate(${angleOf(value, max).toFixed(1)}deg)` }}>
            <path d="M81.2 80L83.3 37h1.4L86.8 80z" />
          </g>
          <circle className="health-gauge-hub" cx={CX} cy={CY} r="5" />
          <text className="health-gauge-number" x={CX} y={127}>
            {gauge.number}
            {gauge.unit === null ? null : <tspan className="health-gauge-unit">{` ${gauge.unit}`}</tspan>}
          </text>
          <text className="health-gauge-of" x={CX} y={143}>
            {gauge.of}
          </text>
        </>
      )}
    </svg>
  );
}

