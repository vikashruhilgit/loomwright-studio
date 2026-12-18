// D137: an agent's words reach the owner with kernel internals left out. Fixtures are the live 2026-12-17 messages
// (sessions 730, 733 and 734, `studio.db`, read-only), shortened, with the home folder renamed.
import { describe, expect, it } from "vitest";
import { OWNER_WORDING_RULE, droppedNote, isInternal, ownerMessage, ownerWords, proseInternal } from "../src/automate/owner-words.js";

const SESSION_730 = `The run is waiting on you to merge two PRs. Nothing else can move until then.

- **PR 1221:** open, from lane L21 ("reviewer checks what a changed contract breaks").
- **PR 1222:** open, from lane L22 ("selvedge setup scout learns the app").

Once you merge one or both PRs, run \`/loomwright:automate --resume automate-2026-12-09-005520\` again. That closes out the merged lanes.

I wrote nothing to the run file in this pass.

**Details**
- Loop step: \`automate-next-step --resume\` answered \`coordinator_run\` (parallel 3).
- \`fleet-closeout\` printed \`waiting — L21 awaiting_merge\`.`;

const SESSION_733 = `\`/automate\` stopped before intake. Nothing was created: no run file, no lock, no lanes.

The metadata-branch pull failed. Two requirement files conflict with the remote copy:

- \`.supervisor/requirements/2026-11-02-170050-reviewer-checks-what-a-changed-contract-breaks.md\`

**What you need to do**
1. For each of the two files, make the local copy agree with the remote. The skill's recipe is \`git show origin/<branch>:<path> > <path>\`, merging any local edit in by hand. \`<branch>\` is what \`bash /Users/owner/.claude/plugins/cache/atelier/loomwright/18.28.0/scripts/setup-memory.sh mode\` prints.
2. Re-run \`/loomwright:automate --backlog /Users/owner/studio-work/loomwright/.supervisor/requirements/_BACKLOG.md --limit 43 --parallel 5\`.`;

const SESSION_734 = `The run did not start. Writing its run file was refused, so nothing has been queued or launched.

**What failed**
- That \`Write\` was refused with \`PreToolUse:Write hook error: loomwright_run_state\` and no reason.

**What I need from you**
- Check what \`loomwright_run_state\` rejects.
- Or tell me whether to retry with the Current block trimmed.`;

