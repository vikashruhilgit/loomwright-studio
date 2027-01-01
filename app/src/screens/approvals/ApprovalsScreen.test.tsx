// @vitest-environment jsdom
// The Approvals screen over a scriptable bridge (`../../store/fake-bridge`):
// the bridge guard, the pending-first inbox selected by id, the detail
// fields, A / ⇧A / D and what the kernel answered, the escaped payload, the
// grants with a confirmed Revoke, the registered ⌘K commands, the source
// label and the link to what an approval is about, and the merge approval card
// (Allow once and Deny only).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiRequest, ApiResult, Approval, BrainMessage, CardAdvice, CardHelp, EventFrame, Grant, PlaybookListing, SessionSummary, StudioBridge } from "../../api/contract";
import { installKeyboardMap } from "../../commands/keyboard";
import { createCommandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { actUntil } from "../../test-support/act-until";
import { SCRIPTS, heldStep } from "./held-step.fixture";
import { APPROVAL_COMMANDS, ApprovalsScreen, EMPTY_TITLE, MERGE_ALWAYS_REFUSED } from "./ApprovalsScreen";
import { screen as approvalsScreen } from "./index";
import { ALWAYS_INELIGIBLE, alwaysRefusalFor } from "./kernel-mirror";
import { NOT_LOADED_HERE, READ_FAILED } from "../chat/CharterAsk";
import { CHOOSE_ACCESS, RETRY_TRACKER_READ } from "../chat/CharterCard";
import { NOT_IN_REQUEST } from "./MergeApprovalCard";
import { KEEP, SUGGESTED, WAIVE, WAIVE_QUESTION, waiverAdvice, waiverCard, waiverHelp } from "./waiver-fixture";
import { HELD_ALWAYS_REFUSED, MERGE_APPROVAL_ACTION, mergeApprovalOf } from "./subject";

const ESC = "\u001b";
const RLO = "\u202e";

function approval(id: number, overrides: Partial<Approval> = {}): Approval {
  return {
    id,
    requesting_agent: "ada",
    requesting_session: null,
    action: `comment on #${id}`,
    payload: { tool: "mcp__github__comment", body: `review ${id}` },
    requested_at: `2026-10-22T08:0${id}:00.000Z`,
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: { id: 9, slug: "review-prs", version: 3 },
    ...overrides,
  };
}

function grant(id: number, overrides: Partial<Grant> = {}): Grant {
  return {
    id,
    playbook: { id: 9, slug: "review-prs", version: 3 },
    action: "post review",
    payload: { tool: "mcp__github__review" },
    requesting_agent: "ada",
    granted_at: "2026-10-21T09:00:00.000Z",
    current: true,
    ...overrides,
  };
}

function session(id: number, cwd: string | null): SessionSummary {
  return { id, agent: "wright", status: "running", model: null, started: null, ended: null, tokens: null, cwd, playbook: null };
}

function brainMessage(id: number, source: string, text: string): BrainMessage {
  return {
    id,
    queue_id: id,
    agent: "wright",
    source,
    text,
    status: "queued",
    session_id: null,
    reply_text: null,
    detail: null,
    created_at: "2026-10-22T08:10:00.000Z",
    updated_at: "2026-10-22T08:10:00.000Z",
    from_agent: null,
    depth: 0,
    reply_to: null,
    workspace: null,
  };
}

function playbookListing(id: number, slug: string): PlaybookListing {
  return {
    id,
    slug,
    name: `Playbook ${id}`,
    owning_agent: "wright",
    intent: "Review PRs where I am requested",
    status: "draft",
    version: 1,
    dedupe_key_spec: null,
    dedupe_key_set_by: null,
    priority: "normal",
    priority_set_by: null,
    model: null,
    model_set_by: null,
    effort: null,
    effort_set_by: null,
    token_limit_per_day: null,
    token_limit_set_by: null,
    api_key_fallback_json: null,
    api_key_fallback_set_by: null,
    mode: "draft",
    mode_set_by: null,
    merge_requirement: null,
    merge_requirement_set_by: null,
    created_at: "2026-10-22T08:00:00.000Z",
    updated_at: "2026-10-22T08:00:00.000Z",
    trigger_id: null,
    next_fire_at: null,
  };
}

interface Kernel {
  approvals: Approval[];
  decided: Approval[];
  grants: Grant[];
  messages: BrainMessage[];
  sessions: SessionSummary[];
  /** `GET /playbooks`; `null` answers it refused, `"pending"` never answers. */
  playbooks: PlaybookListing[] | null | "pending";
}

let eventId = 0;
function event(kind: string): EventFrame {
  eventId += 1;
  return { type: "event", id: eventId, at: new Date().toISOString(), kind, session_id: null, task_id: null, payload: {} };
}

function setApi(api: StudioBridge | undefined): void {
  if (api === undefined) delete (window as unknown as { api?: StudioBridge }).api;
  else (window as unknown as { api?: StudioBridge }).api = api;
}

interface Mounted {
  readonly fake: FakeBridge;
  readonly kernel: Kernel;
  readonly registry: CommandRegistry;
  unmount(): void;
}

async function mount(initial: Partial<Kernel> = {}, registry: CommandRegistry = createCommandRegistry()): Promise<Mounted> {
  const kernel: Kernel = { approvals: [], decided: [], grants: [], messages: [], sessions: [], playbooks: [], ...initial };
  const fake = fakeBridge();
  fake.route("GET /status", () => ok({ kernel: { version: "0", uptime_s: 1, pid: 1 } }));
  fake.route("GET /approvals", (req) => ok({ approvals: req.query?.all === "1" ? [...kernel.approvals, ...kernel.decided] : [...kernel.approvals] }));
  fake.route("GET /approvals/grants", () => ok({ grants: [...kernel.grants] }));
  fake.route("GET /messages", () => ok({ messages: [...kernel.messages] }));
  fake.route("GET /sessions", () => ok({ sessions: [...kernel.sessions] }));
  fake.route("GET /playbooks", () =>
    kernel.playbooks === "pending"
      ? new Promise<never>(() => {})
      : kernel.playbooks === null
        ? { ok: false, status: 500, body: { error: "internal" } }
        : ok({ playbooks: [...kernel.playbooks] }),
  );
  setApi(fake.bridge);
  const view = render(<ApprovalsScreen registry={registry} />);
  await waitFor(() => expect(screen.getByTestId("screen-approvals").dataset.state).not.toBe("loading"));
  return { fake, kernel, registry, unmount: view.unmount };
}

/** The rows' approval ids, in order. */
function rowIds(): number[] {
  return screen.queryAllByRole("option").map((row) => Number(row.getAttribute("data-key")));
}

function selectedId(): number | undefined {
  const row = screen.queryAllByRole("option").find((r) => r.getAttribute("aria-selected") === "true");
  return row === undefined ? undefined : Number(row.getAttribute("data-key"));
}

function press(key: string, init: KeyboardEventInit = {}): void {
  fireEvent.keyDown(document.body, { key, ...init });
}

function posts(fake: FakeBridge, key: string): ApiRequest[] {
  return fake.requestsTo(key).map((r) => r.req);
}

afterEach(() => {
  cleanup();
  setApi(undefined);
  window.location.hash = "";
});

describe("the bridge guard", () => {
  it("with no window.api, renders the root testid without throwing and calls no store hook", () => {
    setApi(undefined);
    expect(() => render(<ApprovalsScreen registry={createCommandRegistry()} />)).not.toThrow();
    const root = screen.getByTestId("screen-approvals");
    expect(root.dataset.state).toBe("no-bridge");
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });

  it("keeps the shell's screen definition", () => {
    expect(approvalsScreen.id).toBe("approvals");
    expect(approvalsScreen.title).toBe("Approvals");
    expect(approvalsScreen.nav).toEqual({ label: "Approvals", order: 3, shortcut: "⌘3" });
  });
});

describe("the inbox", () => {
  it("AC1: oldest first and selected; a third arriving keeps the selection and the order; the selection is an id", async () => {
    const { fake, kernel } = await mount({ approvals: [approval(2), approval(1)] });
    expect(rowIds()).toEqual([1, 2]);
    expect(selectedId()).toBe(1);
    expect(screen.getByTestId("approvals-count").textContent).toBe("2 pending");

    kernel.approvals.push(approval(3));
    act(() => fake.emit(event("approval_requested")));
    await waitFor(() => expect(rowIds()).toEqual([1, 2, 3]));
    expect(selectedId()).toBe(1);

    press("j");
    expect(selectedId()).toBe(2);
    expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("2");

    // #1 is decided elsewhere: the next read no longer has it.
    kernel.approvals.splice(
      kernel.approvals.findIndex((a) => a.id === 1),
      1,
    );
    act(() => fake.emit(event("approval_decided")));
    await waitFor(() => expect(rowIds()).toEqual([2, 3]));
    expect(selectedId()).toBe(2);
    expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("2");
  });

  it("the selected approval leaving the list never hands A / ⇧A / D to another; the owner picks one first", async () => {
    const { fake, kernel, registry } = await mount({ approvals: [approval(1), approval(2)] });
    fake.route("POST /approvals/:id/approve", (req) => ok({ approval: { ...approval(Number(req.params?.id)), status: "approved", decision: "once" } }));
    press("j");
    expect(selectedId()).toBe(2);
    kernel.approvals = [approval(1)];
    act(() => fake.emit(event("approval_decided")));
    await waitFor(() => expect(rowIds()).toEqual([1]));
    expect(selectedId()).toBeUndefined();
    expect(screen.getByTestId("approval-gone").textContent).toContain("#2 is no longer waiting on you");
    expect(screen.queryByTestId("approval-detail")).toBeNull();
    press("a");
    press("A", { shiftKey: true });
    press("d");
    for (const id of [APPROVAL_COMMANDS.approveOnce, APPROVAL_COMMANDS.approveAlways, APPROVAL_COMMANDS.deny]) {
      expect(registry.get(id)?.enabled?.()).toBe(false);
      await act(async () => registry.get(id)?.run());
    }
    expect(fake.requests.filter((r) => r.req.method === "POST")).toHaveLength(0);
    // An explicit move selects again, and only then does A decide.
    press("j");
    expect(selectedId()).toBe(1);
    press("a");
    await waitFor(() => expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1));
    expect(posts(fake, "POST /approvals/:id/approve")[0]?.params).toEqual({ id: 1 });
  });

  it("an approval_not_pending notice stays with its approval after it leaves the list", async () => {
    const { fake, kernel } = await mount({ approvals: [approval(1)] });
    fake.route("POST /approvals/:id/deny", () => {
      kernel.approvals = [];
      return { ok: false, status: 409, body: { error: "approval_not_pending", status: "approved" } };
    });
    press("d");
    await waitFor(() => expect(screen.getByTestId("screen-approvals").dataset.state).toBe("empty"));
    kernel.approvals = [approval(2)];
    act(() => fake.emit(event("approval_requested")));
    await waitFor(() => expect(rowIds()).toEqual([2]));
    expect(screen.getByTestId("approval-gone").dataset.approvalId).toBe("1");
    expect(screen.getByTestId("approval-notice").textContent).toBe("Already approved.");
    press("a");
    expect(fake.requests.filter((r) => r.req.method === "POST" && r.req.path === "/approvals/:id/approve")).toHaveLength(0);
  });

  it("the only approval dropped by a read while A is in flight, then refused: the empty state still shows the refusal", async () => {
    const { fake, kernel } = await mount({ approvals: [approval(1)] });
    let release: (() => void) | undefined;
    fake.route(
      "POST /approvals/:id/approve",
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: false, status: 409, body: { error: "approval_not_pending", status: "approved" } });
        }),
    );
    press("a");
    await waitFor(() => expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1));
    kernel.approvals = [];
    act(() => fake.emit(event("approval_decided")));
    await waitFor(() => expect(rowIds()).toEqual([]));
    expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("1");
    await act(async () => release?.());
    await waitFor(() => expect(screen.getByTestId("screen-approvals").dataset.state).toBe("empty"));
    expect(screen.getByTestId("approval-notice").textContent).toBe("Already approved.");
  });

  it("the empty state, with its words, when nothing waits", async () => {
    await mount();
    expect(screen.getByTestId("screen-approvals").dataset.state).toBe("empty");
    expect(screen.getByRole("heading", { name: EMPTY_TITLE })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });

  it("a failed refetch after a good read keeps the list and says it is the older answer; the next good read clears it", async () => {
    const { fake, kernel } = await mount({ approvals: [approval(1)] });
    expect(screen.queryByTestId("approvals-stale")).toBeNull();
    fake.route("GET /approvals", () => ({ ok: false, status: 500, body: { error: "internal", message: "db locked" } }));
    act(() => fake.emit(event("approval_requested")));
    await waitFor(() => expect(screen.getByTestId("approvals-stale").textContent).toContain("the latest one failed: something failed inside the kernel."));
    expect(screen.getByTestId("screen-approvals").dataset.state).toBe("populated");
    expect(rowIds()).toEqual([1]);
    fake.route("GET /approvals", () => ok({ approvals: [...kernel.approvals] }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    act(() => fake.emit(event("approval_requested")));
    await waitFor(() => expect(screen.queryByTestId("approvals-stale")).toBeNull());
  });

  it("a refetch that fails because the kernel isn't connected adds no stale note: the shell's band says that", async () => {
    const { fake } = await mount({ approvals: [approval(1)] });
    const before = fake.requestsTo("GET /approvals").length;
    fake.route("GET /approvals", () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } }));
    act(() => fake.emit(event("approval_requested")));
    await waitFor(() => expect(fake.requestsTo("GET /approvals").length).toBeGreaterThan(before));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByTestId("approvals-stale")).toBeNull();
    expect(rowIds()).toEqual([1]);
  });

  it("the amber bar is only for a card that waits: an answered one loses it (D343)", async () => {
    const decided = approval(5, { status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T08:20:00.000Z" });
    await mount({ approvals: [approval(2)], decided: [decided] });
    expect(screen.getByTestId("approval-detail").hasAttribute("data-waits")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show decided" }));
    fireEvent.click(await screen.findByRole("option", { name: /Card 5/ }));
    await waitFor(() => expect(screen.getByTestId("approval-detail").getAttribute("data-approval-id")).toBe("5"));
    expect(screen.getByTestId("approval-detail").hasAttribute("data-waits")).toBe(false);
  });

  it("Hide decided with a decided row selected says it is no longer listed, not that it was waiting", async () => {
    const decided = approval(5, { status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T08:20:00.000Z" });
    await mount({ approvals: [approval(2)], decided: [decided] });
    fireEvent.click(screen.getByRole("button", { name: "Show decided" }));
    await waitFor(() => expect(rowIds()).toEqual([2, 5]));
    press("j");
    expect(selectedId()).toBe(5);
    fireEvent.click(screen.getByRole("button", { name: "Hide decided" }));
    const gone = screen.getByTestId("approval-gone");
    expect(gone.textContent).toContain("#5 is decided and no longer in the list.");
    expect(gone.textContent).not.toContain("waiting on you");
    expect(gone.textContent).not.toContain("decided elsewhere");
  });

  it("the last pending row leaving moves focus from the removed list to the empty state, never to <body>", async () => {
    const { fake, kernel } = await mount({ approvals: [approval(1)] });
    screen.getByRole("button", { name: /^Allow once/ }).focus();
    kernel.approvals = [];
    act(() => fake.emit(event("approval_decided")));
    await waitFor(() => expect(screen.getByTestId("screen-approvals").dataset.state).toBe("empty"));
    expect(document.activeElement).toBe(screen.getByTestId("approvals-empty"));
  });

  it("the error state names the kernel when it isn't answering", async () => {
    const fake = fakeBridge({ state: "unreachable", reason: "daemon_not_running" });
    for (const key of ["GET /status", "GET /approvals", "GET /approvals/grants", "GET /messages", "GET /sessions"]) {
      fake.route(key, () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } }));
    }
    setApi(fake.bridge);
    render(<ApprovalsScreen registry={createCommandRegistry()} />);
    await waitFor(() => expect(screen.getByTestId("screen-approvals").dataset.state).toBe("error"));
    expect(screen.getByTestId("approvals-error").textContent).toContain("The kernel isn't answering");
  });
});

