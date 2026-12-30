// The rules of check-shards.ts. CI runs the script itself, on the real list.
import { describe, expect, it } from "vitest";
import { machines, problems } from "./check-shards";

const tests = (...ids: string[]): Map<string, string> => new Map(ids.map((id) => [id, `e2e/${id[0]}.spec.ts`]));
const FILES = ["e2e/a.spec.ts", "e2e/b.spec.ts"];

describe("every screen test runs on exactly one machine", () => {
  it("says nothing when it does", () => expect(problems(tests("a1", "a2", "b1"), [tests("a1", "a2"), tests("b1")], FILES)).toEqual([]));
  it("names a test that no machine runs", () => expect(problems(tests("a1", "b1"), [tests("a1"), tests()], FILES)).toEqual(["e2e/b.spec.ts: test b1 runs 0 times"]));
  it("names a test that two machines run", () => expect(problems(tests("a1", "b1"), [tests("a1", "b1"), tests("b1")], FILES)).toEqual(["e2e/b.spec.ts: test b1 runs 2 times"]));
  it("names a test that only a machine knows", () => expect(problems(tests("a1", "b1"), [tests("a1", "b1", "b2")], FILES)).toEqual(["e2e/b.spec.ts: test b2 runs 1 times and is not in the full list"]));
  it("names a spec file that the full list leaves out", () => expect(problems(tests("a1"), [tests("a1")], FILES)).toEqual(["e2e/b.spec.ts: no test of it is in the full list"]));
  it("refuses an empty list", () => expect(problems(tests(), [tests()], [])).toEqual(["there are no tests"]));
});

describe("the machines in ci.yml", () => {
  const workflow = (shards: string, run = "npm run e2e -- --shard=${{ matrix.shard }}/${{ strategy.job-total }} --reporter=list"): string => `      matrix:\n        shard: ${shards}\n          xvfb-run ${run}\n`;
  it("are read", () => expect(machines(workflow("[1, 2, 3]"))).toEqual([1, 2, 3]));
  it("count up from 1, with none left out", () => {
    for (const shards of ["[1, 3]", "[0, 1]", "[]", "[1, 1]"]) expect(() => machines(workflow(shards))).toThrow("counts up from 1");
  });
  it("each run their own part", () => expect(() => machines(workflow("[1, 2]", "npm run e2e -- --shard=${{ matrix.shard }}/3"))).toThrow("its own shard"));
});
