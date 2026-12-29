// @vitest-environment jsdom
// Chat's charter card (phase 8 item 18d): the compact plain view first, the
// complete details on request with copy, Ask or change posting a Reply into the
// drafting thread, older versions collapsed as "Replaced by v<n>", the
// workspace question, and the Create / Deny writes (moved from cards.test.tsx).
// Every kernel string is fake data; the clipboard and folder picker are stubs.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { startTransition, useLayoutEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, Approval, McpCapability, McpConnection, McpConnectionKind, SavedWorkspace, ThreadFigures } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { COPY_ALL, COPY_FAILED, SHOW_DETAILS, copiedLine, totalLine } from "../approvals/CharterDisplay";
import { printable } from "../approvals/printable";
import { ASK_LABEL, CLONE_NOT_BUILT, NOT_LOADED, READ_FAILED, WORKSPACE_SENT, WorkspaceQuestion, askText, cloneText, folderText } from "./CharterAsk";
import { CHOOSE_ACCESS, CHOOSE_WORKSPACE, CONNECT_TRACKER, CapabilityList, REPLACED_BY, RETRY_TRACKER_READ, TRACKER_READ_DEADLINE_MS, TrackerPanel, VERSIONS_FAILED, olderVersions } from "./CharterCard";
import { rememberSummarized } from "./continuity";
import { T0, approval, eventFrame, kit, message, renderChat, resetChat, thread } from "./testkit";
import type { Kit } from "./testkit";

const K = "mcp__kernel__";
const CREATE = `${K}kernel_agent_create`;
const UPDATE = `${K}kernel_agent_update`;
const SESSION = 31;
const XSS_IMG = '<img src=x onerror="window.__pwned=1">';

/** A `role.md` long enough that the whole display is past the old 4,000-character cut. */
const ROLE_LINES = ["# Mason", "", "You are Mason (id `mason`), a crew member in Loomwright Studio.", "", ...Array.from({ length: 60 }, (_, i) => `- Duty note ${i + 1}: hand acme/widgets tickets to /automate and report what changed, in plain words.`), "The last line of role.md, which the old cut hid."];

function settingsLines(workspaces: readonly string[]): string[] {
  return ["{", '  "model": "claude-sonnet-5",', '  "never": [', '    "git_push"', "  ],", `  "workspaces": ${JSON.stringify(workspaces)}`, "}"];
}

/** A create display in the kernel's format (`createDisplay`), with a flagged workspace line when `workspaces` is empty. */
function createDisplay(opts: { readonly jobs?: readonly string[]; readonly workspaces?: readonly string[]; readonly head?: string; readonly never?: string } = {}): string {
  const workspaces = opts.workspaces ?? [];
  const jobs = opts.jobs ?? ["Hand tickets to /automate"];
  return [
    opts.head ?? 'Create crew member mason ("Mason", crab crew-teal), proposed by Wright',
    "readiness: checked by the kernel before you see it",
    "  covered: duty 1 by Hand tickets to /automate: Turn acme/widgets tickets into PRs",
    workspaces.length === 0 ? "  flagged: the code jobs: it has no copy of a repo to work in (no workspace is listed)" : `  ready: the code jobs: works in acme/widgets at ${workspaces[0]}`,
    ...jobs.flatMap((j) => [`job: ${j}`, `  - Used for ${j.toLowerCase()}.`]),
    `enforced: never: ${opts.never ?? "git_push, gh_pr_create"}; tools: Read, Bash, ${K}kernel_automate_prepare; bash prefixes: "gh pr"; connectors: github`,
    "limits: tokens_per_day 200000 (proposed); sessions_at_once 1 (proposed); delegation_depth not set (Studio stops at 20)",
    `workspaces: ${workspaces.length === 0 ? "none" : workspaces.join(", ")}`,
    "config/agents/mason.json:",
    ...settingsLines(workspaces),
    "memory/mason/role.md:",
    ...ROLE_LINES,
  ].join("\n");
}

const V1 = createDisplay();
const V2 = createDisplay({ jobs: ["Hand tickets to /automate", "Triage PR comments"], workspaces: ["/Users/me/code/widgets"] });

function charter(id: number, display: string, overrides: Partial<Approval> = {}): Approval {
  return approval(id, { action: "kernel_agent_create", payload: { tool: CREATE, input: { charter: { id: "mason" } } }, requesting_session: SESSION, display, ...overrides });
}

const FIGURES: ThreadFigures = { id: 4, agent: "wright", title: "Mason's charter", renamed: false, messages: 1, latest_reply_tokens: null, summary_estimated_tokens: null };

/** Wright's thread: the drafting message (session 31, thread 4) and the held charter. */
function charterKit(pending: Approval[] = [charter(9, V1)], opts: { readonly drafted?: boolean } = {}): Kit {
  const items = opts.drafted === false ? [message(2)] : [{ ...message(4, { session_id: SESSION, text: "Draft me a crew member for acme/widgets.", reply_text: "Here's Mason's charter." }), thread_id: 4 }];
  const k = kit({ threads: { wright: thread(items, { pending_approvals: pending, threads: [FIGURES] }) }, approvals: [...pending] });
  k.fake.route("GET /workspaces", () => ok({ workspaces: [] }));
  k.fake.route("POST /workspaces", () => ok({ workspace: savedRow(1, "/Users/me/code/widgets"), note: null }));
  return k;
}

function savedRow(id: number, path: string, state: SavedWorkspace["state"] = "ready"): SavedWorkspace {
  return { id, path, repo: "acme/widgets", added_at: T0, last_used_at: T0, state };
}

async function card(id = 9): Promise<HTMLElement> {
  return screen.findByRole("region", { name: `Card ${id} · Drafted crew member` });
}

async function press(scope: HTMLElement, name: string | RegExp): Promise<void> {
  await act(async () => {
    fireEvent.click(within(scope).getByRole("button", { name }));
  });
}

let written: string[] = [];

beforeEach(() => {
  written = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        written.push(text);
      },
    },
  });
});

afterEach(() => {
  resetChat();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
});

