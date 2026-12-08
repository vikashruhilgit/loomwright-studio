// lc-5 (AC2): every script a pinned Loomwright command's file names is accounted for. A cockpit session that is
// denied a script it needs reports `done` having changed nothing (18.3.0's `setup` did, live, on 2026-12-04), so a
// script named in `commands/<name>.md` must be admitted by the command's cockpit policy, listed as deliberately left
// out (`COCKPIT_COMMAND_SCRIPT_NEEDS` / `COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS`), a test script (`test-*.sh`), or in
// `NEEDS_A_RULING` below. The fixture is every `<name>.sh` each command file names, bare or under `scripts/`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS, COCKPIT_COMMAND_SCRIPT_NEEDS, cockpitCommandPolicy } from "../src/loomwright/action-policy.js";
import { RUN_EXCLUSIONS } from "../src/automate/run-exclusions.js";
import { PINNED_COCKPIT_CONTRACTS } from "../src/loomwright/cockpit-contract.js";
import type { CockpitEffect } from "../src/loomwright/cockpit-contract.js";

type CommandScripts = { plugin_version: string; commands: Record<string, string[]> };
/**
 * Every pinned version's fixture (`commands/<name>.md`, every `<name>.sh` it names); 18.7.1's lists equal 18.3.0's, and
 * 18.11.0 adds `launch-pad`'s and `review-pr`'s usage-budget scripts; 18.11.4's equal 18.11.0's.
 */
const FIXTURES: Readonly<Record<string, CommandScripts>> = Object.fromEntries(
  Object.keys(PINNED_COCKPIT_CONTRACTS).map((v) => [v, JSON.parse(readFileSync(join(__dirname, "fixtures", "loomwright", `command-scripts-${v}.json`), "utf8")) as CommandScripts]),
);

/**
 * Scripts 18.3.0's command files name that no cockpit policy admits and nothing lists, found when this test was written
 * (2026-12-04). Each needs a ruling: admit it, list it as left out (the command or module then answers a Manual step),
 * or record that the file only mentions it. Shrink this list; never grow it to make a new gap pass.
 */
const NEEDS_A_RULING: Readonly<Record<string, readonly string[]>> = {
  "automate": ["setup-memory.sh"],
  "autonomous": ["send-webhook.sh"],
  "backlog": ["backlog.sh", "setup-memory.sh"],
  "capability-check": ["resolve-routing.sh"],
  "code-reviewer": ["check-command-sync.sh", "resolve-routing.sh"],
  "dreaming": ["add-orientation.sh", "add-rule.sh", "curation-status.sh", "harvest-conventions.sh", "write-agent-memory.sh", "write-lessons.sh", "write-project-memory.sh"],
  "handoff": ["read-lessons.sh"],
  "insights": ["run-eval.sh"],
  "janitor": ["automate-helpers.sh", "ci-slot.sh", "retention-sweep.sh", "run-lock.sh"],
  "launch-pad": ["automate-lanes.sh", "gate-auto.sh"],
  "orchestrator": ["setup-memory.sh"],
  "pr-postmortem": ["automate-helpers.sh"],
  "product-owner": ["propose-product.sh", "read-product.sh", "setup-memory.sh"],
  "propose": ["automate-helpers.sh"],
  "red-team-reviewer": ["resolve-routing.sh"],
  "review-pr": ["pr-claim.sh"],
  "rules": ["add-orientation.sh", "curate-postmortem.sh", "exec-acceptance-lib.sh", "harvest-conventions.sh", "prove-rule-check.sh", "rules-check.sh", "run-ground-truth.sh", "validate-entry.sh", "worker-rule-selfcheck.sh", "write-agent-memory.sh", "write-lessons.sh"],
  "supervisor": ["dispatch-pr-review.sh", "lens-run.sh"],
  "telemetry": ["send-telemetry-core.sh", "send-telemetry.sh", "setup-memory.sh"],
};

/**
 * Scripts a command file names but never tells the session to run, ruled so by reading the line: a pointer to where
 * something is documented. A script here is not admitted; a session that ran it would still be denied.
 */
const MENTIONED_ONLY: Readonly<Record<string, readonly string[]>> = {
  // 18.11.0 commands/launch-pad.md:62 "The settings (kill switch, budget source, watchdog) are listed in
  // `scripts/adapters/usage-budget.sh`'s header"; launch-pad runs it only inside `automate-budget.sh`.
  "launch-pad": ["usage-budget.sh"],
  // 18.11.0 commands/review-pr.md:40 "A detached drain (`review-pr-runner` launched by `scripts/dispatch-pr-review.sh`)
  // never runs this check" and the same pointer to `usage-budget.sh`'s header. Neither is a step of the command;
  // `dispatch-pr-review.sh` starts a headless `claude` the kernel does not own, so it stays out of every policy.
  "review-pr": ["dispatch-pr-review.sh", "usage-budget.sh"],
};

