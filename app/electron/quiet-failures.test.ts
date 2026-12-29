import { expect, it, vi } from "vitest";
import { dropAddressesOfFailures } from "./quiet-failures";

it("drops Electron's line with a page's address, and nothing else", () => {
  const emitWarning = vi.fn();
  const node = { emitWarning } as unknown as Pick<NodeJS.Process, "emitWarning">;
  dropAddressesOfFailures(node);
  node.emitWarning("Failed to load URL: https://tidewater.example/private with error: ERR_FAILED", "electron");
  node.emitWarning(new Error("Failed to load URL: https://tidewater.example/ with error: ERR_FAILED"));
  node.emitWarning("something is old", "DeprecationWarning");
  expect(emitWarning.mock.calls).toEqual([["something is old", "DeprecationWarning"]]);
});