describe("Chat's charter card", () => {
  it("AC1: the compact plain view first (who, Can do with Used for, Never does, Limits, then readiness); no kernel tool name, JSON or file path until Show full details", async () => {
    await renderChat(charterKit());
    const c = await card();
    const text = c.textContent ?? "";
    expect(within(c).getByTestId("charter-head").textContent).toBe('Create crew member mason ("Mason", crab crew-teal), proposed by Wright');
    expect(within(c).getAllByTestId("charter-job").map((j) => j.querySelector(".approvals-charter-job-label")?.textContent)).toEqual(["Hand tickets to /automate"]);
    expect(text).toContain("Used for:");
    expect(within(c).getByTestId("charter-never").textContent).toBe("Push to a git remote; Open pull requests");
    expect(within(c).getByTestId("charter-limits").textContent).toBe("200,000 tokens a day · 1 session at once · at most 20 requests in a row between agents (Studio's stop)");
    expect(within(c).getByTestId("charter-others").textContent).toBe("Also uses Read, Bash; runs commands that start with “gh pr”.");
    const order = ["charter-head", "charter-jobs", "charter-never", "charter-limits", "charter-readiness"].map((id) => within(c).getByTestId(id));
    for (let i = 1; i < order.length; i += 1) expect((order[i - 1] as HTMLElement).compareDocumentPosition(order[i] as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const hidden of [K, "config/agents/", "role.md", '"model"', "{"]) expect(text).not.toContain(hidden);
    expect(within(c).queryByTestId("charter-block-text")).toBeNull();
    // The card replaces the plain approval card.
    expect(document.querySelector(".eventcard-approval")).toBeNull();
  });

  it("AC14: a pending kernel_agent_update renders as the charter card with item 16's Adds / Keeps marks", async () => {
    const display = [
      'Update crew member mason ("Mason"), settings sha256 3f9a1c07b2e4, proposed by Wright',
      "job: Ask for a merge (added)",
      "  - Whether Loomwright may merge one parked pull request now (read only).",
      "job: Read a PR",
      "  - Read one pull request from GitHub (read-only).",
      `enforced: never: git_push; tools: Read, ${K}kernel_github_pr_get; bash prefixes: none`,
    ].join("\n");
    const update = approval(9, { action: "kernel_agent_update", payload: { tool: UPDATE, input: { id: "mason" } }, requesting_session: SESSION, display });
    await renderChat(charterKit([update]));
    const c = await card();
    expect(within(c).getAllByTestId("charter-job").map((j) => j.querySelector(".badge")?.textContent)).toEqual(["Adds", "Keeps"]);
    expect(within(c).getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(document.querySelector(".eventcard-approval")).toBeNull();
  });

  it("AC2: a display past 4,000 characters is shown whole in its four blocks, each its own scrolling region, under a line saying nothing is cut", async () => {
    expect(V1.length).toBeGreaterThan(4000);
    await renderChat(charterKit());
    const c = await card();
    await press(c, SHOW_DETAILS);
    expect(within(c).getByTestId("charter-total").textContent).toBe(totalLine(V1.length));
    const regions = within(c).getAllByTestId("charter-block-text");
    expect(regions.map((r) => r.getAttribute("role"))).toEqual(["region", "region", "region", "region"]);
    expect(regions.every((r) => r.tabIndex === 0 && (r.getAttribute("aria-label") ?? "") !== "")).toBe(true);
    // Every line after the head and the readiness block, in order: nothing is cut.
    const shown = [
      within(c).getByTestId("charter-block-jobs"),
      within(c).getByTestId("charter-block-enforced"),
      within(c).getByTestId("charter-block-settings"),
      within(c).getByTestId("charter-block-role"),
    ].map((b) => {
      const path = b.querySelector(".approvals-charter-block-path")?.textContent;
      const body = b.querySelector('[data-testid="charter-block-text"]')?.textContent ?? "";
      return path === null || path === undefined ? body : `${path}:\n${body}`;
    });
    expect(shown.join("\n")).toBe(V1.split("\n").slice(4).join("\n"));
    expect(within(c).getByTestId("charter-block-role").textContent).toContain("The last line of role.md, which the old cut hid.");
    await press(c, /^Show more of role\.md/);
    expect(within(c).getByTestId("charter-block-role").classList.contains("open")).toBe(true);
  });

  it("AC3: Copy all text writes approval.display exactly; a block's Copy writes that block in full; each says how many characters it copied", async () => {
    const display = `${V1}\n${XSS_IMG}‮ trailing`;
    await renderChat(charterKit([charter(9, display)]));
    const c = await card();
    await press(c, COPY_ALL);
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toBe(display);
    expect(within(c).getByTestId("charter-copied").textContent).toBe(copiedLine(display.length));
    await press(c, SHOW_DETAILS);
    await press(c, /^Copy role\.md/);
    await waitFor(() => expect(written).toHaveLength(2));
    expect(written[1]).toBe([...ROLE_LINES, `${XSS_IMG}‮ trailing`].join("\n"));
  });

  it("AC9: a refused clipboard write shows an alert, never a silent success", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => Promise.reject(new Error("denied")) } });
    document.execCommand = () => false;
    await renderChat(charterKit());
    const c = await card();
    await press(c, COPY_ALL);
    await waitFor(() => expect(within(c).getByRole("alert").textContent).toBe(COPY_FAILED));
    expect(within(c).queryByTestId("charter-copied")).toBeNull();
  });

  it("AC4: Ask or change posts POST /ask continuing the drafting message, marked as from the card, and names the thread by its title", async () => {
    const k = charterKit();
    await renderChat(k);
    const c = await card();
    expect(within(c).getByTestId("charter-ask-where").textContent).toContain("“Mason's charter”");
    const field = within(c).getByRole("textbox", { name: ASK_LABEL });
    await act(async () => {
      fireEvent.change(field, { target: { value: "add comment replies" } });
    });
    await press(c, "Send");
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: askText(9, "add comment replies"), agent: "wright", continues: 4 });
    expect(askText(9, "x")).toBe("From the card's Ask or change (approval 9): x");
    expect(within(c).getByTestId("charter-ask-outcome").textContent).toContain("Sent to Wright in “Mason's charter”");
    // Nothing was decided.
    expect(k.posted("POST /approvals/:id/approve")).toHaveLength(0);
  });

  it("AC4: Wright's v2 for the same member shows the withdrawn v1 collapsed as \"Replaced by v2\" with what changed; opening it shows a read-only card", async () => {
    const v1 = charter(8, V1, { status: "denied", decision: "deny", decided_by: "kernel", decided_at: T0, replaced_by: 9 });
    const v2 = charter(9, V2);
    const k = charterKit([v2]);
    k.state.approvals = [v1, v2];
    await renderChat(k);
    const old = await screen.findByTestId("charter-old");
    expect(old.querySelector("summary")?.textContent).toBe(`Card 8 · mason · v1 · ${REPLACED_BY} v2 · adds Triage PR comments; workspace set`);
    expect((old as HTMLDetailsElement).open).toBe(false);
    const live = await card();
    expect(live.querySelector(".chat-card-meta")?.textContent).toContain("mason · v2 · proposed by Wright");
    // The older version comes first, above the live card.
    expect(old.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => {
      fireEvent.click(old.querySelector("summary") as HTMLElement);
    });
    await waitFor(() => expect(within(old).getByTestId("charter-head")).toBeTruthy());
    expect(within(old).queryByRole("button", { name: "Create" })).toBeNull();
    expect(within(old).queryByRole("button", { name: "Deny" })).toBeNull();
    expect(within(old).queryByRole("textbox", { name: ASK_LABEL })).toBeNull();
    expect(olderVersions([v1, v2], v2).map((a) => a.id)).toEqual([8]);
  });

  it("a failed read of the decided approvals says older versions may be missing, never that there are none", async () => {
    const v1 = charter(8, V1, { status: "denied", decision: "deny", decided_by: "kernel", decided_at: T0, replaced_by: 9 });
    const v2 = charter(9, V2);
    const k = charterKit([v2]);
    k.state.approvals = [v1, v2];
    k.fake.route("GET /approvals", (req) => (req.query?.all === "1" ? { ok: false, status: 500, body: { error: "internal", message: "db locked" } } : ok({ approvals: [v2] })));
    await renderChat(k);
    const c = await card();
    await waitFor(() => expect(within(c).getByTestId("charter-versions-failed").textContent).toBe(VERSIONS_FAILED));
    expect(within(c).getByTestId("charter-versions-failed").getAttribute("role")).toBe("alert");
    expect(screen.queryByTestId("charter-old")).toBeNull();
    // The live card still works: Create is offered.
    expect(within(c).getByRole("button", { name: "Create" })).toBeTruthy();
  });

  it("a later good read of the decided approvals clears the failure and shows the older version", async () => {
    const v1 = charter(8, V1, { status: "denied", decision: "deny", decided_by: "kernel", decided_at: T0, replaced_by: 9 });
    const v2 = charter(9, V2);
    const k = charterKit([v2]);
    let failing = true;
    k.fake.route("GET /approvals", (req) => {
      if (req.query?.all !== "1") return ok({ approvals: [v2] });
      return failing ? { ok: false, status: 500, body: { error: "internal", message: "db locked" } } : ok({ approvals: [v1, v2] });
    });
    await renderChat(k);
    const c = await card();
    await waitFor(() => expect(within(c).getByTestId("charter-versions-failed").textContent).toBe(VERSIONS_FAILED));
    failing = false;
    // A decision changes the approvals list, so the decided ones are read again.
    await act(async () => {
      k.fake.emit(eventFrame(40, "approval_decided", {}));
    });
    await screen.findByTestId("charter-old");
    await waitFor(() => expect(within(c).queryByTestId("charter-versions-failed")).toBeNull());
  });

  it("a slow failed read of the decided approvals that answers after a newer good one is dropped: no failure is shown", async () => {
    const v1 = charter(8, V1, { status: "denied", decision: "deny", decided_by: "kernel", decided_at: T0, replaced_by: 9 });
    const v2 = charter(9, V2);
    const k = charterKit([v2]);
    let release: ((answer: ApiResult<unknown>) => void) | undefined;
    let reads = 0;
    k.fake.route("GET /approvals", (req) => {
      if (req.query?.all !== "1") return ok({ approvals: [v2] });
      reads += 1;
      // The first read hangs until the test answers it; every later one answers at once.
      return reads === 1 ? new Promise<ApiResult<unknown>>((resolve) => (release = resolve)) : ok({ approvals: [v1, v2] });
    });
    try {
      await renderChat(k);
      const c = await card();
      await act(async () => {
        k.fake.emit(eventFrame(41, "approval_decided", {}));
      });
      await screen.findByTestId("charter-old");
      expect(reads).toBeGreaterThanOrEqual(2);
      // The stale read now fails: its answer belongs to a superseded read and is dropped.
      await act(async () => {
        release?.({ ok: false, status: 500, body: { error: "internal", message: "db locked" } });
        release = undefined;
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
      });
      expect(within(c).queryByTestId("charter-versions-failed")).toBeNull();
      expect(screen.getByTestId("charter-old")).toBeTruthy();
    } finally {
      // Never leave the hung read pending past this test.
      release?.(ok({ approvals: [] }));
    }
  });

  it("AC7: when the drafting message is not among the loaded items, the box says so, Send is disabled and nothing is posted", async () => {
    const k = charterKit(undefined, { drafted: false });
    await renderChat(k);
    const c = await card();
    expect(within(c).getByTestId("charter-ask-where").textContent).toBe(NOT_LOADED);
    expect((within(c).getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.change(within(c).getByRole("textbox", { name: ASK_LABEL }), { target: { value: "anything" } });
      fireEvent.keyDown(within(c).getByRole("textbox", { name: ASK_LABEL }), { key: "Enter" });
    });
    expect(k.posted("POST /ask")).toHaveLength(0);
  });

  it("AC7: after the drafting thread was summarized and started fresh, the Reply still goes to the thread of the latest version's drafting message, and the box says so", async () => {
    const k = charterKit();
    rememberSummarized(k.fake.bridge, "wright", 4, 50);
    await renderChat(k);
    const c = await card();
    expect(within(c).getByTestId("charter-ask-where").textContent).toContain("summarized into thread #50");
    await act(async () => {
      fireEvent.change(within(c).getByRole("textbox", { name: ASK_LABEL }), { target: { value: "why two jobs?" } });
    });
    await act(async () => {
      fireEvent.keyDown(within(c).getByRole("textbox", { name: ASK_LABEL }), { key: "Enter" });
    });
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toMatchObject({ continues: 4, agent: "wright" });
  });

  it("charter Create approves once, Deny posts deny, and a refusal shows the kernel's words (moved from cards.test.tsx)", async () => {
    const k = charterKit();
    await renderChat(k);
    const c = await card();
    await press(c, "Create");
    await waitFor(() => expect(k.posted("POST /approvals/:id/approve")).toHaveLength(1));
    expect(k.posted("POST /approvals/:id/approve")[0]).toMatchObject({ params: { id: 9 }, body: { decision: "once" } });
    k.state.posts["POST /approvals/:id/deny"] = () => ({ ok: false, status: 409, body: { error: "already_decided", message: "approval 9 was already decided" } });
    await press(c, "Deny");
    await waitFor(() => expect(within(c).getByRole("alert").textContent).toBe("approval 9 was already decided. Nothing was changed."));
    expect(k.posted("POST /approvals/:id/deny")).toHaveLength(1);
  });
});

