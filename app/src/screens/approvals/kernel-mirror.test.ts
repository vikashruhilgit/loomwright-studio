// The app's mirror of kernel facts the contract does not carry. Each is read
// from the kernel's own source, so a kernel change that the app does not
// follow fails here instead of showing the owner a stale line:
//
// - `KERNEL_APPLIED_ACTIONS` and `ALWAYS_REFUSED` in `kernel/src/approvals/store.ts`;
// - the character classes of `printable` in `kernel/src/notifications/cli.ts`;
// - the skill rules (D52): `SKILL_NAME_PATTERN` and `MAX_SKILL_NAME_CHARS` in `kernel/src/brain/skills.ts`,
//   `SKILL_PROPOSE_TOOL_NAME` and `writtenBody` in `kernel/src/brain/skill-propose.ts`, `SKILLS_DIR` in
//   `kernel/src/brain/memory.ts`, and `isSkillShape` with the `.md` rule in `kernel/src/gui/memory-paths.ts`;
// - the AUT-DISMISS "introduced by this PR" fact: `INTRODUCED_FIELD`, `GITHUB_PR_COMMITS_CAP` and the words of
//   `introducedLines` in `kernel/src/loomwright/dismiss-introduced.ts`.
import { describe, expect, it } from "vitest";
import {
  ALWAYS_REFUSED,
  KERNEL_APPLIED_ACTIONS,
  MAX_SKILL_NAME_CHARS,
  SKILLS_DIR,
  SKILL_NAME_PATTERN,
  SKILL_PROPOSAL_ACTION,
  alwaysRefusalFor,
  isSkillPath,
  kernelWillLine,
  playbookText,
  skillBodyAsWritten,
} from "./kernel-mirror";
import { BIDI_AND_SEPARATORS, CONTROLS } from "./printable";
import { GITHUB_PR_COMMITS_CAP, INTRODUCED_FIELD } from "./introduced";
import { DISMISS_HEADER, dismissDrafts, isFixSelected } from "./dismiss";
import { WAIVE_HEADER } from "./waiver";
import type { Approval } from "../../api/contract";

// The kernel's files are read from disk (`process.getBuiltinModule`: the
// renderer's tsconfig has no Node types, as in the components' CSS scans).
interface NodeFs {
  readFileSync(path: string, encoding: "utf8"): string;
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule("node:fs");
const here = (import.meta as unknown as { dirname: string }).dirname;
const KERNEL = `${here}/../../../../kernel/src`;
const approvalsStore = nodeFs.readFileSync(`${KERNEL}/approvals/store.ts`, "utf8");
const notificationsCli = nodeFs.readFileSync(`${KERNEL}/notifications/cli.ts`, "utf8");
const brainSkills = nodeFs.readFileSync(`${KERNEL}/brain/skills.ts`, "utf8");
const skillPropose = nodeFs.readFileSync(`${KERNEL}/brain/skill-propose.ts`, "utf8");
const brainMemory = nodeFs.readFileSync(`${KERNEL}/brain/memory.ts`, "utf8");
const memoryPaths = nodeFs.readFileSync(`${KERNEL}/gui/memory-paths.ts`, "utf8");
const appMirror = nodeFs.readFileSync(`${here}/kernel-mirror.ts`, "utf8");
const kernelIntroduced = nodeFs.readFileSync(`${KERNEL}/loomwright/dismiss-introduced.ts`, "utf8");
const appDismiss = nodeFs.readFileSync(`${here}/dismiss.ts`, "utf8");
const appIntroduced = nodeFs.readFileSync(`${here}/introduced.ts`, "utf8");

function approval(overrides: Partial<Approval> = {}): Approval {
  return {
    id: 1,
    requesting_agent: "wright",
    requesting_session: 3,
    action: "kernel_agent_create",
    payload: { tool: "mcp__kernel__kernel_agent_create" },
    requested_at: "2026-10-22T08:00:00.000Z",
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: { id: 4, slug: "crew-setup", version: 2 },
    ...overrides,
  };
}

describe("the kernel mirror", () => {
  it("D215: a waiver, and a note with words in it, are read as the kernel reads them", () => {
    const kernelPicks = nodeFs.readFileSync(`${KERNEL}/loomwright/answer-picks.ts`, "utf8");
    const appWaiver = nodeFs.readFileSync(`${here}/waiver.ts`, "utf8");
    expect(/export const WAIVE_HEADER = "([^"]+)";/.exec(kernelPicks)?.[1]).toBe(WAIVE_HEADER);
    expect(kernelPicks).toContain("const IS_WAIVE = /\\bwaiv/i;");
    expect(kernelPicks).toContain("header?.trim() === WAIVE_HEADER && answerNeeds(label).validation");
    expect(appWaiver).toContain("header?.trim() === WAIVE_HEADER && /\\bwaiv/i.test(label)");
    for (const source of [kernelPicks, appWaiver]) expect(source).toContain('/\\p{L}/u.test(note ?? "")');
  });

  it("D152: the AUT-DISMISS draft list is read as the kernel reads it, and Fix selected is the kernel's label", () => {
    const kernelPicks = nodeFs.readFileSync(`${KERNEL}/loomwright/answer-picks.ts`, "utf8");
    for (const line of ["const re = /(?:^|[\\s;:])(\\d{1,3})\\.\\s+\"/g;", "if (n !== marks.length + 1) continue;", "const draft = seg.search(/\"\\s+[—–-]+\\s+draft\\s/);"]) {
      expect(kernelIntroduced, line).toContain(line);
      expect(appDismiss, line).toContain(line);
    }
    expect(/export const DISMISS_HEADER = "([^"]+)";/.exec(kernelIntroduced)?.[1]).toBe(DISMISS_HEADER);
    expect(kernelPicks).toContain('export const FIX_SELECTED_LABEL = "Fix selected on this PR";');
    expect(kernelPicks).toContain('.startsWith("fix selected")');
    expect(isFixSelected("Fix selected on this PR (Recommended)")).toBe(true);
    expect(dismissDrafts('3 dismissed: 1. "Dismissed finding: a" — draft x.md; 2. "Dismissed finding: needs your ruling: b" — draft y.md')).toEqual([
      { n: 1, title: "a" },
      { n: 2, title: "needs your ruling: b" },
    ]);
  });

