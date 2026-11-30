// The skill proposal card (D52): what a pending `kernel_skill_propose` approval
// asks, drawn so the owner reads it before allowing it. An agent proposes saving
// a method as `memory/<agent>/skills/<name>.md`; on Allow once the kernel writes
// the body there, replacing the whole file when one exists (nothing is merged).
//
// - The facts come from `skillProposalOf`, read from the rail payload's `input`
//   by type only (the kernel's applier reads the same fields); the agent is the
//   approval's `requesting_agent` (the session's, never the input).
// - New or replace is read live: while the approval is pending the card reads
//   the file's current text (`GET /memory/file`) when it renders, and again when
//   the feed says memory changed, and shows a line diff (`lineDiff`, the Memory
//   screen's own) of that text against the body as the kernel will write it. So
//   the card always shows what Allow once will replace, including the owner's
//   own edits since the proposal was made.
// - The name, the body and the evidence are untrusted data: every string goes
//   through `printable` and is rendered as React text, never as markup.
// - A proposal is asked every time: the screen offers Allow once and Deny only
//   (`isSkillProposal` is the screen's no-Always gate, keyed on the action).
import { useEffect, useId, useMemo, useState } from "react";
import type { Approval, StudioBridge } from "../../api/contract";
import { DiffView } from "../../components/DiffView/DiffView";
import { useLiveStore } from "../../store/react";
import { isFileBody, lf, lineDiff, memoryRefetchMark } from "../memory/model";
import { payloadTool } from "./kernel-mirror";
import { printable } from "./printable";
import "./approvals.css";

/** The action the rail files a skill proposal under (the kernel's `SKILL_PROPOSE_TOOL_NAME`). */
export const SKILL_PROPOSAL_ACTION = "kernel_skill_propose";

/** Why `always` is never sent for a skill proposal. */
export const SKILL_ALWAYS_REFUSED = "A skill is asked every time, so there is no standing allowance for it. Nothing was sent; allow it once or deny it.";

/** The kernel's name grammar (`SKILL_NAME_PATTERN`, at most `MAX_SKILL_NAME_CHARS` = 64): anything else is refused before the hold. */
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_SKILL_NAME_CHARS = 64;

/** What a skill proposal says. Raw text: rendered through `printable`. */
export interface SkillProposal {
  readonly name: string;
  /** `<agent>/skills/<name>.md`, the path under `memory/` (what `GET /memory/file` reads). */
  readonly file: string;
  /** `memory/<agent>/skills/<name>.md`, as shown. */
  readonly path: string;
  /** The body as the kernel writes it (`skillBodyAsWritten`). */
  readonly body: string;
  readonly evidence: string;
}

/** Whether `a` is a skill proposal, by its action alone: the no-Always gate keys on this, never on whether the fields read. */
export function isSkillProposal(a: Approval): boolean {
  return a.action === SKILL_PROPOSAL_ACTION;
}

/** The body as the kernel writes it: CRLF as LF, trailing whitespace dropped, one trailing newline (`skill-propose.ts`). */
export function skillBodyAsWritten(body: string): string {
  return `${body.replace(/\r\n?/g, "\n").replace(/\s+$/, "")}\n`;
}

/** The proposal an approval carries, or `undefined` when it is not one or a field does not read (no card then; the payload well still shows it). */
export function skillProposalOf(a: Approval): SkillProposal | undefined {
  if (!isSkillProposal(a) || payloadTool(a.payload) !== `mcp__kernel__${SKILL_PROPOSAL_ACTION}`) return undefined;
  const input = (a.payload as { input?: unknown }).input;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const { name, body, evidence } = input as Record<string, unknown>;
  if (typeof name !== "string" || name.length > MAX_SKILL_NAME_CHARS || !SKILL_NAME.test(name) || typeof body !== "string" || typeof evidence !== "string") return undefined;
  const file = `${a.requesting_agent}/skills/${name}.md`;
  return { name, file, path: `memory/${file}`, body: skillBodyAsWritten(body), evidence };
}

/** What is saved at the skill's path now, as last read. */
export type SkillCurrent =
  | { readonly state: "reading" }
  | { readonly state: "new" }
  | { readonly state: "replace"; readonly text: string }
  | { readonly state: "unread"; readonly reason: string };

