// @vitest-environment jsdom
// D143: PickField's "Other…" typed field. It opens for a value the list doesn't hold and closes when a listed value
// arrives from outside (a reset, a refill), but never under the owner's own typing or right after they pick Other….
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { OTHER, PickField } from "./pickers";

afterEach(cleanup);

const OPTIONS = [
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet" },
];

let setFromOutside: (v: string) => void = () => undefined;

function Harness({ start }: { readonly start: string }) {
  const [value, setValue] = useState(start);
  setFromOutside = setValue;
  return <PickField label="Model" value={value} onChange={setValue} options={OPTIONS} blank="Pick a model" testId="pick" />;
}

const typed = () => screen.queryByTestId("pick-other") as HTMLInputElement | null;

describe("PickField's Other… field", () => {
  it("a value set from outside opens it when unlisted and closes it when listed", () => {
    render(<Harness start="opus" />);
    expect(typed()).toBeNull();
    act(() => setFromOutside("claude-custom-1"));
    expect(typed()?.value).toBe("claude-custom-1");
    act(() => setFromOutside("sonnet"));
    expect(typed()).toBeNull();
    expect((screen.getByTestId("pick") as HTMLSelectElement).value).toBe("sonnet");
  });

  it("stays open after picking Other… and while the owner types, even through a listed value", () => {
    render(<Harness start="opus" />);
    fireEvent.change(screen.getByTestId("pick"), { target: { value: OTHER } });
    expect(typed()?.value).toBe("");
    fireEvent.change(typed() as HTMLInputElement, { target: { value: "opus" } });
    expect(typed()?.value).toBe("opus");
    fireEvent.change(typed() as HTMLInputElement, { target: { value: "opus-x" } });
    expect(typed()?.value).toBe("opus-x");
  });
});