// ---- Phase 8 item 21b: a ticket duty's tracker, ticked on the held card ----------------------------------------

const TRACKER_NO_ACCESS = "duty 1: Mason can't read ClickUp tickets yet: it has no ClickUp access (only you can grant it)";
const TRACKER_NOT_CONNECTED = "duty 1: ClickUp isn't connected on Integrations, so Mason can't read its tickets yet (connect it there first; only you can grant access)";
const TRACKER_NO_SOURCE = "duty 1 doesn't say which tracker it reads";

const CAPABILITIES: readonly McpCapability[] = [
  { id: "read", label: "Read tickets", changes: false, tools: ["clickup_get_task", "clickup_filter_tasks"] },
  { id: "comment", label: "Comment on tickets", changes: true, tools: ["clickup_create_task_comment"] },
  { id: "delete", label: "Delete tickets", changes: true, tools: ["clickup_delete_task"] },
];

function clickup(extra: Partial<McpConnection> = {}): McpConnection {
  return {
    kind: "clickup",
    server_url: "https://mcp.clickup.example/mcp",
    status: "connected",
    granted_tools: [...CAPABILITIES.flatMap((c) => c.tools), "clickup_oddity"],
    capabilities: CAPABILITIES,
    other_tools: ["clickup_oddity"],
    token_expiry: null,
    ...extra,
  };
}

/** Jira's capabilities in words: labels that differ from ClickUp's, so a ClickUp row drawn under Jira is visible. */
const JIRA_CAPABILITIES: readonly McpCapability[] = [
  { id: "read", label: "Read issues", changes: false, tools: ["jira_get_issue", "jira_search"] },
  { id: "comment", label: "Comment on issues", changes: true, tools: ["jira_add_comment"] },
];

function jira(extra: Partial<McpConnection> = {}): McpConnection {
  return {
    kind: "jira",
    server_url: "https://mcp.jira.example/mcp",
    status: "connected",
    granted_tools: JIRA_CAPABILITIES.flatMap((c) => c.tools),
    capabilities: JIRA_CAPABILITIES,
    other_tools: [],
    token_expiry: null,
    ...extra,
  };
}

/** A create display whose readiness block also carries one tracker line, flagged as the kernel flags it. */
function trackerDisplay(line: string): string {
  return createDisplay({ workspaces: ["/Users/me/code/widgets"] }).replace("  covered: duty 1", `  flagged: ${line}\n  covered: duty 1`);
}

const TRACKER_JIRA_NO_ACCESS = "duty 2: Mason can't read Jira tickets yet: it has no Jira access (only you can grant it)";

/** A create display with two flagged tracker lines, a ClickUp and a Jira no-access line, each with its own Choose access. */
function twoTrackerDisplay(): string {
  return trackerDisplay(TRACKER_NO_ACCESS).replace("  covered: duty 1", `  flagged: ${TRACKER_JIRA_NO_ACCESS}\n  covered: duty 1`);
}

function trackerKit(line: string, connection: McpConnection | undefined = clickup()): Kit {
  const k = charterKit([charter(9, trackerDisplay(line))]);
  k.fake.route("GET /connectors", () => ok({ connectors: [], mcp_connections: connection === undefined ? [] : [connection] }));
  return k;
}

/** A bridge (`fake`, or a new one) whose every `GET /connectors` read hangs until the test settles it through `reads[i]`. */
function hangingConnectors(fake: FakeBridge = fakeBridge()): { readonly fake: FakeBridge; readonly reads: ((answer: ApiResult<unknown>) => void)[] } {
  const reads: ((answer: ApiResult<unknown>) => void)[] = [];
  fake.route("GET /connectors", () => new Promise<ApiResult<unknown>>((resolve) => reads.push(resolve)));
  return { fake, reads };
}

