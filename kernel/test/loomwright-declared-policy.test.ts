// A cockpit command's session policy comes from what the install declares about the command (capabilities.json:
// `effect`, `effect_by`, `subcommands`, `scripts`, `scripts_by`, `approval_steps`), not from Studio's hand-kept lists,
// which stay only as the fallback for an install that declares none. The safety kernel stays fixed: a declaration can
// narrow, never widen (`NEVER_ADMITTED_SCRIPTS`), and a flagged or fixed-held step is an approval card, never a
// refusal and never "run it yourself".
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import {
  AUTOMATE_RUN_POLICY,
  COCKPIT_LOCAL_WRITE_POLICY,
  COCKPIT_LOCAL_WRITE_SCRIPTS,
  COCKPIT_READ_SCRIPTS,
  HELD_LOOMWRIGHT_SCRIPTS,
  NEVER_ADMITTED_SCRIPTS,
  REVIEW_PR_RUN_POLICY,
  cockpitStartPolicy,
  neverAdmittedWhy,
  startEffect,
  undeclaredCommand,
} from "../src/loomwright/action-policy.js";
import type { CommandDeclaration } from "../src/loomwright/action-policy.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { parseLoomwrightContract } from "../src/loomwright/contract.js";
import { classifyToolCall, decideToolUse, LOOMWRIGHT_STEP_ACTION } from "../src/sessions/policy.js";
import { SessionManager } from "../src/sessions/index.js";
import { publishHeld } from "../src/loomwright/requirement-threads.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

let tmp: string;
const stores: Store[] = [];
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "lw-declared-policy-"));
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

/**
 * A capabilities.json in the shape Loomwright 18.16.0 publishes (`effect`, `exclusive`, `effect_by`, `subcommands` on
 * every command; the `setup` and `backlog` rows copied from the installed 18.16.0 file) plus the per-command
 * declarations Studio reads (`scripts`, `scripts_by`, `approval_steps`: the shape Loomwright's cockpit branch
 * publishes, recorded in docs/proposals/2026-12-11-command-declarations.md).
 */
function fixtureContract(version = "18.99.0"): Record<string, unknown> {
  return {
    contract_schema_version: 1,
    generated_by: "loomwright/scripts/build-capabilities.sh",
    plugin_name: "loomwright",
    plugin_version: version,
    agents: [],
    skills: [],
    hooks: [],
    result_schemas: [],
    commands: [
      {
        name: "setup",
        description: "Umbrella setup command",
        effect: "outward",
        exclusive: false,
        effect_by: { "--help": "read", "-h": "read", "base-branch": "local-write", beads: "read", help: "read", providers: "local-write", rules: "local-write", statusline: "local-write", webhook: "local-write" },
        subcommands: ["base-branch", "beads", "help", "memory", "providers", "rules", "statusline", "webhook"],
        flags: ["--help", "-h"],
        needs: ["gh", "git", "jq"],
        scripts: ["scripts/setup-status.sh"],
        scripts_by: {
          "base-branch": ["scripts/setup-base-branch.sh"],
          providers: ["scripts/setup-routing.sh"],
          rules: ["scripts/seed-rules.sh", "scripts/add-rule.sh", "scripts/rules-check.sh"],
          statusline: ["scripts/setup-statusline.sh"],
          memory: ["scripts/setup-memory.sh", "scripts/proc-registry.sh"],
        },
        approval_steps: [{ script: "scripts/setup-statusline.sh", why: "writes the user-scope status line setting", except: ["status"] }],
      },
      {
        name: "backlog",
        description: "One read-only board",
        effect: "outward",
        exclusive: false,
        effect_by: { "--json": "read", "--state": "read", "--unknown": "read", default: "read" },
        subcommands: [],
        flags: ["--json", "--offline", "--state", "--unknown", "--verify"],
        needs: ["gh", "git", "jq"],
      },
      { name: "agent-help", description: "List commands", effect: "read", exclusive: false, effect_by: {}, subcommands: [] },
    ],
  };
}

function resolved(raw: Record<string, unknown>) {
  const dir = join(tmp, "install");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  const contract = parseLoomwrightContract(JSON.stringify(raw), dir, { warn: () => {} });
  return resolveCockpitContract(contract);
}

function declaration(raw: Record<string, unknown>, name: string): CommandDeclaration {
  const c = resolved(raw).commands.find((x) => x.name === name);
  if (c === undefined) throw new Error(name);
  return c;
}

