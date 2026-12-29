// The kernel facts the app needs and the contract does not carry: the two the
// Approvals screen reads from `kernel/src/approvals/store.ts`, and the skill
// rules (D52) the skill card and the Memory screen read from
// `kernel/src/brain/skills.ts`, `kernel/src/brain/skill-propose.ts` and
// `kernel/src/gui/memory-paths.ts`. The app has no other copy of them;
// `kernel-mirror.test.ts` reads the kernel files and fails if any drifts.
import type { Approval } from "../../api/contract";
import { printable } from "./printable";

/**
 * The kernel tools the kernel applies itself when the owner allows them once
 * (`KERNEL_APPLIED_ACTIONS`), each with the one line the screen shows about
 * what the kernel will do.
 */
export const KERNEL_APPLIED_ACTIONS = {
  mcp__kernel__kernel_playbook_enable: "The kernel enables this playbook when you allow it.",
  mcp__kernel__kernel_agent_create: "The kernel creates this crew member when you allow it.",
  mcp__kernel__kernel_agent_update: "The kernel changes this crew member's charter when you allow it.",
  mcp__kernel__kernel_memory_propose: "The kernel adds this entry, dated, to the agent's memory file when you allow it.",
  mcp__kernel__kernel_skill_propose: "The kernel saves this skill to the agent's skills folder when you allow it, replacing the whole file if one is there.",
  mcp__kernel__kernel_health_propose: "The kernel carries out this machine action (hold, release, lane stop, kill or clean-up) when you allow it, after checking it again.",
  mcp__kernel__kernel_access_request: "Wright gets this when you allow it, until you take it back in Settings.",
} as const satisfies Readonly<Record<string, string>>;

/**
 * What ⇧A says on a card no playbook asked for, on every surface: such a card has no Always button. It is true for both
 * refusals the kernel can give (`ALWAYS_REFUSED`: asked for by its agent, or held from a session with no playbook), which
 * the contract's `Approval` cannot tell apart: it has no `source` field.
 */
export const ALWAYS_INELIGIBLE = "Always works only for a card a playbook asked for, so there is no standing allowance for this one. Nothing was sent; allow it once or deny it.";

/** The action the rail files a skill proposal under (the kernel's `SKILL_PROPOSE_TOOL_NAME`, `skill-propose.ts`). */
export const SKILL_PROPOSAL_ACTION = "kernel_skill_propose";

/** The action the rail files Wright's access request under (the kernel's `ACCESS_REQUEST_TOOL_NAME`, `brain/access.ts`, D217). */
export const ACCESS_REQUEST_ACTION = "kernel_access_request";

/** A skill name's grammar (the kernel's `SKILL_NAME_PATTERN`, `skills.ts`): anything else is refused before the hold. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A skill name's most characters (the kernel's `MAX_SKILL_NAME_CHARS`, `skills.ts`). */
export const MAX_SKILL_NAME_CHARS = 64;

/** The folder under an agent's memory folder that holds its skills (the kernel's `SKILLS_DIR`, `brain/memory.ts`). */
export const SKILLS_DIR = "skills";

/** The body as the kernel writes it (`writtenBody`, `skill-propose.ts`): CRLF as LF, trailing whitespace dropped, one trailing newline. */
export function skillBodyAsWritten(body: string): string {
  return `${body.replace(/\r\n?/g, "\n").replace(/\s+$/, "")}\n`;
}

/**
 * Whether `path` is one of an agent's skill files, `<agent>/skills/<file>.md` (D52, the kernel's `isSkillShape` in
 * `gui/memory-paths.ts` plus its `.md` rule): the only memory file the owner can delete (`DELETE /memory/file`
 * refuses every other path). `shared` has no skills.
 */
export function isSkillPath(path: string): boolean {
  const parts = path.split("/");
  return parts.length === 3 && parts[0] !== "" && parts[0] !== "shared" && parts[1] === SKILLS_DIR && (parts[2] as string).length > ".md".length && (parts[2] as string).endsWith(".md");
}

/** The payload's `tool`, when it is a string. */
export function payloadTool(payload: unknown): string | undefined {
  const tool = typeof payload === "object" && payload !== null ? (payload as { tool?: unknown }).tool : undefined;
  return typeof tool === "string" ? tool : undefined;
}

/** What the kernel will do on Allow once, for a kernel-applied tool; `undefined` otherwise. */
export function kernelWillLine(approval: Approval): string | undefined {
  const tool = payloadTool(approval.payload);
  if (tool === undefined || !Object.hasOwn(KERNEL_APPLIED_ACTIONS, tool)) return undefined;
  return KERNEL_APPLIED_ACTIONS[tool as keyof typeof KERNEL_APPLIED_ACTIONS];
}

/**
 * Why "Always for this playbook" is not offered, when the app can tell before
 * asking: only `playbook === null` (the contract has no eligibility field).
 * Every other refusal is the kernel's `409 always_not_supported` answer.
 */
export function alwaysRefusalFor(approval: Approval): string | undefined {
  return approval.playbook === null ? ALWAYS_INELIGIBLE : undefined;
}

/** `playbook <slug> v<n>`, escaped: its id when the slug is unknown, no version when none was recorded (the CLI's `playbookText`). */
export function playbookText(playbook: NonNullable<Approval["playbook"]>): string {
  const name = playbook.slug === null ? `#${playbook.id}` : printable(playbook.slug);
  return `playbook ${name}${playbook.version === null ? "" : ` v${playbook.version}`}`;
}
