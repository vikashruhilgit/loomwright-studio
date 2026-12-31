import { join } from "node:path";
import { expect, it } from "vitest";
import { loadNative, nativeFile } from "./floating-native";

const HANDLE = Buffer.alloc(8);
const part = (exports: unknown) => loadNative("x", (module) => void (module.exports = exports));

it("asks each thing by its number", () => {
  const asked: unknown[] = [];
  const native = part((what: number, handle?: Buffer) => (asked.push([what, handle === HANDLE]), true));
  expect([native?.quiet(HANDLE), native?.keys(HANDLE, true), native?.keys(HANDLE, false)]).toEqual([true, true, true]);
  expect(asked).toEqual([[0, false], [1, true], [2, true], [3, true]]);
});

it("is not there when the file is missing, is something else, or this macOS doesn't know it", () => {
  expect(loadNative("/nowhere/floating-window.node")).toBeUndefined();
  expect(part({})).toBeUndefined();
  expect(part(() => false)).toBeUndefined();
});

it("is read from the app itself, never from another folder", () => {
  expect(nativeFile(true, "/A.app/Contents/Resources", "/elsewhere")).toBe(join("/A.app/Contents/Resources", "floating-window", "floating-window.node"));
  expect(nativeFile(false, "/r", "/repo/app")).toBe(join("/repo/app", "dist-floating-window", "floating-window.node"));
});
