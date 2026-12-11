// 2026-12-11, run automate-2026-12-09-005520: coordinator sessions 455 and 456 gave up on a Resume after three shapes
// of an admitted script were denied, and never tried the one form the rail admits. The deny reason now states that form
// (`admittedScriptForm`), and every run session's system prompt names it with the session's own install path
// (`admittedScriptsNote`). Nothing here widens the policy: `decideToolUse` still denies each shape.
import { describe, expect, it } from "vitest";
import { admittedScriptForm, admittedScriptsNote } from "../src/sessions/loomwright-scripts.js";
import { AUTOMATE_PARALLEL_RUN_POLICY } from "../src/automate/launch.js";
import { decideToolUse, freezePolicy, runSystemPrompt } from "../src/sessions/policy.js";

const DIR = "/Users/owner/.claude/plugins/cache/atelier/loomwright/18.16.0/scripts";
const HELPERS = `${DIR}/automate-helpers.sh`;
const ADMITTED = [`${DIR}/automate-next-step.sh`, HELPERS, `${DIR}/automate-lanes.sh`, `${DIR}/automate-wave.sh`];
const FORM = `Loomwright's automate-helpers.sh runs only as exactly \`bash ${HELPERS} <arguments>\``;

describe("admittedScriptForm: the admitted form for a refused command that names an admitted script", () => {
  it("names the form for each shape session 455 was denied, verbatim from its tool_decision rows", () => {
    for (const command of [
      `P=${DIR}; $P/automate-helpers.sh lane-info; echo "lane-exit=$?"; $P/automate-helpers.sh meta-entry`,
      `${HELPERS} lane-info`,
      "bash loomwright/scripts/automate-helpers.sh lane-info",
    ]) {
      expect(admittedScriptForm(command, ADMITTED), command).toContain(FORM);
    }
  });

  it("each of those shapes is still denied by the policy: the text changes, the decision does not", () => {
    const policy = { ...freezePolicy(AUTOMATE_PARALLEL_RUN_POLICY), admittedScriptPaths: ADMITTED };
    expect(decideToolUse(policy, "Bash", { command: `P=${DIR}; $P/automate-helpers.sh lane-info` })).toEqual({ decision: "deny", reason: "bash_shell_metacharacter" });
    expect(decideToolUse(policy, "Bash", { command: `${HELPERS} lane-info` })).toEqual({ decision: "deny", reason: "bash_prefix_not_allowed" });
    expect(decideToolUse(policy, "Bash", { command: "bash loomwright/scripts/automate-helpers.sh lane-info" })).toEqual({ decision: "deny", reason: "bash_prefix_not_allowed" });
    // The form the text names is the one session 457 ran.
    expect(decideToolUse(policy, "Bash", { command: `bash ${HELPERS} lane-info` })).toEqual({ decision: "allow", reason: "bash_prefix_allowed" });
  });

  it("says the form was right when the command already starts with it (its arguments or a chained command were refused)", () => {
    const text = admittedScriptForm(`bash ${HELPERS} lane-info; ls`, ADMITTED);
    expect(text).toMatch(/^automate-helpers.sh was called in its admitted form, but this session may not run it with these arguments/);
    expect(admittedScriptForm(`bash "${HELPERS}" lane-info | head`, ADMITTED)).toMatch(/called in its admitted form/);
  });

  it("is undefined for a command that names no admitted script, a look-alike name, or with nothing admitted", () => {
    expect(admittedScriptForm("ls -la", ADMITTED)).toBeUndefined();
    expect(admittedScriptForm("bash /tmp/my-automate-helpers.sh.bak", ADMITTED)).toBeUndefined();
    expect(admittedScriptForm("cat notautomate-helpers.sh", ADMITTED)).toBeUndefined();
    expect(admittedScriptForm(`${HELPERS} lane-info`, [])).toBeUndefined();
  });
});

describe("admittedScriptsNote: the run system prompt names the admitted form with the session's install path", () => {
  it("names the scripts dir, the exact form, the refused shapes, an example and every admitted name", () => {
    const note = admittedScriptsNote(ADMITTED) as string;
    expect(note).toContain(`under ${DIR}/ and the kernel admits each only as exactly \`bash ${DIR}/<script> <arguments>\``);
    expect(note).toContain("A variable (`P=…; $P/<script>`), a bare or relative path");
    expect(note).toContain(`For example: \`bash ${HELPERS} lane-info\``);
    expect(note).toContain("Admitted scripts: automate-next-step.sh, automate-helpers.sh, automate-lanes.sh, automate-wave.sh.");
    expect(admittedScriptsNote([])).toBeUndefined();
  });

  it("is part of a run session's system prompt only when its policy admits scripts", () => {
    const coordinator = { ...freezePolicy(AUTOMATE_PARALLEL_RUN_POLICY), admittedScriptPaths: ADMITTED, declaredChecks: [] as string[][] };
    expect(runSystemPrompt(coordinator)).toContain(admittedScriptsNote(ADMITTED) as string);
    expect(runSystemPrompt({ allowedTools: ["Read"], allowedBashPrefixes: [] })).toBeUndefined();
  });
});
