import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { dropLinesNobodyReads } from "./closed-output";

it("drops what a closed pipe or terminal can't take, and nothing else", () => {
  const stream = new EventEmitter();
  dropLinesNobodyReads([stream as unknown as NodeJS.WriteStream]);
  const fail = (code: string) => () => stream.emit("error", Object.assign(new Error(code), { code }));
  for (const code of ["EPIPE", "EIO"]) expect(fail(code)).not.toThrow();
  for (const code of ["ENOSPC", "EBADF"]) expect(fail(code)).toThrow(code);
});
