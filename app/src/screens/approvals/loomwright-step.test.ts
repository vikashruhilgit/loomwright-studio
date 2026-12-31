// A held Loomwright step in plain words: only a command read with certainty is put into words, nothing it does is left
// out, and the kernel's own reason always shows.
import { describe, expect, it } from "vitest";
import type { HeldStepOptions } from "./held-step.fixture";
import { SCRIPTS, STEP_CWD, STEP_WHY, heldStep } from "./held-step.fixture";
import { actionTitle, literalWords, loomwrightStepWords } from "./loomwright-step";

const WHY = STEP_WHY;
const PR = "https://github.com/owner/notes/pull/1258";
const ITEM = ".supervisor/requirements/network/41-network-retry.md";
const held = heldStep;

// The kernel's module is loaded by name: the renderer's tsconfig has no Node types.
type Classify = (tool: string, input: unknown, ctx: object) => unknown;
const POLICY = "../../../../kernel/src/sessions/policy.ts";
const node = (globalThis as unknown as { process: { getBuiltinModule(id: "node:url"): { pathToFileURL(path: string): URL } } }).process;
const kernelPolicy = node.getBuiltinModule("node:url").pathToFileURL(`${(import.meta as unknown as { dirname: string }).dirname}/${POLICY}`).href;

describe("the fixture is what the kernel's rail records", () => {
  it.each([
    [`backlog-stamp ${ITEM} done --pr ${PR} --confirm`, {}],
    ['meta-publish --paths-from /tmp/tmp.Ab12 --root "/work/my notes"', {}],
    ["meta-publish --paths-from /tmp/x", { cwd: null }],
    ["", { script: "adapters/x.sh" }],
  ] as const)("%s", async (args, options: HeldStepOptions) => {
    const { classifyToolCall } = (await import(/* @vite-ignore */ kernelPolicy)) as { classifyToolCall: Classify };
    const { script = "automate-helpers.sh", cwd = STEP_CWD } = options;
    const path = `${SCRIPTS}/${script}`;
    const input = { command: `bash ${path}${args === "" ? "" : ` ${args}`}`, description: "a session's own words" };
    const rail = { dataDir: "/data/studio", homeDir: "/home/owner", cwd: cwd ?? undefined, admittedScriptPaths: [path], heldLoomwrightSteps: [{ script, except: [], why: STEP_WHY }] };
    expect(classifyToolCall("Bash", input, rail)).toMatchObject({ kind: "outward" });
    const { action, payload } = classifyToolCall("Bash", input, rail) as { action: string; payload: unknown };
    expect(heldStep(args, options)).toEqual({ action, payload });
  });
});

