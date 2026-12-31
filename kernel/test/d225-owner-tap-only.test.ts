// D225: Loomwright's `config-approve` records changed setup files as approved. Only the owner's press on the card that
// shows those changes may start it, so the cockpit's generic runner never does: not on the owner's plain Run, not for a
// signal, Wright or a session, and not from an Ask card that was waiting when Loomwright declared it.
//
// The entry below is copied from Loomwright's `capabilities.json` (branch combine/setup-approve-and-test-fix, c0f7ba0f).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decideApproval } from "../src/approvals/store.js";
import { cockpitActionsOf, forcedManualReason, getCockpitRun, setCockpitMode, settleCockpitApproval, startCockpitAction } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, LoomwrightActionStarter } from "../src/loomwright/actions.js";
import { resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { diffCockpitSections } from "../src/loomwright/cockpit-updates.js";
import { parseLoomwrightContract } from "../src/loomwright/contract.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-27T10:00:00.000Z");
const WS = 7;
const REVIEW_ID = "a".repeat(64);
const CONFIG_APPROVE = {
  args: ["approve", "--confirm", "--owner-host", "studio", "--expect", "<review_id>"],
  effect: "local-write",
  manual_only: true,
  name: "config-approve",
  needs_input: ["review_id"],
  never_from_host: true,
  owner_tap_only: true,
  refuses: "refuses inside a Claude session or under one",
  report: null,
  script: "scripts/config-integrity.sh",
};
const SIGNAL = { id: "setup-changed", report: "r", field: "/n", op: "gt", value: 0, severity: "attention", resolve: { action: "config-approve", args: [] } };

let tmp: string;
let install: string;
let store: Store;
let ran: ReturnType<typeof vi.fn>;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d225-"));
  install = join(tmp, "loomwright");
  mkdirSync(join(tmp, "project"));
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "config-integrity.sh"), "#!/bin/bash\n");
  store = new Store({ dataDir: join(tmp, "data") });
  ran = vi.fn(async () => "approved");
});
afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const contractText = (action: Record<string, unknown>): string =>
  JSON.stringify({ plugin_name: "loomwright", plugin_version: "19.4.0", contract_schema_version: 1, agents: [], commands: [], skills: [], result_schemas: [], hooks: [], actions: [action], signals: [SIGNAL] });

function contractOf(action: Record<string, unknown>): ResolvedCockpitContract {
  return resolveCockpitContract(parseLoomwrightContract(contractText(action), install, { warn: () => undefined }));
}

function depsOf(contract: () => ResolvedCockpitContract): CockpitActionDeps {
  return {
    store,
    now: () => T0,
    targetOf: () => ({ workspace: { id: WS, path: join(tmp, "project") }, installPath: install, contract: contract() }),
    sessions: fakeEventSessions({ firstId: 100, result: "x" }).sessions,
    wrightSettings: () => undefined,
    killSwitchEngaged: () => false,
    guardedRunner: ran as unknown as NonNullable<CockpitActionDeps["guardedRunner"]>,
  };
}

const without = (...keys: string[]): Record<string, unknown> => Object.fromEntries(Object.entries(CONFIG_APPROVE).filter(([k]) => !keys.includes(k)));