/** Answer a hung read, and let its answer land. */
async function answer(read: ((answer: ApiResult<unknown>) => void) | undefined, result: ApiResult<unknown>): Promise<void> {
  await act(async () => {
    read?.(result);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

const CONNECTED = ok({ connectors: [], mcp_connections: [clickup()] });
/** Both trackers' rows, so an answer read for the wrong kind would show the wrong row. */
const BOTH_CONNECTED = ok({ connectors: [], mcp_connections: [clickup(), jira()] });
const READ_REFUSED: ApiResult<unknown> = { ok: false, status: 500, body: { error: "boom" } };

/**
 * The panel just switched from ClickUp to Jira while Jira's read still hangs: Jira's loading status only. The checks
 * that nothing of ClickUp's read is left come first, because that is what a stale panel shows (under Jira's label and
 * `charter-tracker-jira-*` ids); the loading text is checked last.
 */
function expectOnlyJiraLoading(panel: HTMLElement): void {
  expect(panel.getAttribute("data-kind")).toBe("jira");
  expect(within(panel).queryAllByRole("checkbox")).toHaveLength(0);
  expect(panel.querySelector('[data-testid^="charter-tracker-jira-"]')).toBeNull();
  for (const capability of CAPABILITIES) expect(panel.textContent).not.toContain(capability.label);
  expect(within(panel).queryByRole("alert")).toBeNull();
  expect(within(panel).queryByRole("button", { name: RETRY_TRACKER_READ })).toBeNull();
  expect(within(panel).getByRole("status").textContent).toBe("Reading Jira's tools…");
}

/** The Choose access control on the card's readiness line about `tracker`. */
function chooseAccessFor(scope: HTMLElement, tracker: "ClickUp" | "Jira"): HTMLElement {
  const line = within(scope)
    .getAllByTestId("charter-readiness-line")
    .find((l) => (l.textContent ?? "").includes(`can't read ${tracker} tickets`));
  if (line === undefined) throw new Error(`no readiness line about ${tracker}`);
  return within(line).getByRole("button", { name: CHOOSE_ACCESS });
}

describe("item 21b: a ticket duty's tracker on the held card", () => {
  it("re-exports the Team inspector's CapabilityList, the one list the card reuses", () => {
    expect(typeof CapabilityList).toBe("function");
  });

  it("AC14: a flagged no-access line offers Choose access; opening it shows the capabilities in words with nothing ticked and no raw tool name outside the expanders", async () => {
    await renderChat(trackerKit(TRACKER_NO_ACCESS));
    const c = await card();
    expect(within(c).getByTestId("charter-readiness").textContent).toContain("Mason can't read ClickUp tickets yet: it has no ClickUp access");
    expect(within(c).queryByTestId("charter-tracker-panel")).toBeNull();
    await press(c, CHOOSE_ACCESS);
    const panel = await within(c).findByTestId("charter-tracker-panel");
    expect(await within(panel).findByText("Read tickets")).toBeTruthy();
    for (const id of ["read", "comment", "delete"]) expect(within(panel).getByTestId(`charter-tracker-clickup-${id}-state`).textContent).toBe("not granted");
    expect(within(panel).getByTestId("charter-tracker-clickup-comment-changes").textContent).toBe("changes things");
    for (const box of within(panel).getAllByRole("checkbox")) expect((box as HTMLInputElement).checked).toBe(false);
  });

  it("AC15: Create with ticks posts owner_grant naming exactly the ticked capabilities' tools; the ticks are the owner's, nothing else is added", async () => {
    const k = trackerKit(TRACKER_NO_ACCESS);
    await renderChat(k);
    const c = await card();
    await press(c, CHOOSE_ACCESS);
    const panel = await within(c).findByTestId("charter-tracker-panel");
    await within(panel).findByText("Read tickets");
    await act(async () => {
      fireEvent.click(within(panel).getByRole("checkbox", { name: /Read tickets/ }));
    });
    expect(within(panel).getByTestId("charter-tracker-clickup-read-state").textContent).toBe("granted");
    await press(c, "Create");
    await waitFor(() => expect(k.posted("POST /approvals/:id/approve")).toHaveLength(1));
    expect(k.posted("POST /approvals/:id/approve")[0]).toMatchObject({ params: { id: 9 }, body: { decision: "once", owner_grant: { kind: "clickup", tools: ["clickup_get_task", "clickup_filter_tasks"] } } });
    // Nothing is granted by a tick on the card: no settings write is sent from here.
    expect(k.posted("POST /agents/:id/set")).toHaveLength(0);
  });

  it("AC16: Create without a tick posts {decision: once} only, and unticking everything takes the owner_grant back out", async () => {
    const k = trackerKit(TRACKER_NO_ACCESS);
    await renderChat(k);
    const c = await card();
    await press(c, CHOOSE_ACCESS);
    const panel = await within(c).findByTestId("charter-tracker-panel");
    await within(panel).findByText("Read tickets");
    const read = within(panel).getByRole("checkbox", { name: /Read tickets/ });
    await act(async () => {
      fireEvent.click(read);
    });
    await act(async () => {
      fireEvent.click(read);
    });
    await press(c, "Create");
    await waitFor(() => expect(k.posted("POST /approvals/:id/approve")).toHaveLength(1));
    expect(k.posted("POST /approvals/:id/approve")[0]?.body).toEqual({ decision: "once" });
  });

  it("an approve the kernel refuses shows its words and keeps the ticks", async () => {
    const k = trackerKit(TRACKER_NO_ACCESS);
    k.state.posts["POST /approvals/:id/approve"] = () => ({ ok: false, status: 400, body: { error: "invalid_approval", message: "clickup_get_task is not in ClickUp's tool list" } });
    await renderChat(k);
    const c = await card();
    await press(c, CHOOSE_ACCESS);
    const panel = await within(c).findByTestId("charter-tracker-panel");
    await within(panel).findByText("Read tickets");
    await act(async () => {
      fireEvent.click(within(panel).getByRole("checkbox", { name: /Read tickets/ }));
    });
    await press(c, "Create");
    await waitFor(() => expect(within(c).getByRole("alert").textContent).toBe("clickup_get_task is not in ClickUp's tool list. Nothing was changed."));
    expect(within(panel).getByTestId("charter-tracker-clickup-read-state").textContent).toBe("granted");
  });

  it("AC18: a tracker that isn't connected offers Connect (to Integrations) and no capability list; Create still approves, granting nothing", async () => {
    const k = trackerKit(TRACKER_NOT_CONNECTED);
    await renderChat(k);
    const c = await card();
    expect(within(c).queryByRole("button", { name: CHOOSE_ACCESS })).toBeNull();
    await press(c, CONNECT_TRACKER);
    expect(window.location.hash).toBe("#/integrations");
    expect(within(c).queryByTestId("charter-tracker-panel")).toBeNull();
    await press(c, "Create");
    await waitFor(() => expect(k.posted("POST /approvals/:id/approve")).toHaveLength(1));
    expect(k.posted("POST /approvals/:id/approve")[0]?.body).toEqual({ decision: "once" });
  });

  it("AC12 (card): a connection that answers no capabilities says the plain list is unavailable and offers no tick", async () => {
    await renderChat(trackerKit(TRACKER_NO_ACCESS, clickup({ capabilities: null, other_tools: null })));
    const c = await card();
    await press(c, CHOOSE_ACCESS);
    expect((await within(c).findByTestId("charter-tracker-plain-unavailable")).textContent).toContain("unavailable");
    expect(within(c).queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("a failed read of the connection says so and leaves Create working", async () => {
    const k = trackerKit(TRACKER_NO_ACCESS);
    k.fake.route("GET /connectors", () => ({ ok: false, status: 500, body: { error: "boom" } }));
    await renderChat(k);
    const c = await card();
    await press(c, CHOOSE_ACCESS);
    expect((await within(c).findByRole("alert")).textContent).toContain("Couldn't read the ClickUp connection");
    expect(within(c).queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("AC17: a duty that names no tracker has no fix on its line (Wright is asked to propose one)", async () => {
    await renderChat(trackerKit(TRACKER_NO_SOURCE));
    const c = await card();
    expect(within(c).getByTestId("charter-readiness").textContent).toContain("doesn't say which tracker it reads");
    expect(within(c).queryByRole("button", { name: CHOOSE_ACCESS })).toBeNull();
    expect(within(c).queryByRole("button", { name: CONNECT_TRACKER })).toBeNull();
  });

  it("the member's name cannot make a line about another tracker: the kernel's own sentence, last on the line, is the one read", async () => {
    const k = trackerKit("duty 1: Mason can't read Jira tickets yet: it has no Jira access can't read ClickUp tickets yet: it has no ClickUp access (only you can grant it)");
    await renderChat(k);
    const c = await card();
    await press(c, CHOOSE_ACCESS);
    expect((await within(c).findByTestId("charter-tracker-panel")).getAttribute("data-kind")).toBe("clickup");
  });

  // ---- Item 23d: the panel's read of GET /connectors has a deadline, a Retry and a log line ----------------------
  describe("item 23d: a read of the connection that never answers", () => {
    beforeEach(() => {
      // Only the timers are faked (never microtasks), so a settled request still lands at once.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });

    afterEach(() => {
      // Unmount on the fake clock (the panel clears its deadline timer there), then never leak fake timers into later tests.
      cleanup();
      vi.useRealTimers();
    });

    /**
     * `TrackerPanel` alone, over `fake`, opened for `kind`; `switchTo` re-renders the same mounted panel for another
     * kind, as both callers do when the owner presses another tracker line's Choose access.
     */
    function mountPanel(fake: FakeBridge, kind: McpConnectionKind): { readonly panel: HTMLElement; readonly switchTo: (next: McpConnectionKind) => void } {
      const panelFor = (k: McpConnectionKind) => <TrackerPanel api={fake.bridge} kind={k} member="mason" grant={undefined} onToggle={() => undefined} verb="Create" />;
      const view = render(panelFor(kind));
      return { panel: screen.getByTestId("charter-tracker-panel"), switchTo: (next) => view.rerender(panelFor(next)) };
    }

    /** `TrackerPanel` alone, over `fake`, as the card opens it for a ClickUp line. */
    function renderPanel(fake: FakeBridge): HTMLElement {
      return mountPanel(fake, "clickup").panel;
    }

    async function advance(ms: number): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    it("AC1: a read that never settles shows the \"Couldn't read the ClickUp connection\" alert once the deadline passes", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { fake } = hangingConnectors();
      const panel = renderPanel(fake);
      expect(within(panel).getByRole("status").textContent).toBe("Reading ClickUp's tools…");
      await advance(TRACKER_READ_DEADLINE_MS - 1);
      expect(within(panel).queryByRole("alert")).toBeNull();
      await advance(1);
      expect(within(panel).getByRole("alert").textContent).toContain("Couldn't read the ClickUp connection");
      expect(within(panel).queryByRole("status")).toBeNull();
      // Never "not connected" and never a tick on a read that didn't answer.
      expect(panel.textContent).not.toContain("isn't connected");
      expect(within(panel).queryAllByRole("checkbox")).toHaveLength(0);
    });

    it("AC2: the deadline is past the main side's sequential worst case (keychain read 10 s, then the request 10 s)", () => {
      expect(TRACKER_READ_DEADLINE_MS).toBeGreaterThan(10_000 + 10_000);
    });

    it("AC2: an ok answer that arrives after the deadline replaces the failure with the capability list", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { fake, reads } = hangingConnectors();
      const panel = renderPanel(fake);
      await advance(TRACKER_READ_DEADLINE_MS);
      expect(within(panel).getByRole("alert")).toBeTruthy();
      await answer(reads[0], CONNECTED);
      expect(within(panel).queryByRole("alert")).toBeNull();
      expect(within(panel).getByText("Read tickets")).toBeTruthy();
      expect(fake.requestsTo("GET /connectors")).toHaveLength(1);
    });

    it("AC2: a late answer from a read that Retry replaced is dropped; the newer read's answer is the one shown", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { fake, reads } = hangingConnectors();
      const panel = renderPanel(fake);
      await advance(TRACKER_READ_DEADLINE_MS);
      await act(async () => {
        fireEvent.click(within(panel).getByRole("button", { name: RETRY_TRACKER_READ }));
      });
      // The superseded read fails late: it must not turn the newer read's "Reading…" into a failure.
      await answer(reads[0], { ok: false, status: 500, body: { error: "boom" } });
      expect(within(panel).queryByRole("alert")).toBeNull();
      expect(within(panel).getByRole("status").textContent).toBe("Reading ClickUp's tools…");
      await answer(reads[1], CONNECTED);
      expect(within(panel).getByText("Read tickets")).toBeTruthy();
    });

    it("AC3: Retry, after the alert in the panel's order, reads GET /connectors again, shows Reading… again, keeps focus off the body, and a success replaces the failure", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { fake, reads } = hangingConnectors();
      const panel = renderPanel(fake);
      await advance(TRACKER_READ_DEADLINE_MS);
      const alert = within(panel).getByRole("alert");
      const retry = within(panel).getByRole("button", { name: RETRY_TRACKER_READ });
      // A native button (Enter and Space work), after the error text, and the panel's first stop for Tab.
      expect(retry.tagName).toBe("BUTTON");
      expect(retry.getAttribute("type")).toBe("button");
      expect(alert.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(panel.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')[0]).toBe(retry);
      retry.focus();
      expect(document.activeElement).toBe(retry);
      await act(async () => {
        fireEvent.click(retry);
      });
      expect(fake.requestsTo("GET /connectors")).toHaveLength(2);
      expect(within(panel).getByRole("status").textContent).toBe("Reading ClickUp's tools…");
      expect(within(panel).queryByRole("alert")).toBeNull();
      // Retry unmounted with focus in it: focus stays in the panel, never on the body.
      expect(document.activeElement).not.toBe(document.body);
      expect(panel.contains(document.activeElement)).toBe(true);
      await answer(reads[1], CONNECTED);
      expect(within(panel).queryByRole("alert")).toBeNull();
      expect(within(panel).getByText("Read tickets")).toBeTruthy();
      expect(document.activeElement).not.toBe(document.body);
    });

    it("AC3: a read that fails outright offers Retry too, and Retry recovers", async () => {
      const fake = fakeBridge();
      let reads = 0;
      fake.route("GET /connectors", () => {
        reads += 1;
        return reads === 1 ? { ok: false, status: 500, body: { error: "boom" } } : CONNECTED;
      });
      const panel = renderPanel(fake);
      await act(async () => {
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
      });
      expect(within(panel).getByRole("alert").textContent).toContain("Couldn't read the ClickUp connection");
      await act(async () => {
        fireEvent.click(within(panel).getByRole("button", { name: RETRY_TRACKER_READ }));
      });
      await act(async () => {
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
      });
      expect(reads).toBe(2);
      expect(within(panel).queryByRole("alert")).toBeNull();
      expect(within(panel).getByText("Read tickets")).toBeTruthy();
    });

    it("AC4: the deadline logs exactly one console.warn naming /connectors, that it did not settle, the tracker and the deadline; a read answered in time logs nothing", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { fake } = hangingConnectors();
      renderPanel(fake);
      await advance(TRACKER_READ_DEADLINE_MS);
      // Time passing after the deadline adds no second line.
      await advance(TRACKER_READ_DEADLINE_MS * 2);
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]?.[0]);
      for (const part of ["/connectors", "did not settle", "clickup", String(TRACKER_READ_DEADLINE_MS)]) expect(line).toContain(part);
      cleanup();
      warn.mockClear();

      const { fake: inTime, reads } = hangingConnectors();
      const panel = renderPanel(inTime);
      await advance(TRACKER_READ_DEADLINE_MS - 1);
      await answer(reads[0], CONNECTED);
      await advance(TRACKER_READ_DEADLINE_MS * 2);
      expect(within(panel).getByText("Read tickets")).toBeTruthy();
      expect(warn).not.toHaveBeenCalled();
    });

    // ---- A switch to the other tracker kind on the same mounted panel (ClickUp ↔ Jira) ----------------------------

    it("kind switch AC1: after ClickUp's read answered, the same panel switched to Jira with Jira's read hung shows only Jira's loading status: no checkbox, no ClickUp capability, no alert, no Retry", async () => {
      const { fake, reads } = hangingConnectors();
      const { panel, switchTo } = mountPanel(fake, "clickup");
      await answer(reads[0], CONNECTED);
      expect(within(panel).getAllByRole("checkbox").length).toBeGreaterThan(0);
      switchTo("jira");
      // The same mounted panel, never a remount.
      expect(screen.getByTestId("charter-tracker-panel")).toBe(panel);
      expectOnlyJiraLoading(panel);
      expect(fake.requestsTo("GET /connectors")).toHaveLength(2);
    });

    it("kind switch AC1: after ClickUp's read failed, the switched panel shows no ClickUp alert or Retry under Jira's label while Jira's read hangs", async () => {
      const { fake, reads } = hangingConnectors();
      const { panel, switchTo } = mountPanel(fake, "clickup");
      await answer(reads[0], READ_REFUSED);
      expect(within(panel).getByRole("alert")).toBeTruthy();
      switchTo("jira");
      expectOnlyJiraLoading(panel);
    });

    it("kind switch AC1: after ClickUp's read hit the deadline, the switched panel shows no alert or Retry under Jira's label while Jira's read hangs", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { fake } = hangingConnectors();
      const { panel, switchTo } = mountPanel(fake, "clickup");
      await advance(TRACKER_READ_DEADLINE_MS);
      expect(within(panel).getByRole("button", { name: RETRY_TRACKER_READ })).toBeTruthy();
      switchTo("jira");
      expectOnlyJiraLoading(panel);
    });

    it("kind switch AC2: ClickUp's read answering after the switch is dropped; the panel stays loading until Jira's own read answers, then shows Jira's row", async () => {
      const { fake, reads } = hangingConnectors();
      const { panel, switchTo } = mountPanel(fake, "clickup");
      switchTo("jira");
      // The previous kind's read answers late, with both rows: neither may land.
      await answer(reads[0], BOTH_CONNECTED);
      expectOnlyJiraLoading(panel);
      await answer(reads[1], BOTH_CONNECTED);
      expect(within(panel).getByText("Read issues")).toBeTruthy();
      expect(within(panel).getByTestId("charter-tracker-jira-read-state").textContent).toBe("not granted");
      expect(panel.textContent).not.toContain("Read tickets");
    });

    it("kind switch AC2: ClickUp's read answering after Jira's own read answered never replaces Jira's row", async () => {
      const { fake, reads } = hangingConnectors();
      const { panel, switchTo } = mountPanel(fake, "clickup");
      switchTo("jira");
      await answer(reads[1], BOTH_CONNECTED);
      expect(within(panel).getByText("Read issues")).toBeTruthy();
      // The previous kind's read answers last: the effect's cleanup dropped it, so Jira's row stays.
      await answer(reads[0], BOTH_CONNECTED);
      expect(panel.getAttribute("data-kind")).toBe("jira");
      expect(within(panel).getByText("Read issues")).toBeTruthy();
      expect(within(panel).queryByRole("status")).toBeNull();
      expect(panel.textContent).not.toContain("Read tickets");
    });

    it("kind switch AC2: a switch back (ClickUp, Jira, ClickUp) starts from loading with a new read, never ClickUp's earlier answer", async () => {
      const { fake, reads } = hangingConnectors();
      const { panel, switchTo } = mountPanel(fake, "clickup");
      await answer(reads[0], BOTH_CONNECTED);
      expect(within(panel).getByText("Read tickets")).toBeTruthy();
      switchTo("jira");
      // Back to ClickUp before Jira's read answers: no cache across kinds, so ClickUp's first answer is not shown again.
      switchTo("clickup");
      expect(panel.getAttribute("data-kind")).toBe("clickup");
      expect(within(panel).queryAllByRole("checkbox")).toHaveLength(0);
      expect(panel.textContent).not.toContain("Read tickets");
      expect(within(panel).getByRole("status").textContent).toBe("Reading ClickUp's tools…");
      expect(fake.requestsTo("GET /connectors")).toHaveLength(3);
      // Jira's superseded read answering now is dropped; ClickUp's own new read is the one shown.
      await answer(reads[1], BOTH_CONNECTED);
      expect(within(panel).getByRole("status").textContent).toBe("Reading ClickUp's tools…");
      await answer(reads[2], BOTH_CONNECTED);
      expect(within(panel).getByText("Read tickets")).toBeTruthy();
      expect(within(panel).queryByRole("status")).toBeNull();
      expect(panel.textContent).not.toContain("Read issues");
    });

    for (const lane of ["transition", "default"] as const) {
      it(`kind switch AC2: ClickUp's answer landing after a ${lane}-lane switch commits, before the effects flush, never shows under Jira`, async () => {
        const { fake, reads } = hangingConnectors();
        let setKind: (next: McpConnectionKind) => void = () => undefined;
        // Settles ClickUp's hung read from the commit of the switch (a layout effect), before the passive effects run,
        // so the old effect's `live` is still true when its answer lands.
        function SettleOnCommit({ kind }: { readonly kind: McpConnectionKind }) {
          useLayoutEffect(() => {
            if (kind === "jira") reads[0]?.(BOTH_CONNECTED);
          }, [kind]);
          return null;
        }
        function Host() {
          const [kind, set] = useState<McpConnectionKind>("clickup");
          setKind = set;
          return (
            <>
              <TrackerPanel api={fake.bridge} kind={kind} member="mason" grant={undefined} onToggle={() => undefined} verb="Create" />
              <SettleOnCommit kind={kind} />
            </>
          );
        }
        render(<Host />);
        const panel = screen.getByTestId("charter-tracker-panel");
        // Outside `act`, which would run the commit and the passive effects in one synchronous loop: React's own
        // scheduler yields to the host after the commit, so the answer's microtasks run before the effects flush.
        const actEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
        try {
          if (lane === "transition") startTransition(() => setKind("jira"));
          else setKind("jira");
          for (let i = 0; i < 10; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
        } finally {
          (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
        }
        expect(fake.requestsTo("GET /connectors")).toHaveLength(2);
        expectOnlyJiraLoading(panel);
        await answer(reads[1], BOTH_CONNECTED);
        expect(within(panel).getByText("Read issues")).toBeTruthy();
        expect(panel.textContent).not.toContain("Read tickets");
      });
    }

    it("kind switch AC3: a pending ClickUp read's deadline never fires into Jira: no alert and no log line naming ClickUp after the switch", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { fake } = hangingConnectors();
      const { panel, switchTo } = mountPanel(fake, "clickup");
      await advance(TRACKER_READ_DEADLINE_MS / 2);
      switchTo("jira");
      // Past where ClickUp's deadline would have fired.
      await advance(TRACKER_READ_DEADLINE_MS / 2 + 1);
      expect(within(panel).queryByRole("alert")).toBeNull();
      expect(warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("clickup"))).toEqual([]);
      expect(within(panel).getByRole("status").textContent).toBe("Reading Jira's tools…");
    });

    it("kind switch AC3: after Retry on ClickUp, the retried read's deadline never fires into Jira either", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { fake } = hangingConnectors();
      const { panel, switchTo } = mountPanel(fake, "clickup");
      await advance(TRACKER_READ_DEADLINE_MS);
      await act(async () => {
        fireEvent.click(within(panel).getByRole("button", { name: RETRY_TRACKER_READ }));
      });
      warn.mockClear();
      await advance(TRACKER_READ_DEADLINE_MS / 2);
      switchTo("jira");
      await advance(TRACKER_READ_DEADLINE_MS / 2 + 1);
      expect(within(panel).queryByRole("alert")).toBeNull();
      expect(warn).not.toHaveBeenCalled();
      expect(within(panel).getByRole("status").textContent).toBe("Reading Jira's tools…");
    });

    it("kind switch AC3: Jira gets its own full deadline from the switch, its log line naming Jira", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { fake } = hangingConnectors();
      const { panel, switchTo } = mountPanel(fake, "clickup");
      await advance(TRACKER_READ_DEADLINE_MS / 2);
      switchTo("jira");
      await advance(TRACKER_READ_DEADLINE_MS - 1);
      expect(within(panel).queryByRole("alert")).toBeNull();
      expect(within(panel).getByRole("status").textContent).toBe("Reading Jira's tools…");
      expect(warn).not.toHaveBeenCalled();
      await advance(1);
      expect(within(panel).getByRole("alert").textContent).toContain("Couldn't read the Jira connection");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("(tracker jira)");
    });

    it("kind switch AC3: Retry on Jira re-reads for Jira only: the answer's Jira row shows, never ClickUp's", async () => {
      const { fake, reads } = hangingConnectors();
      const { panel, switchTo } = mountPanel(fake, "clickup");
      await answer(reads[0], CONNECTED);
      switchTo("jira");
      await answer(reads[1], READ_REFUSED);
      expect(within(panel).getByRole("alert").textContent).toContain("Couldn't read the Jira connection");
      await act(async () => {
        fireEvent.click(within(panel).getByRole("button", { name: RETRY_TRACKER_READ }));
      });
      expect(fake.requestsTo("GET /connectors")).toHaveLength(3);
      await answer(reads[2], BOTH_CONNECTED);
      expect(panel.getAttribute("data-kind")).toBe("jira");
      expect(within(panel).getByText("Read issues")).toBeTruthy();
      expect(panel.textContent).not.toContain("Read tickets");
    });
  });

  // ---- A switch between the two tracker lines on the Chat card ----------------------------------------------------

  for (const first of [
    { name: "answered", result: CONNECTED },
    { name: "failed", result: READ_REFUSED },
  ] as const) {
    it(`kind switch AC1 (Chat card): ClickUp's read ${first.name}, then Jira's Choose access with Jira's read hung shows only Jira's loading status`, async () => {
      const k = charterKit([charter(9, twoTrackerDisplay())]);
      const { reads } = hangingConnectors(k.fake);
      try {
        await renderChat(k);
        const c = await card();
        await act(async () => {
          fireEvent.click(chooseAccessFor(c, "ClickUp"));
        });
        const panel = within(c).getByTestId("charter-tracker-panel");
        await answer(reads[0], first.result);
        expect(within(panel).queryByRole("status")).toBeNull();
        await act(async () => {
          fireEvent.click(chooseAccessFor(c, "Jira"));
        });
        expect(within(c).getByTestId("charter-tracker-panel")).toBe(panel);
        expectOnlyJiraLoading(panel);
      } finally {
        // Never leave a hung read pending past this test: unmount (its answer is then dropped), then settle every read.
        cleanup();
        for (const read of reads) read(READ_REFUSED);
      }
    });
  }
});

describe("the workspace question", () => {
  async function openQuestion(k: Kit): Promise<HTMLElement> {
    await renderChat(k);
    const c = await card();
    await press(c, CHOOSE_WORKSPACE);
    return within(c).findByTestId("charter-workspace-question");
  }

  it("a failed saved-workspaces lookup says so, never \"no saved folder\"", async () => {
    const k = charterKit();
    k.fake.route("GET /workspaces", () => ({ ok: false, status: 500, body: { error: "internal", message: "db locked" } }));
    const q = await openQuestion(k);
    await waitFor(() => expect(within(q).getByRole("alert").textContent).toBe("The saved workspaces couldn't be read, so none can be offered. Choose a folder instead, or try again later."));
    expect(q.textContent).not.toContain("No saved folder");
    expect(within(q).queryByRole("button", { name: /^Use this folder/ })).toBeNull();
  });

  it("without loaded items, a failed read of the drafting thread says the read failed (not NOT_LOADED) and nothing can be sent", async () => {
    const k = charterKit();
    k.fake.route("GET /threads/:agent", () => ({ ok: false, status: 500, body: { error: "internal", message: "db locked" } }));
    render(<WorkspaceQuestion api={k.fake.bridge} approval={charter(9, V1)} member="mason" repos={["acme/widgets"]} onClose={() => undefined} />);
    const q = await screen.findByTestId("charter-workspace-question");
    await waitFor(() => expect(within(q).getByTestId("charter-wsq-read-failed").textContent).toContain(READ_FAILED));
    expect(within(q).getByTestId("charter-wsq-read-failed").textContent).toContain("Something failed inside the kernel.");
    expect(q.textContent).not.toContain(NOT_LOADED);
    await press(q, "Clone it for me");
    expect(k.posted("POST /ask")).toHaveLength(0);
  });

  it("is offered only on a flagged workspace line of a live card", async () => {
    await renderChat(charterKit([charter(9, V2)]));
    const c = await card();
    expect(within(c).queryByRole("button", { name: CHOOSE_WORKSPACE })).toBeNull();
  });

  it("AC5: a saved workspace matching the charter's repo is offered; Use this folder posts a Reply naming it into the drafting thread, and says nothing changes until approved", async () => {
    const k = charterKit();
    k.fake.route("GET /workspaces", (req) => ok({ workspaces: req.query?.repo === "acme/widgets" ? [savedRow(3, "/Users/me/code/widgets"), savedRow(4, "/Users/me/old", "missing")] : [] }));
    const q = await openQuestion(k);
    expect(within(q).getByRole("heading").textContent).toBe("Where's your copy of acme/widgets?");
    const use = await within(q).findByRole("button", { name: /^Use this folder/ });
    expect(within(q).getAllByRole("button", { name: /^Use this folder/ })).toHaveLength(1);
    await act(async () => {
      fireEvent.click(use);
    });
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: folderText("/Users/me/code/widgets", "mason"), agent: "wright", continues: 4 });
    expect(within(q).getByTestId("charter-wsq-sent").textContent).toBe(WORKSPACE_SENT);
    expect(k.fake.requests.filter((r) => r.req.method === "POST").map((r) => r.req.path)).toEqual(["/ask"]);
  });

  it("AC8: with no saved workspace matching, it offers Choose folder… and Clone it for me only", async () => {
    const k = charterKit();
    k.fake.bridge.chooseFolder = async () => null;
    const q = await openQuestion(k);
    await waitFor(() => expect(within(q).queryByRole("status")).toBeNull());
    expect(within(q).queryByRole("button", { name: /^Use this folder/ })).toBeNull();
    expect(within(within(q).getByTestId("charter-wsq-offers")).getAllByRole("button").map((b) => b.textContent)).toEqual(["Choose folder…", "Clone it for me"]);
  });

  it("AC10: a protected folder chosen shows the kernel's refusal in plain words, and no Reply is posted", async () => {
    const k = charterKit();
    k.fake.bridge.chooseFolder = async () => "/Users/me/Documents/widgets";
    k.fake.route("POST /workspaces", () => ({ ok: false, status: 400, body: { error: "protected_folder", message: "~/Documents is a protected folder, so Studio won't work inside it (D31)" } }));
    const q = await openQuestion(k);
    await press(q, "Choose folder…");
    await waitFor(() => expect(within(q).getByTestId("charter-wsq-refusal").textContent).toBe("Not used: ~/Documents is a protected folder, so Studio won't work inside it (D31). Nothing was sent to Wright; choose another folder."));
    expect(k.posted("POST /workspaces")[0]?.body).toEqual({ path: "/Users/me/Documents/widgets" });
    expect(k.posted("POST /ask")).toHaveLength(0);
  });

  it("AC5: a chosen folder the kernel saves is posted as a Reply naming it", async () => {
    const k = charterKit();
    k.fake.bridge.chooseFolder = async () => "/Users/me/code/widgets";
    const q = await openQuestion(k);
    await press(q, "Choose folder…");
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toMatchObject({ text: folderText("/Users/me/code/widgets", "mason"), continues: 4 });
  });

  it("AC13: Clone it for me posts the request into the drafting thread and says cloning isn't built yet; nothing else is written", async () => {
    const k = charterKit();
    const q = await openQuestion(k);
    await press(q, "Clone it for me");
    await waitFor(() => expect(k.posted("POST /ask")).toHaveLength(1));
    expect(k.posted("POST /ask")[0]?.body).toEqual({ text: cloneText("acme/widgets", "mason"), agent: "wright", continues: 4 });
    expect(within(q).getByTestId("charter-wsq-sent").textContent).toBe(CLONE_NOT_BUILT);
    expect(k.fake.requests.filter((r) => r.req.method === "POST").map((r) => r.req.path)).toEqual(["/ask"]);
  });

  it("Not now, or Esc, closes it and returns focus to Choose workspace", async () => {
    const k = charterKit();
    const q = await openQuestion(k);
    await act(async () => {
      fireEvent.keyDown(within(q).getByRole("button", { name: "Clone it for me" }), { key: "Escape" });
    });
    const c = await card();
    expect(within(c).queryByTestId("charter-workspace-question")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(c).getByRole("button", { name: CHOOSE_WORKSPACE })));
  });
});