/** One read of the file the skill would be written to: `not_found` is a new skill; any other refusal (or no answer) is unread. */
export async function readCurrentSkill(api: StudioBridge, file: string): Promise<SkillCurrent> {
  try {
    const result = await api.request<unknown>({ method: "GET", path: "/memory/file", query: { path: file } });
    if (result.ok) return isFileBody(result.body) ? { state: "replace", text: lf(result.body.content) } : { state: "unread", reason: `${result.status} · invalid_response` };
    if ("connection" in result) return { state: "unread", reason: "the kernel isn't answering" };
    const code = (result.body as { error?: unknown } | null)?.error;
    if (result.status === 404 && code === "not_found") return { state: "new" };
    return { state: "unread", reason: `${result.status} · ${printable(typeof code === "string" ? code : "unknown_error")}` };
  } catch {
    return { state: "unread", reason: "the kernel isn't answering" };
  }
}

export interface SkillProposalCardProps {
  readonly api: StudioBridge;
  readonly proposal: SkillProposal;
  /** Read the current text (a pending approval). A decided one reads nothing: what is on disk now is no longer what it asked. */
  readonly live: boolean;
}

export function SkillProposalCard({ api, proposal, live }: SkillProposalCardProps) {
  const titleId = useId();
  const { eventLog } = useLiveStore(api);
  // A `memory_updated` (the owner's edit, another skill applied) reads the file again.
  const mark = memoryRefetchMark(eventLog);
  const [current, setCurrent] = useState<SkillCurrent>({ state: "reading" });
  useEffect(() => {
    if (!live) return;
    let mounted = true;
    void readCurrentSkill(api, proposal.file).then((next) => {
      if (mounted) setCurrent(next);
    });
    return () => {
      mounted = false;
    };
  }, [api, proposal.file, live, mark]);
  const body = printable(proposal.body, true);
  const hunks = useMemo(() => (current.state === "replace" ? lineDiff(printable(current.text, true), body) : undefined), [current, body]);

  return (
    <section className="approvals-merge" aria-labelledby={titleId} data-testid="skill-card" data-skill-state={live ? current.state : undefined}>
      <header className="approvals-merge-head">
        <h3 className="approvals-merge-title" id={titleId}>
          Save a skill as <code className="approvals-mono" data-testid="skill-path">{printable(proposal.path)}</code>
        </h3>
      </header>
      <dl className="approvals-merge-body">
        <div className="approvals-merge-row">
          <dt className="approvals-label">Name</dt>
          <dd className="approvals-merge-value">
            <code className="approvals-mono" data-testid="skill-name">
              {printable(proposal.name)}
            </code>
          </dd>
        </div>
        {live ? (
          <div className="approvals-merge-row">
            <dt className="approvals-label">On disk</dt>
            <dd className="approvals-merge-value">
              <p className="approvals-merge-text" data-testid="skill-current">
                {current.state === "reading"
                  ? "Reading the file saved there now…"
                  : current.state === "new"
                    ? "A new skill: no file is saved there now."
                    : current.state === "replace"
                      ? "Replaces the skill saved there now, the whole file. The changes are below, read just now."
                      : `Couldn't read the file saved there now (${current.reason}). If one exists, Allow once replaces the whole file.`}
              </p>
            </dd>
          </div>
        ) : null}
      </dl>
      {current.state === "replace" && live ? (
        <div className="approvals-well" data-testid="skill-diff">
          <div className="approvals-well-head">
            <span>Changes to the saved skill</span>
            <span className="approvals-spacer" />
            <span className="approvals-well-note">untrusted text</span>
          </div>
          {hunks === null || hunks === undefined ? (
            <p className="approvals-well-note">These texts are too large to compare here. The proposed text is shown in full below.</p>
          ) : (
            <DiffView path={printable(proposal.path)} scope="saved now to proposed" hunks={hunks} />
          )}
        </div>
      ) : null}
      <div className="approvals-well">
        <div className="approvals-well-head">
          <span>Skill text, as it will be written</span>
          <span className="approvals-spacer" />
          <span className="approvals-well-note">untrusted text</span>
        </div>
        <pre className="approvals-pre" data-testid="skill-body">
          {body}
        </pre>
      </div>
      <div className="approvals-well">
        <div className="approvals-well-head">
          <span>Evidence</span>
          <span className="approvals-spacer" />
          <span className="approvals-well-note">untrusted text</span>
        </div>
        <pre className="approvals-pre" data-testid="skill-evidence">
          {printable(proposal.evidence, true)}
        </pre>
      </div>
      <p className="approvals-merge-gate" data-testid="skill-gate">
        <strong>Nothing is written until you allow it.</strong> On Allow once the kernel writes this text to the file. A skill is saved text the agent reads: it never grants a tool or a permission. A skill is asked every time.
      </p>
    </section>
  );
}