describe("the declaration is parsed field by field", () => {
  it("reads effect_by, subcommands, scripts (relative to scripts/), scripts_by and approval_steps", () => {
    const setup = declaration(fixtureContract(), "setup");
    expect(setup.effect).toBe("outward");
    expect(setup.effect_by["base-branch"]).toBe("local-write");
    expect(setup.subcommands).toContain("base-branch");
    expect(setup.scripts).toEqual(["setup-status.sh"]);
    expect(setup.scripts_by["base-branch"]).toEqual(["setup-base-branch.sh"]);
    expect(setup.approval_steps).toEqual([{ script: "setup-statusline.sh", except: ["status"], why: "writes the user-scope status line setting" }]);
    // A command that declares no scripts keeps `scripts: null`: its policy falls back to the pinned lists.
    expect(declaration(fixtureContract(), "backlog").scripts).toBeNull();
  });

  it("drops a script outside scripts/, one with a .. segment, and a non-word module key; keeps a subfolder path; never throws", () => {
    const raw = fixtureContract();
    const setup = (raw.commands as Record<string, unknown>[])[0] as Record<string, unknown>;
    setup.scripts = ["scripts/ok.sh", "/abs/evil.sh", "scripts/../evil.sh", "scripts/a/../b.sh", "scripts/adapters/pr-claim.sh", "hooks/x.sh", 7];
    setup.scripts_by = { "two words": ["scripts/x.sh"], "base-branch": ["scripts/setup-base-branch.sh"] };
    setup.approval_steps = [{ script: "../x.sh" }, { script: "scripts/send-webhook.sh", except: ["a b"] }, { script: "scripts/send-webhook.sh", except: "status" }, "x", { script: "scripts/send-webhook.sh", subcommand: "post" }];
    const decl = declaration(raw, "setup");
    expect(decl.scripts).toEqual(["ok.sh", "adapters/pr-claim.sh"]);
    expect(Object.keys(decl.scripts_by)).toEqual(["base-branch"]);
    // An older `subcommand` key is ignored: the entry holds every call, never fewer.
    expect(decl.approval_steps).toEqual([{ script: "send-webhook.sh", except: [], why: "Loomwright marks send-webhook.sh as a step that needs your approval" }]);
  });
});

describe("Loomwright's final shape (feat/capabilities-cockpit, 2026-12-11)", () => {
  // `why` is an enum; scripts may sit in a subfolder; `scripts_by` has a `help: []` key and no `default`.
  function finalShape(): Record<string, unknown> {
    const raw = fixtureContract();
    const setup = (raw.commands as Record<string, unknown>[])[0] as Record<string, unknown>;
    setup.scripts = ["scripts/adapters/usage-budget.sh", "scripts/setup-status.sh"];
    setup.scripts_by = { "base-branch": ["scripts/setup-base-branch.sh"], help: [], statusline: ["scripts/setup-statusline.sh"], webhook: ["scripts/adapters/notify/send.sh"] };
    setup.approval_steps = [
      { script: "scripts/adapters/notify/send.sh", why: "egress" },
      { script: "scripts/setup-memory.sh", why: "memory_branch", except: ["check", "status"] },
      { script: "scripts/setup-memory.sh", why: "user_settings", except: ["check"] },
      { script: "scripts/setup-statusline.sh", why: "user_settings", except: ["status"] },
      { script: "scripts/write-x.sh", why: "a reason a later version adds" },
    ];
    return raw;
  }

  it("each why enum value reads in plain words; another string is shown as written; one script's entries merge, exempt only where all exempt", () => {
    const steps = declaration(finalShape(), "setup").approval_steps;
    expect(steps).toEqual([
      { script: "adapters/notify/send.sh", except: [], why: "it sends data off this Mac" },
      { script: "setup-memory.sh", except: ["check"], why: "it writes to the project's memory branch; it writes your user-scope Claude settings" },
      { script: "setup-statusline.sh", except: ["status"], why: "it writes your user-scope Claude settings" },
      { script: "write-x.sh", except: [], why: "a reason a later version adds" },
    ]);
  });

  it("a subfolder script is admitted by its path under scripts/, held when flagged, and the budget adapter is never admitted", () => {
    const start = cockpitStartPolicy(declaration(finalShape(), "setup"), ["webhook"]);
    expect(start.policy.loomwrightScripts).toContain("adapters/notify/send.sh");
    expect(start.policy.heldLoomwrightSteps).toContainEqual({ script: "adapters/notify/send.sh", except: [], why: "it sends data off this Mac" });
    // 28q: the usage-budget adapter is a fixed exception the declaration cannot widen.
    expect(start.policy.loomwrightScripts).not.toContain("adapters/usage-budget.sh");
    // ...but its refusal does not block the start (28q: only the session's direct call is refused).
    expect(start.blocked).toEqual([]);
  });

  it("the rail holds a subfolder step by its exact admitted path", () => {
    const install = "/inst/18.99.0";
    const c = {
      dataDir: "/data",
      homeDir: "/home/o",
      cwd: "/ws",
      admittedScriptPaths: [`${install}/scripts/adapters/notify/send.sh`, `${install}/scripts/send.sh`],
      heldLoomwrightSteps: [{ script: "adapters/notify/send.sh", except: [], why: "it sends data off this Mac" }],
    };
    expect(classifyToolCall("Bash", { command: `bash ${install}/scripts/adapters/notify/send.sh hi` }, c)).toMatchObject({ kind: "outward" });
    // A different file with the same name is not the flagged step.
    expect(classifyToolCall("Bash", { command: `bash ${install}/scripts/send.sh hi` }, c)).toEqual({ kind: "ordinary" });
  });
});