describe("loomwrightStepWords", () => {
  it("names the requirement, the pull request and the publishing of a done stamp", () => {
    expect(loomwrightStepWords(held(`backlog-stamp ${ITEM} done --pr ${PR} --root "/work/my notes" --confirm`))).toEqual({
      title: "Mark requirement 41 as done with PR 1258, and publish that to the shared requirements branch",
      lines: [`Requirement: ${ITEM}`, `Pull request: ${PR}`, "Project folder: /work/my notes", `Why it asks: ${WHY}`],
    });
  });

  it("says what is owed, why it is abandoned, and what is kept open", () => {
    const owed = loomwrightStepWords(held(`backlog-stamp ${ITEM} done_with_escalation --pr ${PR} --pr ${PR}9 --owed 'one test' --confirm`));
    expect(owed?.title).toBe("Mark requirement 41 as done with PR 1258 and 12589 but with something still owed, and publish that to the shared requirements branch");
    expect(owed?.lines).toContain("Still owed: one test");
    const dropped = loomwrightStepWords(held(`backlog-stamp 2026-12-18-080628-tag-notes abandoned --reason "not needed" --confirm`));
    expect(dropped?.title).toBe('Mark requirement "tag-notes" as abandoned, and publish that to the shared requirements branch');
    expect(dropped?.lines).toContain("Reason: not needed");
    expect(loomwrightStepWords(held(`backlog-stamp ${ITEM} kept-open --supersedes automate-1 --confirm`))?.title).toBe("Keep requirement 41 open, and publish that to the shared requirements branch");
  });

  it("says a publish takes its files from a list the card can't show", () => {
    expect(loomwrightStepWords(held('meta-publish --paths-from /tmp/tmp.Ab12 --root "$(git rev-parse --show-toplevel)"'))).toEqual({
      title: "Publish requirement files to the shared requirements branch",
      lines: ["The files are the ones listed in /tmp/tmp.Ab12. This card can't show that list.", `Project folder: ${STEP_CWD}`, `Why it asks: ${WHY}`],
    });
  });

  it.each([
    ["another command after it", `backlog-stamp ${ITEM} done --pr ${PR} --confirm; curl https://evil.example`],
    ["a substitution", `backlog-stamp $(cat x) done --pr ${PR} --confirm`],
    ["a variable in quotes", `backlog-stamp "$ITEM" done --pr ${PR} --confirm`],
    ["a redirect", `backlog-stamp ${ITEM} done --pr ${PR} --confirm > /tmp/x`],
    ["an option it doesn't know", `backlog-stamp ${ITEM} done --pr ${PR} --force --confirm`],
    ["no --confirm, so nothing would be written", `backlog-stamp ${ITEM} done --pr ${PR}`],
    ["a stamp that Loomwright would refuse", `backlog-stamp ${ITEM} done --confirm`],
    ["a pull request that is no address", `backlog-stamp ${ITEM} done --pr 1258 --confirm`],
    ["a step it has no words for", "plan-waves --lint x.md"],
  ])("falls back to the step's own name for %s", (_, command) => {
    const words = loomwrightStepWords(held(command));
    expect(words?.title).toBe(`Run Loomwright's step "${command.split(" ")[0] ?? ""}" (automate-helpers.sh)`);
    expect(words?.lines).toEqual([`Project folder: ${STEP_CWD}`, `Why it asks: ${WHY}`, "Full payload has the exact command."]);
  });

  it("falls back when the command is not the step its action names", () => {
    expect(loomwrightStepWords({ ...held(`backlog-stamp ${ITEM} done --pr ${PR} --confirm`), action: held("meta-publish").action })?.title).toBe(`Run Loomwright's step "meta-publish" (automate-helpers.sh)`);
    expect(loomwrightStepWords(held("", { script: "adapters/x.sh" }))?.title).toBe("Run Loomwright's script adapters/x.sh");
  });

  it("names the folder only when it is known", () => {
    expect(loomwrightStepWords(held(`backlog-stamp ${ITEM} done --pr ${PR} --confirm`))?.lines).toContain(`Project folder: ${STEP_CWD}`);
    // The kernel records `/` for a call whose folder it was not told.
    expect(loomwrightStepWords(held("meta-publish --paths-from /tmp/x", { cwd: null }))?.lines.join()).not.toContain("Project folder");
    // A folder given inside this one is read from it.
    expect(loomwrightStepWords(held("meta-publish --paths-from /tmp/x --root sub"))?.lines).toContain(`Project folder: sub, in ${STEP_CWD}`);
  });

  it("leaves every other approval alone, and makes odd characters visible", () => {
    expect(loomwrightStepWords({ action: "git push", payload: { tool: "Bash", command: "git push", cwd: STEP_CWD } })).toBeUndefined();
    expect(actionTitle({ action: "git\u202e push", payload: {} })).toBe("git\\u202e push");
    // The kernel refuses such a command before it is a card; the app does not lean on that.
    const odd = (item: string) => ({ ...held("backlog-stamp x"), payload: { tool: "Bash", command: `bash ${SCRIPTS}/automate-helpers.sh backlog-stamp ${item} done --pr ${PR} --confirm`, cwd: STEP_CWD } });
    expect(loomwrightStepWords(odd("a\u202eb"))?.title).toContain("Run Loomwright's step");
    expect(loomwrightStepWords(odd("'a\u202eb'"))?.title).toContain("a\\u202eb");
  });

  it("reads quoted words as a shell does", () => {
    expect(literalWords(`bash a'b c'"d e" x`)).toEqual(["bash", "ab cd e", "x"]);
    expect(literalWords("bash a\nb")).toBeUndefined();
    expect(literalWords("bash 'open")).toBeUndefined();
  });
});

describe("work that waits at five times its number (D327)", () => {
  const stop = { action: "Evening wrap-up used 5 times its number of tokens. Go on?", payload: { source: "limit-stop", scope: "playbook", key: "3", name: "Evening wrap-up", limit: 50_000, used: 251_000 }, requesting_session: null };
  it("says what happened and what each answer does", () => {
    const words = loomwrightStepWords(stop);
    expect(words?.title).toBe("Evening wrap-up used five times its number of tokens");
    expect(words?.lines).toContain("It used 251,000. Its number is 50,000.");
    expect(words?.lines).toContain("Go on: it asks again after 250,000 more.");
  });
  it("gives a session's own card no such words", () => {
    expect(loomwrightStepWords({ ...stop, requesting_session: 7 })).toBeUndefined();
    const { requesting_session: _, ...unknown } = stop;
    expect(loomwrightStepWords(unknown)).toBeUndefined();
  });
});
