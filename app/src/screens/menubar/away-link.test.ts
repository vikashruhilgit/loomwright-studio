// The away setting's ask (D51, AC5's link half, AC9): a `kernel:away` notification opens `#/settings/away`, where the away
// control shows the pause time and Keep running. Every other `kernel:<reason>` still stays where it is, and a source
// that only looks like it opens nothing new. The kernel's writer is `kernel/src/console/away.ts`
// (`AWAY_NOTIFICATION_SOURCE`); agents can post only `agent:<name>` sources (`./kernel-mirror.test.ts`).
import { describe, expect, it } from "vitest";
import type { ApiResult } from "../../api/contract";
import { AWAY_HASH, AWAY_SOURCE, linkTarget } from "./links";

// The kernel's file is read from disk (`process.getBuiltinModule`: the renderer's tsconfig has no Node types), as in
// `./kernel-mirror.test.ts`.
interface NodeFs {
  readFileSync(path: string, encoding: "utf8"): string;
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule("node:fs");
const here = (import.meta as unknown as { dirname: string }).dirname;

const answer = (body: unknown): ApiResult<unknown> => ({ ok: true, status: 200, body });
const from = (source: string) => linkTarget(answer({ notification: { id: 9, source, title: "Scheduled work will pause while you are away", body: "x" } }));

describe("the kernel:away link", () => {
  it("opens #/settings/away", () => {
    expect(AWAY_SOURCE).toBe("kernel:away");
    expect(AWAY_HASH).toBe("#/settings/away");
    expect(from("kernel:away")).toEqual({ kind: "open", hash: "#/settings/away" });
  });

  it("matches the kernel's own source constant", () => {
    const away = nodeFs.readFileSync(`${here}/../../../../kernel/src/console/away.ts`, "utf8");
    expect(away).toContain(`export const AWAY_NOTIFICATION_SOURCE = "${AWAY_SOURCE}";`);
  });

  it("is that exact source only: every other kernel:<reason> still stays, and a look-alike is not it", () => {
    for (const source of ["kernel:service", "kernel:cap", "kernel:aways", "kernel:away:1", "kernel:awa"]) expect(from(source), source).toEqual({ kind: "stay" });
    for (const source of ["Kernel:away", " kernel:away", "kernel:away "]) expect(from(source), JSON.stringify(source)).not.toEqual({ kind: "open", hash: "#/settings/away" });
    expect(from("agent:away")).toEqual({ kind: "open", hash: "#/chat/away" });
  });

  it("a failed read of the notification still opens nothing", () => {
    expect(linkTarget(undefined)).toEqual({ kind: "nothing" });
    expect(linkTarget({ ok: false, status: 404, body: { error: "not_found" } })).toEqual({ kind: "nothing" });
  });
});