// ---- Phase 8 item 19a: a shortened readiness block ----------------------------------------

/** A long charter's duties (each past the kernel's 72-character excerpt; the repo is named only past it). */
const LONG_DUTIES = [
  "Pick up each ticket the owner assigns, read its description and comments, and hand it to /automate for acme/widgets with a short summary of what done looks like.",
  "Notify the owner when a pull request is opened for a ticket, naming the ticket, the branch and the one-line summary, so the owner can review it from the phone.",
  "Keep each pull request small and focused on one ticket; if a ticket turns out to need more than one change, say so in the thread before writing any code.",
];

/** A create display in the kernel's 19a format: each duty line quotes its excerpt (`dutyExcerpt`), and role.md has every duty's full text. */
const SHORT = [
  'Create crew member mason ("Mason", crab crew-teal), proposed by Wright',
  "readiness: checked by the kernel before you see it",
  "  covered: duty 1 by Hand tickets to /automate: Pick up each ticket the owner assigns, read its description and…",
  "  covered: duty 2 by Notify the owner: Notify the owner when a pull request is opened for a ticket, naming the…",
  "  covered: duty 3 with no tool (it needs no kernel tool): Keep each pull request small and focused on one ticket; if a ticket…",
  "  flagged: copy of a repo for Hand tickets to /automate: it has no copy of a repo to work in (no workspace is listed)",
  "  flagged: GitHub write access for Hand tickets to /automate: only you can grant it (Team, in the member's inspector)",
  "job: Hand tickets to /automate",
  "  - Hand tickets to Loomwright's /automate.",
  "job: Notify the owner",
  "  - Send the owner a notification: a native macOS notification plus an entry in studio notifications.",
  `enforced: never: git_push, gh_pr_create; tools: Read, Bash, ${K}kernel_automate_prepare, ${K}kernel_notify; bash prefixes: "gh pr"; connectors: github`,
  "limits: tokens_per_day 2000000 (proposed); sessions_at_once 1 (proposed); delegation_depth 1 (proposed)",
  "workspaces: none",
  "config/agents/mason.json:",
  ...settingsLines([]),
  "memory/mason/role.md:",
  "# Mason",
  "",
  "## Duties",
  "",
  ...LONG_DUTIES.map((d) => `- ${d}`),
].join("\n");

