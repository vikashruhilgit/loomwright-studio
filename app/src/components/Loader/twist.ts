// The small loader's drawing: the logo's ribbon (a loop with three half twists) while its twist travels once round.
// Every frame sits side by side in one path, so the app moves one finished picture and never redraws it.
// Same curve as the mark (scripts/ribbon_geometry.py), flattened for 14 to 16 pixels.

/** Frames in one turn. At `TURN_MS` that is 16 redraws a second, which is what the loader costs. */
export const TWIST_FRAMES = 24;
export const TURN_MS = 1500;
/** Each frame's square, in the drawing's own units. */
export const TWIST_BOX = 24;

const POINTS = 80;
const HALF_WIDTH = 0.27;
const SIZE = 8.3;
const LOBE = 0.22;

function point(t: number, travelled: number, frame: number): string {
  const cx = Math.sin(t) - LOBE * Math.sin(2 * t);
  const cy = -(Math.cos(t) + LOBE * Math.cos(2 * t));
  const dx = Math.cos(t) - 2 * LOBE * Math.cos(2 * t);
  const dy = Math.sin(t) + 2 * LOBE * Math.sin(2 * t);
  const length = Math.hypot(dx, dy) || 1;
  const w = HALF_WIDTH * Math.cos(1.5 * t + travelled);
  const x = frame * TWIST_BOX + 12 + SIZE * (cx + (dy / length) * w);
  const y = 13.1 + SIZE * (cy - (dx / length) * w);
  return `${x.toFixed(1)} ${y.toFixed(1)}`;
}

/** One edge runs twice round before it meets itself, so a single closed line draws the whole ribbon. */
function frame(i: number): string {
  const travelled = (-i / TWIST_FRAMES) * Math.PI;
  const points = Array.from({ length: POINTS }, (_, p) => point((p / POINTS) * 4 * Math.PI, travelled, i));
  return `M${points.join("L")}Z`;
}

export const TWIST_PATH = Array.from({ length: TWIST_FRAMES }, (_, i) => frame(i)).join("");