describe("the detail", () => {
  it("AC1b: action, agent, session, playbook, the session's cwd and what the kernel will do", async () => {
    await mount({
      approvals: [
        approval(5, {
          action: "kernel_agent_create",
          requesting_agent: "wright",
          requesting_session: 7,
          payload: { tool: "mcp__kernel__kernel_agent_create", input: { name: "Sable" } },
          playbook: { id: 2, slug: "crew-setup", version: 4 },
        }),
      ],
      sessions: [session(6, "/elsewhere"), session(7, "/Users/o/src/app")],
    });
    await waitFor(() => expect(screen.getByTestId("approval-cwd").textContent).toBe("/Users/o/src/app"));
    expect(screen.getByTestId("approval-action").textContent).toBe("kernel_agent_create");
    expect(screen.getByTestId("approval-agent").textContent).toBe("wright");
    expect(screen.getByTestId("approval-session").textContent).toBe("session #7");
    expect(screen.getByTestId("approval-source").textContent).toBe("Requested by playbook crew-setup v4");
    expect(screen.getByTestId("approval-kernel-will").textContent).toBe("The kernel creates this crew member when you allow it.");
    expect(screen.getByTestId("approval-action").tagName).toBe("H2");
  });

  it("a stop at a token limit names no session, folder or asker: the kernel asks it (D327)", async () => {
    await mount({ approvals: [approval(1, { requesting_agent: "Evening wrap-up", action: "Go on?", payload: { source: "limit-stop", scope: "playbook", key: "3", name: "Evening wrap-up", limit: 50_000, used: 251_000 } })], sessions: [] });
    expect(screen.getByTestId("approval-action").textContent).toBe("Evening wrap-up used five times its number of tokens");
    for (const id of ["approval-cwd", "approval-session", "approval-source", "approval-agent"]) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.queryByText(/in chat|cwd unknown|no session/)).toBeNull();
  });

  it("the payload's own cwd wins; with neither, the cwd is unknown; no session says so", async () => {
    const { fake } = await mount({
      approvals: [approval(1, { payload: { tool: "Bash", command: "ls", cwd: "/repo\u202e" }, requesting_session: 7 }), approval(2)],
      sessions: [session(7, "/Users/o/src/app")],
    });
    await waitFor(() => expect(fake.requestsTo("GET /sessions").length).toBeGreaterThan(0));
    expect(screen.getByTestId("approval-cwd").textContent).toBe("/repo\\u202e");
    press("j");
    expect(screen.getByTestId("approval-cwd").textContent).toBe("cwd unknown");
    expect(screen.getByTestId("approval-session").textContent).toBe("no session");
    expect(screen.queryByTestId("approval-kernel-will")).toBeNull();
  });

  it("D171 (card 279): the owner's Start reads as the owner's, shows the checkout, and leads with plain words; the rest is under Details", async () => {
    // Card 279's own payload (2026-12-22, read-only studio.db), with what the kernel adds since D171.
    const payload = {
      action: "automate",
      args: ["--backlog", ".supervisor/requirements/_BACKLOG-2026-12-06-090000-routing-and-ab-findings.md"],
      changes: "It may push branches and open or update pull requests for loomwright on GitHub; it never merges.",
      effect: "outward",
      kind: "command",
      project: "loomwright",
      rows: [],
      source: "cockpit",
      workspace_id: 3,
    };
    const summary = "Start a run of Routing and A/B findings (7 items) in loomwright. If a run is already going here, the items join it when it can take them, or wait their turn behind it. It may push branches and open PRs; it never merges.";
    const card = (id: number, extra: object, started_by?: Approval["started_by"]) =>
      approval(id, { requesting_agent: "wright", playbook: null, action: "Loomwright automate in loomwright", payload: { ...payload, ...extra }, display: "Project: loomwright\nAction: Loomwright command automate", ...(started_by === undefined ? {} : { started_by }) });
    await mount({ approvals: [card(279, { cwd: "/Users/o/loomwright", summary }, "owner"), card(280, {}, "owner"), card(281, { cwd: "/w", summary }, "wright")] });
    await waitFor(() => expect(screen.getByTestId("approval-source").textContent).toBe("You started this from the Runs page"));
    // Never "wright", "no session" or "Requested by Wright in chat" on the owner's own start.
    expect(screen.queryByTestId("approval-agent")).toBeNull();
    expect(screen.queryByTestId("approval-session")).toBeNull();
    expect(screen.getByTestId("approval-cwd").textContent).toBe("/Users/o/loomwright");
    expect(screen.getByTestId("approval-summary").textContent).toBe(summary);
    const details = screen.getByTestId("approval-details");
    expect(details.tagName).toBe("DETAILS");
    expect(details.hasAttribute("open")).toBe(false);
    expect(within(details).getByTestId("approval-payload").textContent).toContain('"--backlog"');
    expect(within(details).getByTestId("approval-display")).toBeTruthy();
    const meta = (id: number) => screen.queryAllByRole("option").find((r) => r.getAttribute("data-key") === String(id))?.querySelector(".list-meta")?.textContent;
    expect(meta(279)).toBe("you");
    // A card written before D171 (no cwd, no summary) shows no cwd at all, never "cwd unknown", and its wells as before.
    press("j");
    await waitFor(() => expect(screen.getByTestId("approval-detail").getAttribute("data-approval-id")).toBe("280"));
    expect(screen.queryByTestId("approval-cwd")).toBeNull();
    expect(screen.queryByTestId("approval-summary")).toBeNull();
    expect(screen.queryByTestId("approval-details")).toBeNull();
    expect(screen.getByTestId("approval-payload")).toBeTruthy();
    // Wright's start keeps its wording and its agent line.
    press("j");
    await waitFor(() => expect(screen.getByTestId("approval-source").textContent).toBe("Requested by Wright in chat"));
    expect(screen.getByTestId("approval-agent").textContent).toBe("wright");
    expect(meta(281)).toBe("wright · in chat");
  });

  it("D91: a stalled run's kernel card waits on the owner with the coordinator's last message, as data", async () => {
    const said = "Wave 5's build stopped on a conflict.\nYour decision: settle the clash by hand, or fix it on item 15's own pull request.";
    await mount({
      approvals: [
        approval(1, {
          requesting_agent: "lw-manager",
          action: "Run automate-2026-12-09-005520 has stopped with nothing coming: it needs you",
          payload: { source: "run-stall", lane_run: 2, parent_run_id: "automate-2026-12-09-005520", stall: 7, quiet_minutes: 20, message: { from: "loomwright_resumer", text: said, at: null } },
          display: `Run: automate-2026-12-09-005520 in /w\nLanes: L13 awaiting_merge, L14 awaiting_merge, L15 awaiting_merge\nThe coordinator's last message (Loomwright's resumer log), as it wrote it:\n${said}\nApprove: the kernel queues one resume of the run's coordinator.`,
          playbook: null,
        }),
      ],
    });
    expect(rowIds()).toEqual([1]);
    expect(screen.getByTestId("screen-approvals").textContent).toContain("has stopped with nothing coming: it needs you");
    const display = screen.getByTestId("approval-display");
    expect(display.textContent).toContain("Your decision: settle the clash by hand");
    expect(display.textContent).toContain("L15 awaiting_merge");
    expect(screen.getByRole("button", { name: /Allow once/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Deny/ })).toBeTruthy();
  });

  it("AC4: an ANSI escape and a bidi override show escaped, in monospace, and never raw", async () => {
    const { fake } = await mount({
      approvals: [
        approval(1, {
          action: `post${RLO}`,
          requesting_agent: `ada${ESC}`,
          payload: { tool: "Bash", command: `echo ${ESC}[31mred${RLO}txt.exe` },
          display: `${ESC}[31mWARNING${ESC}[0m\nline two ${RLO}fdp.exe`,
          playbook: { id: 1, slug: `slug${RLO}`, version: 1 },
        }),
      ],
      messages: [brainMessage(1, "approval:1", `told ${ESC}[2J${RLO}`)],
    });
    const payload = screen.getByTestId("approval-payload");
    const display = screen.getByTestId("approval-display");
    expect(payload.tagName).toBe("PRE");
    expect(display.tagName).toBe("PRE");
    expect(payload.textContent).toContain("\\x1b[31m");
    expect(payload.textContent).toContain("\\u202e");
    expect(display.textContent).toContain("\\x1b[31mWARNING\\x1b[0m");
    expect(display.textContent).toContain("\\u202e");
    // The display keeps its line break; the payload keeps its pretty-printing.
    expect(display.textContent).toContain("\nline two");
    expect(payload.textContent).toContain('\n  "command": ');
    expect(screen.getByTestId("approval-source").textContent).toBe("Requested by playbook slug\\u202e v1");
    const text = screen.getByTestId("screen-approvals").textContent ?? "";
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
    expect(fake.requests.length).toBeGreaterThan(0);
  });
});

