// The app-side half of the contract's checks. The kernel-side pin (methods and
// paths against a literal list, and against the routes the kernel serves) is
// `kernel/test/console-contract.test.ts`.
import { describe, expect, it } from "vitest";
import { CONTRACT_ROUTES } from "./contract";

describe("CONTRACT_ROUTES", () => {
  it("lists each route once", () => {
    const keys = CONTRACT_ROUTES.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("holds only GET, POST, PUT and DELETE routes on absolute paths, with `:param` segments", () => {
    for (const route of CONTRACT_ROUTES) {
      expect(["GET", "POST", "PUT", "DELETE"]).toContain(route.method);
      // A static segment is kebab-case; a `:param` may use `_` (the kernel declares `:run_id`).
      expect(route.path).toMatch(/^(\/(:[a-z][a-z0-9_]*|[a-z][a-z0-9-]*))+$/);
    }
  });

  it("holds a PUT only on the memory write, the two Settings auth writes (D42), the away setting's write (D51), the Loomwright cockpit's mode write (lc-1) and its refresh schedule write (lc-2), the run queue's limit (lq1), a project's Manager slot (lq2), its question routing and help hold (lq3), the run provider (lq8), the unattended-update switch (D66), the machine-watch switch (D70), a project's merge-overlap policy (D80), a project's wave PR switch (D99), a gateway channel's text mode (D77), the lane watchdog's setting (D87), D119's lane limit and project merge setting, a project's AI routing Save (D148), D151's project cleanup setting, D161's usage checks, D162's repeat-wake limit, D175's lanes-at-once default, the usage window (D322), D327's choice at a token limit, and Frame's Library (D339)", () => {
    const puts = CONTRACT_ROUTES.filter((r) => r.method === "PUT");
    expect(puts.map((r) => `${r.method} ${r.path} ${r.origin}`)).toEqual([
      "PUT /frame/library/folders/:id d339",
      "PUT /frame/library/place d339",
      "PUT /frame/projects/:id d339",
      "PUT /memory/file p7-item-06",
      "PUT /budget/usage-checks d161",
      "PUT /budget/limits/choice d327",
      "PUT /automate/wake-stop d162",
      "PUT /settings/auth-provider d42",
      "PUT /settings/runs-auth-provider lq8",
      "PUT /settings/notifications d313",
      "PUT /settings/api-key d42",
      "PUT /automate/run-queue/limit lq1",
      "PUT /automate/lane-watchdog d87",
      "PUT /automate/lane-limit d119",
      "PUT /away d51",
      "PUT /loomwright/workspaces/:id/modes lc-1",
      "PUT /loomwright/workspaces/:id/schedule lc-2",
      "PUT /loomwright/workspaces/:id/manager lq2",
      "PUT /loomwright/workspaces/:id/manager/questions lq3",
      "PUT /loomwright/workspaces/:id/manager/help-hold lq3",
      "PUT /loomwright/machine-watch d70",
      "PUT /wright/access d217",
      "PUT /fence d235",
      "PUT /loomwright/plugin-update/unattended d66",
      "PUT /loomwright/workspaces/:id/merge-overlap/policy d80",
      "PUT /loomwright/workspaces/:id/wave-mode d99",
      "PUT /loomwright/workspaces/:id/merge-mode d119",
      "PUT /loomwright/workspaces/:id/cleanup-mode d151",
      "PUT /loomwright/workspaces/:id/risk-paths d172",
      "PUT /loomwright/workspaces/:id/append-files d172",
      "PUT /loomwright/workspaces/:id/lane-default d175",
      "PUT /loomwright/workspaces/:id/item-refresh d193",
      "PUT /loomwright/workspaces/:id/ai-routing d148",
      "PUT /usage-window d322",
      "PUT /health/stuck d303",
      "PUT /power/alerts d222",
      "PUT /power/keep-awake d222",
      "PUT /gateway/telegram/text-mode d77",
    ]);
  });

  it("holds a DELETE only on the owner's skill file delete (D52) and a Library folder's removal (D339)", () => {
    const deletes = CONTRACT_ROUTES.filter((r) => r.method === "DELETE");
    expect(deletes.map((r) => `${r.method} ${r.path} ${r.origin}`)).toEqual(["DELETE /frame/library/folders/:id d339", "DELETE /memory/file d52"]);
  });

  it("is frozen", () => {
    expect(Object.isFrozen(CONTRACT_ROUTES)).toBe(true);
  });
});
