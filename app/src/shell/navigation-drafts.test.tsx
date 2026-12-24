// @vitest-environment jsdom
// A draft redraws its own screen at once, also when the key is pressed before the store's subscription is live (D191).
import { cleanup, render, screen } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, expect, it } from "vitest";
import { useDraft } from "./navigation";

afterEach(cleanup);

it("shows what was typed before the screen's first effects ran", () => {
  function Field() {
    const [text, setText] = useDraft("early", "");
    // A layout effect runs before the subscription (a passive effect), as a very early key press does.
    useLayoutEffect(() => setText("typed"), [setText]);
    return <output>{text}</output>;
  }
  render(<Field />);
  expect(screen.getByRole("status").textContent).toBe("typed");
});
