// D104: the app's `cockpitText` gives exactly the kernel's `cockpitLine` words for every (effects, sections) pair. Both
// sides pin the same table, `kernel/test/fixtures/loomwright/cockpit-lines-d104.json`, which the kernel test checks
// `cockpitLine` against. The file is read from disk as text (`process.getBuiltinModule`: the renderer's tsconfig has
// no Node types), as `../menubar/kernel-mirror.test.ts` reads kernel files.
import { describe, expect, it } from "vitest";
import { cockpitText } from "./cockpit-text";

interface NodeFs {
  readFileSync(path: string, encoding: "utf8"): string;
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule("node:fs");
const here = (import.meta as unknown as { dirname: string }).dirname;
const fixture = JSON.parse(nodeFs.readFileSync(`${here}/../../../../kernel/test/fixtures/loomwright/cockpit-lines-d104.json`, "utf8")) as {
  readonly version: string;
  readonly lines: Readonly<Record<string, string>>;
};

describe("the app's cockpit words (D104)", () => {
  it("cockpitText gives exactly the kernel's pinned line for every (effects, sections) pair", () => {
    const pairs: string[] = [];
    for (const effects of ["declared", "pinned", "unread"] as const) {
      for (const sections of ["declared", "pinned", "unchecked"] as const) {
        pairs.push(`${effects}/${sections}`);
        expect(cockpitText(fixture.version, { effects, sections }), `${effects}/${sections}`).toBe(fixture.lines[`${effects}/${sections}`]);
      }
    }
    expect(Object.keys(fixture.lines).sort()).toEqual(pairs.sort());
  });
});
