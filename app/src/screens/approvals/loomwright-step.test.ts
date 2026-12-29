// A held Loomwright step in plain words: only a command read with certainty is put into words, nothing it does is left
// out, and the kernel's own reason always shows.
import { describe, expect, it } from "vitest";
import { actionTitle, literalWords, loomwrightStepWords } from "./loomwright-step";

const WHY = "it sends data off this Mac; it writes to the project's memory branch";
const ROOT = "/opt/loomwright/19.3.0/scripts/automate-helpers.sh";
const PR = "https://github.com/owner/notes/pull/1258";
const ITEM = ".supervisor/requirements/network/41-network-retry.md";
const held = (command: string, subcommand = command.split(" ")[0] ?? "", script = "automate-helpers.sh") => ({ action: `loomwright_step ${script} ${subcommand}: ${WHY}`, payload: { tool: "Bash", input: { command: `bash ${ROOT} ${command}` } } });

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
      lines: ["The files are the ones listed in /tmp/tmp.Ab12. This card can't show that list.", `Why it asks: ${WHY}`],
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
    expect(words?.lines).toEqual([`Why it asks: ${WHY}`, "Full payload has the exact command."]);
  });

  it("falls back when the command is not the step its action names", () => {
    expect(loomwrightStepWords(held(`backlog-stamp ${ITEM} done --pr ${PR} --confirm`, "meta-publish"))?.title).toBe(`Run Loomwright's step "meta-publish" (automate-helpers.sh)`);
    expect(loomwrightStepWords({ action: `loomwright_step adapters/x.sh: ${WHY}`, payload: { tool: "Bash", input: null } })?.title).toBe("Run Loomwright's script adapters/x.sh");
  });

  it("leaves every other approval alone, and makes odd characters visible", () => {
    expect(loomwrightStepWords({ action: "git push", payload: { tool: "Bash", input: { command: "git push" } } })).toBeUndefined();
    expect(actionTitle({ action: "git\u202e push", payload: {} })).toBe("git\\u202e push");
    expect(loomwrightStepWords(held(`backlog-stamp a\u202eb done --pr ${PR} --confirm`))?.title).toContain("Run Loomwright's step");
    expect(loomwrightStepWords(held(`backlog-stamp 'a\u202eb' done --pr ${PR} --confirm`))?.title).toContain("a\\u202eb");
  });

  it("reads quoted words as a shell does", () => {
    expect(literalWords(`bash a'b c'"d e" x`)).toEqual(["bash", "ab cd e", "x"]);
    expect(literalWords("bash a\nb")).toBeUndefined();
    expect(literalWords("bash 'open")).toBeUndefined();
  });
});
