// @vitest-environment jsdom
// The skill proposal card (D52): the path, the name, the body as the kernel writes it and the evidence as
// untrusted text, never markup; new or replace read live through `GET /memory/file`, the replace drawn as a
// line diff of the text saved now against the proposed text; a decided one reads nothing.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiResult, Approval } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { SKILL_ALWAYS_REFUSED, SKILL_PROPOSAL_ACTION, SkillProposalCard, isSkillProposal, skillBodyAsWritten, skillProposalOf } from "./SkillProposalCard";
import type { SkillProposal } from "./SkillProposalCard";

afterEach(cleanup);

function held(input: unknown, overrides: Partial<Approval> = {}): Approval {
  return {
    id: 7,
    requesting_agent: "wright",
    requesting_session: 3,
    action: SKILL_PROPOSAL_ACTION,
    payload: { tool: "mcp__kernel__kernel_skill_propose", input, cwd: "/" },
    requested_at: "2026-12-01T10:00:00.000Z",
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
    ...overrides,
  };
}

const BODY = "# Review a PR\r\n\r\nRead the diff first.\r\nRun the tests.\r\n\r\n";
const INPUT = { name: "review-a-pr", body: BODY, evidence: "session 1: it worked\n<img src=x onerror=alert(1)>\u001b[2J", idempotency_key: "k1" };
const SAVED = "# Review a PR\n\nRead the diff first.\nAsk the author.\n";

function proposal(input: unknown = INPUT): SkillProposal {
  const p = skillProposalOf(held(input));
  if (p === undefined) throw new Error("no proposal");
  return p;
}

let nextEventId = 1;
function kernelWith(file: (path: string) => ApiResult<unknown>): FakeBridge {
  const fake = fakeBridge();
  fake.route("GET /status", () => ok({ kernel: { version: "0", uptime_s: 1, pid: 1 } }));
  fake.route("GET /memory/file", (req) => file(req.query?.path ?? ""));
  return fake;
}
const fileReads = (fake: FakeBridge): unknown[] => fake.requestsTo("GET /memory/file").map((r) => r.req.query);

describe("skillProposalOf", () => {
  it("reads the name, body and evidence from the rail payload's input, the agent from the approval; the body as the kernel writes it", () => {
    expect(skillProposalOf(held(INPUT))).toEqual({
      name: "review-a-pr",
      file: "wright/skills/review-a-pr.md",
      path: "memory/wright/skills/review-a-pr.md",
      body: "# Review a PR\n\nRead the diff first.\nRun the tests.\n",
      evidence: INPUT.evidence,
    });
    expect(skillProposalOf(held(INPUT, { requesting_agent: "mason" }))?.path).toBe("memory/mason/skills/review-a-pr.md");
    expect(skillBodyAsWritten("a  \n\n")).toBe("a\n");
  });

  it("is undefined for another action or tool, a name outside the kernel's grammar, or a field of the wrong type", () => {
    expect(skillProposalOf(held(INPUT, { action: "kernel_memory_propose" }))).toBeUndefined();
    expect(skillProposalOf(held(INPUT, { payload: { tool: "mcp__kernel__kernel_memory_propose", input: INPUT } }))).toBeUndefined();
    for (const name of ["a/b", "..", "Deploy", "two words", "/etc/x", "", "a".repeat(65), "x-", 3]) expect(skillProposalOf(held({ ...INPUT, name })), String(name)).toBeUndefined();
    expect(skillProposalOf(held({ ...INPUT, name: "a".repeat(64) }))?.name).toHaveLength(64);
    expect(skillProposalOf(held({ ...INPUT, body: 5 }))).toBeUndefined();
    expect(skillProposalOf(held(null))).toBeUndefined();
  });

  it("the no-Always gate keys on the action alone", () => {
    expect(isSkillProposal(held(null))).toBe(true);
    expect(isSkillProposal(held(INPUT, { action: "kernel_memory_propose" }))).toBe(false);
    expect(SKILL_ALWAYS_REFUSED).toMatch(/asked every time/);
  });
});