describe("19a: a shortened readiness block on the charter card", () => {
  it("AC7: every readiness line shows with its Covered / Flagged badge and its duty number, and the workspace line still offers Choose workspace for the repo role.md names", async () => {
    const k = charterKit([charter(9, SHORT)]);
    k.fake.route("GET /workspaces", (req) => ok({ workspaces: req.query?.repo === "acme/widgets" ? [savedRow(3, "/Users/me/code/widgets")] : [] }));
    await renderChat(k);
    const c = await card();
    const lines = within(c).getAllByTestId("charter-readiness-line");
    expect(lines.map((l) => [l.querySelector(".badge")?.textContent, l.querySelector(".approvals-charter-readiness-text")?.textContent])).toEqual([
      ["Covered", "duty 1 by Hand tickets to /automate: Pick up each ticket the owner assigns, read its description and…"],
      ["Covered", "duty 2 by Notify the owner: Notify the owner when a pull request is opened for a ticket, naming the…"],
      ["Covered", "duty 3 with no tool (it needs no kernel tool): Keep each pull request small and focused on one ticket; if a ticket…"],
      ["Flagged", "copy of a repo for Hand tickets to /automate: it has no copy of a repo to work in (no workspace is listed)"],
      ["Flagged", "GitHub write access for Hand tickets to /automate: only you can grant it (Team, in the member's inspector)"],
    ]);
    // Choose workspace is on the flagged workspace line only.
    expect(lines.map((l) => within(l).queryByRole("button", { name: CHOOSE_WORKSPACE }) !== null)).toEqual([false, false, false, true, false]);
    // The excerpts name no repo; the question asks for the one role.md names in full.
    await press(c, CHOOSE_WORKSPACE);
    const q = await within(c).findByTestId("charter-workspace-question");
    expect(within(q).getByRole("heading").textContent).toBe("Where's your copy of acme/widgets?");
    expect(await within(q).findByRole("button", { name: /^Use this folder/ })).toBeTruthy();
  });

  it("AC6: Show full details counts the stored display's own length (nothing cut), and role.md carries every duty's full text", async () => {
    await renderChat(charterKit([charter(9, SHORT)]));
    const c = await card();
    await press(c, SHOW_DETAILS);
    expect(within(c).getByTestId("charter-total").textContent).toBe(`${SHORT.length.toLocaleString("en-US")} characters, nothing cut`);
    const role = within(c).getByTestId("charter-block-role").querySelector('[data-testid="charter-block-text"]')?.textContent ?? "";
    for (const duty of LONG_DUTIES) expect(role).toContain(`- ${duty}`);
    // The readiness block quotes only the excerpts: no duty's full text is shown above the details.
    const readiness = within(c).getByTestId("charter-readiness").textContent ?? "";
    for (const duty of LONG_DUTIES) expect(readiness).not.toContain(duty);
  });
});

