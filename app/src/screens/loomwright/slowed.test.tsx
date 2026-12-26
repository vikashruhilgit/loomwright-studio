// @vitest-environment jsdom
// D222, part 3: the line a lane or a run at work shows when the Mac's sleep is why it got little done.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SlowedLine, asleepText } from "./slowed";

afterEach(cleanup);

const MIN = 60_000;

describe("SlowedLine", () => {
  it("says how long the Mac was asleep, in the approved words", () => {
    render(<SlowedLine slowed={{ asleep_ms: 437 * MIN, of_ms: 465 * MIN }} />);
    expect(screen.getByTestId("loomwright-slowed").textContent).toBe("Slowed: the Mac was asleep for 7 h 17 min of the last 7 h 45 min.");
  });

  it("shows nothing for a row the sleep did not slow, or from an older kernel", () => {
    const { container } = render(
      <>
        <SlowedLine slowed={null} />
        <SlowedLine slowed={undefined} />
      </>,
    );
    expect(container.childElementCount).toBe(0);
  });
});

it("asleepText: whole minutes, no zero part", () => {
  expect([10 * MIN + 59_000, 420 * MIN, 437 * MIN].map(asleepText)).toEqual(["10 min", "7 h", "7 h 17 min"]);
});