describe("policy derived from the fixture declaration", () => {
  it("setup base-branch runs local-write, with exactly the declared scripts, never the outward run policy", () => {
    // Pin: reading only the coarse `effect` runs `setup base-branch` as outward ("Pushes or opens PRs"), as on 18.16.0.
    const start = cockpitStartPolicy(declaration(fixtureContract(), "setup"), ["base-branch", "main"]);
    expect(start.effect).toBe("local-write");
    expect(start.declared).toBe(true);
    expect(start.blocked).toEqual([]);
    expect(start.policy.allowedTools).toEqual(COCKPIT_LOCAL_WRITE_POLICY.allowedTools);
    expect(start.policy.allowedBashPrefixes).toEqual(COCKPIT_LOCAL_WRITE_POLICY.allowedBashPrefixes);
    // Exactly the declared scripts over the read-only floor; no other command's local writer (review of e99cf152).
    expect(new Set(start.policy.loomwrightScripts)).toEqual(new Set([...COCKPIT_READ_SCRIPTS, "setup-status.sh", "setup-base-branch.sh"]));
    expect(start.policy.loomwrightScripts).not.toContain("build-vault.sh");
    expect(start.policy.loomwrightScripts).not.toContain("propose-work.sh");
    expect(start.policy.heldLoomwrightSteps).toBeUndefined();
    expect(start.policy.loomwrightDriverProfile).toBeUndefined();
  });

  it("an alias names its module; a plain value never counts as a module or an effect word", () => {
    const setup = declaration(fixtureContract(), "setup");
    expect(startEffect(setup, ["providers-routing"])).toBe("local-write");
    expect(cockpitStartPolicy(setup, ["providers-routing"]).policy.loomwrightScripts).toContain("setup-routing.sh");
    // "main" alone is no module: the start is the whole dashboard (every module's scripts) at the command's own effect.
    expect(startEffect(setup, ["main"])).toBe("outward");
    expect(startEffect(setup, ["base-branch", "main"])).toBe("local-write");
    // Pin (review of abfe1c60): a later value that equals a module word (a branch literally named `memory`) is a value,
    // never a second module, so it cannot widen base-branch to outward and AUTOMATE_RUN_POLICY.
    for (const value of ["memory", "statusline", "webhook", "help"]) {
      expect(startEffect(setup, ["base-branch", value]), value).toBe("local-write");
      expect(cockpitStartPolicy(setup, ["base-branch", value]).policy.allowedBashPrefixes, value).toEqual(COCKPIT_LOCAL_WRITE_POLICY.allowedBashPrefixes);
    }
    // A flag still counts in any position.
    expect(startEffect(setup, ["base-branch", "main", "--help"])).toBe("local-write");
  });

  it("per-word effects: backlog with no args or a read flag is read, --verify is the command's own outward", () => {
    const backlog = declaration(fixtureContract(), "backlog");
    expect(startEffect(backlog, [])).toBe("read");
    expect(startEffect(backlog, ["--state", "follow_up"])).toBe("read");
    expect(startEffect(backlog, ["--json"])).toBe("read");
    expect(startEffect(backlog, ["--verify"])).toBe("outward");
    expect(startEffect(backlog, ["--json", "--verify"])).toBe("outward");
    const verify = cockpitStartPolicy(backlog, ["--verify"]);
    expect(verify.policy.allowedTools).toEqual(AUTOMATE_RUN_POLICY.allowedTools);
    expect(verify.policy.loomwrightDriverProfile).toBe(AUTOMATE_RUN_POLICY.loomwrightDriverProfile);
  });

  it("the declaration narrows, never widens: a never-admitted script is dropped and blocks only the start that needs it", () => {
    const setup = declaration(fixtureContract(), "setup");
    const memory = cockpitStartPolicy(setup, ["memory"]);
    expect(memory.blocked).toEqual(["proc-registry.sh"]);
    expect(memory.policy.loomwrightScripts).not.toContain("proc-registry.sh");
    expect(cockpitStartPolicy(setup, ["base-branch"]).blocked).toEqual([]);
    for (const name of Object.keys(NEVER_ADMITTED_SCRIPTS)) {
      const decl: CommandDeclaration = { ...setup, scripts: [name], scripts_by: {} };
      expect(cockpitStartPolicy(decl, []).policy.loomwrightScripts, name).not.toContain(name);
    }
  });

  it("a declared flagged step and a fixed-held script (bash -c of rule lines) are held for approval", () => {
    const setup = declaration(fixtureContract(), "setup");
    const statusline = cockpitStartPolicy(setup, ["statusline"]).policy;
    // Fixed: setup-statusline.sh is held on every call, so the declaration's `except: ["status"]` cannot loosen it:
    // the two merge into one hold that exempts nothing (here both give the same reason, kept once).
    expect(statusline.heldLoomwrightSteps).toEqual([{ script: "setup-statusline.sh", except: [], why: HELD_LOOMWRIGHT_SCRIPTS["setup-statusline.sh"] }]);
    const rules = cockpitStartPolicy(setup, ["rules"]).policy;
    expect(rules.loomwrightScripts).toContain("rules-check.sh");
    expect(rules.heldLoomwrightSteps).toContainEqual({ script: "rules-check.sh", except: [], why: HELD_LOOMWRIGHT_SCRIPTS["rules-check.sh"] });
  });

  it("live #1162: an optional never-admitted script is refused per call, never blocking the start; only janitor's engine blocks", () => {
    // review-pr names the 28q budget check; automate, autonomous and supervisor name dispatch-pr-review.sh.
    for (const [name, script] of [["review-pr", "automate-budget.sh"], ["automate", "dispatch-pr-review.sh"], ["supervisor", "dispatch-pr-review.sh"]] as const) {
      const decl: CommandDeclaration = { ...undeclaredCommand(name, "outward"), scripts: [script, "review-heal-next-step.sh"] };
      const start = cockpitStartPolicy(decl, []);
      expect(start.blocked, name).toEqual([]);
      expect(start.policy.loomwrightScripts, name).not.toContain(script);
    }
    const decl: CommandDeclaration = { ...undeclaredCommand("janitor", "outward"), scripts: [] };
    // A blocking never-admitted script still blocks.
    expect(cockpitStartPolicy({ ...decl, scripts: ["janitor-report.sh"] }, []).blocked).toEqual(["janitor-report.sh"]);
  });

  it("a declared start running no script keeps a non-empty list, so the run-state guard and confinement stay on", () => {
    const setup = declaration(fixtureContract(), "setup");
    // `providers` is local-write (Write allowed), declared here to run no script.
    const providers = cockpitStartPolicy({ ...setup, scripts: [], scripts_by: { providers: [] } }, ["providers"]);
    expect(providers.effect).toBe("local-write");
    expect(providers.policy.loomwrightScripts).toEqual(COCKPIT_READ_SCRIPTS);
    expect(decideToolUse(providers.policy, "Write", { file_path: "/ws/.supervisor/automate/r1.next-step.json", content: "x" })).toMatchObject({ decision: "deny", reason: "loomwright_run_state" });
  });

  it("an install that declares no scripts keeps the pinned fallback", () => {
    const fallback = cockpitStartPolicy(undeclaredCommand("handoff", "local-write"), []);
    expect(fallback.declared).toBe(false);
    expect(fallback.policy.loomwrightScripts).toEqual(COCKPIT_LOCAL_WRITE_POLICY.loomwrightScripts);
  });

  it("an undeclared outward start keeps exactly its run policy's scripts: the fallback never widens", () => {
    // Pin (review of 1079f87b): the fallback once unioned every local writer into an outward start (dreaming 71 scripts,
    // review-pr 47 on 18.16.1), widening every undeclared outward command past its pre-#432 run policy.
    const runScripts = (p: typeof AUTOMATE_RUN_POLICY) => new Set((p.loomwrightScripts ?? []).filter((s) => neverAdmittedWhy(s) === undefined));
    for (const [name, runPolicy] of [["dreaming", AUTOMATE_RUN_POLICY], ["backlog", AUTOMATE_RUN_POLICY], ["review-pr", REVIEW_PR_RUN_POLICY]] as const) {
      const start = cockpitStartPolicy(undeclaredCommand(name, "outward"), []);
      expect(start.declared, name).toBe(false);
      expect(start.effect, name).toBe("outward");
      expect(new Set(start.policy.loomwrightScripts), name).toEqual(runScripts(runPolicy));
      // A local writer the run policy does not name stays out.
      const notInRun = COCKPIT_LOCAL_WRITE_SCRIPTS.filter((s) => !(runPolicy.loomwrightScripts ?? []).includes(s));
      expect(notInRun.length, name).toBeGreaterThan(0);
      for (const s of notInRun) expect(start.policy.loomwrightScripts, `${name} ${s}`).not.toContain(s);
    }
    expect(AUTOMATE_RUN_POLICY.loomwrightScripts).not.toContain("build-vault.sh");
    expect(cockpitStartPolicy(undeclaredCommand("dreaming", "outward"), []).policy.loomwrightScripts).not.toContain("build-vault.sh");
  });
});