/**
 * Scripts the owner has ruled no session may call directly, by the run-exclusion row that records the ruling. The
 * row must exist and name the script, so the ruling has one home. 28q (2026-12-06): `automate-budget.sh` reaches an
 * external budget CLI and history store past the kernel; denied, Loomwright reads the check as unknown and fails open.
 * 18.11.0's `launch-pad` and `review-pr` name it for their one start check.
 */
const RULED_OUT: Readonly<Record<string, { readonly row: string; readonly scripts: readonly string[] }>> = {
  "launch-pad": { row: "automate-budget", scripts: ["automate-budget.sh"] },
  "review-pr": { row: "automate-budget", scripts: ["automate-budget.sh"] },
};

function gapsOfIn(name: string, effect: CockpitEffect | null, fixture: CommandScripts): string[] {
  const admitted = new Set(cockpitCommandPolicy(effect, name).loomwrightScripts ?? []);
  const listed = new Set([...(COCKPIT_COMMAND_SCRIPT_NEEDS[name] ?? []), ...Object.values(COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS[name] ?? {}).flat()]);
  const mentioned = new Set([...(MENTIONED_ONLY[name] ?? []), ...(RULED_OUT[name]?.scripts ?? [])]);
  return (fixture.commands[name] ?? []).filter((s) => !s.startsWith("test-") && !admitted.has(s) && !listed.has(s) && !mentioned.has(s));
}

// The list is shared by every pinned version, so an entry is live while ANY pinned version still has that gap. Checked
// per version it broke on 18.11.4: its `janitor` is `outward` (the `run-finalize` row pushes), and the run policy
// admits `automate-helpers.sh` and `run-lock.sh`, which 18.3.0's to 18.11.0's `local-write` janitor is still denied.
it("lc-5: NEEDS_A_RULING holds only live gaps (a gap in some pinned version), so a fixed one must leave the list", () => {
  for (const [name, scripts] of Object.entries(NEEDS_A_RULING)) {
    const gaps = new Set(
      Object.entries(PINNED_COCKPIT_CONTRACTS).flatMap(([version, c]) =>
        gapsOfIn(name, (c.commands as Record<string, { effect: CockpitEffect | null }>)[name]?.effect ?? null, FIXTURES[version]!),
      ),
    );
    for (const s of scripts) expect([...gaps], `${name} ${s} is no longer a gap in any pinned version: remove it`).toContain(s);
  }
});

describe.each(Object.keys(PINNED_COCKPIT_CONTRACTS))("lc-5 (%s): every script a pinned command names is admitted, left out on purpose, or awaiting a ruling", (version) => {
  const pinned = PINNED_COCKPIT_CONTRACTS[version]!.commands as Record<string, { effect: CockpitEffect | null }>;
  const FIXTURE = FIXTURES[version]!;
  const gapsOf = (name: string, effect: CockpitEffect | null): string[] => gapsOfIn(name, effect, FIXTURE);

  it(`the fixture is ${version}'s and covers every pinned command`, () => {
    expect(FIXTURE.plugin_version).toBe(version);
    for (const name of Object.keys(pinned)) expect(FIXTURE.commands, name).toHaveProperty(name);
  });

  it("no pinned command names a script outside its policy, its left-out lists and NEEDS_A_RULING", () => {
    // Pin: a script a command file names that nothing accounts for (a new Loomwright script, or one dropped from
    // NEEDS_A_RULING without a ruling) fails here. That setup's project-only modules are admitted is pinned in
    // loomwright-actions.test.ts ("lc-5: setup's modules run their own scripts").
    for (const [name, c] of Object.entries(pinned)) {
      const unexplained = gapsOf(name, c.effect).filter((s) => !(NEEDS_A_RULING[name] ?? []).includes(s));
      expect(unexplained, `${name} names scripts its cockpit session would be denied`).toEqual([]);
    }
  });

  it("each ruled-out script has its run-exclusion row", () => {
    for (const [name, ruling] of Object.entries(RULED_OUT)) {
      const row = RUN_EXCLUSIONS.find((r) => r.id === ruling.row);
      expect(row, `${name}: no run-exclusion row ${ruling.row}`).toBeDefined();
      const match = row?.match as { type: string; scripts?: readonly string[] } | undefined;
      expect(match?.type, ruling.row).toBe("script");
      for (const s of ruling.scripts) expect(match?.scripts ?? [], `${ruling.row} does not name ${s}`).toContain(s);
    }
  });

  it("setup has no gap: its project-only modules are admitted and the rest are left out per module", () => {
    expect(gapsOf("setup", pinned.setup?.effect ?? null)).toEqual([]);
    expect(NEEDS_A_RULING).not.toHaveProperty("setup");
  });
});