describe("decisions", () => {
  it("AC2: A sends exactly one approve once, then shows the kernel's applied sentence and the agent's message", async () => {
    const charter = approval(4, {
      action: "kernel_agent_create",
      payload: { tool: "mcp__kernel__kernel_agent_create", input: { name: "Sable" } },
      requesting_session: 2,
    });
    const { fake, kernel } = await mount({ approvals: [charter] });
    fake.route("POST /approvals/:id/approve", (req) => {
      const decided: Approval = {
        ...charter,
        status: "approved",
        decision: (req.body as { decision: "once" }).decision,
        decided_by: "owner",
        decided_at: "2026-10-22T08:30:00.000Z",
        applied: "The kernel created crew member Sable.",
      };
      kernel.approvals = [];
      kernel.decided = [decided];
      kernel.messages = [brainMessage(11, "approval:4", "The owner allowed it once. The kernel created crew member Sable.")];
      return ok({ approval: decided });
    });

    press("a");
    await waitFor(() => expect(screen.getByTestId("approval-applied").textContent).toContain("The kernel created crew member Sable."));
    const approves = posts(fake, "POST /approvals/:id/approve");
    expect(approves).toHaveLength(1);
    expect(approves[0]?.params).toEqual({ id: 4 });
    expect(JSON.stringify(approves[0]?.body)).toBe('{"decision":"once"}');
    await waitFor(() => expect(screen.getByTestId("approval-message").textContent).toBe("The owner allowed it once. The kernel created crew member Sable."));
    // The applied sentence comes before the agent's message.
    const outcome = screen.getByTestId("approval-outcome");
    const order = (outcome.textContent ?? "").indexOf("The kernel created crew member Sable.") < (outcome.textContent ?? "").indexOf("The owner allowed it once.");
    expect(order).toBe(true);
    // A second A on a decided approval sends nothing.
    press("a");
    expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1);
  });

  it("D sends one deny", async () => {
    const one = approval(1);
    const { fake } = await mount({ approvals: [one] });
    fake.route("POST /approvals/:id/deny", () => ok({ approval: { ...one, status: "denied", decision: "deny", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" } }));
    press("d");
    await waitFor(() => expect(screen.getByTestId("approval-outcome").textContent).toContain("Denied by owner"));
    expect(posts(fake, "POST /approvals/:id/deny")).toHaveLength(1);
    expect(posts(fake, "POST /approvals/:id/deny")[0]?.body).toBeUndefined();
  });

  it("AC3: with no playbook there is no Always, as in Chat; ⇧A says why and sends nothing", async () => {
    const { fake, registry } = await mount({ approvals: [approval(1, { playbook: null })] });
    expect(screen.queryByRole("button", { name: /^Always/ })).toBeNull();
    press("A", { shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("approval-notice").textContent).toBe(ALWAYS_INELIGIBLE));
    await act(async () => registry.get(APPROVAL_COMMANDS.approveAlways)?.run());
    expect(registry.get(APPROVAL_COMMANDS.approveAlways)?.enabled?.()).toBe(false);
    expect(fake.requests.filter((r) => r.req.method === "POST")).toHaveLength(0);
  });

  it("a held Loomwright step reads in plain words in the list and on the card; its exact action stays in the payload", async () => {
    const args = "backlog-stamp .supervisor/requirements/41-retry.md done --pr https://github.com/owner/notes/pull/1258 --confirm";
    await mount({ approvals: [approval(1, { playbook: null, ...heldStep(args) })] });
    const title = "Mark requirement 41 as done with PR 1258, and publish that to the shared requirements branch";
    expect(screen.getByTestId("approval-action").textContent).toBe(title);
    expect(screen.getAllByText(new RegExp(title)).length).toBeGreaterThan(1);
    expect(screen.queryByText(/loomwright_step/)).toBeNull();
    expect(screen.getByTestId("approval-step").textContent).toContain("Why it asks: it sends data off this Mac");
    expect(screen.getByTestId("approval-payload").textContent).toContain(`${SCRIPTS}/automate-helpers.sh ${args}`);
  });

  it("AC3: a 409 always_not_supported shows the kernel's message, escaped, and the approval stays pending", async () => {
    const { fake } = await mount({ approvals: [approval(1)] });
    fake.route("POST /approvals/:id/approve", () => ({
      ok: false,
      status: 409,
      body: { error: "always_not_supported", message: `always never covers mcp__github__comment${RLO}: the owner decides every call to it; approve it once` },
    }));
    press("A", { shiftKey: true });
    await waitFor(() =>
      expect(screen.getByTestId("approval-notice").textContent).toBe(
        "always never covers mcp__github__comment\\u202e: the owner decides every call to it; approve it once. This answer changed nothing.",
      ),
    );
    const sent = posts(fake, "POST /approvals/:id/approve");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toEqual({ decision: "always" });
    expect(screen.queryByTestId("approval-outcome")).toBeNull();
    expect(screen.getByRole("button", { name: /^Allow once/ })).toBeTruthy();
  });
  it("a decision asked for while another is in flight sends nothing and says so", async () => {
    const { fake } = await mount({ approvals: [approval(1), approval(2)] });
    let release: (() => void) | undefined;
    fake.route(
      "POST /approvals/:id/approve",
      (req) =>
        new Promise((resolve) => {
          release = () => resolve(ok({ approval: { ...approval(Number(req.params?.id)), status: "approved", decision: "once" } }));
        }),
    );
    press("a");
    await waitFor(() => expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1));
    press("j");
    expect(selectedId()).toBe(2);
    press("a");
    expect(screen.getByTestId("approval-notice").textContent).toBe("Nothing was sent for #2: the decision on #1 was still on its way to the kernel. Decide again.");
    expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1);
    await act(async () => release?.());
  });

  it("D in flight marks Deny busy, never Allow once; the others are disabled", async () => {
    const { fake } = await mount({ approvals: [approval(1)] });
    fake.route("POST /approvals/:id/deny", () => new Promise(() => undefined));
    press("d");
    await waitFor(() => expect(screen.getByRole("button", { name: /^Deny/ }).getAttribute("aria-busy")).toBe("true"));
    const once = screen.getByRole("button", { name: /^Allow once/ }) as HTMLButtonElement;
    const always = screen.getByRole("button", { name: /^Always for this playbook/ }) as HTMLButtonElement;
    const deny = screen.getByRole("button", { name: /^Deny/ }) as HTMLButtonElement;
    expect(once.getAttribute("aria-busy")).toBeNull();
    expect(once.disabled).toBe(true);
    expect(always.getAttribute("aria-busy")).toBeNull();
    expect(always.disabled).toBe(true);
    expect(deny.disabled).toBe(false);
  });

  it("⇧A in flight marks Always busy, never Allow once", async () => {
    const { fake } = await mount({ approvals: [approval(1)] });
    fake.route("POST /approvals/:id/approve", () => new Promise(() => undefined));
    press("A", { shiftKey: true });
    await waitFor(() => expect(screen.getByRole("button", { name: /^Always for this playbook/ }).getAttribute("aria-busy")).toBe("true"));
    expect(screen.getByRole("button", { name: /^Allow once/ }).getAttribute("aria-busy")).toBeNull();
  });

  it("clicking Allow once moves focus to the outcome that replaces the buttons, never to <body>", async () => {
    const one = approval(1);
    const { fake } = await mount({ approvals: [one] });
    fake.route("POST /approvals/:id/approve", () => ok({ approval: { ...one, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" } }));
    const once = screen.getByRole("button", { name: /^Allow once/ });
    once.focus();
    fireEvent.click(once);
    await waitFor(() => expect(screen.getByTestId("approval-outcome")).toBeTruthy());
    expect(document.activeElement).toBe(screen.getByTestId("approval-outcome"));
  });

  it("each row and the open card say which card it is, as Chat does", async () => {
    await mount({ approvals: [approval(394, { action: "git push" })] });
    expect(screen.getByRole("option", { name: "Card 394 · git push" })).toBeTruthy();
    expect(screen.getByTestId("approval-detail").querySelector(".approvals-meta")?.textContent).toContain("Card 394 · requested");
  });

  it("a decision with focus elsewhere (the list) leaves focus where it is", async () => {
    const one = approval(1);
    const { fake } = await mount({ approvals: [one] });
    fake.route("POST /approvals/:id/approve", () => ok({ approval: { ...one, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" } }));
    const row = screen.getAllByRole("option")[0] as HTMLElement;
    row.tabIndex = -1;
    row.focus();
    press("a");
    await waitFor(() => expect(screen.getByTestId("approval-outcome")).toBeTruthy());
    expect(document.activeElement).toBe(row);
  });

  it("a read that drops the approval while its decision is in flight keeps the detail, busy, not gone", async () => {
    const one = approval(1);
    const { fake, kernel } = await mount({ approvals: [one, approval(2)] });
    let release: (() => void) | undefined;
    fake.route(
      "POST /approvals/:id/approve",
      () =>
        new Promise((resolve) => {
          release = () => resolve(ok({ approval: { ...one, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" } }));
        }),
    );
    press("a");
    await waitFor(() => expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1));
    kernel.approvals = [approval(2)];
    act(() => fake.emit(event("approval_decided")));
    await waitFor(() => expect(rowIds()).toEqual([2]));
    expect(screen.queryByTestId("approval-gone")).toBeNull();
    expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("1");
    expect(screen.getByRole("button", { name: /^Allow once/ }).getAttribute("aria-busy")).toBe("true");
    await act(async () => release?.());
    await waitFor(() => expect(screen.getByTestId("approval-outcome")).toBeTruthy());
    expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("1");
  });

  it("the selected approval leaving the list moves focus from a removed decision button to the placeholder", async () => {
    const { fake, kernel } = await mount({ approvals: [approval(1), approval(2)] });
    screen.getByRole("button", { name: /^Allow once/ }).focus();
    kernel.approvals = [approval(2)];
    act(() => fake.emit(event("approval_decided")));
    await waitFor(() => expect(screen.getByTestId("approval-gone")).toBeTruthy());
    expect(document.activeElement).toBe(screen.getByTestId("approval-gone"));
    expect(screen.getByTestId("approval-gone").textContent).not.toContain("decided elsewhere");
  });

  it("J from the focused placeholder hands focus to the detail that replaces it, never to <body>", async () => {
    const { fake, kernel } = await mount({ approvals: [approval(1), approval(2)] });
    screen.getByRole("button", { name: /^Allow once/ }).focus();
    kernel.approvals = [approval(2)];
    act(() => fake.emit(event("approval_decided")));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("approval-gone")));
    press("j");
    expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("2");
    expect(document.activeElement).toBe(screen.getByTestId("approval-detail"));
  });

  it("with Show decided on, an approval decided elsewhere going gone and coming back decided keeps focus off <body>", async () => {
    const one = approval(1);
    const { fake, kernel } = await mount({ approvals: [one, approval(2)] });
    fireEvent.click(screen.getByRole("button", { name: "Show decided" }));
    await waitFor(() => expect(fake.requestsTo("GET /approvals").some((r) => r.req.query?.all === "1")).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    let releaseAll: (() => void) | undefined;
    fake.route("GET /approvals", (req) =>
      req.query?.all === "1"
        ? new Promise((resolve) => {
            releaseAll = () => resolve(ok({ approvals: [...kernel.approvals, ...kernel.decided] }));
          })
        : ok({ approvals: [...kernel.approvals] }),
    );
    screen.getByRole("button", { name: /^Allow once/ }).focus();
    kernel.approvals = [approval(2)];
    kernel.decided = [{ ...one, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" }];
    await new Promise((resolve) => setTimeout(resolve, 300));
    act(() => fake.emit(event("approval_decided")));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("approval-gone")));
    await waitFor(() => expect(releaseAll).toBeDefined());
    await act(async () => releaseAll?.());
    await waitFor(() => expect(screen.getByTestId("approval-outcome")).toBeTruthy());
    expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("1");
    expect(document.activeElement).toBe(screen.getByTestId("approval-outcome"));
  });

  it("D190: a lane question answered while it is on screen shows who answered and follows the answer to the lane", async () => {
    const question = { header: "SUP-PUBLISH", question: "Push?", multiSelect: false, options: [{ label: "Push and open PR", description: "" }, { label: "Keep local", description: "" }] };
    const lane = approval(1, { payload: { kind: "owner_question", tool: "AskUserQuestion", source: "lane-question", lane: "L31", lane_run: 2, parent_run_id: "automate-x", tool_use_id: "toolu_1", questions: [question] } });
    const waiting = { state: "waiting" as const, label: "Push and open PR", held_at: "2026-12-24T12:22:15.000Z", answered_by: { role: "manager" as const, agent: "lw-manager", mode: "auto" as const } };
    const { fake, kernel } = await mount({ approvals: [lane, approval(2)] });
    const settled: Approval = { ...lane, status: "approved", decision: "once", decided_by: "lw-manager", decided_at: "2026-12-24T12:22:15.000Z", answers: { "Push?": "Push and open PR" }, lane_delivery: waiting };
    kernel.approvals = [approval(2)];
    kernel.decided = [settled];
    act(() => fake.emit(event("approval_answer_held")));
    await waitFor(() => expect(screen.getByTestId("approval-outcome").textContent).toContain("Your Manager answered: Push and open PR. It reaches lane L31 when Loomwright can start the lane again"));
    expect(screen.getByTestId("approvals-count").textContent).toBe("1 pending");
    kernel.decided = [{ ...settled, lane_delivery: { ...waiting, state: "delivered" } }];
    await new Promise((resolve) => setTimeout(resolve, 300));
    act(() => fake.emit(event("approval_answer_settled")));
    await waitFor(() => expect(screen.getByTestId("approval-outcome").textContent).toContain("Your Manager answered: Push and open PR. Lane L31 has it."));
  });

  it("a messages read that fails after a decision says the agent's message couldn't be read", async () => {
    const one = approval(1);
    const { fake } = await mount({ approvals: [one] });
    fake.route("POST /approvals/:id/approve", () => ok({ approval: { ...one, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" } }));
    fake.route("GET /messages", () => ({ ok: false, status: 500, body: { error: "internal", message: "db locked" } }));
    press("a");
    await waitFor(() => expect(screen.getByTestId("approval-message-error").textContent).toContain("Couldn't read the agent's messages."));
    expect(screen.getByTestId("approval-message-error").textContent).toContain("Something failed inside the kernel.");
    expect(screen.queryByTestId("approval-message-pending")).toBeNull();
  });

  it("no decision key runs behind the open ⌘K palette", async () => {
    const { fake } = await mount({ approvals: [approval(1)] });
    const palette = document.createElement("div");
    palette.setAttribute("data-testid", "command-palette");
    document.body.appendChild(palette);
    try {
      press("a");
      press("d");
      press("j");
      expect(fake.requests.filter((r) => r.req.method === "POST")).toHaveLength(0);
      expect(selectedId()).toBe(1);
    } finally {
      palette.remove();
    }
  });
});

describe("grants", () => {
  it("AC5: not current is marked; Revoke asks first; Cancel sends nothing; Confirm sends one revoke", async () => {
    const { fake } = await mount({ grants: [grant(3), grant(8, { current: false })] });
    const section = within(screen.getByTestId("approvals-grants"));
    expect(within(screen.getByTestId("grant-8")).getByText("not current")).toBeTruthy();
    expect(within(screen.getByTestId("grant-3")).queryByText("not current")).toBeNull();
    fake.route("POST /approvals/grants/:id/revoke", () => ok({ grant: grant(8, { current: false }) }));

    fireEvent.click(section.getByRole("button", { name: "Revoke grant #8" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Revoke this grant?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await act(async () => undefined);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(posts(fake, "POST /approvals/grants/:id/revoke")).toHaveLength(0);

    fireEvent.click(section.getByRole("button", { name: "Revoke grant #8" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Revoke/ }));
    await waitFor(() => expect(screen.getByTestId("grant-notice").textContent).toContain("Revoked grant #8"));
    const revokes = posts(fake, "POST /approvals/grants/:id/revoke");
    expect(revokes).toHaveLength(1);
    expect(revokes[0]?.params).toEqual({ id: 8 });
  });

  it("a revoke confirmed while another is in flight is sent, not dropped; the in-flight grant's Revoke is busy", async () => {
    const { fake } = await mount({ grants: [grant(17), grant(21)] });
    const held: Array<() => void> = [];
    fake.route(
      "POST /approvals/grants/:id/revoke",
      (req) =>
        new Promise((resolve) => {
          held.push(() => resolve(ok({ grant: grant(Number(req.params?.id)) })));
        }),
    );
    const section = within(screen.getByTestId("approvals-grants"));
    fireEvent.click(section.getByRole("button", { name: "Revoke grant #17" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Revoke/ }));
    await waitFor(() => expect(posts(fake, "POST /approvals/grants/:id/revoke")).toHaveLength(1));
    await waitFor(() => expect(section.getByRole("button", { name: "Revoke grant #17" }).getAttribute("aria-busy")).toBe("true"));

    fireEvent.click(section.getByRole("button", { name: "Revoke grant #21" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Revoke/ }));
    await waitFor(() => expect(posts(fake, "POST /approvals/grants/:id/revoke").map((r) => r.params)).toEqual([{ id: 17 }, { id: 21 }]));
    await act(async () => {
      for (const release of held) release();
    });
    await waitFor(() => expect(screen.getByTestId("grant-notice").textContent).toContain("Revoked grant #"));
    expect(section.getByRole("button", { name: "Revoke grant #17" }).getAttribute("aria-busy")).toBeNull();
  });

  it("a confirmed revoke moves focus to the grants heading, so the refetch removing its row never drops focus to <body>", async () => {
    const { fake, kernel } = await mount({ approvals: [approval(1)], grants: [grant(3), grant(4)] });
    fake.route("POST /approvals/grants/:id/revoke", () => {
      kernel.grants = [grant(4)];
      return ok({ grant: grant(3) });
    });
    fireEvent.click(screen.getByRole("button", { name: "Revoke grant #3" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Revoke/ }));
    await waitFor(() => expect(screen.queryByTestId("grant-3")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /^Standing grants/ }));
  });

  it("a revoke answering after the owner moved focus to another grant's Revoke leaves focus there", async () => {
    const { fake } = await mount({ approvals: [approval(1)], grants: [grant(3), grant(4)] });
    let release: (() => void) | undefined;
    fake.route(
      "POST /approvals/grants/:id/revoke",
      () =>
        new Promise((resolve) => {
          release = () => resolve(ok({ grant: grant(3) }));
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Revoke grant #3" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Revoke/ }));
    await waitFor(() => expect(posts(fake, "POST /approvals/grants/:id/revoke")).toHaveLength(1));
    const four = screen.getByRole("button", { name: "Revoke grant #4" });
    four.focus();
    await act(async () => release?.());
    await waitFor(() => expect(screen.getByTestId("grant-notice").textContent).toContain("Revoked grant #3"));
    expect(document.activeElement).toBe(four);
  });

  it("a failed grants refetch after a good read keeps the grants and says they are the older answer", async () => {
    const { fake } = await mount({ approvals: [approval(1)], grants: [grant(3)] });
    expect(screen.queryByTestId("grants-stale")).toBeNull();
    fake.route("GET /approvals/grants", () => ({ ok: false, status: 500, body: { error: "internal" } }));
    act(() => fake.emit(event("approval_decided")));
    await waitFor(() => expect(screen.getByTestId("grants-stale").textContent).toContain("the latest one failed: something failed inside the kernel."));
    expect(screen.getByTestId("grant-3")).toBeTruthy();
  });

  it("no decision key runs behind the open confirm", async () => {
    const { fake } = await mount({ approvals: [approval(1)], grants: [grant(3)] });
    fireEvent.click(screen.getByRole("button", { name: "Revoke grant #3" }));
    press("a");
    press("d");
    expect(fake.requests.filter((r) => r.req.method === "POST")).toHaveLength(0);
  });
});

describe("show decided", () => {
  it("reads GET /approvals?all=1 on request and lists the decided ones after the pending", async () => {
    const decided = approval(1, { status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T08:20:00.000Z" });
    const { fake } = await mount({ approvals: [approval(2)], decided: [decided] });
    expect(rowIds()).toEqual([2]);
    fireEvent.click(screen.getByRole("button", { name: "Show decided" }));
    await waitFor(() => expect(rowIds()).toEqual([2, 1]));
    expect(fake.requestsTo("GET /approvals").some((r) => r.req.query?.all === "1")).toBe(true);
  });

  it("a withdrawn-for-discard approval says Withdrawn, not Denied; an owner's denial still says Denied", async () => {
    const decided = { status: "denied", decision: "deny", decided_by: "kernel", decided_at: "2026-10-22T08:20:00.000Z" } as const;
    const withdrawn = approval(5, { ...decided, withdrawn_for_discard: "automate-2026-11-17-001" });
    const denied = approval(6, { ...decided, decided_by: "owner" });
    await mount({ approvals: [], decided: [withdrawn, denied] });
    fireEvent.click(screen.getByRole("button", { name: "Show decided" }));
    await waitFor(() => expect([...rowIds()].sort()).toEqual([5, 6]));
    const row = (id: number): HTMLElement => screen.getAllByRole("option").find((r) => r.getAttribute("data-key") === String(id)) as HTMLElement;
    expect(row(5).textContent).toContain("withdrawn");
    expect(row(5).textContent).not.toContain("denied");
    expect(row(6).textContent).toContain("denied");

    // CI flake 2026-12-18 (#522, run 50224616764): the list can re-render after the click and leave another row selected,
    // so the click is retried on the current row until the detail shows it.
    await actUntil(
      () => fireEvent.click(row(5)),
      () => expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("5"),
    );
    const outcome = screen.getByTestId("approval-outcome");
    expect(outcome.textContent).toContain("withdrawn");
    expect(outcome.textContent).toContain("Withdrawn: its attempt was discarded");
    expect(outcome.textContent).not.toContain("Denied");
    expect(outcome.textContent).not.toContain("denied");

    await actUntil(
      () => fireEvent.click(row(6)),
      () => expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("6"),
    );
    expect(screen.getByTestId("approval-outcome").textContent).toContain("Denied by owner");
    expect(screen.getByTestId("approval-outcome").textContent).not.toContain("Withdrawn");
  });
});

describe("commands", () => {
  it("AC7: A, ⇧A, D and show grants are palette commands under approvals.*, removed on unmount", async () => {
    const { registry, unmount } = await mount({ approvals: [approval(1)] });
    const mine = registry.list().filter((c) => c.owner === "approvals");
    expect(mine.map((c) => [c.id, c.shortcut ?? null])).toEqual([
      [APPROVAL_COMMANDS.approveOnce, "A"],
      [APPROVAL_COMMANDS.approveAlways, "⇧A"],
      [APPROVAL_COMMANDS.deny, "D"],
      [APPROVAL_COMMANDS.showGrants, null],
      [APPROVAL_COMMANDS.showDecided, null],
    ]);
    expect(mine.every((c) => c.id.startsWith("approvals.") && c.group === "Approvals")).toBe(true);
    expect(registry.get("screens.approvals")).toBeUndefined();
    expect(registry.get(APPROVAL_COMMANDS.approveOnce)?.enabled?.()).toBe(true);
    unmount();
    expect(registry.list().filter((c) => c.owner === "approvals")).toEqual([]);
  });

  it("the decision commands are disabled with nothing selected", async () => {
    const { registry } = await mount();
    for (const id of [APPROVAL_COMMANDS.approveOnce, APPROVAL_COMMANDS.approveAlways, APPROVAL_COMMANDS.deny]) {
      expect(registry.get(id)?.enabled?.()).toBe(false);
    }
  });

  it("with the global keyboard map installed, A runs the command once (the screen's own key handler stands aside)", async () => {
    const registry = createCommandRegistry();
    const uninstall = installKeyboardMap({
      registry,
      openPalette: vi.fn(),
      isPaletteOpen: () => false,
      killSwitch: { confirm: async () => false, engage: vi.fn() },
      onCollision: vi.fn(),
    });
    try {
      const one = approval(1);
      const { fake } = await mount({ approvals: [one] }, registry);
      fake.route("POST /approvals/:id/approve", () => ok({ approval: { ...one, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" } }));
      press("a");
      await waitFor(() => expect(screen.getByTestId("approval-outcome")).toBeTruthy());
      expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1);
    } finally {
      uninstall();
    }
  });

  it("show grants moves focus to the grants heading", async () => {
    const { registry } = await mount({ approvals: [approval(1)], grants: [grant(3)] });
    const heading = screen.getByRole("heading", { name: /^Standing grants/ });
    heading.scrollIntoView = vi.fn();
    await act(async () => registry.get(APPROVAL_COMMANDS.showGrants)?.run());
    expect(document.activeElement).toBe(heading);
  });
});

describe("the #/approvals/<id> route (item 17's notification links)", () => {
  function writes(fake: FakeBridge): ApiRequest[] {
    return fake.requests.map((r) => r.req).filter((req) => req.method !== "GET");
  }

  it("on mount, selects the id the route names, not the oldest; nothing is sent", async () => {
    window.location.hash = "#/approvals/2";
    const { fake } = await mount({ approvals: [approval(1), approval(2), approval(3)] });
    await waitFor(() => expect(selectedId()).toBe(2));
    expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("2");
    expect(writes(fake)).toEqual([]);
  });

  it("on hashchange, selects the new id; nothing is sent", async () => {
    const { fake } = await mount({ approvals: [approval(1), approval(2), approval(3)] });
    expect(selectedId()).toBe(1);
    act(() => {
      window.location.hash = "#/approvals/3";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(selectedId()).toBe(3);
    expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("3");
    expect(writes(fake)).toEqual([]);
  });

  it("an id not in the list takes the gone path, and A decides nothing", async () => {
    window.location.hash = "#/approvals/9";
    const { fake } = await mount({ approvals: [approval(1), approval(2)] });
    await waitFor(() => expect(screen.getByTestId("approval-gone").dataset.approvalId).toBe("9"));
    expect(selectedId()).toBeUndefined();
    press("a");
    expect(writes(fake)).toEqual([]);
  });

  it("#/approvals, or a malformed id, keeps the oldest-row default", async () => {
    for (const hash of ["#/approvals", "#/approvals/0", "#/approvals/2x", "#/approvals/2/deny"]) {
      window.location.hash = hash;
      const { unmount } = await mount({ approvals: [approval(1), approval(2)] });
      expect(selectedId(), hash).toBe(1);
      unmount();
    }
  });
});

// Phase 8 item 23c (D50): the owner picks Draft or Live on the one enable card; Allow once carries `mode: "live"` only for Live.
describe("Draft / Live on a held enable (D50)", () => {
  /** Wright's held enable of playbook `playbookId` (the rail's payload). */
  function heldEnable(id: number, playbookId = 3, overrides: Partial<Approval> = {}): Approval {
    return approval(id, {
      requesting_agent: "wright",
      requesting_session: 12,
      action: "kernel_playbook_enable",
      playbook: null,
      payload: { tool: "mcp__kernel__kernel_playbook_enable", input: { id: playbookId, idempotency_key: `k${id}` }, cwd: "/" },
      display: `Enable playbook "Daily" (daily, #${playbookId}) at version 1, agent wright\nmode: draft`,
      ...overrides,
    });
  }

  /** Mount with `held` pending and playbook 3 listed in `mode`; the approve route answers it applied. */
  async function mountEnable(held: Approval[], mode = "draft"): Promise<Mounted> {
    const mounted = await mount({ approvals: held, playbooks: [{ ...playbookListing(3, "daily"), mode, mode_set_by: mode === "live" ? "owner" : null }, playbookListing(4, "weekly")] });
    mounted.fake.route("POST /approvals/:id/approve", (req) => {
      const target = held.find((a) => a.id === req.params?.id) ?? held[0];
      return ok({ approval: { ...target, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-12-01T09:00:00.000Z", applied: "The kernel enabled playbook daily." } });
    });
    // The already-Live check reads the listing: wait for it before any assertion depends on it.
    await waitFor(() => expect(mounted.fake.requestsTo("GET /playbooks").length).toBeGreaterThan(0));
    return mounted;
  }

  const radioOf = (mode: "draft" | "live"): HTMLInputElement => screen.getByTestId(`enable-mode-${mode}`) as HTMLInputElement;
  const approveBodies = (fake: FakeBridge): string[] => posts(fake, "POST /approvals/:id/approve").map((r) => JSON.stringify(r.body));

  it("the pending enable card shows Draft / Live with Draft preselected and says what Live means", async () => {
    await mountEnable([heldEnable(6)]);
    expect(radioOf("draft").checked).toBe(true);
    expect(radioOf("live").checked).toBe(false);
    expect(screen.getByTestId("enable-mode").textContent).toContain("acts for real");
    expect(screen.queryByTestId("enable-mode-already-live")).toBeNull();
  });

  it("choosing Live then clicking Allow once posts exactly {decision: once, mode: live}", async () => {
    const { fake } = await mountEnable([heldEnable(6)]);
    fireEvent.click(radioOf("live"));
    // Choosing sends nothing.
    expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(0);
    expect(radioOf("live").checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(screen.getByTestId("approval-applied")).toBeTruthy());
    expect(approveBodies(fake)).toEqual(['{"decision":"once","mode":"live"}']);
  });

  it("Allow once with Draft (the default) posts exactly {decision: once}; Live then back to Draft does too", async () => {
    const { fake } = await mountEnable([heldEnable(6), heldEnable(7, 4)]);
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toHaveLength(1));
    expect(approveBodies(fake)).toEqual(['{"decision":"once"}']);

    await waitFor(() => expect(screen.getByTestId("approval-applied")).toBeTruthy());
    fireEvent.click(screen.getAllByRole("option").find((r) => r.getAttribute("data-key") === "7") as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("7"));
    fireEvent.click(radioOf("live"));
    fireEvent.click(radioOf("draft"));
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toHaveLength(2));
    expect(approveBodies(fake)[1]).toBe('{"decision":"once"}');
  });

  it("pressing A while a Draft/Live radio has focus sends nothing; once focus leaves the group, A sends the chosen Live", async () => {
    const { fake } = await mountEnable([heldEnable(6)]);
    const live = radioOf("live");
    fireEvent.click(live);
    live.focus();
    expect(document.activeElement).toBe(live);
    fireEvent.keyDown(live, { key: "a" });
    fireEvent.keyDown(live, { key: "A", shiftKey: true });
    fireEvent.keyDown(live, { key: "d" });
    expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(0);
    expect(posts(fake, "POST /approvals/:id/deny")).toHaveLength(0);
    live.blur();
    press("a");
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once","mode":"live"}']));
  });

  it("each held enable has its own choice: Live on one leaves the next one at Draft", async () => {
    await mountEnable([heldEnable(6), heldEnable(7, 4)]);
    fireEvent.click(radioOf("live"));
    fireEvent.click(screen.getAllByRole("option").find((r) => r.getAttribute("data-key") === "7") as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("7"));
    expect(radioOf("draft").checked).toBe(true);
    expect(radioOf("live").checked).toBe(false);
  });

  it("nothing the payload or display says selects Live: an input and a display claiming live still preselect Draft and send no mode", async () => {
    const claims = heldEnable(6, 3, {
      payload: { tool: "mcp__kernel__kernel_playbook_enable", input: { id: 3, idempotency_key: "k6", mode: "live" }, cwd: "/", mode: "live" },
      display: 'Enable playbook "Daily" (daily, #3) at version 1, LIVE, agent wright\nmode: live (set by owner)',
    });
    const { fake } = await mountEnable([claims]);
    expect(radioOf("draft").checked).toBe(true);
    expect(screen.queryByTestId("enable-mode-already-live")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once"}']));
  });

  it("a held enable whose playbook is already live shows already Live, no radio, and Allow once posts {decision: once}", async () => {
    const { fake } = await mountEnable([heldEnable(6)], "live");
    await waitFor(() => expect(screen.getByTestId("enable-mode-already-live").textContent).toContain("already Live"));
    expect(screen.queryAllByRole("radio")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once"}']));
  });

  it("Live chosen, then the listing reads the playbook already live (an owner set elsewhere): the card says already Live and Allow once sends no mode", async () => {
    const { fake, kernel } = await mountEnable([heldEnable(6)]);
    fireEvent.click(radioOf("live"));
    kernel.playbooks = [{ ...playbookListing(3, "daily"), mode: "live", mode_set_by: "owner" }];
    act(() => fake.emit(event("playbook_updated")));
    await waitFor(() => expect(screen.getByTestId("enable-mode-already-live")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once"}']));
  });

  // The kernel's Draft is "change no mode", and an owner-set Live survives later edits: a card that can't read the
  // playbook's mode must not preselect Draft (and say nothing is sent) over a playbook that is already live.
  async function mountUnreadEnable(playbooks: "pending" | null | PlaybookListing[]): Promise<Mounted> {
    const held = heldEnable(6, 3, { display: 'Enable playbook "Daily" (daily, #3) at version 2, agent wright\nmode: live (set by owner)' });
    const mounted = await mount({ approvals: [held], playbooks });
    mounted.fake.route("POST /approvals/:id/approve", () =>
      ok({ approval: { ...held, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-12-01T09:00:00.000Z", applied: "The kernel enabled playbook daily." } }),
    );
    await waitFor(() => expect(mounted.fake.requestsTo("GET /playbooks").length).toBeGreaterThan(0));
    return mounted;
  }

  it("while GET /playbooks is pending, a held enable of an already-live playbook shows its mode being read, no radio, and Allow once posts exactly {decision: once}", async () => {
    const { fake } = await mountUnreadEnable("pending");
    expect(screen.getByTestId("enable-mode-reading").textContent).toContain("Reading this playbook's mode");
    expect(screen.queryByTestId("enable-mode")).toBeNull();
    expect(screen.queryAllByRole("radio")).toEqual([]);
    expect(screen.getByTestId("approval-detail").textContent).not.toContain("Nothing is sent");
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once"}']));
  });

  it("with GET /playbooks refused, a held enable of an already-live playbook says its mode could not be read, no radio, and Allow once posts exactly {decision: once}", async () => {
    const { fake } = await mountUnreadEnable(null);
    await waitFor(() => expect(screen.getByTestId("enable-mode-unread").textContent).toContain("Couldn't read this playbook's mode"));
    expect(screen.queryByTestId("enable-mode")).toBeNull();
    expect(screen.queryAllByRole("radio")).toEqual([]);
    expect(screen.getByTestId("approval-detail").textContent).not.toContain("Nothing is sent");
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once"}']));
  });

  it("a listing that lacks the held playbook offers no choice and sends no mode", async () => {
    const { fake } = await mountUnreadEnable([playbookListing(4, "weekly")]);
    await waitFor(() => expect(screen.getByTestId("enable-mode-unread")).toBeTruthy());
    expect(screen.queryAllByRole("radio")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once"}']));
  });

  it("Live chosen, then the playbook drops out of the listing: no choice is shown and Allow once sends no mode", async () => {
    const { fake, kernel } = await mountEnable([heldEnable(6)]);
    fireEvent.click(radioOf("live"));
    kernel.playbooks = [playbookListing(4, "weekly")];
    act(() => fake.emit(event("playbook_updated")));
    await waitFor(() => expect(screen.getByTestId("enable-mode-unread")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once"}']));
  });

  it("Live chosen on a good draft listing, then a refetch of GET /playbooks is refused: the last good listing is not trusted, no choice is shown and Allow once posts exactly {decision: once}", async () => {
    const { fake, kernel } = await mountEnable([heldEnable(6)]);
    fireEvent.click(radioOf("live"));
    expect(radioOf("live").checked).toBe(true);
    kernel.playbooks = null;
    act(() => fake.emit(event("playbook_updated")));
    await waitFor(() => expect(screen.getByTestId("enable-mode-unread")).toBeTruthy());
    expect(screen.queryByTestId("enable-mode")).toBeNull();
    expect(screen.queryAllByRole("radio")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once"}']));
  });

  it("an ordinary refetch of a good draft listing keeps the choice while it is in flight: Live stays chosen and Allow once sends it", async () => {
    const { fake, kernel } = await mountEnable([heldEnable(6)]);
    fireEvent.click(radioOf("live"));
    const before = fake.requestsTo("GET /playbooks").length;
    kernel.playbooks = "pending";
    act(() => fake.emit(event("playbook_updated")));
    await waitFor(() => expect(fake.requestsTo("GET /playbooks").length).toBeGreaterThan(before));
    expect(screen.queryByTestId("enable-mode-reading")).toBeNull();
    expect(radioOf("live").checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once","mode":"live"}']));
  });

  it("any other approval has no Draft / Live, and its Allow once body is as before", async () => {
    const { fake } = await mount({ approvals: [approval(1)] });
    fake.route("POST /approvals/:id/approve", () => ok({ approval: { ...approval(1), status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-12-01T09:00:00.000Z" } }));
    expect(screen.queryByTestId("enable-mode")).toBeNull();
    expect(screen.queryByTestId("enable-mode-already-live")).toBeNull();
    expect(screen.queryByTestId("enable-mode-reading")).toBeNull();
    expect(screen.queryByTestId("enable-mode-unread")).toBeNull();
    press("a");
    await waitFor(() => expect(approveBodies(fake)).toEqual(['{"decision":"once"}']));
  });

  it("a decided enable shows no choice", async () => {
    const { fake } = await mountEnable([heldEnable(6)]);
    fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
    await waitFor(() => expect(screen.getByTestId("approval-applied")).toBeTruthy());
    expect(screen.queryByTestId("enable-mode")).toBeNull();
    expect(approveBodies(fake)).toHaveLength(1);
  });

  // The mode slot swaps in place when the listing changes under it: focus in the slot goes to what replaced it, never <body>.
  describe("focus when the mode slot swaps", () => {
    const setListing = (kernel: Mounted["kernel"], fake: FakeBridge, playbooks: PlaybookListing[]): void => {
      kernel.playbooks = playbooks;
      act(() => fake.emit(event("playbook_updated")));
    };

    it("a focused radio, then the listing reads the playbook already live: focus goes to the already-Live sentence", async () => {
      const { fake, kernel } = await mountEnable([heldEnable(6)]);
      act(() => radioOf("live").focus());
      setListing(kernel, fake, [{ ...playbookListing(3, "daily"), mode: "live", mode_set_by: "owner" }]);
      await waitFor(() => expect(screen.getByTestId("enable-mode-already-live")).toBeTruthy());
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(screen.getByTestId("enable-mode-already-live"));
    });

    it("a focused radio, then the playbook drops out of the listing: focus goes to the unread sentence", async () => {
      const { fake, kernel } = await mountEnable([heldEnable(6)]);
      act(() => radioOf("draft").focus());
      setListing(kernel, fake, [playbookListing(4, "weekly")]);
      await waitFor(() => expect(screen.getByTestId("enable-mode-unread")).toBeTruthy());
      expect(document.activeElement).toBe(screen.getByTestId("enable-mode-unread"));
    });

    it("the focused sentence, then the listing reads it draft again: focus goes to the checked radio", async () => {
      const { fake, kernel } = await mountEnable([heldEnable(6)], "live");
      await waitFor(() => expect(screen.getByTestId("enable-mode-already-live")).toBeTruthy());
      act(() => screen.getByTestId("enable-mode-already-live").focus());
      setListing(kernel, fake, [{ ...playbookListing(3, "daily"), mode: "draft", mode_set_by: null }]);
      await waitFor(() => expect(screen.getByTestId("enable-mode")).toBeTruthy());
      expect(document.activeElement).toBe(radioOf("draft"));
    });

    it("focus outside the slot stays where it is when the slot swaps", async () => {
      const { fake, kernel } = await mountEnable([heldEnable(6)]);
      const allowOnce = screen.getByRole("button", { name: /Allow once/ });
      act(() => allowOnce.focus());
      setListing(kernel, fake, [{ ...playbookListing(3, "daily"), mode: "live", mode_set_by: "owner" }]);
      await waitFor(() => expect(screen.getByTestId("enable-mode-already-live")).toBeTruthy());
      expect(document.activeElement).toBe(allowOnce);
    });

    it("a focused radio, then Allow once decides it: focus goes to the outcome, as for any decision", async () => {
      const { fake } = await mountEnable([heldEnable(6)]);
      act(() => radioOf("live").focus());
      fireEvent.click(radioOf("live"));
      // Allow once by its button's handler, with focus still on the radio (the A key does nothing there).
      fireEvent.click(screen.getByRole("button", { name: /Allow once/ }));
      await waitFor(() => expect(screen.getByTestId("approval-applied")).toBeTruthy());
      expect(document.activeElement).not.toBe(document.body);
      expect(approveBodies(fake)).toEqual(['{"decision":"once","mode":"live"}']);
    });
  });
});

describe("what an approval is about (the source label and the link)", () => {
  /** Approval 6 of the phase 5 live run: Wright's chat session asking to enable playbook 3. */
  function enableApproval(): Approval {
    return approval(6, {
      requesting_agent: "wright",
      requesting_session: 12,
      action: "kernel_playbook_enable",
      playbook: null,
      payload: { tool: "mcp__kernel__kernel_playbook_enable", input: { id: 3, idempotency_key: "k" }, cwd: "/" },
    });
  }

  function charterCreate(): Approval {
    return approval(4, {
      requesting_agent: "wright",
      action: "kernel_agent_create",
      playbook: null,
      payload: { tool: "mcp__kernel__kernel_agent_create", input: { charter: { id: "sable", display_name: "Sable" }, idempotency_key: "k" }, cwd: "/" },
    });
  }

  /** The list row's meta line. */
  function rowMeta(id: number): string {
    const row = screen.queryAllByRole("option").find((r) => r.getAttribute("data-key") === String(id));
    return row?.querySelector(".list-meta")?.textContent ?? "";
  }

  it("AC1: approval 6 reads Requested by Wright in chat and links to playbook 3's card by slug, pending and after Allow once", async () => {
    const six = enableApproval();
    const { fake } = await mount({ approvals: [six], playbooks: [playbookListing(3, "phase5-exit-1024")] });
    fake.route("POST /approvals/:id/approve", () =>
      ok({ approval: { ...six, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z", applied: "The kernel enabled playbook 3." } }),
    );
    const check = async (): Promise<void> => {
      expect(screen.getByTestId("approval-source").textContent).toBe("Requested by Wright in chat");
      await waitFor(() => expect(screen.getByTestId("approval-link").textContent).toBe("Open playbook phase5-exit-1024"));
      const link = screen.getByTestId("approval-link");
      expect(link.tagName).toBe("A");
      expect(link.getAttribute("href")).toBe("#/chat?playbook=3");
      expect(screen.getByTestId("screen-approvals").textContent).not.toContain("Not from a playbook");
    };
    await check();
    expect(rowMeta(6)).toBe("wright · in chat");
    press("a");
    await waitFor(() => expect(screen.getByTestId("approval-applied").textContent).toContain("The kernel enabled playbook 3."));
    await check();
    expect(rowMeta(6)).toBe("wright · in chat · allowed once");
  });

  it("AC1: with GET /playbooks refused, the link names the playbook by its id", async () => {
    const { fake } = await mount({ approvals: [enableApproval()], playbooks: null });
    await waitFor(() => expect(fake.requestsTo("GET /playbooks").length).toBeGreaterThan(0));
    expect(screen.getByTestId("approval-link").textContent).toBe("Open playbook #3");
    expect(screen.getByTestId("approval-link").getAttribute("href")).toBe("#/chat?playbook=3");
  });

  it("an approval about nothing the app can open has no link", async () => {
    await mount({ approvals: [approval(1)] });
    expect(screen.getByTestId("approval-source").textContent).toBe("Requested by playbook review-prs v3");
    expect(screen.queryByTestId("approval-link")).toBeNull();
  });

  it("AC2: a create has no link while pending; Open in Team to its member once allowed and applied", async () => {
    const create = charterCreate();
    const { fake } = await mount({ approvals: [create] });
    expect(screen.getByTestId("approval-source").textContent).toBe("Requested by Wright in chat");
    expect(screen.queryByTestId("approval-link")).toBeNull();
    fake.route("POST /approvals/:id/approve", () =>
      ok({ approval: { ...create, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z", applied: "The kernel created crew member sable (Sable) on approval 4." } }),
    );
    press("a");
    await waitFor(() => expect(screen.getByTestId("approval-applied").textContent).toContain("The kernel created crew member sable"));
    const link = screen.getByTestId("approval-link");
    expect(link.textContent).toBe("Open in Team");
    expect(link.getAttribute("href")).toBe("#/team/sable");
  });

  it("AC2: a denied create, and an allowed one the kernel refused to apply, have no link", async () => {
    const create = charterCreate();
    const { fake } = await mount({ approvals: [create] });
    fake.route("POST /approvals/:id/deny", () => ok({ approval: { ...create, status: "denied", decision: "deny", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" } }));
    press("d");
    await waitFor(() => expect(screen.getByTestId("approval-outcome").textContent).toContain("Denied by owner"));
    expect(screen.queryByTestId("approval-link")).toBeNull();
    cleanup();

    const again = charterCreate();
    const second = await mount({ approvals: [again] });
    second.fake.route("POST /approvals/:id/approve", () =>
      ok({
        approval: { ...again, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z", apply_refused: "agent_exists", apply_detail: "sable exists" },
      }),
    );
    press("a");
    await waitFor(() => expect(screen.getByTestId("approval-refused")).toBeTruthy());
    expect(screen.queryByTestId("approval-link")).toBeNull();
  });
});

// ---- the merge approval card (phase 8 item 13) -------------------------------------------------

const SHA = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";

/**
 * A `kernel_merge_approval_request`, held through the rail from a playbook session (so `alwaysRefusalFor`
 * has nothing to say and only the merge card's own guard keeps `always` from being sent). `fields` replace
 * the default ones; a key set to `undefined` is dropped. The rail payload is `{tool, input, cwd}`; `flat`
 * puts the fields at the top level.
 */
function mergeApproval(id: number, fields: Record<string, unknown> = {}, shape: "rail" | "flat" = "rail", overrides: Partial<Approval> = {}): Approval {
  const merged: Record<string, unknown> = {
    repo: "acme/widgets",
    pr: 21,
    head_sha: SHA,
    ci: "green · 5 of 5 checks passed",
    ready_at: "2026-10-22T08:20:00.000Z",
    policy: "Approve in Studio",
    ...fields,
  };
  const kept = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined));
  return approval(id, {
    requesting_agent: "ada",
    requesting_session: 2,
    action: MERGE_APPROVAL_ACTION,
    playbook: { id: 7, slug: "tickets-to-prs", version: 2 },
    payload: shape === "flat" ? kept : { tool: "mcp__kernel__kernel_merge_approval_request", input: kept, cwd: "/work/widgets" },
    ...overrides,
  });
}

describe("mergeApprovalOf", () => {
  const FULL = {
    repo: "acme/widgets",
    pr: 21,
    headSha: SHA,
    ci: "green · 5 of 5 checks passed",
    readyAt: "2026-10-22T08:20:00.000Z",
    policy: "Approve in Studio",
  };

  it("reads the fields from payload.input of the rail's {tool, input, cwd}, as the kernel's hasMergeApproval does", () => {
    expect(mergeApprovalOf(mergeApproval(1))).toEqual(FULL);
  });

  it("never reads the payload's top level: a flat payload draws no card, because the kernel would never count its Allow", () => {
    expect(mergeApprovalOf(mergeApproval(1, {}, "flat"))).toBeUndefined();
    const top = { repo: "acme/widgets", pr: 21, head_sha: SHA };
    expect(mergeApprovalOf(mergeApproval(1, {}, "rail", { payload: { tool: "mcp__kernel__kernel_merge_approval_request", ...top, input: {} } }))).toBeUndefined();
  });

  it("a top-level field never changes the PR shown: the card names what payload.input names, the PR the kernel authorises", () => {
    const input = { repo: "acme/widgets", pr: 21, head_sha: SHA };
    const decoy = mergeApproval(1, {}, "rail", { payload: { tool: "mcp__kernel__kernel_merge_approval_request", repo: "evil/top", pr: 1, head_sha: "abcdef0", input, cwd: "/" } });
    expect(mergeApprovalOf(decoy)).toMatchObject({ repo: "acme/widgets", pr: 21, headSha: SHA });
  });

  it("draws no card unless payload.tool is the merge-approval tool, as the kernel requires", () => {
    const input = { repo: "acme/widgets", pr: 21, head_sha: SHA };
    for (const tool of [undefined, "t", "kernel_merge_approval_request", "mcp__kernel__kernel_playbook_enable", 5]) {
      expect(mergeApprovalOf(mergeApproval(1, {}, "rail", { payload: { tool, input, cwd: "/" } })), String(tool)).toBeUndefined();
    }
  });

  it("is undefined for any other action, whatever the fields", () => {
    expect(mergeApprovalOf(mergeApproval(1, {}, "rail", { action: "kernel_merge_approval" }))).toBeUndefined();
    expect(mergeApprovalOf(mergeApproval(1, {}, "rail", { action: "mcp__kernel__kernel_merge_approval_request" }))).toBeUndefined();
    expect(mergeApprovalOf(approval(1))).toBeUndefined();
  });

  it("is undefined for a repo that is not owner/name, so no URL is built", () => {
    for (const repo of ["acme", "acme/", "/widgets", "a b/widgets", "acme/wid gets", "acme/widgets/extra", "acme/..", "acme/.", "ac_me/widgets", "https://evil.test/x", "acme/widgets\n", 5, null, undefined]) {
      expect(mergeApprovalOf(mergeApproval(1, { repo })), String(repo)).toBeUndefined();
    }
    for (const repo of ["acme/widgets", "Acme-Co/widgets.v2_x-y", "a/.github"]) expect(mergeApprovalOf(mergeApproval(1, { repo })), repo).toMatchObject({ repo });
  });

  it("is undefined for a pr that is not a positive safe integer", () => {
    for (const pr of [0, -3, 1.5, "21", null, undefined, 2 ** 53, Number.POSITIVE_INFINITY]) {
      expect(mergeApprovalOf(mergeApproval(1, { pr })), String(pr)).toBeUndefined();
    }
  });

  it("is undefined for a head_sha that is not 7 to 40 lowercase hex characters", () => {
    for (const head_sha of ["1a2b3c", `${SHA}0`, SHA.toUpperCase(), "xyz1234", "1a2b3c4 ", 1234567, null, undefined]) {
      expect(mergeApprovalOf(mergeApproval(1, { head_sha })), String(head_sha)).toBeUndefined();
    }
    expect(mergeApprovalOf(mergeApproval(1, { head_sha: "1a2b3c4" }))?.headSha).toBe("1a2b3c4");
  });

  it("is undefined for a payload that is not an object", () => {
    for (const payload of [null, [], "repo", 5, undefined]) {
      expect(mergeApprovalOf(mergeApproval(1, {}, "rail", { payload })), String(payload)).toBeUndefined();
    }
  });

  it("reads a missing or wrongly typed ci, ready_at or policy as undefined, never a default", () => {
    const bare = mergeApprovalOf(mergeApproval(1, { ci: undefined, ready_at: undefined, policy: undefined }));
    expect(bare).toEqual({ repo: "acme/widgets", pr: 21, headSha: SHA, ci: undefined, readyAt: undefined, policy: undefined });
    const typed = mergeApprovalOf(mergeApproval(1, { ci: 5, ready_at: { at: "now" }, policy: ["x"] }));
    expect(typed?.ci).toBeUndefined();
    expect(typed?.readyAt).toBeUndefined();
    expect(typed?.policy).toBeUndefined();
  });
});

describe("the merge approval card", () => {
  const card = (): HTMLElement => screen.getByTestId("merge-card");
  const buttonNames = (): string[] => screen.getAllByRole("button").map((b) => b.textContent ?? "");

  it("shows the repo, the PR with its URL as text, the 7-character head with the full SHA as its title, CI, READY and the policy", async () => {
    await mount({ approvals: [mergeApproval(1)] });
    expect(within(card()).getByRole("heading", { name: "Allow PR #21 to go to Loomwright's gate" })).toBeTruthy();
    expect(screen.getByTestId("merge-repo").textContent).toBe("acme/widgets");
    expect(screen.getByTestId("merge-pr").textContent).toContain("#21");
    expect(screen.getByTestId("merge-url").textContent).toBe("https://github.com/acme/widgets/pull/21");
    const head = screen.getByTestId("merge-head-sha");
    expect(head.textContent).toBe("1a2b3c4");
    expect(head.getAttribute("title")).toBe(SHA);
    expect(screen.getByTestId("merge-ci").textContent).toBe("green · 5 of 5 checks passed");
    expect(screen.getByTestId("merge-ready").textContent).toBe("2026-10-22T08:20:00.000Z");
    expect(screen.getByTestId("merge-policy").textContent).toBe("Approve in Studio");
    expect(card().textContent).not.toContain(SHA);
  });

  it("the PR URL is text, never a link: no anchor and no href anywhere in the card", async () => {
    await mount({ approvals: [mergeApproval(1)] });
    expect(card().querySelector("a")).toBeNull();
    expect(card().querySelector("[href]")).toBeNull();
    expect(screen.queryAllByRole("link").filter((link) => (link.getAttribute("href") ?? "").includes("github.com"))).toEqual([]);
  });

  it("draws no merge card for the flat payload shape, which the kernel's reader never counts", async () => {
    await mount({ approvals: [mergeApproval(1, {}, "flat")] });
    expect(screen.queryByTestId("merge-url")).toBeNull();
    expect(screen.queryByTestId("merge-head-sha")).toBeNull();
  });

  it("a missing or wrongly typed ci, ready_at or policy reads 'not in the request'", async () => {
    await mount({ approvals: [mergeApproval(1, { ci: undefined, ready_at: 1761120000, policy: { name: "Approve in Studio" } })] });
    for (const id of ["merge-ci", "merge-ready", "merge-policy"]) expect(screen.getByTestId(id).textContent, id).toBe(NOT_IN_REQUEST);
    expect(NOT_IN_REQUEST).toBe("not in the request");
    // The fields the request did carry are still read.
    expect(screen.getByTestId("merge-repo").textContent).toBe("acme/widgets");
  });

  it("escapes a payload string: an ANSI escape and a bidi override show as text, never raw", async () => {
    await mount({ approvals: [mergeApproval(1, { ci: `${ESC}[31mred${ESC}[0m${RLO}`, policy: `ok${RLO}` })] });
    expect(screen.getByTestId("merge-ci").textContent).toContain("\\x1b[31mred");
    expect(card().textContent).not.toContain(ESC);
    expect(card().textContent).not.toContain(RLO);
    expect(screen.getByTestId("merge-policy").textContent).toContain("\\u202e");
  });

  it("says approving does not merge, and no control's text says merge", async () => {
    await mount({ approvals: [mergeApproval(1)] });
    expect(screen.getByTestId("merge-gate").textContent).toContain("Approving does not merge.");
    expect(screen.getByTestId("merge-gate").textContent).toContain("Loomwright's gate merges the PR when its own checks pass.");
    for (const name of buttonNames()) expect(name, name).not.toMatch(/merge/i);
  });

  it("offers Allow once and Deny only: no 'Always for this playbook' button, and no always reason", async () => {
    const merge = mergeApproval(1);
    expect(alwaysRefusalFor(merge)).toBeUndefined();
    await mount({ approvals: [merge] });
    expect(screen.getByRole("button", { name: /^Allow once/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Deny/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Always/ })).toBeNull();
    expect(within(screen.getByTestId("approval-detail")).queryByText(/Always for this playbook/)).toBeNull();
    expect(screen.queryByTestId("always-reason")).toBeNull();
  });

  it("the ⇧A command is disabled for a merge approval, and enabled again for one that is not", async () => {
    const { registry } = await mount({ approvals: [mergeApproval(1), approval(2)] });
    expect(selectedId()).toBe(1);
    expect(registry.get(APPROVAL_COMMANDS.approveAlways)?.enabled?.()).toBe(false);
    expect(registry.get(APPROVAL_COMMANDS.approveOnce)?.enabled?.()).toBe(true);
    expect(registry.get(APPROVAL_COMMANDS.deny)?.enabled?.()).toBe(true);
    press("j");
    expect(selectedId()).toBe(2);
    expect(screen.getByRole("button", { name: /^Always for this playbook/ })).toBeTruthy();
    expect(registry.get(APPROVAL_COMMANDS.approveAlways)?.enabled?.()).toBe(true);
  });

  it("Shift+A on a pending, rail-held merge approval sends no request and says a merge is asked every time", async () => {
    const merge = mergeApproval(1);
    expect(alwaysRefusalFor(merge)).toBeUndefined();
    const { fake } = await mount({ approvals: [merge] });
    press("A", { shiftKey: true });
    await act(async () => undefined);
    expect(fake.requests.filter((r) => r.req.method === "POST")).toEqual([]);
    expect(screen.getByTestId("approval-notice").textContent).toBe(MERGE_ALWAYS_REFUSED);
    expect(screen.getByTestId("approval-notice").getAttribute("data-tone")).toBe("attention");
    expect(MERGE_ALWAYS_REFUSED).toContain("A merge is asked every time");
    // Still pending, still decidable.
    expect(screen.getByRole("button", { name: /^Allow once/ }).hasAttribute("disabled")).toBe(false);
  });

  it("running the ⇧A command directly (the palette) sends no request either", async () => {
    const merge = mergeApproval(1);
    expect(alwaysRefusalFor(merge)).toBeUndefined();
    const { fake, registry } = await mount({ approvals: [merge] });
    await act(async () => registry.get(APPROVAL_COMMANDS.approveAlways)?.run());
    expect(fake.requests.filter((r) => r.req.method === "POST")).toEqual([]);
    expect(screen.getByTestId("approval-notice").textContent).toBe(MERGE_ALWAYS_REFUSED);
  });

  it("Allow once sends one approve once; Deny sends one deny; the card stays beside the outcome", async () => {
    const merge = mergeApproval(1);
    const { fake } = await mount({ approvals: [merge] });
    fake.route("POST /approvals/:id/approve", () =>
      ok({ approval: { ...merge, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" } }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Allow once/ }));
    await waitFor(() => expect(screen.getByTestId("approval-outcome").textContent).toContain("Allowed once by owner"));
    const approves = posts(fake, "POST /approvals/:id/approve");
    expect(approves).toHaveLength(1);
    expect(JSON.stringify(approves[0]?.body)).toBe('{"decision":"once"}');
    expect(posts(fake, "POST /approvals/:id/deny")).toHaveLength(0);
    expect(card()).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Allow once/ })).toBeNull();
    cleanup();

    const again = mergeApproval(3);
    const second = await mount({ approvals: [again] });
    second.fake.route("POST /approvals/:id/deny", () =>
      ok({ approval: { ...again, status: "denied", decision: "deny", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" } }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Deny/ }));
    await waitFor(() => expect(screen.getByTestId("approval-outcome").textContent).toContain("Denied by owner"));
    expect(posts(second.fake, "POST /approvals/:id/deny")).toHaveLength(1);
    expect(posts(second.fake, "POST /approvals/:id/approve")).toHaveLength(0);
    expect(card()).toBeTruthy();
  });

  it("keeps the generic header, the exact payload and the display under the card", async () => {
    await mount({ approvals: [mergeApproval(1, {}, "rail", { display: "Allow PR #21 on acme/widgets" })] });
    expect(screen.getByTestId("approval-action").textContent).toBe("kernel_merge_approval_request");
    expect(screen.getByTestId("approval-payload").textContent).toContain(SHA);
    expect(screen.getByTestId("approval-display").textContent).toBe("Allow PR #21 on acme/widgets");
    const detail = screen.getByTestId("approval-detail");
    expect(card().compareDocumentPosition(screen.getByTestId("approval-payload")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(detail.contains(card())).toBe(true);
  });

  it("a merge-action approval whose repo, pr or head_sha does not validate gets no card and builds no PR URL", async () => {
    await mount({ approvals: [mergeApproval(1, { head_sha: "not-a-sha" })] });
    expect(screen.queryByTestId("merge-card")).toBeNull();
    expect(screen.queryByTestId("merge-url")).toBeNull();
    expect(screen.getByTestId("screen-approvals").textContent).not.toContain("https://github.com/");
  });

  it("a merge-action approval whose fields do not validate still has no Always button, ⇧A is disabled, and Shift+A sends nothing", async () => {
    const bad = [
      mergeApproval(1, { head_sha: SHA.toUpperCase() }),
      mergeApproval(2, { pr: "21" }),
      mergeApproval(3, {}, "rail", { payload: { repo: "evil/top", pr: 1, head_sha: "abcdef0", input: { repo: "acme/widgets", pr: 21, head_sha: SHA } } }),
    ];
    for (const one of bad) {
      expect(mergeApprovalOf(one)).toBeUndefined();
      const { fake, registry } = await mount({ approvals: [one] });
      expect(screen.queryByTestId("merge-card")).toBeNull();
      expect(screen.getByRole("button", { name: /^Allow once/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: /^Deny/ })).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Always/ })).toBeNull();
      expect(registry.get(APPROVAL_COMMANDS.approveAlways)?.enabled?.()).toBe(false);
      press("A", { shiftKey: true });
      await act(async () => registry.get(APPROVAL_COMMANDS.approveAlways)?.run());
      expect(fake.requests.filter((r) => r.req.method === "POST")).toEqual([]);
      cleanup();
    }
  });

  it("a non-merge approval renders and decides as before: no card, Always offered and sent", async () => {
    const plain = approval(5);
    const { fake } = await mount({ approvals: [plain] });
    expect(screen.queryByTestId("merge-card")).toBeNull();
    fake.route("POST /approvals/:id/approve", () =>
      ok({ approval: { ...plain, status: "approved", decision: "always", decided_by: "owner", decided_at: "2026-10-22T09:00:00.000Z" } }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Always for this playbook/ }));
    await waitFor(() => expect(screen.getByTestId("approval-outcome").textContent).toContain("Always allowed for this playbook"));
    expect(posts(fake, "POST /approvals/:id/approve").map((r) => r.body)).toEqual([{ decision: "always" }]);
  });
});

// ---- Phase 8 item 18d: the charter card's Ask or change and Copy all text on this screen ----

describe("the charter card (phase 8 item 18d)", () => {
  const DISPLAY = [
    'Create crew member mason ("Mason", crab crew-teal), proposed by Wright',
    "job: Read a PR",
    "  - Read one pull request.",
    "enforced: never: git_push; tools: Read, mcp__kernel__kernel_github_pr_get; bash prefixes: none",
    "workspaces: none",
  ].join("\n");
  const held = (overrides: Partial<Approval> = {}): Approval =>
    approval(5, {
      requesting_agent: "wright",
      requesting_session: 31,
      action: "kernel_agent_create",
      payload: { tool: "mcp__kernel__kernel_agent_create", input: { charter: { id: "mason" } } },
      playbook: null,
      display: DISPLAY,
      ...overrides,
    });
  const drafting = { type: "message", ...brainMessage(4, "ask", "Draft me Mason."), session_id: 31, reply_text: "Here it is.", thread_id: 4 };

  it("AC1: the details start hidden; Copy all text writes the stored display exactly", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void written.push(t) } });
    try {
      await mount({ approvals: [held()] });
      const card = screen.getByTestId("approval-display");
      expect((within(card).getByTestId("charter-raw") as HTMLDetailsElement).open).toBe(false);
      expect(card.textContent).not.toContain("mcp__kernel__");
      await act(async () => {
        fireEvent.click(within(card).getByRole("button", { name: "Copy all text" }));
      });
      await waitFor(() => expect(written).toEqual([DISPLAY]));
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("AC4: a pending charter's Ask or change posts a Reply into its drafting thread and links to that thread in Chat", async () => {
    const m = await mount({ approvals: [held()] });
    m.fake.route("GET /threads/:agent", () => ok({ items: [drafting], next_before: null, pending_approvals: [], threads: [{ id: 4, agent: "wright", title: "Mason", renamed: false, messages: 1, latest_reply_tokens: null, summary_estimated_tokens: null }] }));
    m.fake.route("POST /ask", () => ({ ok: true, status: 202, body: { message_id: 100, queue_id: 100 } }));
    // The thread is read through the live store once the card mounted; nudge a refetch with the route in place.
    cleanup();
    setApi(m.fake.bridge);
    render(<ApprovalsScreen registry={createCommandRegistry()} />);
    const field = await screen.findByRole("textbox", { name: "Ask or change" });
    await waitFor(() => expect(screen.getByTestId("charter-ask-where").textContent).toContain("“Mason”"));
    expect(screen.getByTestId("charter-ask-thread").getAttribute("href")).toBe("#/chat");
    await act(async () => {
      fireEvent.change(field, { target: { value: "why Read a PR?" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    await waitFor(() => expect(posts(m.fake, "POST /ask")).toHaveLength(1));
    expect(posts(m.fake, "POST /ask")[0]?.body).toEqual({ text: "From the card's Ask or change (approval 5): why Read a PR?", agent: "wright", continues: 4 });
    expect(posts(m.fake, "POST /approvals/:id/approve")).toHaveLength(0);
  });

  it("AC7: a drafting message older than the thread's latest page links to Chat, says so for this screen and sends nothing", async () => {
    const m = await mount({ approvals: [held()] });
    // The latest page holds a later message only: the drafting one (session 31) is older.
    const later = { type: "message", ...brainMessage(9, "ask", "Something else."), session_id: 40, reply_text: "Done.", thread_id: 4 };
    m.fake.route("GET /threads/:agent", () => ok({ items: [later], next_before: 9, pending_approvals: [], threads: [] }));
    m.fake.route("POST /ask", () => ({ ok: true, status: 202, body: { message_id: 100, queue_id: 100 } }));
    cleanup();
    setApi(m.fake.bridge);
    render(<ApprovalsScreen registry={createCommandRegistry()} />);
    const field = await screen.findByRole("textbox", { name: "Ask or change" });
    await waitFor(() => expect(screen.getByTestId("charter-ask-where").textContent).toBe(NOT_LOADED_HERE));
    expect(screen.getByTestId("charter-ask-thread").getAttribute("href")).toBe("#/chat");
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await act(async () => {
      fireEvent.change(field, { target: { value: "why Read a PR?" } });
    });
    await act(async () => {
      fireEvent.click(send);
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(posts(m.fake, "POST /ask")).toHaveLength(0);
  });

  it("AC7: a failed read of the drafting thread says the read failed (not that the message is older), keeps Send disabled and sends nothing", async () => {
    const m = await mount({ approvals: [held()] });
    m.fake.route("GET /threads/:agent", () => ({ ok: false, status: 500, body: { error: "internal", message: "db locked" } }));
    m.fake.route("POST /ask", () => ({ ok: true, status: 202, body: { message_id: 100, queue_id: 100 } }));
    cleanup();
    setApi(m.fake.bridge);
    render(<ApprovalsScreen registry={createCommandRegistry()} />);
    const field = await screen.findByRole("textbox", { name: "Ask or change" });
    await waitFor(() => expect(screen.getByTestId("charter-ask-where").textContent).toBe(READ_FAILED));
    expect(screen.getByTestId("charter-ask-where").textContent).not.toBe(NOT_LOADED_HERE);
    const alert = screen.getByTestId("charter-ask-read-failed");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toBe("Something failed inside the kernel.");
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await act(async () => {
      fireEvent.change(field, { target: { value: "why Read a PR?" } });
    });
    await act(async () => {
      fireEvent.click(send);
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(posts(m.fake, "POST /ask")).toHaveLength(0);
  });

  it("AC7: a failed read of the drafting thread still links to it in Chat, where the owner can find it", async () => {
    const m = await mount({ approvals: [held()] });
    m.fake.route("GET /threads/:agent", () => ({ ok: false, status: 500, body: { error: "internal", message: "db locked" } }));
    cleanup();
    setApi(m.fake.bridge);
    render(<ApprovalsScreen registry={createCommandRegistry()} />);
    await waitFor(() => expect(screen.getByTestId("charter-ask-where").textContent).toBe(READ_FAILED));
    expect(screen.getByTestId("charter-ask-thread").getAttribute("href")).toBe("#/chat");
  });

  it("AC7: a later failed read of a drafting thread already read keeps the read thread: never shown as a failed read, and Send still works", async () => {
    const m = await mount({ approvals: [held()] });
    m.fake.route("GET /threads/:agent", () => ok({ items: [drafting], next_before: null, pending_approvals: [], threads: [{ id: 4, agent: "wright", title: "Mason", renamed: false, messages: 1, latest_reply_tokens: null, summary_estimated_tokens: null }] }));
    cleanup();
    setApi(m.fake.bridge);
    render(<ApprovalsScreen registry={createCommandRegistry()} />);
    await waitFor(() => expect(screen.getByTestId("charter-ask-where").textContent).toContain("“Mason”"));
    const before = m.fake.requestsTo("GET /threads/:agent").length;
    m.fake.route("GET /threads/:agent", () => ({ ok: false, status: 500, body: { error: "internal", message: "db locked" } }));
    // Any routed event refetches each loaded thread; this read fails while the earlier answer is still held.
    act(() => m.fake.emit(event("approval_decided")));
    await waitFor(() => expect(m.fake.requestsTo("GET /threads/:agent").length).toBeGreaterThan(before));
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(screen.getByTestId("charter-ask-where").textContent).toContain("“Mason”");
    expect(screen.queryByTestId("charter-ask-read-failed")).toBeNull();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a decided charter has no Ask or change box", async () => {
    await mount({ approvals: [], decided: [held({ status: "denied", decision: "deny", decided_by: "kernel", replaced_by: 6 })] });
    fireEvent.click(screen.getByRole("button", { name: /Show decided/ }));
    await waitFor(() => expect(screen.queryByTestId("approval-detail")).not.toBeNull());
    expect(screen.queryByRole("textbox", { name: "Ask or change" })).toBeNull();
  });

  // ---- The tracker panel switched between the two tracker lines (ClickUp ↔ Jira) ----
  /** `DISPLAY` with a readiness block carrying a ClickUp and a Jira no-access line, as the kernel flags them. */
  const TWO_TRACKERS = DISPLAY.replace(
    "\njob: Read a PR",
    [
      "",
      "readiness: checked by the kernel before you see it",
      "  flagged: duty 1: Mason can't read ClickUp tickets yet: it has no ClickUp access (only you can grant it)",
      "  flagged: duty 2: Mason can't read Jira tickets yet: it has no Jira access (only you can grant it)",
      "job: Read a PR",
    ].join("\n"),
  );
  const CLICKUP_ROW = {
    kind: "clickup",
    server_url: "https://mcp.clickup.example/mcp",
    status: "connected",
    granted_tools: ["clickup_get_task"],
    capabilities: [{ id: "read", label: "Read tickets", changes: false, tools: ["clickup_get_task"] }],
    other_tools: [],
    token_expiry: null,
  };
  const REFUSED: ApiResult<unknown> = { ok: false, status: 500, body: { error: "boom" } };

  /** The Choose access control on the detail's readiness line about `tracker`. */
  const chooseAccessFor = (tracker: "ClickUp" | "Jira"): HTMLElement => {
    const line = screen.getAllByTestId("charter-readiness-line").find((l) => (l.textContent ?? "").includes(`can't read ${tracker} tickets`));
    if (line === undefined) throw new Error(`no readiness line about ${tracker}`);
    return within(line).getByRole("button", { name: CHOOSE_ACCESS });
  };

  for (const first of [
    { name: "answered", result: ok({ connectors: [], mcp_connections: [CLICKUP_ROW] }) },
    { name: "failed", result: REFUSED },
  ] as const) {
    it(`kind switch AC1: ClickUp's read ${first.name}, then the Jira line's Choose access with Jira's read hung shows only Jira's loading status`, async () => {
      const m = await mount({ approvals: [held({ display: TWO_TRACKERS })] });
      // Every GET /connectors read hangs until this test answers it.
      const reads: ((answer: ApiResult<unknown>) => void)[] = [];
      m.fake.route("GET /connectors", () => new Promise<ApiResult<unknown>>((resolve) => reads.push(resolve)));
      try {
        await act(async () => {
          fireEvent.click(chooseAccessFor("ClickUp"));
        });
        const panel = screen.getByTestId("charter-tracker-panel");
        await act(async () => {
          reads[0]?.(first.result);
          for (let i = 0; i < 5; i += 1) await Promise.resolve();
        });
        expect(within(panel).queryByRole("status")).toBeNull();
        await act(async () => {
          fireEvent.click(chooseAccessFor("Jira"));
        });
        // The same mounted panel, now for Jira: nothing of ClickUp's read is left, only Jira's loading status.
        expect(screen.getByTestId("charter-tracker-panel")).toBe(panel);
        expect(panel.getAttribute("data-kind")).toBe("jira");
        expect(within(panel).queryAllByRole("checkbox")).toHaveLength(0);
        expect(panel.querySelector('[data-testid^="charter-tracker-jira-"]')).toBeNull();
        expect(panel.textContent).not.toContain("Read tickets");
        expect(within(panel).queryByRole("alert")).toBeNull();
        expect(within(panel).queryByRole("button", { name: RETRY_TRACKER_READ })).toBeNull();
        expect(within(panel).getByRole("status").textContent).toBe("Reading Jira's tools…");
        expect(m.fake.requestsTo("GET /connectors")).toHaveLength(2);
      } finally {
        // Never leave a hung read pending past this test: unmount (its answer is then dropped), then settle every read.
        m.unmount();
        for (const read of reads) read(REFUSED);
      }
    });
  }
});

// ---- wa-f: a memory proposal --------------------------------------------------------------------

describe("a memory proposal (wa-f) mounts its card and offers Allow once and Deny only", () => {
  /** A held `kernel_memory_propose` from a crew member's playbook session (so the app's own playbook check would allow Always). */
  const memoryApproval = (id: number): Approval =>
    approval(id, {
      requesting_agent: "mason",
      action: "kernel_memory_propose",
      payload: { tool: "mcp__kernel__kernel_memory_propose", input: { file: "lessons", entry: "Ask before retrying.", evidence: "session 4 <b>refused</b>", idempotency_key: "k" }, cwd: "/" },
    });

  it("draws the card above the payload, with no 'Always for this playbook' button; Shift+A sends nothing", async () => {
    const memory = memoryApproval(1);
    expect(alwaysRefusalFor(memory)).toBeUndefined();
    const { fake, registry } = await mount({ approvals: [memory] });
    expect(screen.getByTestId("memory-card")).toBeTruthy();
    expect(screen.getByTestId("memory-path").textContent).toBe("memory/mason/lessons.md");
    expect(screen.getByRole("button", { name: /^Allow once/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Deny/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Always/ })).toBeNull();
    expect(screen.queryByTestId("always-reason")).toBeNull();
    expect(registry.get(APPROVAL_COMMANDS.approveAlways)?.enabled?.()).toBe(false);
    press("A", { shiftKey: true });
    await act(async () => undefined);
    expect(fake.requests.filter((r) => r.req.method === "POST")).toEqual([]);
    expect(screen.getByTestId("approval-notice").textContent).toMatch(/^A memory entry is asked every time/);
  });
});

// ---- D52: a skill proposal --------------------------------------------------------------------

describe("a skill proposal (D52) mounts its card and offers Allow once and Deny only", () => {
  /** A held `kernel_skill_propose` from a crew member's playbook session (so the app's own playbook check would allow Always). */
  const skillApproval = (id: number): Approval =>
    approval(id, {
      requesting_agent: "mason",
      action: "kernel_skill_propose",
      payload: { tool: "mcp__kernel__kernel_skill_propose", input: { name: "review-a-pr", body: "# Review a PR\n\nRead the diff first.", evidence: "session 4 <b>worked</b>", idempotency_key: "k" }, cwd: "/" },
    });

  it("draws the card, with no 'Always for this playbook' button; Shift+A sends nothing", async () => {
    const skill = skillApproval(1);
    expect(alwaysRefusalFor(skill)).toBeUndefined();
    const { fake, registry } = await mount({ approvals: [skill] });
    expect(screen.getByTestId("skill-card")).toBeTruthy();
    expect(screen.getByTestId("skill-path").textContent).toBe("memory/mason/skills/review-a-pr.md");
    // Read live: no file at the path (the fake answers 404 not_found), so it is a new skill.
    await waitFor(() => expect(screen.getByTestId("skill-current").textContent).toBe("A new skill: no file is saved there now."));
    expect(fake.requestsTo("GET /memory/file").map((r) => r.req.query)).toContainEqual({ path: "mason/skills/review-a-pr.md" });
    expect(screen.getByRole("button", { name: /^Allow once/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Deny/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Always/ })).toBeNull();
    expect(screen.queryByTestId("always-reason")).toBeNull();
    expect(registry.get(APPROVAL_COMMANDS.approveAlways)?.enabled?.()).toBe(false);
    press("A", { shiftKey: true });
    await act(async () => undefined);
    expect(fake.requests.filter((r) => r.req.method === "POST")).toEqual([]);
    expect(screen.getByTestId("approval-notice").textContent).toMatch(/^A skill is asked every time/);
  });

  it("Allow once sends the existing owner route with decision once", async () => {
    const { fake } = await mount({ approvals: [skillApproval(1)] });
    fireEvent.click(screen.getByRole("button", { name: /^Allow once/ }));
    await waitFor(() => expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1));
    expect(posts(fake, "POST /approvals/:id/approve")[0]?.body).toEqual({ decision: "once" });
  });
});

// Item 11 (live card 136, 2026-12-12): a lane question's card, held by the kernel with no session, is answered right on
// the Approvals screen. The owner saw its options and note but no button (the long question and the payload pushed the
// decision row below the fold; the row is now pinned to the pane's bottom, which the e2e spec checks in a real window),
// and went to the Lanes tab instead. Answer and Decline are there, and they use the same owner route as every card.
describe("a lane question's card (S5, item 11) is answered on the Approvals screen", () => {
  const TEXT = "3 dismissed review finding(s) on this PR could still be fixed now (one fix-now re-drain is available). Fix which?";
  const OPTIONS = ["Fix none (follow-up all)", "Fix all listed on this PR", "Fix selected on this PR"];
  const laneCard = (id = 136): Approval =>
    approval(id, {
      requesting_agent: "lw-manager",
      requesting_session: null,
      action: "Lane L8 asks: AUT-DISMISS",
      playbook: null,
      payload: {
        kind: "owner_question",
        tool: "AskUserQuestion",
        questions: [{ question: TEXT, header: "AUT-DISMISS", multiSelect: false, options: OPTIONS.map((label) => ({ label, description: "" })) }],
        source: "lane-question",
        lane_run: 2,
        parent_run_id: "automate-2026-12-09-005520",
        lane: "L8",
        tool_use_id: "toolu_018JRr2tnkE25BmhYHRny73o",
      },
    });

  it("shows the options, the note, and an Answer and a Decline button in the decision row; Answer waits for a pick", async () => {
    await mount({ approvals: [laneCard()] });
    expect(screen.getByTestId("question-card")).toBeTruthy();
    expect(screen.getAllByTestId("question-option").map((o) => o.textContent)).toEqual(OPTIONS);
    const answer = screen.getByRole("button", { name: /^Answer/ });
    const decline = screen.getByRole("button", { name: /^Decline/ });
    // Both sit in the decision row (the one the stylesheet pins to the bottom of the pane), not somewhere off the card.
    expect(answer.closest(".approvals-decide")).not.toBeNull();
    expect(decline.closest(".approvals-decide")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Always/ })).toBeNull();
    expect((answer as HTMLButtonElement).disabled).toBe(true);
    expect((decline as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: /Fix selected on this PR/ }));
    expect((answer as HTMLButtonElement).disabled).toBe(false);
  });

  it("Answer sends the pick and the note on the owner route, once", async () => {
    const { fake } = await mount({ approvals: [laneCard()] });
    fake.route("POST /approvals/:id/approve", () => ok({ approval: { ...laneCard(), status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-12-12T03:04:00.000Z" } }));
    fireEvent.click(screen.getByRole("radio", { name: /Fix selected on this PR/ }));
    fireEvent.change(screen.getByTestId("question-note"), { target: { value: "1, 3" } });
    fireEvent.click(screen.getByRole("button", { name: /^Answer/ }));
    await waitFor(() => expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1));
    const sent = posts(fake, "POST /approvals/:id/approve")[0];
    expect(sent?.params).toEqual({ id: 136 });
    expect(sent?.body).toEqual({ decision: "once", answers: { [TEXT]: "Fix selected on this PR" }, notes: { [TEXT]: "1, 3" } });
  });

  // D169: with advice, the card leads with the summary and one click sends the recommendation as the owner's answer.
  it("D169: Use recommended sends the recommendation on the owner route with recommended: true; the form stays under Details", async () => {
    const advised: Approval = {
      ...laneCard(),
      advice: {
        approval_id: 136,
        by: "manager",
        manager: "lw-manager",
        session: 901,
        summary: "The review left three small problems. None of them needs fixing now.",
        questions: [{ question: TEXT, options: OPTIONS.map((label) => ({ label, says: "" })), recommended: { label: "Fix none (follow-up all)" } }],
        reason: "They are style notes, not bugs.",
        rulings: [],
        one_click: { ok: true },
        at: "2026-12-12T03:03:00.000Z",
      },
    };
    const { fake } = await mount({ approvals: [advised] });
    fake.route("POST /approvals/:id/approve", () => ok({ approval: { ...advised, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-12-12T03:04:00.000Z" } }));
    expect(screen.getByTestId("card-advice-summary").textContent).toBe("The review left three small problems. None of them needs fixing now.");
    expect(screen.getByTestId("question-card").closest("details")).toBe(screen.getByTestId("card-advice-details"));
    fireEvent.click(screen.getByTestId("card-advice-use"));
    await waitFor(() => expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1));
    expect(posts(fake, "POST /approvals/:id/approve")[0]?.body).toEqual({ decision: "once", answers: { [TEXT]: "Fix none (follow-up all)" }, recommended: true });
  });

  // C5: a run's own question (not a lane's card) offers Other…; Answer waits for text and sends it as `other`.
  it("C5: on a run's question, Other… with typed text is sent as other on the owner route, with no pick for that question", async () => {
    const runCard = (): Approval => ({ ...laneCard(137), requesting_agent: "mason", requesting_session: 412, action: "Question: AUT-DISMISS", payload: { ...(laneCard().payload as Record<string, unknown>), source: undefined } });
    const { fake } = await mount({ approvals: [runCard()] });
    fake.route("POST /approvals/:id/approve", () => ok({ approval: { ...runCard(), status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-12-12T03:04:00.000Z" } }));
    const answer = screen.getByRole("button", { name: /^Answer/ }) as HTMLButtonElement;
    fireEvent.click(screen.getByTestId("question-other").querySelector("input") as HTMLInputElement);
    expect(answer.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("question-other-text"), { target: { value: "Dismiss only the lint nits" } });
    expect(answer.disabled).toBe(false);
    fireEvent.click(answer);
    await waitFor(() => expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(1));
    expect(posts(fake, "POST /approvals/:id/approve")[0]?.body).toEqual({ decision: "once", answers: {}, other: { [TEXT]: "Dismiss only the lint nits" } });
  });

  // D90: live 2026-12-13, card #164: the owner left it on purpose, and auto mode answered it.
  it("D90: Leave for me holds the card on the owner route, shows it held, and Let auto mode answer lifts it; it decides nothing", async () => {
    const { fake, kernel } = await mount({ approvals: [laneCard()] });
    const heldCard = { ...laneCard(), owner_hold: { held_at: "2026-12-13T15:59:00.000Z" } };
    fake.route("POST /approvals/:id/hold", () => {
      kernel.approvals = [heldCard];
      return ok({ approval: heldCard });
    });
    fake.route("POST /approvals/:id/release", () => {
      kernel.approvals = [laneCard()];
      return ok({ approval: laneCard() });
    });
    expect(screen.getByTestId("owner-hold").dataset.held).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /^Leave for me/ }));
    await waitFor(() => expect(screen.getByTestId("owner-hold").dataset.held).toBe("true"));
    expect(posts(fake, "POST /approvals/:id/hold")[0]?.params).toEqual({ id: 136 });
    expect(screen.getByTestId("owner-hold").textContent).toContain("The Manager won't answer it, even in auto mode");
    await waitFor(() => expect(screen.getAllByText(/held for you/).length).toBeGreaterThan(0));
    // The card is still the owner's to answer: Answer and Decline stay, and nothing was decided.
    expect(screen.getByRole("button", { name: /^Decline/ })).toBeTruthy();
    expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /^Let auto mode answer/ }));
    await waitFor(() => expect(screen.getByTestId("owner-hold").dataset.held).toBe("false"));
    expect(posts(fake, "POST /approvals/:id/release")).toHaveLength(1);
  });

  it("D90: a card with no question offers no hold", async () => {
    const push = approval(9, { action: "git push", payload: { tool: "Bash", command: "git push", cwd: "/w" } });
    await mount({ approvals: [push] });
    expect(screen.queryByTestId("owner-hold")).toBeNull();
  });

  it("D90: a card the Manager answered says so, never the owner's: answered by Manager (auto mode)", async () => {
    const decided: Approval = {
      ...laneCard(164),
      status: "approved",
      decision: "once",
      decided_by: "kernel",
      decided_at: "2026-12-13T16:03:31.472Z",
      withdrawn_question: "lane_question_answered",
      answered_elsewhere: { label: "Re-plan now", source: "human", via: "lw-manager", studio_by: "lw-manager" },
      answered_by: { role: "manager", agent: "lw-manager", mode: "auto", session: 551 },
      answers: { [TEXT]: "Re-plan now" },
    };
    await mount({ approvals: [], decided: [decided] });
    fireEvent.click(screen.getByRole("button", { name: /decided/i }));
    await waitFor(() => expect(screen.getAllByText(/answered by Manager \(auto mode\)/).length).toBeGreaterThan(0));
    const text = document.body.textContent ?? "";
    expect(text).toContain("Answered by Manager (auto mode), lw-manager: Re-plan now. Run session #551 sent it to the lane.");
    expect(text).not.toContain("Answered outside Studio");
  });

  it("Decline sends a deny on the owner route, once", async () => {
    const { fake } = await mount({ approvals: [laneCard()] });
    fake.route("POST /approvals/:id/deny", () => ok({ approval: { ...laneCard(), status: "denied", decision: "deny", decided_by: "owner", decided_at: "2026-12-12T03:04:00.000Z" } }));
    fireEvent.click(screen.getByRole("button", { name: /^Decline/ }));
    await waitFor(() => expect(posts(fake, "POST /approvals/:id/deny")).toHaveLength(1));
    expect(posts(fake, "POST /approvals/:id/deny")[0]?.params).toEqual({ id: 136 });
    expect(posts(fake, "POST /approvals/:id/approve")).toHaveLength(0);
  });
});

describe("D217: Wright's access card", () => {
  const access = (display: string | undefined): Approval =>
    approval(12, {
      action: "kernel_access_request",
      payload: { source: "rail", tool: "mcp__kernel__kernel_access_request", input: { access: "live_work", idempotency_key: "k1" } },
      ...(display === undefined ? {} : { display }),
      choices: [{ label: "Allow", decision: "once" }, { label: "Not now", decision: "deny" }],
    });

  it("says what Wright could and couldn't do, once, with Allow and Not now", async () => {
    await mount({ approvals: [access("Let Wright see live work\nWright could: look at runs.\nWright still couldn't: merge or spend.\nYou can take this back in Settings, under Kernel.")] });
    const card = screen.getByTestId("access-card");
    expect([...card.querySelectorAll("dt")].map((d) => d.textContent)).toEqual(["Wright could", "Wright still couldn't"]);
    expect([...card.querySelectorAll("dd")].map((d) => d.textContent)).toEqual(["look at runs.", "merge or spend."]);
    expect(card.textContent).toContain("You can take this back in Settings, under Kernel.");
    const detail = screen.getByTestId("approval-detail");
    expect(screen.getByTestId("approval-action").textContent).toBe("Let Wright see live work");
    // The exact lines and payload fold under Details, as on a cockpit card.
    expect((within(detail).getByTestId("approval-details") as HTMLDetailsElement).open).toBe(false);
    expect(within(detail).getByRole("button", { name: /^Allow/ }).textContent).toBe("AllowA");
    expect(within(detail).getByRole("button", { name: /^Not now/ })).toBeTruthy();
    expect(within(detail).queryByRole("button", { name: /Always|Deny/ })).toBeNull();
  });

  it("without the kernel's words it falls back to the plain card, never an empty one", async () => {
    await mount({ approvals: [access(undefined)] });
    expect(screen.queryByTestId("access-card")).toBeNull();
    expect(screen.getByTestId("approval-action").textContent).toBe("kernel_access_request");
  });
});

describe("D107: a kernel-held card's own answers", () => {
  // Card 202 (2026-12-16): "sign in to Claude again in Terminal, then Retry" over Allow once / Always (disabled) / Deny.
  const LOGIN_CHOICES = [{ label: "Retry", decision: "once" }, { label: "Leave it", decision: "deny" }] as const;
  const login = (id: number): Approval =>
    approval(id, {
      requesting_session: null,
      action: "Loomwright runs' sign-in on this Mac has expired: sign in to Claude again in Terminal, then Retry",
      payload: { source: "run-login", kind: "run_login" },
      choices: LOGIN_CHOICES,
    });

  it("the run-login card offers Retry and Leave it only: no Allow once, no Always, no always reason", async () => {
    await mount({ approvals: [login(202)] });
    const detail = screen.getByTestId("approval-detail");
    expect(within(detail).getByRole("button", { name: /^Retry/ })).toBeTruthy();
    expect(within(detail).getByRole("button", { name: /^Leave it/ })).toBeTruthy();
    expect(within(detail).queryByRole("button", { name: /Allow once|Always|^Deny/ })).toBeNull();
    expect(screen.queryByTestId("always-reason")).toBeNull();
  });

  it("Retry sends approve once and Leave it sends deny", async () => {
    const { fake } = await mount({ approvals: [login(202), login(203)] });
    const decided = (id: number, decision: "once" | "deny"): ApiResult<unknown> =>
      ok({ approval: { ...login(id), status: decision === "once" ? "approved" : "denied", decision, decided_by: "owner", decided_at: "2026-12-16T03:15:13.803Z" } });
    fake.route("POST /approvals/:id/approve", (req) => decided(Number(req.params?.id), "once"));
    fake.route("POST /approvals/:id/deny", (req) => decided(Number(req.params?.id), "deny"));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("approval-detail")).getByRole("button", { name: /^Retry/ }));
    });
    expect(posts(fake, "POST /approvals/:id/approve").map((r) => [r.params, r.body])).toEqual([[{ id: 202 }, { decision: "once" }]]);
    await act(async () => {
      fireEvent.click(screen.getAllByRole("option").find((row) => row.getAttribute("data-key") === "203") as HTMLElement);
    });
    await waitFor(() => expect(selectedId()).toBe(203));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("approval-detail")).getByRole("button", { name: /^Leave it/ }));
    });
    expect(posts(fake, "POST /approvals/:id/deny").map((r) => r.params)).toEqual([{ id: 203 }]);
  });

  it("Shift+A and the ⇧A command send nothing on a held card", async () => {
    const { fake, registry } = await mount({ approvals: [login(202)] });
    expect(registry.get(APPROVAL_COMMANDS.approveAlways)?.enabled?.()).toBe(false);
    press("A", { shiftKey: true });
    await act(async () => registry.get(APPROVAL_COMMANDS.approveAlways)?.run());
    expect(fake.requests.filter((r) => r.req.method === "POST")).toEqual([]);
    expect(screen.getByTestId("approval-notice").textContent).toBe(HELD_ALWAYS_REFUSED);
  });

  it("every kernel-held kind's labels, as the kernel sends them, are the buttons", async () => {
    const kinds: readonly (readonly [string, string, string])[] = [
      ["health-kill", "Kill", "Don't kill"],
      ["cockpit", "Run", "Don't run"],
      ["lane-watchdog", "Wake it", "Leave it"],
      ["run-stall", "Resume it", "Leave it"],
      ["run-step-loop", "Resume it", "Leave it"],
      ["manager-escalation", "Send its recommendation", "I'll answer it"],
    ];
    for (const [source, yes, no] of kinds) {
      const view = await mount({ approvals: [approval(1, { requesting_session: null, payload: { source }, choices: [{ label: yes, decision: "once" }, { label: no, decision: "deny" }] })] });
      const detail = screen.getByTestId("approval-detail");
      const names = within(detail)
        .getAllByRole("button")
        .map((b) => b.textContent ?? "")
        .filter((t) => t.startsWith(yes) || t.startsWith(no) || /Allow once|Always|^Deny/.test(t));
      expect(names.map((t) => t.replace(/[A-Z⇧]+$/, "")), source).toEqual([yes, no]);
      view.unmount();
    }
  });
});


// Live 2026-12-25 (card 374): LW Manager's advice came 2.5 minutes after the card. Chat showed it; Approvals kept the
// card without it for an hour, because no `card_advice_recorded` event refreshed this list.
describe("advice that arrives while the card is open", () => {
  /** The card open on a feed that is already live: the first frame of a feed refreshes everything, which would hide a missing route. */
  async function opened(): Promise<Mounted> {
    const m = await mount({ approvals: [waiverCard()] });
    act(() => m.fake.emit(event("notify")));
    await act(async () => void (await new Promise((done) => setTimeout(done, 300))));
    return m;
  }
  async function advised(m: Mounted, advice = waiverAdvice()): Promise<void> {
    m.kernel.approvals = [waiverCard({ advice })];
    act(() => m.fake.emit(event("card_advice_recorded")));
    await screen.findByTestId("card-advice-summary");
  }
  const note = (): HTMLTextAreaElement => screen.getByTestId("question-note") as HTMLTextAreaElement;
  const radio = (name: string): HTMLInputElement => screen.getByRole("radio", { name }) as HTMLInputElement;

  it("shows at once, with the form folded under Details when nothing was begun", async () => {
    const m = await opened();
    expect(screen.queryByTestId("card-advice-summary")).toBeNull();
    await advised(m);
    expect(screen.getByTestId("advice-waiver").textContent).toContain(SUGGESTED);
    expect(screen.getByTestId("question-card").closest("details")).toBe(screen.getByTestId("card-advice-details"));
    m.unmount();
  });

  it("leaves a half-written answer where it is: same fields, pick, note and focus", async () => {
    const m = await opened();
    fireEvent.click(radio(KEEP));
    const field = note();
    field.focus();
    fireEvent.change(field, { target: { value: "Half a sen" } });
    await advised(m);
    expect(note()).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Half a sen");
    expect(radio(KEEP).checked).toBe(true);
    expect(radio(WAIVE).checked).toBe(false);
    expect(field.closest("details")).toBeNull();
    // The advice is below, so nothing moves under the pointer.
    expect(field.compareDocumentPosition(screen.getByTestId("card-advice-summary")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Newer advice changes nothing in the form either.
    m.kernel.approvals = [waiverCard({ advice: waiverAdvice({ label: KEEP }) })];
    act(() => m.fake.emit(event("card_advice_recorded")));
    await waitFor(() => expect(screen.getByRole("button", { name: `${WAIVE}…` })).toBeTruthy());
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Half a sen");
    expect(posts(m.fake, "POST /approvals/:id/approve")).toEqual([]);
    m.unmount();
  });

  it("keeps the form in place for an owner who has only put the cursor in the note", async () => {
    const m = await opened();
    const field = note();
    field.focus();
    await advised(m);
    expect(document.activeElement).toBe(field);
    m.unmount();
  });

  it("the suggested note's button still fills the form in place, and keeps a note the owner wrote", async () => {
    const m = await opened();
    fireEvent.click(radio(KEEP));
    await advised(m);
    fireEvent.click(screen.getByTestId("advice-waiver-edit"));
    expect(radio(WAIVE).checked).toBe(true);
    expect(note().value).toBe(SUGGESTED);
    expect(document.activeElement).toBe(note());
    expect(ownerQuestion()).toBe(WAIVE_QUESTION);
    m.unmount();
  });

  // "Help me decide" that finishes while the owner is answering must not take the form away either.
  const agrees = waiverHelp(Date.now());
  const check = (over: Partial<CardHelp["check"]>): CardHelp => ({ ...agrees, check: { ...agrees.check, ...over } });
  const running = check({ status: "running", ended_at: null, result: null, compare: null, tokens: null });
  const outdated = check({ out_of_date: "pull_request_moved" });
  const noPick = check({ result: { ...agrees.check.result!, questions: agrees.check.result!.questions.map((q) => ({ ...q, recommended: null })) } });
  const failed = check({ status: "failed", outcome: "took_too_long", result: null });
  /** The kernel's card and help are now these, and the feed says so. `shows`: what the new view draws, or the view's name. */
  async function helped(m: Mounted, help: CardHelp, advice: CardAdvice | undefined, shows: string): Promise<void> {
    m.fake.route("GET /approvals/:id/help", () => ok({ help }));
    const mark = help.check.status === "running" ? "checking" : help.check.status === "failed" ? "failed" : help.check.out_of_date !== null ? "out_of_date" : "ready";
    m.kernel.approvals = [waiverCard({ help: mark, ...(advice === undefined ? {} : { advice }) })];
    act(() => m.fake.emit(event("card_advice_recorded")));
    if (shows.startsWith("help-")) await screen.findByTestId(shows, undefined, { timeout: 3000 });
    else await waitFor(() => expect(screen.getByTestId("card-advice").dataset.help).toBe(shows), { timeout: 3000 });
  }
  function begin(): () => void {
    fireEvent.click(radio(KEEP));
    const field = note();
    field.focus();
    fireEvent.change(field, { target: { value: "Half a sen" } });
    return () => {
      expect(note()).toBe(field);
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe("Half a sen");
      expect(radio(KEEP).checked).toBe(true);
      expect(field.closest("details")).toBeNull();
    };
  }
  const isBelowForm = (id: string): boolean => (note().compareDocumentPosition(screen.getByTestId(id)) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

  it.each([
    ["agree", agrees, waiverAdvice(), "agree", "help-facts"],
    ["disagree", agrees, waiverAdvice({ label: KEEP }), "disagree", "help-two"],
    ["check only, no advice", agrees, undefined, "check_only", "help-facts"],
    ["no pick, no advice", noPick, undefined, "no_pick", "help-no-pick"],
    ["failed, with advice", failed, waiverAdvice(), "failed", "help-failed"],
    ["out of date, with advice", outdated, waiverAdvice(), "outdated", "help-outdated"],
    ["out of date, no advice", outdated, undefined, "outdated", "help-outdated"],
  ] as const)("a check that finishes leaves a begun form where it is: %s", async (_name, done, advice, view, shows) => {
    const m = await opened();
    const kept = begin();
    if (advice !== undefined) {
      await advised(m, advice);
      kept();
    }
    await helped(m, running, advice, "help-checking");
    kept();
    await helped(m, done, advice, shows);
    expect(screen.getByTestId("card-advice").dataset.help).toBe(view);
    kept();
    expect(isBelowForm(shows)).toBe(true);
    // And through a second check, to another end.
    await helped(m, running, advice, "help-checking");
    kept();
    await helped(m, agrees, advice, "help-facts");
    kept();
    expect(m.fake.requests.filter((r) => r.req.method === "POST")).toEqual([]);
    m.unmount();
  });

  it("a form begun only while the check runs, or under help that is out of date, stays too", async () => {
    const m = await opened();
    await helped(m, running, undefined, "help-checking");
    await helped(m, outdated, undefined, "help-outdated");
    expect(isBelowForm("help-outdated")).toBe(false);
    const kept = begin();
    await helped(m, running, undefined, "help-checking");
    kept();
    await helped(m, agrees, undefined, "help-facts");
    kept();
    m.unmount();
  });

  // A coordinator's relay card can still wait with advice while the lane card its help belongs to is settled ("gone").
  const gone: CardHelp = { ...agrees, pending: false };
  it.each([
    ["a new check", running, "checking"],
    ["help that is out of date", outdated, "outdated"],
    ["a check that failed", failed, "failed"],
  ] as const)("a form begun under help for a settled question stays through %s", async (_name, next, shows) => {
    const m = await opened();
    await helped(m, gone, waiverAdvice(), "help-gone");
    const kept = begin();
    await helped(m, next, waiverAdvice(), shows);
    kept();
    await helped(m, agrees, waiverAdvice(), "agree");
    kept();
    m.unmount();
  });

  it.each([
    ["with a result", gone],
    ["with none", { ...failed, pending: false }],
  ] as const)("a begun form stays when the help's question is settled, %s", async (_name, settled) => {
    const m = await opened();
    const kept = begin();
    await helped(m, running, undefined, "help-checking");
    kept();
    await helped(m, settled, undefined, "gone");
    kept();
    m.unmount();
  });

  it("a check that finishes folds a form nobody has begun under Details", async () => {
    const m = await opened();
    await helped(m, running, undefined, "help-checking");
    expect(isBelowForm("help-checking")).toBe(false);
    await helped(m, agrees, undefined, "help-facts");
    expect(screen.getByTestId("question-card").closest("details")).toBe(screen.getByTestId("card-advice-details"));
    expect(isBelowForm("help-facts")).toBe(false);
    m.unmount();
  });
});
const ownerQuestion = (): string | null => screen.getByTestId("question-text").textContent;