describe("D137: ownerWords", () => {
  it("drops the slash command the owner was told to run, and the Details log (session 730)", () => {
    const w = ownerWords(SESSION_730);
    expect(w.text).toContain("The run is waiting on you to merge two PRs.");
    expect(w.text).toContain("**PR 1221:** open, from lane L21");
    expect(w.text).toContain("That closes out the merged lanes.");
    expect(w.text).not.toMatch(/loomwright:automate|--resume|fleet-closeout|coordinator_run|Details/);
    expect(w.dropped).toBeGreaterThanOrEqual(4);
  });

  it("drops hand-fix recipes, script paths and re-run commands, keeping the outcome (session 733)", () => {
    const w = ownerWords(SESSION_733);
    expect(w.text).toContain("Nothing was created: no run file, no lock, no lanes.");
    expect(w.text).toContain("Two requirement files conflict with the remote copy:");
    // A relative path in a code span keeps only its file name.
    expect(w.text).toContain("2026-11-02-170050-reviewer-checks-what-a-changed-contract-breaks.md");
    expect(w.text).not.toMatch(/\.supervisor\/|git show|setup-memory|Re-run|\/Users\/|\/loomwright:/);
  });

  it("drops hook and tool names the owner was asked to check (session 734)", () => {
    const w = ownerWords(SESSION_734);
    expect(w.text).toContain("The run did not start.");
    expect(w.text).toContain("Or tell me whether to retry with the Current block trimmed.");
    expect(w.text).not.toMatch(/loomwright_run_state|PreToolUse/);
  });

  it("keeps plain text untouched and counts nothing", () => {
    expect(ownerWords("Two PRs wait for your merge. Merge them and the run carries on.")).toEqual({ text: "Two PRs wait for your merge. Merge them and the run carries on.", dropped: 0 });
    expect(ownerWords("Lane `L4` asks about the `/verify` row.").text).toBe("Lane L4 asks about the /verify row.");
  });

  // Review of #522 (second round): the live shapes without backticks must be caught too.
  it("drops bare (unbackticked) internals in prose", () => {
    for (const text of [
      "Run /automate --resume automate-2026-12-09-005520 again.",
      "Check what loomwright_run_state rejects.",
      "Run git show origin/main:file.md to fix this.",
      "Use the --resume flag when trying again.",
      "Run scripts/fix.py to patch it.",
      "Run deploy.sh first.",
      "Look in /tmp/studio-work/loomwright for it.",
      "The lane-status helper printed it.",
      "Its PreToolUse hook refused the call.",
      "Run bash -c true first.",
      // Review of #522, round 3: a bare slash command given as an instruction, with no flag after it.
      "Run /automate again to retry.",
      "Then re-run `/automate` again.",
      "Try /loomwright:review-pr on it.",
      // Round 5: words between the verb and the command, and other verb forms.
      "You should launch a new `/automate` run to fix this.",
      "Try running `/automate` again.",
      "You could launch a /automate run to retry this.",
      "Re-running /review-pr would clear it.",
      // Round 6: command words beyond the short list, and any command span given as an instruction.
      "Run `docker system prune` to free the disk.",
      "Execute `launchctl kickstart -k gui/501/x` to restart it.",
      "Paste `mkdir -p x` into a terminal.",
      // Round 7: the same command lines with no backticks.
      "Run pip install -r requirements.txt to fix the dependency error.",
      "Run docker system prune to free the disk.",
      "Run kubectl delete pod x to clear it.",
      "Run chmod +x setup to fix permissions.",
      "You can fix this by running make clean first.",
      "The fix is curl -fsSL example.com and a retry.",
      "Run node tools/fix first.",
    ]) {
      expect(ownerWords(text), text).toEqual({ text: "", dropped: 1 });
    }
  });

  it("drops an instruction split over two lines, both halves (round 6)", () => {
    expect(ownerWords("You should run this again:\n`/automate`")).toEqual({ text: "", dropped: 1 });
    expect(ownerWords("Two PRs wait.\nTo retry, run:\n- `docker system prune`\nThen merge.")).toEqual({ text: "Two PRs wait.\nThen merge.", dropped: 1 });
    // A line ending in a colon before ordinary text is judged alone.
    expect(ownerWords("Two requirement files conflict:\n- item-10.md")).toEqual({ text: "Two requirement files conflict:\n- item-10.md", dropped: 0 });
  });

  it("cuts a bare relative path in prose to its file name, as in a code span; a URL stays whole (review of #522)", () => {
    expect(ownerWords("Two edits wait in kernel/src/config.yaml and docs/plan.md.")).toEqual({ text: "Two edits wait in config.yaml and plan.md.", dropped: 0 });
    expect(ownerWords("Two edits wait in `kernel/src/config.yaml`.")).toEqual({ text: "Two edits wait in config.yaml.", dropped: 0 });
    expect(ownerWords("See https://github.com/o/r/blob/main/docs/plan.md for the plan.")).toEqual({ text: "See https://github.com/o/r/blob/main/docs/plan.md for the plan.", dropped: 0 });
    expect(ownerWords("It is 1/2.5 done and/or close.")).toEqual({ text: "It is 1/2.5 done and/or close.", dropped: 0 });
  });

  it("keeps ordinary prose that only resembles an internal", () => {
    for (const text of [
      "The git history shows two merges.",
      "Lane L21 is awaiting_merge; merge PR 1221.",
      "A well-known follow-up waits on the run-time check.",
      "Should I also update app.ts for the new validator?",
      "The plan was reviewed twice.",
      "Lane L4 asks about the /verify row.",
      "The /automate run used 5 lanes.",
      "Did the run make progress overnight?",
      "Two runs open pull requests at once.",
      "The docker image built in 4 minutes.",
      "Run the checks again from the card.",
    ]) {
      expect(ownerWords(text), text).toEqual({ text, dropped: 0 });
    }
    // An option label in a code span is no command: it stays, without its backticks.
    expect(ownerWords("Pick `Keep slot` on the card.")).toEqual({ text: "Pick Keep slot on the card.", dropped: 0 });
    expect(ownerWords("Use `Keep slot, always unavailable` here.")).toEqual({ text: "Use Keep slot, always unavailable here.", dropped: 0 });
    expect(proseInternal("(--parallel)")).toBe(true);
    expect(proseInternal("-")).toBe(false);
  });

  it("drops a fenced block whole", () => {
    expect(ownerWords("Do this:\n```\nbash x.sh\n```\nThen wait.")).toEqual({ text: "Do this:\nThen wait.", dropped: 1 });
  });

  it("classifies internals", () => {
    for (const s of ["/loomwright:automate --resume x", "bash scripts/a.sh", "loomwright_run_state", "kernel_notify", "PreToolUse:Write", "/Users/x/y", "~/x", "lane-status", "meta-entry", "--parallel 5"]) expect(isInternal(s), s).toBe(true);
    for (const s of ["L21", "PR 1221", "Resume", "safe", "awaiting merge", "item-10.md", "/verify", "app.ts"]) expect(isInternal(s), s).toBe(false);
    for (const s of ["./run.py", "scripts/check.sh", "node build.js", "deploy.sh"]) expect(isInternal(s), s).toBe(true);
  });

  it("keeps a question that only names a source file (review of PR #522)", () => {
    expect(ownerWords("Should I also update `app.ts` for the new validator?")).toEqual({ text: "Should I also update app.ts for the new validator?", dropped: 0 });
    expect(ownerWords("Run `scripts/check.sh` first. Then merge.")).toEqual({ text: "Then merge.", dropped: 1 });
  });

  it("notes what it left out, and stands in when nothing is left", () => {
    expect(droppedNote(0)).toBe("");
    expect(droppedNote(2)).toContain("left out 2 technical lines");
    expect(ownerMessage(SESSION_734)).toMatch(/left out \d+ technical lines/);
    expect(ownerMessage("`bash a.sh`")).toContain("Only technical details");
    expect(ownerMessage("")).toBe("");
  });

  it("the wording rule asks for outcome and decision and forbids handing the owner internals", () => {
    expect(OWNER_WORDING_RULE).toContain("what happened and what decision is needed, in plain words");
    expect(OWNER_WORDING_RULE).toMatch(/never give them a command, script, flag, hook or tool name, or file path/);
    expect(OWNER_WORDING_RULE).toContain("Retry, Resume, Reply");
  });
});