// ---- Phase 8 item 25g: a never entry that blocks one of the member's own jobs ----------------------

/** The never line the kernel's readiness check writes when the charter's never list forbids what the ticket run needs. */
const NEVER_LINE = "Hand tickets to /automate needs to push with git and open a PR; the charter's never list forbids it";

/** A create display whose readiness block flags the ticket job's never conflict, and its duty not covered, as the kernel does. */
function neverConflictDisplay(): string {
  return createDisplay({ workspaces: ["/Users/me/code/widgets"] })
    .replace(
      "  covered: duty 1 by Hand tickets to /automate: Turn acme/widgets tickets into PRs",
      "  flagged: duty 1 not covered (the charter's never list forbids what Hand tickets to /automate needs): Turn acme/widgets tickets into PRs",
    )
    .replace("  ready: the code jobs: works in acme/widgets at /Users/me/code/widgets", `  ready: the code jobs: works in acme/widgets at /Users/me/code/widgets\n  flagged: ${NEVER_LINE}`);
}

describe("item 25g: a never entry that blocks the member's own job, on the charter card", () => {
  it("AC4: the never line shows with its Flagged badge, and the duty it defeats reads flagged not covered", async () => {
    const display = neverConflictDisplay();
    expect(display).toContain(`\n  flagged: ${NEVER_LINE}\n`);
    await renderChat(charterKit([charter(9, display)]));
    const c = await card();
    const lines = within(c).getAllByTestId("charter-readiness-line");
    expect(lines.map((l) => [l.querySelector(".badge")?.textContent, l.querySelector(".approvals-charter-readiness-text")?.textContent])).toEqual([
      ["Flagged", "duty 1 not covered (the charter's never list forbids what Hand tickets to /automate needs): Turn acme/widgets tickets into PRs"],
      ["Ready", "the code jobs: works in acme/widgets at /Users/me/code/widgets"],
      ["Flagged", NEVER_LINE],
    ]);
  });
});