describe("the rail holds a flagged step as an approval, after every fixed denial", () => {
  const install = "/inst/18.99.0";
  const ctx = (steps: { script: string; except: string[]; why: string }[]) => ({
    dataDir: "/data",
    homeDir: "/home/o",
    cwd: "/ws",
    admittedScriptPaths: [`${install}/scripts/setup-statusline.sh`, `${install}/scripts/meta-sync.sh`],
    heldLoomwrightSteps: steps,
  });

  it("a call of the held script is outward loomwright_step unless its first argument is exempt; no argument is never exempt", () => {
    const c = ctx([{ script: "setup-statusline.sh", except: ["status"], why: "writes the user-scope status line setting" }]);
    expect(classifyToolCall("Bash", { command: `bash ${install}/scripts/setup-statusline.sh apply --on` }, c)).toMatchObject({
      kind: "outward",
      action: `${LOOMWRIGHT_STEP_ACTION} setup-statusline.sh apply: writes the user-scope status line setting`,
    });
    expect(classifyToolCall("Bash", { command: `bash ${install}/scripts/setup-statusline.sh status` }, c)).toEqual({ kind: "ordinary" });
    expect(classifyToolCall("Bash", { command: `bash ${install}/scripts/setup-statusline.sh` }, c)).toMatchObject({ kind: "outward", action: `${LOOMWRIGHT_STEP_ACTION} setup-statusline.sh: writes the user-scope status line setting` });
    // A held step with no `except` holds every call of the script.
    const all = ctx([{ script: "setup-statusline.sh", except: [], why: "x" }]);
    expect(classifyToolCall("Bash", { command: `bash ${install}/scripts/setup-statusline.sh status` }, all)).toMatchObject({ kind: "outward" });
    // A path the session does not admit is never a held step (its basename alone proves nothing).
    expect(classifyToolCall("Bash", { command: "bash /elsewhere/scripts/setup-statusline.sh apply" }, c).kind).not.toBe("outward");
  });

  it("a flag on a fixed-denied subcommand never turns the denial into a card: meta-sync.sh push stays denied by the policy", () => {
    const policy = { ...cockpitStartPolicy({ ...undeclaredCommand("dreaming", "local-write"), scripts: ["meta-sync.sh"], approval_steps: [{ script: "meta-sync.sh", except: ["status"], why: "pushes" }] }, []).policy };
    const withPaths = { ...policy, admittedScriptPaths: [`${install}/scripts/meta-sync.sh`] };
    expect(decideToolUse(withPaths, "Bash", { command: `bash ${install}/scripts/meta-sync.sh push` }).decision).toBe("deny");
  });
});