describe("SkillProposalCard", () => {
  it("a new skill: no file at the path, so it says so and draws no diff; the body and evidence are escaped text in untrusted wells", async () => {
    const fake = kernelWith(() => ({ ok: false, status: 404, body: { error: "not_found" } }));
    const { container } = render(<SkillProposalCard api={fake.bridge} proposal={proposal()} live />);
    expect(screen.getByTestId("skill-path").textContent).toBe("memory/wright/skills/review-a-pr.md");
    expect(screen.getByTestId("skill-name").textContent).toBe("review-a-pr");
    await waitFor(() => expect(screen.getByTestId("skill-current").textContent).toBe("A new skill: no file is saved there now."));
    expect(fileReads(fake)).toEqual([{ path: "wright/skills/review-a-pr.md" }]);
    expect(screen.queryByTestId("skill-diff")).toBeNull();
    expect(screen.getByTestId("skill-body").textContent).toBe("# Review a PR\n\nRead the diff first.\nRun the tests.\n");
    const evidence = screen.getByTestId("skill-evidence");
    expect(evidence.textContent).toBe("session 1: it worked\n<img src=x onerror=alert(1)>\\x1b[2J");
    expect(container.querySelector("img")).toBeNull();
    expect(evidence.closest(".approvals-well")?.querySelector(".approvals-well-note")?.textContent).toBe("untrusted text");
    expect(screen.getByTestId("skill-body").closest(".approvals-well")?.querySelector(".approvals-well-note")?.textContent).toBe("untrusted text");
    const gate = screen.getByTestId("skill-gate").textContent ?? "";
    expect(gate).toContain("Nothing is written until you allow it.");
    expect(gate).toContain("it never grants a tool or a permission");
    expect(container.textContent).not.toMatch(/Claude Code/i);
  });

  it("a replace: the text saved now, read live, is drawn as a line diff against the proposed text", async () => {
    const fake = kernelWith((path) => ok({ path, content: SAVED.replace(/\n/g, "\r\n"), content_hash: "h1" }));
    render(<SkillProposalCard api={fake.bridge} proposal={proposal()} live />);
    await waitFor(() => expect(screen.getByTestId("skill-current").textContent).toMatch(/^Replaces the skill saved there now, the whole file\./));
    const diff = within(screen.getByTestId("skill-diff")).getByRole("region", { name: "Diff of memory/wright/skills/review-a-pr.md" });
    const dels = [...diff.querySelectorAll('[data-line="del"]')].map((l) => l.textContent ?? "");
    const adds = [...diff.querySelectorAll('[data-line="add"]')].map((l) => l.textContent ?? "");
    expect(dels).toHaveLength(1);
    expect(dels[0]).toContain("Ask the author.");
    expect(adds).toHaveLength(1);
    expect(adds[0]).toContain("Run the tests.");
  });

  it("reads the file again when the feed says memory changed, so the diff shows the owner's own edit", async () => {
    let saved = SAVED;
    const fake = kernelWith((path) => ok({ path, content: saved, content_hash: "h" }));
    render(<SkillProposalCard api={fake.bridge} proposal={proposal()} live />);
    await waitFor(() => expect(screen.getByTestId("skill-diff")).toBeTruthy());
    saved = "# Review a PR\n\nRead the diff first.\nRun the tests.\nOwner line.\n";
    const id = nextEventId++;
    act(() => fake.emit({ type: "event", id, at: new Date(id * 1000).toISOString(), kind: "memory_updated", session_id: null, task_id: null, payload: {} }));
    await waitFor(() => expect(fileReads(fake).length).toBeGreaterThanOrEqual(2));
    await waitFor(() => {
      const diff = screen.getByTestId("skill-diff");
      expect(diff.querySelectorAll('[data-line="add"]')).toHaveLength(0);
      expect([...diff.querySelectorAll('[data-line="del"]')].map((l) => l.textContent ?? "").join()).toContain("Owner line.");
    });
  });

  it("an unread file says so: Allow once replaces the whole file if one exists", async () => {
    const fake = kernelWith(() => ({ ok: false, status: 400, body: { error: "path_protected" } }));
    render(<SkillProposalCard api={fake.bridge} proposal={proposal()} live />);
    await waitFor(() => expect(screen.getByTestId("skill-current").textContent).toBe("Couldn't read the file saved there now (400 · path_protected). If one exists, Allow once replaces the whole file."));
    expect(screen.queryByTestId("skill-diff")).toBeNull();
  });

  it("a decided proposal reads nothing and draws no new-or-replace line", async () => {
    const fake = kernelWith((path) => ok({ path, content: SAVED, content_hash: "h" }));
    render(<SkillProposalCard api={fake.bridge} proposal={proposal()} live={false} />);
    await act(async () => undefined);
    expect(fileReads(fake)).toEqual([]);
    expect(screen.queryByTestId("skill-current")).toBeNull();
    expect(screen.queryByTestId("skill-diff")).toBeNull();
    expect(screen.getByTestId("skill-body")).toBeTruthy();
  });
});
