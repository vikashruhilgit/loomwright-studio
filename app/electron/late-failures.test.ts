import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { prependOnceListener: vi.fn() } }));
import { endDespiteLateFailures } from "./late-failures";

it("lets an error show until Studio has quit, and from then on only names its kind", () => {
  const [app, node, log] = [new EventEmitter(), new EventEmitter(), vi.fn()];
  endDespiteLateFailures(app, node as unknown as NodeJS.Process, log);
  // No listener of Studio's: that is what makes Electron show its box.
  expect(node.listenerCount("uncaughtException")).toBe(0);
  app.emit("quit");
  const late = (err: unknown): void => void node.emit("uncaughtException", err);
  late(Object.assign(new RangeError("https://tidewater.example/private"), { code: "ERR_OUT_OF_RANGE" }));
  late(new TypeError("https://tidewater.example/private"));
  late(undefined);
  expect(log.mock.calls.flat()).toEqual(["ERR_OUT_OF_RANGE", "TypeError", "undefined"].map((kind) => `loomwright-studio: an error after quitting (${kind})`));
});