describe("end to end: a flagged step in a real session is held as one approval card", () => {
  it("the session's gate answers approval_required and writes one approvals row naming the step", async () => {
    const store = new Store({ dataDir: join(tmp, "data") });
    stores.push(store);
    const plugin = makePluginDir(tmp);
    const script = join(plugin, "scripts", "setup-statusline.sh");
    writeFileSync(script, "#!/bin/bash\nexit 0\n");
    chmodSync(script, 0o755);
    const fakes = fakeSessions();
    const manager = new SessionManager({ store, authProvider: stubProvider(), loomwrightPath: plugin, stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } }, fakes.deps);
    const policy = cockpitStartPolicy(declaration(fixtureContract(), "setup"), ["statusline"]).policy;
    const handle = await manager.startSession(startParams(tmp, { policy }));
    await vi.waitFor(() => expect(manager.getSession(handle.id)?.status).toBe("running"));
    const call = fakes.calls[0]!;
    const hook = call.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
    const gate = async (command: string) => {
      const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput;
      return ((await hook(input, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
    };
    const held = await gate(`bash ${script} apply`);
    expect(held.permissionDecision).toBe("deny");
    expect(held.permissionDecisionReason).toMatch(/^approval_required: held as approval \d+/);
    const actions = store.prepare("SELECT action FROM approvals").pluck().all() as string[];
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatch(/^loomwright_step setup-statusline\.sh/);
    await manager.stopAll();
  });
});

describe("D135: the Requirements tab's publish, released only as a held step", () => {
  it("a released meta-publish is held as one card in a real session; the manager refuses a release nothing holds", async () => {
    const store = new Store({ dataDir: join(tmp, "data") });
    stores.push(store);
    const plugin = makePluginDir(tmp);
    const script = join(plugin, "scripts", "automate-helpers.sh");
    writeFileSync(script, "#!/bin/bash\nexit 0\n");
    chmodSync(script, 0o755);
    const fakes = fakeSessions();
    const manager = new SessionManager({ store, authProvider: stubProvider(), loomwrightPath: plugin, stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } }, fakes.deps);
    const base = { allowedTools: ["Bash"], allowedBashPrefixes: [], loomwrightScripts: ["automate-helpers.sh"] };
    // A release the same policy does not hold is refused before any row.
    await expect(manager.startSession(startParams(tmp, { policy: { ...base, releasedLoomwrightSubcommands: [{ script: "automate-helpers.sh", subcommand: "meta-publish" }] } }))).rejects.toMatchObject({ code: "invalid_params" });
    const policy = publishHeld({ ...base, heldLoomwrightSteps: [{ script: "automate-helpers.sh", except: ["backlog", "item-state"], why: "egress" }] });
    const handle = await manager.startSession(startParams(tmp, { policy }));
    await vi.waitFor(() => expect(manager.getSession(handle.id)?.status).toBe("running"));
    const hook = fakes.calls[0]!.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
    const gate = async (command: string) => {
      const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput;
      return ((await hook(input, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
    };
    const held = await gate(`bash ${script} meta-publish --paths-from ${join(tmp, "p.txt")} --root ${tmp}`);
    expect(held.permissionDecision).toBe("deny");
    expect(held.permissionDecisionReason).toMatch(/^approval_required: held as approval \d+/);
    expect(store.prepare("SELECT action FROM approvals").pluck().all()).toEqual(["loomwright_step automate-helpers.sh meta-publish: egress"]);
    // Every other refused subcommand stays refused, with no card.
    expect((await gate(`bash ${script} trail-pr`)).permissionDecisionReason).toMatch(/^bash_prefix_not_allowed/);
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(1);
    await manager.stopAll();
  });
});

describe("cockpit status: an install Studio has not checked says so", () => {
  it("an unpinned version declaring no cockpit sections is unchecked, even when it declares command effects (18.16.0)", () => {
    expect(PINNED_COCKPIT_CONTRACTS["18.99.0"]).toBeUndefined();
    const r = resolved(fixtureContract("18.99.0"));
    expect(r.cockpit_status).toBe("unchecked");
    expect(r.reports).toEqual([]);
    // Its commands still resolve from the contract, so its actions work.
    expect(r.commands.find((c) => c.name === "setup")?.source).toBe("contract");
  });

  it("a pinned version is pinned; a version declaring any section is declared", () => {
    expect(resolved({ ...fixtureContract("18.3.0") }).cockpit_status).toBe("pinned");
    expect(resolved({ ...fixtureContract("18.99.0"), reports: [] }).cockpit_status).toBe("declared");
  });
});