  it("the AUT-DISMISS fact's field, cap and words are the kernel's", () => {
    expect(/export const INTRODUCED_FIELD = "([^"]+)";/.exec(kernelIntroduced)?.[1]).toBe(INTRODUCED_FIELD);
    expect(/export const GITHUB_PR_COMMITS_CAP = (\d+);/.exec(kernelIntroduced)?.[1]).toBe(String(GITHUB_PR_COMMITS_CAP));
    for (const words of [
      'No "introduced by this PR" label: ',
      "No dismissed finding names a commit on this PR (",
      " commits read).",
      "Introduced by this PR: ",
      '"a dismissed finding"',
      ", which is on the PR's own branch (",
      " of a pull request's commits, so a finding naming an older one is not labelled.",
      "c.slice(0, 12)",
    ]) {
      expect(kernelIntroduced, words).toContain(words);
      expect(appIntroduced, words).toContain(words);
    }
  });

  it("KERNEL_APPLIED_ACTIONS names exactly the kernel's seven tools", () => {
    const block = /export const KERNEL_APPLIED_ACTIONS = \[([\s\S]*?)\] as const;/.exec(approvalsStore)?.[1];
    expect(block, "kernel/src/approvals/store.ts declares KERNEL_APPLIED_ACTIONS").toBeDefined();
    const kernelNames = [...(block ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(kernelNames).toEqual([
      "mcp__kernel__kernel_playbook_enable",
      "mcp__kernel__kernel_agent_create",
      "mcp__kernel__kernel_agent_update",
      "mcp__kernel__kernel_memory_propose",
      "mcp__kernel__kernel_skill_propose",
      "mcp__kernel__kernel_health_propose",
      "mcp__kernel__kernel_access_request",
    ]);
    expect(Object.keys(KERNEL_APPLIED_ACTIONS).sort()).toEqual([...kernelNames].sort());
  });

  it("ALWAYS_REFUSED is the kernel's sentence, word for word", () => {
    const kernel = /export const ALWAYS_REFUSED = "([^"]*)";/.exec(approvalsStore)?.[1];
    expect(kernel).toBe("always needs an approval the rail held from a playbook session");
    expect(ALWAYS_REFUSED).toBe(kernel);
  });

  it("printable's character classes are the kernel's", () => {
    const bidi = /const BIDI_AND_SEPARATORS = \/(\[[^\]]+\])\/g;/.exec(notificationsCli)?.[1];
    expect(bidi).toBe(BIDI_AND_SEPARATORS.source);
    expect(notificationsCli).toContain(`.replace(/${CONTROLS.source}/g`);
  });

  it("the skill name rule, the action and the skills folder are the kernel's", () => {
    expect(/export const SKILL_NAME_PATTERN = \/(.+)\/;/.exec(brainSkills)?.[1]).toBe(SKILL_NAME_PATTERN.source);
    expect(Number(/export const MAX_SKILL_NAME_CHARS = (\d+);/.exec(brainSkills)?.[1])).toBe(MAX_SKILL_NAME_CHARS);
    expect(/export const SKILL_PROPOSE_TOOL_NAME = "([^"]*)";/.exec(skillPropose)?.[1]).toBe(SKILL_PROPOSAL_ACTION);
    expect(/export const SKILLS_DIR = "([^"]*)";/.exec(brainMemory)?.[1]).toBe(SKILLS_DIR);
  });

  it("skillBodyAsWritten is the kernel's writtenBody, the same expression", () => {
    const kernel = /export function writtenBody\(body: string\): string \{\s*(return [^\n]+)/.exec(skillPropose)?.[1];
    const app = /export function skillBodyAsWritten\(body: string\): string \{\s*(return [^\n]+)/.exec(appMirror)?.[1];
    expect(kernel, "kernel/src/brain/skill-propose.ts declares writtenBody").toBeDefined();
    expect(app).toBe(kernel);
    expect(skillBodyAsWritten("# a\r\nb  \r\n\n")).toBe("# a\nb\n");
  });

  it("isSkillPath follows the kernel's skill shape: three segments, skills/ second, never shared, a .md file", () => {
    expect(memoryPaths).toContain('return segments.length === 3 && segments[1] === SKILLS_DIR && segments[0] !== "shared";');
    expect(memoryPaths).toContain('if (!name.endsWith(".md")) return refuse(400, "not_markdown");');
    expect(isSkillPath("wright/skills/deploy.md")).toBe(true);
    for (const path of ["wright/lessons.md", "shared/skills/x.md", "wright/skills/.md", "wright/skills/a/b.md", "wright/skills/x.txt", "/skills/x.md"]) expect(isSkillPath(path), path).toBe(false);
  });
});