describe("AC11: every part is untrusted text", () => {
  it("head, jobs, never, limits, readiness, each details block and the what-changed line render as text, never markup", async () => {
    const hostile = createDisplay({ head: `Create crew member mason ("${XSS_IMG}", crab crew-teal), proposed by Wright`, jobs: [`<b>Bold</b> job`], never: `git_push, <script>x</script>` });
    const v1 = charter(8, `${V1}\n<b>v1</b>`, { status: "denied", decision: "deny", decided_by: "kernel", replaced_by: 9 });
    const k = charterKit([charter(9, hostile)]);
    k.state.approvals = [v1, charter(9, hostile)];
    const view = await renderChat(k);
    const c = await card();
    await press(c, SHOW_DETAILS);
    const old = await screen.findByTestId("charter-old");
    await act(async () => {
      fireEvent.click(old.querySelector("summary") as HTMLElement);
    });
    expect(view.container.querySelector("img, script, b")).toBeNull();
    expect(within(c).getByTestId("charter-head").textContent).toContain(XSS_IMG);
    expect(within(c).getByTestId("charter-never").textContent).toBe("Push to a git remote; <script>x</script>");
    expect(within(c).getByTestId("charter-block-jobs").textContent).toContain("job: <b>Bold</b> job");
    expect(old.querySelector("summary")?.textContent).toContain(printable("adds <b>Bold</b> job"));
  });
});