describe("the generic runner never starts an action only the owner's card may start", () => {
  const shapes: readonly [string, Record<string, unknown>][] = [
    ["as Loomwright declares it", CONFIG_APPROVE],
    ["with owner_tap_only alone", without("manual_only", "never_from_host")],
    ["with manual_only and never_from_host (a contract without the new flag)", without("owner_tap_only")],
    ["with an owner_tap_only of the wrong type", { ...without("never_from_host"), owner_tap_only: "yes" }],
  ];
  for (const [what, action] of shapes) {
    for (const mode of ["manual", "ask", "auto"] as const) {
      it(`${what}, stored mode ${mode}: owner, Wright and a signal all start nothing`, async () => {
        const contract = contractOf(action);
        expect(setCockpitMode(store, contract, WS, { action: "config-approve", mode }, T0).ok).toBe(true);
        for (const startedBy of ["owner", "wright", "signal"] as LoomwrightActionStarter[]) {
          const r = await startCockpitAction(depsOf(() => contract), {
            workspaceId: WS,
            action: "config-approve",
            startedBy,
            input: { review_id: REVIEW_ID },
            ...(startedBy === "signal" ? { signal: { id: SIGNAL.id, fingerprint: "f" } } : {}),
          });
          if (r.ok && r.run !== null) await r.done;
          expect(r, startedBy).toMatchObject({ ok: true, mode: "manual", run: null, forced_manual: "never_from_host" });
        }
        expect(ran).not.toHaveBeenCalled();
        expect(store.prepare("SELECT count(*) FROM loomwright_action_runs").pluck().get()).toBe(0);
        expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
      });
    }
  }

  it("config-revoke, as Loomwright 19.6.0 lists it, is started by nobody here either (D334)", async () => {
    const contract = contractOf({ ...CONFIG_APPROVE, name: "config-revoke", args: ["revoke", "--confirm", "--owner-host", "studio"], needs_input: [] });
    for (const startedBy of ["owner", "wright"] as const) {
      const r = await startCockpitAction(depsOf(() => contract), { workspaceId: WS, action: "config-revoke", startedBy, input: {} });
      expect(r, startedBy).toMatchObject({ ok: true, run: null, forced_manual: "never_from_host" });
      expect(JSON.stringify(r)).toContain("only the owner's press on Turn off");
    }
    expect(ran).not.toHaveBeenCalled();
  });

  it("an Ask card opened before Loomwright declared it so is refused when approved, and nothing runs", async () => {
    let contract = contractOf({ ...without("manual_only", "never_from_host", "owner_tap_only") });
    const deps = depsOf(() => contract);
    setCockpitMode(store, contract, WS, { action: "config-approve", mode: "ask" }, T0);
    const r = await startCockpitAction(deps, { workspaceId: WS, action: "config-approve", startedBy: "owner", input: { review_id: REVIEW_ID } });
    if (!r.ok || r.run === null) throw new Error(JSON.stringify(r));
    contract = contractOf(CONFIG_APPROVE);
    decideApproval(store, { id: r.run.approval_id as number, decision: "once", by: "owner" }, T0);
    const settled = await settleCockpitApproval(deps, r.run.id);
    await settled?.done;
    expect(getCockpitRun(store, r.run.id)).toMatchObject({ status: "refused" });
    expect(ran).not.toHaveBeenCalled();
  });
});

describe("other actions keep what they did", () => {
  it("manual_only alone still runs on the owner's own Run", async () => {
    const contract = contractOf(without("never_from_host", "owner_tap_only"));
    const r = await startCockpitAction(depsOf(() => contract), { workspaceId: WS, action: "config-approve", startedBy: "owner", input: { review_id: REVIEW_ID } });
    if (!r.ok || r.run === null) throw new Error(JSON.stringify(r));
    expect(await r.done).toMatchObject({ status: "done" });
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it("a contract without the flag has no owner_tap_only, and an update that adds it names the field", () => {
    const old = contractOf(without("owner_tap_only"));
    expect(old.actions[0]).toMatchObject({ manual_only: true, never_from_host: true });
    expect(old.actions[0]).not.toHaveProperty("owner_tap_only");
    expect(forcedManualReason(cockpitActionsOf(contractOf(without("never_from_host", "owner_tap_only")))[0]!)).toBe("manual_only");
    const diff = diffCockpitSections(contractText(without("owner_tap_only")), contractText(CONFIG_APPROVE), { from: install, to: install });
    expect(diff.changed).toEqual([{ section: "action", name: "config-approve", fields: ["owner_tap_only"] }]);
  });
});