describe("what the screen derives from it", () => {
  it("names what the kernel will do for each kernel-applied tool, and nothing for any other tool", () => {
    expect(kernelWillLine(approval())).toBe("The kernel creates this crew member when you allow it.");
    expect(kernelWillLine(approval({ payload: { tool: "mcp__kernel__kernel_playbook_enable" } }))).toBe("The kernel enables this playbook when you allow it.");
    expect(kernelWillLine(approval({ payload: { tool: "mcp__kernel__kernel_agent_update" } }))).toMatch(/changes this crew member/);
    expect(kernelWillLine(approval({ payload: { tool: "mcp__kernel__kernel_skill_propose" } }))).toMatch(/saves this skill/);
    expect(kernelWillLine(approval({ payload: { tool: "Bash", command: "ls" } }))).toBeUndefined();
    expect(kernelWillLine(approval({ payload: { tool: "toString" } }))).toBeUndefined();
    expect(kernelWillLine(approval({ payload: "mcp__kernel__kernel_agent_create" }))).toBeUndefined();
    expect(kernelWillLine(approval({ payload: null }))).toBeUndefined();
  });

  it("refuses always before asking only when there is no playbook, with the kernel's sentence", () => {
    expect(alwaysRefusalFor(approval({ playbook: null }))).toBe("always needs an approval the rail held from a playbook session; approve it once");
    expect(alwaysRefusalFor(approval())).toBeUndefined();
  });

  it("writes the playbook as the CLI does: slug or #id, then v<n> when recorded, escaped", () => {
    expect(playbookText({ id: 4, slug: "crew-setup", version: 2 })).toBe("playbook crew-setup v2");
    expect(playbookText({ id: 4, slug: null, version: null })).toBe("playbook #4");
    expect(playbookText({ id: 4, slug: "evil\u202egnp", version: 1 })).toBe("playbook evil\\u202egnp v1");
  });
});
