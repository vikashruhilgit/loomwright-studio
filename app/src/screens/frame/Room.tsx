// The room a still or a film starts in (D341), to the "Before a still" and "Name a film or series" drawings: no form, and
// what is chosen is what hangs there. Its colours are the idea's own, or a blurred example's, never a picture that isn't yet.
import type { CSSProperties, ReactNode } from "react";
import { navigate } from "../chat/model";
import { FRAME_HASH } from "./useHash";

export function Room({ colours, behind, aside, children, testId }: { readonly colours?: readonly string[]; readonly behind?: string; readonly aside?: ReactNode; readonly children: ReactNode; readonly testId: string }) {
  const [a, b, c] = colours ?? [];
  return (
    <div className="frame-room" data-testid={testId}>
      <div className="frame-sky" aria-hidden="true" style={a === undefined || b === undefined || c === undefined ? undefined : ({ "--frame-a": a, "--frame-b": b, "--frame-c": c } as CSSProperties)}>
        {behind === undefined ? null : <img src={behind} alt="" />}
      </div>
      <header>
        <button type="button" onClick={() => navigate(FRAME_HASH)}>
          ‹ Frame
        </button>
        <span />
        {aside}
      </header>
      {children}
    </div>
  );
}

const sides = (shape: string): readonly [number, number] => {
  const [w = 1, h = 1] = shape.split(":").map(Number);
  return [w, h];
};
export const ratioOf = (shape: string): number => sides(shape)[0] / sides(shape)[1];

/** The glass frames, in the shape and number chosen. */
export function Wall({ shape, number, children }: { readonly shape: string; readonly number: number; readonly children?: (i: number) => ReactNode }) {
  const ratio = ratioOf(shape);
  const columns = ratio < 1 ? number : Math.min(2, number);
  return (
    <div className="frame-hung">
      <div className="frame-space">
        <div data-testid="frame-wall" style={{ "--frame-cols": columns, "--frame-rows": Math.ceil(number / columns), "--frame-ratio": ratio } as CSSProperties}>
          {Array.from({ length: number }, (_, i) => (
            <div key={i} className="frame-pane" style={{ "--frame-i": i } as CSSProperties}>
              {children?.(i)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
