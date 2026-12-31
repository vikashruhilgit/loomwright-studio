// The audit log's sentence table (phase 7 item 17): a sentence for every event kind the kernel writes, read
// defensively from an untrusted payload, never JSON, never markup. The coverage test reads `kernel/src` the way
// `screens/menubar/kernel-mirror.test.ts` does, so a kind the kernel starts writing without an entry here fails.
import { describe, expect, it } from "vitest";
import { AUDIT_SENTENCES, auditSentence } from "./audit-sentences";
import type { SentenceRefs } from "./audit-sentences";

// ---- The kernel's own kinds, scanned from its source ----------------------------------------------------------

interface NodeEntry {
  readonly name: string;
  isDirectory(): boolean;
}
interface NodeFs {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string, options: { readonly withFileTypes: true }): NodeEntry[];
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule("node:fs");
const here = (import.meta as unknown as { dirname: string }).dirname;
const KERNEL = `${here}/../../../../kernel/src`;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of nodeFs.readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
  return out.sort();
}

/**
 * Kinds whose writer builds the name at run time, which no scan of the source can see: each is listed with the file
 * that writes it (the test below checks the file still names it). None today: every writer passes a literal, a named
 * constant, or an `*_AUDIT_KINDS` list, all of which the scan reads.
 */
const RUN_TIME_KINDS: readonly { readonly kind: string; readonly file: string }[] = [];

/** Every kind `kernel/src` writes, with the files that write it: see the header of this file for the forms read. */
function kernelKinds(): Map<string, Set<string>> {
  const files = sourceFiles(KERNEL).map((path) => ({ path: path.slice(KERNEL.length + 1), text: nodeFs.readFileSync(path, "utf8") }));
  // Named constants that hold a kind (`export const PAUSE_ENGAGED = "pause_engaged"`).
  const constants = new Map<string, string>();
  for (const { text } of files) for (const m of text.matchAll(/\bconst ([A-Z][A-Z0-9_]+) = "([a-z][a-z0-9_]*)"/g)) constants.set(m[1] as string, m[2] as string);

  const kinds = new Map<string, Set<string>>();
  const add = (kind: string | undefined, file: string): void => {
    if (kind === undefined) return;
    let at = kinds.get(kind);
    if (at === undefined) kinds.set(kind, (at = new Set()));
    at.add(file);
  };
  // The writers' helpers take the store and refs before the kind: `appendEvent(store, "kind", …)`, `#appendEvent("kind", …)`,
  // `#recordSafely("kind", …)`, `#settleGroup(sessionId, g, "kind", …)`; the kill switch's `append(store, KIND, …)`.
  const CALLS = "(?:appendEvent|recordSafely|settleGroup)";
  const BEFORE = "((?:\\s*[\\w.#]+\\s*,)*?)";
  const literal = new RegExp(`${CALLS}\\(${BEFORE}\\s*"([a-z][a-z0-9_]*)"`, "g");
  const named = new RegExp(`(?:${CALLS}|\\bappend)\\(${BEFORE}\\s*([A-Z][A-Z0-9_]+)\\b`, "g");
  for (const { path, text } of files) {
    for (const m of text.matchAll(literal)) add(m[2], path);
    for (const m of text.matchAll(named)) add(constants.get(m[2] as string), path);
    // The loop's `#finish(row, ref, "event_done", …)` names its audit kind.
    for (const m of text.matchAll(/#finish\(\s*row,\s*ref,\s*"([a-z][a-z0-9_]*)"/g)) add(m[1], path);
    // A statement that inserts the kind itself: `INSERT INTO events (…) VALUES (?, 'stop_all_completed', …)`.
    for (const m of text.matchAll(/INSERT INTO events[^"`]*VALUES \(\?, '([a-z][a-z0-9_]*)'/g)) add(m[1], path);
    // The exported lists of audit kinds (`AGENT_AUDIT_KINDS`, `TRIGGER_AUDIT_KINDS`, …).
    for (const m of text.matchAll(/export const [A-Z_]*AUDIT_KINDS = \[([^\]]*)\]/g)) for (const k of (m[1] as string).matchAll(/"([a-z_]+)"/g)) add(k[1], path);
  }
  for (const { kind, file } of RUN_TIME_KINDS) add(kind, file);
  return kinds;
}

describe("the sentence table covers every kind the kernel writes", () => {
  const kinds = kernelKinds();

  it("the scan sees the kernel's kinds (a rotted scan would pass the next test for the wrong reason)", () => {
    // One kind per form the scan reads.
    for (const kind of ["session_status", "task_created", "kill_switch_engaged", "pause_engaged", "memory_updated", "draft_output_recorded", "session_stop_requested", "stop_all_completed", "agent_created", "trigger_fired", "event_done", "session_group_killed"]) {
      expect(kinds.has(kind), kind).toBe(true);
    }
    expect(kinds.size).toBeGreaterThan(60);
  });

  it("every kind has an entry", () => {
    const missing = [...kinds.keys()].filter((kind) => !Object.hasOwn(AUDIT_SENTENCES, kind)).map((kind) => `${kind} (${[...(kinds.get(kind) ?? [])].join(", ")})`);
    expect(missing).toEqual([]);
  });

  it("no entry is for a kind the kernel does not write", () => {
    expect(Object.keys(AUDIT_SENTENCES).filter((kind) => !kinds.has(kind))).toEqual([]);
  });

  it("a run-time kind names a file that still writes it", () => {
    for (const { kind, file } of RUN_TIME_KINDS) expect(nodeFs.readFileSync(`${KERNEL}/${file}`, "utf8"), `${file} writes ${kind}`).toContain(kind);
  });
});

// ---- Reading a payload ------------------------------------------------------------------------------------------------

const refs = (o: Partial<SentenceRefs> = {}): SentenceRefs => ({
  taskId: null,
  sessionId: null,
  playbook: (value) => (value === "review-prs" || value === 4 ? "Review PRs on studio-sandbox" : undefined),
  agent: (id) => (id === "mason" ? "Mason" : id),
  time: (iso) => `at ${iso.slice(11, 16)}`,
  ...o,
});

describe("the machine watch's lines claim a wake only when the event records one (invariant 8)", () => {
  it("a re-arm never promises a wake: whether the next crossing wakes anyone depends on the watcher's charter then", () => {
    for (const payload of [{ crossing: "2026-12-10T12:00:00.000Z", load1: 10, cpus: 12 }, {}, { woke: "mason" }]) {
      expect(auditSentence("machine_watch_rearmed", payload, refs())).not.toMatch(/\bwake|\bwoken|\bwoke/i);
    }
  });

  it("a crossing says woken only for a recorded watcher", () => {
    expect(auditSentence("machine_watch_crossed", { woke: null }, refs())).not.toMatch(/kernel woke/i);
    expect(auditSentence("machine_watch_crossed", { woke: 7 }, refs())).not.toMatch(/kernel woke/i);
    expect(auditSentence("machine_watch_crossed", { woke: "mason" }, refs())).toMatch(/The kernel woke Mason, the watcher, once\./);
  });
});

describe("an email's send lines (D220)", () => {
  it("claims a sent email only for outcome sent or the owner's word", () => {
    expect(auditSentence("email_send_started", { approval_id: 12 }, refs())).toBe("On your yes to card #12, the kernel asked Gmail to send the email.");
    expect(auditSentence("email_send_started", { approval_id: 12, gmail_always: true }, refs())).toBe("On your yes to card #12, the kernel asked Gmail to send the email. It carried your lasting yes for its recipients.");
    expect(auditSentence("email_send_settled", { approval_id: 12, outcome: "sent", gmail_always: "taken" }, refs())).toBe("Email, card #12: the email was sent. Gmail also took your lasting yes: it needn't ask about its recipients for 90 days. Studio still asks before every email.");
    expect(auditSentence("email_send_settled", { approval_id: 12, outcome: "unknown", gmail_always: "unsure" }, refs())).toContain("Studio can't tell whether Gmail saved your lasting yes");
    expect(auditSentence("email_send_settled", { approval_id: 12, outcome: "changed", gmail_always: "not_given" }, refs())).toContain("Gmail didn't get your lasting yes");
    expect(auditSentence("approval_decided", { id: 12, decision: "once", by: "owner", client: "app", gmail_always: true }, refs())).toContain("with a lasting yes for Gmail to its recipients");
    expect(auditSentence("email_send_settled", { approval_id: 12, outcome: "sent" }, refs())).toBe("Email, card #12: the email was sent.");
    for (const outcome of ["service_asks", "unknown", "changed", "not_reached", "asked_again", "refused", "denied", "withdrawn", "replaced", "later", undefined]) {
      const line = auditSentence("email_send_settled", { approval_id: 12, outcome }, refs());
      expect(line).toContain("card #12");
      expect(line).not.toMatch(/the email was sent\.$/);
    }
    expect(auditSentence("email_send_settled", { approval_id: 12, outcome: "withdrawn", unclear: true }, refs())).toBe("Email, card #12: the card didn't say which connected mailbox it was for; nothing was sent.");
  });
});

describe("a Manager escalation card's settle line says what the kernel did (D96)", () => {
  it("names the card and claims a sent reply only for outcome replied", () => {
    expect(auditSentence("manager_escalation_settled", { approval_id: 12, outcome: "replied" }, refs())).toBe(
      "On your yes to card #12, the kernel sent the Manager's recommendation as your reply; the run carries on from where it stopped.",
    );
    for (const outcome of ["withdrawn", "moved_on", "left", undefined]) {
      const line = auditSentence("manager_escalation_settled", { approval_id: 12, outcome, why: "a later run session" }, refs());
      expect(line).toContain("card #12");
      expect(line).not.toMatch(/sent the Manager's recommendation/);
    }
    expect(auditSentence("manager_escalation_settled", { approval_id: 12, outcome: "withdrawn", why: "a later run session" }, refs())).toContain("(a later run session)");
  });
});

describe("the sentences", () => {
  it("D95: kernel run steps, a sleep the held-input ceiling skipped, and a system wake", () => {
    expect(auditSentence("run_step_started", { run_id: "automate-1" }, refs({ sessionId: 602 }))).toBe(
      "The kernel runs session 602's background step for run automate-1 itself, so it keeps running when the session ends.",
    );
    expect(auditSentence("run_step_ended", { run_id: "automate-1", outcome: "exited", code: 0 }, refs())).toBe("A kernel run step of run automate-1 finished (exit 0).");
    expect(auditSentence("run_step_ended", { outcome: "died", after_sleep: { from: "a", to: "b" } }, refs())).toBe("A kernel run step died before it finished, found after the computer slept.");
    expect(auditSentence("run_step_kill_incomplete", { run_id: "automate-1", pgid: 7 }, refs())).toBe(
      "A kernel run step of run automate-1 was still running after the kernel tried to stop it; the kernel keeps trying.",
    );
    expect(auditSentence("run_step_settled", { settled: "woke" }, refs())).toBe("The kernel woke the run's coordinator after its step ended.");
    expect(auditSentence("run_step_settled", { settled: "told_owner", why: "automate_mode_manual" }, refs())).toBe("A kernel run step ended and the kernel told you (automate_mode_manual).");
    expect(auditSentence("session_input_hold_slept", { slept_ms: 32_400_000 }, refs({ sessionId: 602 }))).toBe("Session 602's held turn did not count 540 min the computer slept against its time limit.");
    expect(auditSentence("system_wake_detected", { kind: "sleep", gap_ms: 32_460_000 }, refs())).toBe("The computer slept for 541 min; on waking the kernel re-checked every live run.");
    // Not the owner's Pause (`pause_engaged`): the kernel's own ticks stopped.
    const stalled = auditSentence("system_wake_detected", { kind: "pause", gap_ms: 300_000 }, refs());
    expect(stalled).toBe("The kernel's clock stalled for 5 min with no sleep the computer reports; it then re-checked every live run.");
    expect(stalled).not.toMatch(/paused/i);
  });

  it("the example: a recorded draft says it was recorded, not sent", () => {
    expect(auditSentence("draft_output_recorded", { draft_output_id: 3, tool: "gh pr review", summary: "gh pr review studio-sandbox #3" }, refs({ sessionId: 41 }))).toBe(
      "Draft review recorded for studio-sandbox #3. Recorded, not sent.",
    );
    expect(auditSentence("draft_output_recorded", {}, refs())).toBe("Draft output recorded. Recorded, not sent.");
  });

  it("each reads its payload's fields into one plain sentence", () => {
    const cases: readonly (readonly [string, unknown, string, Partial<SentenceRefs>?])[] = [
      ["task_created", { title: "Pick the repos to review first", state: "waiting on owner" }, "Task 12 was created: Pick the repos to review first · state waiting on owner.", { taskId: 12 }],
      ["task_updated", { fields: ["state"], state: "done" }, "Task 9 was updated: state · state done.", { taskId: 9 }],
      ["session_output_appended", { from_seq: 9, to_seq: 9 }, "Session 41 wrote output (entry 9).", { sessionId: 41 }],
      ["session_output_appended", { from_seq: 9, to_seq: 14 }, "Session 41 wrote output (entries 9–14).", { sessionId: 41 }],
      ["session_status", { from: "running", to: "completed", reason: "result_success" }, "Session 41 went from running to completed (result success).", { sessionId: 41 }],
      ["session_status", { from: null, to: "starting" }, "Session 41 started as starting.", { sessionId: 41 }],
      ["admission_refused", { kind: "start", agent: "mason", reason: "agent_sessions_at_once", retry_at: "2026-10-30T15:30:00.000Z" }, "A session start for Mason was refused: agent sessions at once. Retry at 15:30.", {}],
      ["cap_warning", { rate_limit_type: "seven_day", utilization: 0.83, resets_at: "2026-11-02T09:00:00.000Z" }, "The seven_day window is near its cap at 83% · resets at 09:00.", {}],
      ["kill_switch_released", { anything: 1 }, "The kill switch was released.", {}],
      ["pr_claim_skipped", { playbook: 5, playbook_name: "Studio tickets", repo: "o/r", session: 101 }, "PR claim skipped: playbook Studio tickets has it off, so session 101 runs on o/r without Loomwright's PR claim.", { sessionId: 101 }],
      ["pr_claim_skipped", {}, "PR claim skipped: its playbook has it off, so a session runs without Loomwright's PR claim.", {}],
      ["gateway_remote_mode_set", { on: true, via: "fake" }, "Remote mode was turned on from fake: cards go to your paired channels.", {}],
      ["gateway_remote_mode_set", { on: false, via: "app" }, "Remote mode was turned off from app.", {}],
      ["gateway_inbound_refused", { channel: "telegram", reason: "not_owner", kind: "press" }, "A button press from telegram was refused (not owner). Nothing was decided.", {}],
      ["gateway_owner_text", { channel: "telegram", chars: 12 }, "You sent a message from telegram (12 characters). Typed text decides no card.", {}],
      ["gateway_settings_set", { send_after_minutes: null, outcomes: true, digest: false, via: "app" }, "The messaging gateway settings were set: no send timer, outcome lines on, from app.", {}],
      ["gateway_away_kept", { channel: "telegram" }, "You kept scheduled work running from telegram.", {}],
      ["approval_decided", { id: 7, decision: "once", by: "owner", client: "telegram", action: "gh pr merge" }, "Approval 7 was once by owner in telegram · gh pr merge.", {}],
      ["run_deferred", { run_id: 3675, playbook_id: 21, item_ref: "github:o/r#49", reason: "a /automate run is live" }, "Session 273 started nothing for github:o/r#49 and deferred run 3675: a /automate run is live. The next poll wakes it again.", { sessionId: 273 }],
      ["poll_item_queued", { item_ref: "github:o/r#49", revision: "sha49" }, "A poll found github:o/r#49 at sha49 and queued a run for it.", {}],
      ["poll_item_queued", { item_ref: "github:o/r#49", revision: "sha49", deferrals: 2 }, "A poll found github:o/r#49 at sha49 and queued a run for it (deferred 2 times before).", {}],
      ["trigger_missed", { trigger_id: 5, reason: "kill_switch" }, "Trigger 5 did not fire: kill switch.", {}],
      ["trigger_fired", { trigger_id: 5, playbook: "review-prs", items: 1 }, "Trigger 5 fired for Review PRs on studio-sandbox · 1 item found.", {}],
      ["playbook_updated", { playbook_id: 4, version: 3, fields: ["priority", "model"], by: "you" }, "Playbook Review PRs on studio-sandbox was updated to v3: priority, model by you.", {}],
      ["wakeup_scheduled", { wakeup_id: 5, due_at: "2026-10-30T15:30:00.000Z", reason: "PR #3 review may be ready" }, "Wake-up #5 is due at 15:30: PR #3 review may be ready.", {}],
      ["agent_renamed", { id: "mason", old: "Mason", new: "Mason the Builder" }, "Mason was renamed from Mason to Mason the Builder.", {}],
      ["machine_watch_crossed", { crossing: "2026-12-10T12:00:00.000Z", met: ["load per CPU at least 3"], load1: 44, cpus: 12, source: "test", watcher: "mason", woke: "mason" }, "The machine crossed your hold rule: load per CPU at least 3; load 44 on 12 CPUs. The kernel woke Mason, the watcher, once.", {}],
      ["machine_watch_crossed", { crossing: "2026-12-10T12:00:00.000Z", met: ["load per CPU at least 3"], load1: 44, cpus: 12, source: "test", watcher: "mason", woke: null }, "The machine crossed your hold rule: load per CPU at least 3; load 44 on 12 CPUs. The watcher was not woken: its charter doesn't grant kernel_health_propose yet.", {}],
      ["machine_watch_rearmed", { crossing: "2026-12-10T12:00:00.000Z", load1: 10, cpus: 12 }, "The machine is back under your hold rule; load 10 on 12 CPUs. The watch is re-armed: the next crossing counts as a new one.", {}],
      ["app_unresponsive", { pid: 1200, silent_s: 11 }, "The Studio app stopped answering for 11 s while it was still running. You were notified.", {}],
      ["app_unresponsive", {}, "The Studio app stopped answering while it was still running. You were notified.", {}],
      ["app_responsive", { pid: 1200, silent_s: 42 }, "The Studio app answered again after 42 s.", {}],
      ["app_exited", { pid: 1200, silent_s: 13, was_unresponsive: true }, "The Studio app closed while it was not answering.", {}],
      ["app_exited", { pid: 1200, silent_s: 11, was_unresponsive: false }, "The Studio app closed without saying it was quitting.", {}],
      ["wright_access_given", { access: "live_work", by: "owner", approval_id: 12 }, "You let Wright see live work, on approval 12.", {}],
      ["wright_access_given", { access: "live_work", by: "owner", approval_id: null }, "You let Wright see live work, in Settings.", {}],
      ["wright_access_taken_back", { access: "live_work", by: "owner", approval_id: null }, "You took back Wright's view of live work.", {}],
      ["wright_access_given", { access: "open_screens", by: "owner", approval_id: 13 }, "You let Wright open screens, on approval 13.", {}],
      ["wright_access_taken_back", { access: "open_screens", by: "owner", approval_id: null }, "You stopped Wright opening screens.", {}],
      ["screen_open_asked", { place: { screen: "loomwright", project: 1, tab: "lanes", run: "automate-1", item: { kind: "lane", id: "L34" } }, message_id: 4 }, "Wright asked your window to open Lane L34.", {}],
      ["approval_decided", { id: 8, decision: "once", by: "owner", client: "app", via: "voice", action: "send an email" }, "Approval 8 was once by owner, by voice, in app · send an email.", {}],
      ["notifications_set", { on: false }, "Notifications were turned off.", {}],
      ["voice_approval_set", { on: true }, "Approving cards by voice was turned on.", {}],
      ["voice_approval_wrong", { id: 8, talk: "x" }, "Something other than the approval phrase was said to card #8, so it was not approved.", {}],
      ["approval_decided", { id: 12, decision: "denied", settled_elsewhere: true }, "The kernel withdrew approval 12: you settled what it asked in Settings.", {}],
      ["machine_watch_set", { watcher: "mason", previous: null, enabled: true }, "You named Mason the watcher of this machine.", {}],
      ["machine_watch_set", { watcher: null, previous: "mason", enabled: false }, "You turned off the machine watch; the former watcher was Mason.", {}],
      ["machine_watch_action", { approval_id: 31, workspace_id: null, action: "kill_pid", by: "mason", outcome: "done" }, "The kernel carried out the machine action you allowed: kill pid (proposed by Mason); outcome: done.", {}],
      ["agent_updated", { id: "mason", fields: ["effort"], approval_id: 7 }, "Mason was updated: effort (approval 7).", {}],
      ["agent_updated", { id: "mason", fields: ["effort", "workspaces"], by: "owner", confirmed: ["Can work in /code/api"] }, "Mason was updated by the owner: effort, workspaces. The owner confirmed what it gains: Can work in /code/api.", {}],
      ["agent_settings_set", { id: "mason", field: "model", old: "sonnet", new: "haiku", by: "owner" }, "Mason's model was changed from sonnet to haiku by owner.", {}],
      ["approval_requested", { id: 7, action: "kernel_agent_create", agent: "wright" }, "wright asked for approval to kernel_agent_create (approval 7).", {}],
      ["tool_decision", { tool: "Bash", decision: "deny", reason: "draft_mode" }, "Bash was denied (draft mode).", {}],
      ["memory_updated", { path: "memory/mason/lessons.md", by: "owner", size: 12 }, "memory/mason/lessons.md was updated by owner.", {}],
      ["memory_updated", { path: "mason/skills/triage.md", by: "owner", deleted: true, backup: "mason/skills/triage.bak-20261201T000000000Z-ab12cd34.md", size: 40 }, "mason/skills/triage.md was deleted by owner; a copy is kept at memory/mason/skills/triage.bak-20261201T000000000Z-ab12cd34.md.", {}],
      ["memory_updated", { path: "mason/skills/triage.md", deleted: true, backup: "<img src=x onerror=alert(1)>" }, "mason/skills/triage.md was deleted; a copy is kept at memory/<img src=x onerror=alert(1)>.", {}],
      ["memory_updated", { path: "mason/skills/triage.md", by: "owner", deleted: "yes" }, "mason/skills/triage.md was updated by owner.", {}],
      ["budget_limit_reached", { agent: "mason", limit: 150000, counted_tokens: 150100 }, "Mason reached its daily limit of 150,000 tokens.", {}],
      ["auth_provider_switch_withdrawn", { kept: "api-key", withdrawn: "subscription-token" }, "You kept api-key: the pending switch to subscription-token was withdrawn.", {}],
      ["auth_provider_switch_withdrawn", {}, "You kept the auth provider in use: the pending switch was withdrawn.", {}],
    ];
    for (const [kind, payload, expected, o] of cases) expect(auditSentence(kind, payload, refs(o)), `${kind} ${JSON.stringify(payload)}`).toBe(expected);
  });

  it("run_declared_checks: no base, admitted with and without skipped lines, the count fallback and plurals", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const at = { repo: "o/r", base_ref: "refs/remotes/origin/main", base_sha: sha };
    const said = (payload: unknown) => auditSentence("run_declared_checks", payload, refs({ sessionId: 41 }));
    expect(said({ repo: "o/r", base_ref: null, base_sha: null, reason: "base_unresolved", admitted: [], skipped: [] })).toBe(
      "The kernel found no base branch for o/r, so session 41 may run none of its checks: base unresolved.",
    );
    expect(said({ base_sha: null })).toBe("The kernel found no base branch for the repo, so session 41 may run none of its checks.");
    // A command declared twice (a workflow and a script) is named once; skipped_count is the whole total.
    expect(said({ ...at, admitted: [{ command: "npm test" }, { command: "npm run lint" }, { command: "npm test" }], skipped: [{ text: "x" }], skipped_count: 3 })).toBe(
      "The kernel read refs/remotes/origin/main at 0123456789ab: session 41 may run o/r's declared checks (npm test, npm run lint); 3 declared lines were skipped.",
    );
    // No skipped_count: the listed skipped lines are counted; one reads singular.
    expect(said({ ...at, admitted: [{ command: "npm test" }], skipped: [{ text: "x" }] })).toBe(
      "The kernel read refs/remotes/origin/main at 0123456789ab: session 41 may run o/r's declared checks (npm test); 1 declared line was skipped.",
    );
    // Nothing skipped, and nothing admitted.
    expect(said({ ...at, admitted: [{ command: "npm test" }], skipped: [], skipped_count: 0 })).toBe(
      "The kernel read refs/remotes/origin/main at 0123456789ab: session 41 may run o/r's declared checks (npm test).",
    );
    expect(said({ ...at, admitted: [], skipped: [], skipped_count: 0 })).toBe("The kernel read refs/remotes/origin/main at 0123456789ab: session 41 may run none of o/r's checks.");
    // A count that is not a whole number falls back to the list.
    expect(said({ ...at, admitted: [], skipped: [{}, {}], skipped_count: -1 })).toBe(
      "The kernel read refs/remotes/origin/main at 0123456789ab: session 41 may run none of o/r's checks; 2 declared lines were skipped.",
    );
    // 27a: an empty unrunnable list reads byte-identically to no key at all.
    expect(said({ ...at, admitted: [{ command: "npm test" }], skipped: [], skipped_count: 0, unrunnable: [], unrunnable_count: 0 })).toBe(
      "The kernel read refs/remotes/origin/main at 0123456789ab: session 41 may run o/r's declared checks (npm test).",
    );
  });

  it("run_declared_checks (27a): each unrunnable check's line is appended, at most 5 by name, unrunnable_count the total", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const at = { repo: "o/r", base_ref: "refs/remotes/origin/main", base_sha: sha };
    const said = (payload: unknown) => auditSentence("run_declared_checks", payload, refs({ sessionId: 41 }));
    const npmTest = { command: "npm test", executable: "npm", line: "npm test is declared but npm is not on the run's PATH" };
    expect(said({ ...at, admitted: [{ command: "npm test" }], skipped: [], skipped_count: 0, unrunnable: [npmTest], unrunnable_count: 1 })).toBe(
      "The kernel read refs/remotes/origin/main at 0123456789ab: session 41 may run o/r's declared checks (npm test); npm test is declared but npm is not on the run's PATH.",
    );
    // After the skipped count; a node-only gap reads its own line.
    const lint = { command: "npm run lint", executable: "node", line: "npm run lint is declared but node is not on the run's PATH" };
    expect(said({ ...at, admitted: [{ command: "npm test" }, { command: "npm run lint" }], skipped: [{}], skipped_count: 1, unrunnable: [npmTest, lint], unrunnable_count: 2 })).toBe(
      "The kernel read refs/remotes/origin/main at 0123456789ab: session 41 may run o/r's declared checks (npm test, npm run lint); 1 declared line was skipped; npm test is declared but npm is not on the run's PATH; npm run lint is declared but node is not on the run's PATH.",
    );
    // More than 5, or a count above the listed (the event's own bound): the rest are counted.
    const many = Array.from({ length: 7 }, (_, i) => ({ line: `c${i} is declared but c${i} is not on the run's PATH` }));
    expect(said({ ...at, admitted: [{ command: "c0" }], unrunnable: many, unrunnable_count: 120 })).toBe(
      `The kernel read refs/remotes/origin/main at 0123456789ab: session 41 may run o/r's declared checks (c0); ${many.slice(0, 5).map((m) => m.line).join("; ")}; and 115 more.`,
    );
    // No count, or a malformed one: the listed lines are counted; a malformed entry is dropped, never printed.
    expect(said({ ...at, admitted: [{ command: "c0" }], unrunnable: [...many, null, { line: 3 }, "x"], unrunnable_count: -2 })).toBe(
      `The kernel read refs/remotes/origin/main at 0123456789ab: session 41 may run o/r's declared checks (c0); ${many.slice(0, 5).map((m) => m.line).join("; ")}; and 2 more.`,
    );
  });

  it("no sentence carries a dollar figure (D24)", () => {
    const payloads = [{ spend_usd: 12.5, ceiling_usd: 20, playbook: "review-prs", slug: "review-prs", agent: "mason", kind: "start" }];
    for (const kind of ["api_key_ceiling_reached", "api_key_fallback_admitted"]) for (const p of payloads) expect(auditSentence(kind, p, refs())).not.toMatch(/\$|usd|12\.5/i);
  });

  it("every kind reads any payload as one plain sentence: no JSON, no 'undefined', and it never throws", () => {
    const hostile: unknown[] = [
      undefined,
      null,
      "text",
      7,
      [1, 2, 3],
      {},
      { nested: { a: { b: 1 } }, list: [{ x: 1 }], n: null },
      { id: { a: 1 }, agent: ["mason"], reason: { code: "x" }, fields: [{ a: 1 }, "ok"], from: {}, to: [], queue_id: Number.NaN, sessions: "nope", title: { a: 1 } },
      { __proto__: { agent: "x" }, constructor: "y", toString: 1 },
    ];
    for (const kind of Object.keys(AUDIT_SENTENCES)) {
      for (const payload of hostile) {
        const text = auditSentence(kind, payload, refs({ taskId: 3, sessionId: 4 }));
        const label = `${kind} ${JSON.stringify(payload)} -> ${text}`;
        expect(text.length, label).toBeGreaterThan(0);
        expect(text, label).not.toMatch(/[{}[\]]|undefined|null|NaN|\[object/);
        expect(text, label).not.toMatch(/\s{2,}/);
      }
    }
  });

  it("payload strings are made inert text: control characters are written out, long text is cut", () => {
    const text = auditSentence("task_created", { title: `a\u001b[31mb${"x".repeat(500)}` }, refs({ taskId: 1 }));
    expect(text).toContain("a\\x1b[31mb");
    expect(text).not.toContain("\u001b");
    expect(text.length).toBeLessThan(200);
    expect(text).toContain("…");
  });

  it("markup in a payload stays literal text", () => {
    expect(auditSentence("task_created", { title: "<img src=x onerror=alert(1)>" }, refs({ taskId: 1 }))).toBe("Task 1 was created: <img src=x onerror=alert(1)>.");
  });

  it("an unknown kind reads '{kind} · no description yet', never its payload", () => {
    expect(auditSentence("made_up_kind", { secret: "value", nested: { a: 1 } }, refs())).toBe("made_up_kind · no description yet");
    expect(auditSentence("made_up_kind", undefined, refs())).toBe("made_up_kind · no description yet");
  });

  it("wa-b: the role upgrade's kinds come from ROLE_UPGRADE_AUDIT_KINDS, and each reads as one sentence naming the file", () => {
    const kinds = kernelKinds();
    for (const kind of ["wright_role_upgraded", "wright_role_upgrade_failed"]) expect([...(kinds.get(kind) ?? [])], kind).toContain("brain/past-templates.ts");

    const backup = "wright/role.bak-20261128T101500123Z-a1b2c3d4.md";
    expect(auditSentence("wright_role_upgraded", { file: "wright/role.md", old_hash: "8819eec9acb3aed46042567dc20a595b3e303f162b07bf692a22197c357d4345", backup }, refs())).toBe(
      "The kernel replaced wright/role.md with the current role template. The old file was a copy of a past template that nobody changed; a backup of it was kept (role.bak-20261128T101500123Z-a1b2c3d4.md).",
    );
    expect(auditSentence("wright_role_upgraded", {}, refs())).toBe(
      "The kernel replaced Wright's role file with the current role template. The old file was a copy of a past template that nobody changed; a backup of it was kept.",
    );

    expect(auditSentence("wright_role_upgrade_failed", { file: "wright/role.md", step: "backup", code: "EACCES" }, refs())).toBe(
      "The kernel could not update wright/role.md: writing the backup failed (EACCES). The file was left as it was.",
    );
    for (const [step, said] of [["write", "writing the new file failed"], ["rename", "replacing the file failed"], ["record", "recording the change failed"], ["fsync_dir", "the fsync dir step failed"], ["constructor", "the constructor step failed"]]) {
      expect(auditSentence("wright_role_upgrade_failed", { file: "wright/role.md", step }, refs())).toBe(`The kernel could not update wright/role.md: ${said as string}. The file was left as it was.`);
    }
    expect(auditSentence("wright_role_upgrade_failed", {}, refs())).toBe("The kernel could not update Wright's role file: a step failed. The file was left as it was.");
    // A payload's text is data: markup stays literal, a control character is written out.
    expect(auditSentence("wright_role_upgrade_failed", { file: "<b>x</b>", step: "write", code: "E\u001bX" }, refs())).toBe(
      "The kernel could not update <b>x</b>: writing the new file failed (E\\x1bX). The file was left as it was.",
    );
  });

  it("a kind that is an Object.prototype name is unknown, not a function call", () => {
    for (const kind of ["constructor", "toString", "__proto__", "hasOwnProperty"]) expect(auditSentence(kind, {}, refs())).toBe(`${kind} · no description yet`);
  });

  it("automate_run_join says whether the owner's start joined the live run (D170)", () => {
    expect(auditSentence("automate_run_join", { run_id: "automate-1", joined: true, added: [{ item: "a" }, { item: "b" }] }, refs())).toBe(
      "Your /automate start added 2 items to the running run automate-1 through Loomwright's queue add.",
    );
    expect(auditSentence("automate_run_join", { run_id: "automate-1", joined: false, reason: "it is a wave run" }, refs())).toBe(
      "Your /automate start couldn't join the running run automate-1, so it was queued behind it: it is a wave run.",
    );
    // D183: the tries of a join whose add gave no answer, and the queued run they take off the queue.
    expect(auditSentence("automate_run_join", { run_id: "automate-1", joined: false, retry: "pending", reason: "r" }, refs())).toBe(
      "Your /automate start's items aren't in the running run automate-1 yet: Loomwright's add gave no answer, so Studio tries again.",
    );
    expect(auditSentence("automate_run_join", { run_id: "automate-1", joined: false, retry: "spent" }, refs())).toBe(
      "Studio stopped trying to add your /automate start's items to the running run automate-1; its run waits its turn behind it.",
    );
    expect(auditSentence("automate_run_join", { run_id: "automate-1", joined: false, retry: "ended" }, refs())).toBe(
      "The running run automate-1 ended before Studio could add your /automate start's items, so its run starts on its own.",
    );
    expect(auditSentence("automate_run_join", { run_id: "automate-1", joined: false, already: true, retry: "joined" }, refs())).toBe(
      "Your /automate start added nothing: all its open items were already in the running run automate-1.",
    );
    expect(auditSentence("automate_run_dequeued", { queue_id: 16110, reason: "joined_live_run" }, refs())).toBe("Queued run 16110 left the run queue: its items joined the running run instead.");
  });

  it("automate_run_items_left_out counts what a queued run left out at its turn (D293)", () => {
    expect(auditSentence("automate_run_items_left_out", { queue_id: 7, left_out: [{ path: "a" }, { path: "b" }] }, refs())).toBe("Queued run 7 left out 2 items at its turn: done, or in another run by then.");
  });

  it("automate_run_retired says whether Loomwright closed the run (28c), and reads a record from before 28c as before", () => {
    const base = { checkout: "/w/s", run_id: "r1", items: ["ticket-a.md"] };
    const old = "You retired run r1 (1 item): it is no longer listed, and no later handover carries its items.";
    expect(auditSentence("automate_run_retired", base, refs())).toBe(old);
    expect(auditSentence("automate_run_retired", { ...base, loomwright: { abandoned: ["a"], close: { outcome: "done" } } }, refs())).toBe(`${old} Loomwright closed its run file.`);
    expect(auditSentence("automate_run_retired", { ...base, loomwright: { abandoned: [], close: { outcome: "parked", pause_reason: "trail_pr_open" } } }, refs())).toBe(
      `${old} Loomwright did not close its run file (parked).`,
    );
    expect(auditSentence("automate_run_retired", { ...base, loomwright: { close: { outcome: "<b>odd</b>" } } }, refs())).toBe(old);
  });

  it("item 11: a lane card answered without it says where and with what, its text made inert and cut like every payload string", () => {
    const base = { id: 114, decision: "deny", by: "kernel", action: "Lane L5 asks: LP-SAVE-NOTE", withdrawn_question: "lane_question_answered" };
    const said = (e: Record<string, unknown>) => auditSentence("approval_decided", { ...base, answered_elsewhere: e }, refs());
    expect(said({ label: "Save and exit", source: "human", via: "cli", studio_by: null })).toBe("Approval 114 was answered outside Studio: Save and exit · Lane L5 asks: LP-SAVE-NOTE.");
    expect(said({ label: "Save and exit", source: "policy", via: "policy", studio_by: null })).toBe("Approval 114 was answered by Loomwright's policy: Save and exit · Lane L5 asks: LP-SAVE-NOTE.");
    expect(said({ label: "Save and exit", source: "human", via: "app", studio_by: "lw-manager" })).toBe("Approval 114 was answered in Studio by lw-manager: Save and exit · Lane L5 asks: LP-SAVE-NOTE.");
    // The label and who answered are Loomwright's and the kernel's text: escaped and clipped, never raw.
    const hostile = said({ label: `a\u001b[31mb${"x".repeat(500)}`, source: "human", via: "cli", studio_by: "\u001b[2Jwho" });
    expect(hostile).not.toContain("\u001b");
    expect(hostile).toContain("a\\x1b[31mb");
    expect(hostile).toContain("…");
    expect(hostile.length).toBeLessThan(300);
    // No label that reads: the plain denial sentence, never an empty answer.
    expect(said({ label: "  ", source: "human" })).toBe("Approval 114 was deny by kernel · Lane L5 asks: LP-SAVE-NOTE.");
  });

  it("D136: a settled page start says whether the run began and, if not, why", () => {
    expect(auditSentence("page_start_settled", { run_id: 17, workspace_id: 3, outcome: "started", notification_id: null }, refs())).toBe(
      "The run you started from the Loomwright page (action run 17) began: its session created the run file.",
    );
    expect(auditSentence("page_start_settled", { run_id: 15, workspace_id: 3, outcome: "failed", why: "no_run_file", notification_id: 490 }, refs())).toBe(
      "The run you started from the Loomwright page (action run 15) did not start: its coordinator stopped before creating the run. The kernel marked it failed and told you.",
    );
    expect(auditSentence("page_start_settled", { run_id: 16, outcome: "failed", why: "run_file_refused", notification_id: null }, refs())).toBe(
      "The run you started from the Loomwright page (action run 16) did not start: the kernel's rail refused the run's first file. The kernel marked it failed.",
    );
  });

  it("S1: a lane answer says who answered and whether it came from a card; a card's delivery says what it came to", () => {
    const base = { lane: "L3", parent_run_id: "automate-2026-12-09-005520", label: "Keep parked", line: "lane-launch: launched L3" };
    expect(auditSentence("lane_answered", { ...base, by: "owner" }, refs())).toBe("You answered L3's question in run automate-2026-12-09-005520: Keep parked; Loomwright said: lane-launch: launched L3.");
    expect(auditSentence("lane_answered", { ...base, by: "lwm", approval_id: 108, note: "run Validation 2 first" }, refs())).toBe(
      "lwm answered L3's question in run automate-2026-12-09-005520 on approval card #108: Keep parked, with a note; Loomwright said: lane-launch: launched L3.",
    );
    expect(auditSentence("lane_note_sent", { lane: "L1", parent_run_id: "automate-2026-12-09-005520", note: "secret-ish text", ok: true, note_id: "note-1" }, refs())).toBe(
      "You told L1 of run automate-2026-12-09-005520 something; Loomwright queued your note note-1 and resumed the lane.",
    );
    expect(auditSentence("lane_note_sent", { lane: "L1", parent_run_id: "r", note: "x", ok: true, note_id: "note-2", line: "lane-note: NOTE_QUEUED — L1 — note-2 — the lane is handed it with its next step" }, refs())).toBe(
      "You told L1 of run r something; Loomwright queued your note note-2 for the lane's next step.",
    );
    expect(auditSentence("lane_note_sent", { lane: "L1", parent_run_id: "r", note: "x", ok: false, error: "note_lane_running", line: "lane-launch: NOTE_UNDELIVERED — L1 — lane_running" }, refs())).toBe(
      "You tried to tell L1 of run r something, and it was not sent (note_lane_running); Loomwright said: lane-launch: NOTE_UNDELIVERED — L1 — lane_running.",
    );
    expect(auditSentence("lane_guard_off_relaunch", { by: "owner", lane: "L7", parent_run_id: "automate-2026-12-17-202218", form: "continue", ok: true, line: "lane-launch: launched L7 (pid 1, session s) continue" }, refs())).toBe(
      "You relaunched L7 of run automate-2026-12-17-202218 once with Loomwright's test-integrity guard off; Loomwright said: lane-launch: launched L7 (pid 1, session s) continue. Its later resumes run with the guard on.",
    );
    expect(auditSentence("lane_guard_off_relaunch", { by: "owner", lane: "L7", parent_run_id: "r", form: "continue", ok: false, error: "lane_launch_held", line: "lane-launch: HELD — L7 — load busy" }, refs())).toBe(
      "You tried to relaunch L7 of run r with the test-integrity guard off, and it was not relaunched (lane_launch_held); Loomwright said: lane-launch: HELD — L7 — load busy.",
    );
    expect(auditSentence("lane_network_retry", { by: "owner", lane: "L6", parent_run_id: "automate-2026-12-17-202218", state: "exhausted", used: 3, max: 3, ok: true, line: "lane-launch: launched L6 (pid 1, session s) resume" }, refs())).toBe(
      "You retried L6 of run automate-2026-12-17-202218, which stopped because GitHub could not be reached; Loomwright re-ran its review drain and said: lane-launch: launched L6 (pid 1, session s) resume.",
    );
    expect(auditSentence("lane_network_retry", { by: "owner", lane: "L6", parent_run_id: "r", state: "waiting", used: 1, max: 3, ok: false, error: "lane_launch_held", line: "lane-launch: HELD — L6 — load busy" }, refs())).toBe(
      "You tried to retry L6 of run r, which stopped because GitHub could not be reached, and it was not retried (lane_launch_held); Loomwright said: lane-launch: HELD — L6 — load busy.",
    );
    expect(auditSentence("lane_card_delivery", { approval_id: 108, kind: "delivered", lane: "L3", line: "ok" }, refs())).toBe("The kernel sent the answer on card #108 to L3's question; Loomwright said: ok.");
    expect(auditSentence("lane_card_delivery", { approval_id: 108, kind: "already_answered", lane: "L3" }, refs())).toBe("L3's question was already answered, so the answer on card #108 was not sent again.");
    expect(auditSentence("lane_card_delivery", { approval_id: 108, kind: "ambiguous", lanes: ["L2", "L3"] }, refs())).toBe("Several lanes ask the question on card #108, so the kernel sent its answer to none.");
    expect(auditSentence("lane_card_delivery", { approval_id: 108, kind: "failed", lane: "L3", message: "refused" }, refs())).toBe("The kernel sent the answer on card #108 to L3, and Loomwright refused it: refused.");
    expect(auditSentence("lane_card_delivery", { approval_id: 108, kind: "interrupted", lane: "L3", message: "the run was closed" }, refs())).toBe("Studio stopped while it sent the answer on card #108 to L3, and couldn't finish it: the run was closed.");
  });

  it("a Manager's start held for the Mac's short wake says what it waits for (D223)", () => {
    expect(auditSentence("event_parked", { queue_id: 12, kind: "message", reason: "mac_short_wake", retry_at: "2026-12-26T03:53:15.000Z" }, refs())).toBe(
      "The queued message #12 waits until the Mac is fully awake: it was only in a short background wake.",
    );
  });

  it("the kernel's auto-resume scan reads Loomwright's own lines, and a failed scan its reason", () => {
    const kinds = kernelKinds();
    expect([...(kinds.get("loomwright_auto_resume") ?? [])]).toEqual(["loomwright/auto-resume.ts"]);
    const p = { checkout: "/w/lw", parent_run_ids: ["automate-2026-12-09-005520"], trigger: "install", installed: "18.13.1", lines: ["auto-resume: install — L1 resume-run (exit 0) — L1 parked escalated (check_pending)"] };
    expect(auditSentence("loomwright_auto_resume", p, refs())).toBe(
      "The kernel ran Loomwright's auto-resume after Loomwright 18.13.1 was installed for run automate-2026-12-09-005520: auto-resume: install — L1 resume-run (exit 0) — L1 parked escalated (check_pending).",
    );
    expect(auditSentence("loomwright_auto_resume", { ...p, trigger: "timer", lines: [] }, refs())).toBe("The kernel ran Loomwright's auto-resume on its timer for run automate-2026-12-09-005520: nothing to report.");
    expect(auditSentence("loomwright_auto_resume_failed", { checkout: "/w/lw", why: "automate-auto-resume.sh scan exited 2: x" }, refs())).toBe(
      "Loomwright's auto-resume scan did not complete in /w/lw: automate-auto-resume.sh scan exited 2: x.",
    );
  });

  it("D69: a merged wave Loomwright's resumer holds, and a claim the kernel could not use, read as what happened", () => {
    const run = "automate-2026-12-09-005520";
    expect(auditSentence("coordinator_wake", { lane_run: 3, parent_run_id: run, keys: ["wave https://x/pull/9 merged"], deferred_to: "loomwright_auto_resume", lines: ["auto-resume: held — claimed by pid 59303"] }, refs())).toBe(
      `The lanes of run ${run} changed (wave https://x/pull/9 merged); Loomwright's own resumer holds the run, so the kernel queued nothing.`,
    );
    const deferred = { lane_run: 3, parent_run_id: run, keys: ["wave https://x/pull/9 merged"], deferred_to: "loomwright_auto_resume" };
    // D181: a wave_closed claim is the one that starts a coordinator: still the hand-over.
    expect(auditSentence("coordinator_wake", { ...deferred, lines: ["auto-resume: held — claimed by pid 7 (wave_closed, since 2026-12-23T13:34:03Z)"] }, refs())).toBe(
      `The lanes of run ${run} changed (wave https://x/pull/9 merged); Loomwright's own resumer holds the run, so the kernel queued nothing.`,
    );
    // D180: an older kernel's record of a merge held for an open owner question (live 149711).
    expect(auditSentence("coordinator_wake", { ...deferred, lines: ["auto-resume: held — a question to the owner is open (L22 toolu_0157gfYg2ApuFTL4aQnrFpbS)"] }, refs())).toBe(
      `The lanes of run ${run} changed (wave https://x/pull/9 merged) while a question to you was open; the kernel keeps the merge and tells the run's coordinator once the question is answered.`,
    );
    // D181: an older kernel's record of a lane-only claim, which no coordinator stands behind (live 149897).
    expect(auditSentence("coordinator_wake", { ...deferred, lines: ["auto-resume: held — claimed by pid 96750 (install, since 2026-12-23T13:34:03Z)"] }, refs())).toBe(
      `The lanes of run ${run} changed (wave https://x/pull/9 merged); Loomwright's resumer was busy with a lane step, which starts no coordinator, so the kernel tries the merge again.`,
    );
    expect(auditSentence("coordinator_wake", { ...deferred, lines: "auto-resume: held — a question to the owner is open" }, refs())).toBe(
      `The lanes of run ${run} changed (wave https://x/pull/9 merged); Loomwright's own resumer holds the run, so the kernel queued nothing.`,
    );
    expect(auditSentence("coordinator_wake_unlaunched", { lane_run: 3, parent_run_id: run, why: "kill_switch", lines: ["auto-resume: wave_closed — resumed the coordinator (pid 4242) — x"] }, refs())).toBe(
      `Loomwright let the kernel resume run ${run} after a merged wave, but it started nothing (kill_switch); the merge wakes the run again once that clears.`,
    );
  });

  it("D102: an expired run login reads as the cause and the owner's one step", () => {
    const run = "automate-2026-12-09-005520";
    expect(auditSentence("run_login_expired", { session: 651, run_id: run, approval_id: 200, card: "raised" }, refs())).toBe(
      `Session 651 of run ${run} couldn't sign in with this Mac's Claude login, so the kernel held Loomwright runs on it and asked you in Approvals to sign in again (#200).`,
    );
    expect(auditSentence("run_login_expired", { session: 653, run_id: run, approval_id: 200, card: "pending" }, refs())).toBe(`Session 653 of run ${run} couldn't sign in with this Mac's Claude login; you were already asked to sign in again (#200).`);
    expect(auditSentence("run_step_settled", { step: "s", settled: "held", why: "run_login_expired" }, refs())).toBe("A kernel run step ended while Loomwright runs' sign-in had expired, so the kernel held it for the sign-in card's Retry.");
    expect(auditSentence("run_login_settled", { approval_id: 200, outcome: "retried", runs: [{ lane_run: 2, outcome: "woke" }] }, refs())).toBe("On your Retry of sign-in card #200, the kernel queued a resume of 1 held run.");
    expect(auditSentence("run_login_settled", { approval_id: 200, outcome: "left", runs: [] }, refs())).toBe("You left the runs of sign-in card #200 as they were.");
  });

  it("D110: every run_step_settled value the kernel writes reads as what happened; a carded relay is left to its card", () => {
    const run = "automate-2026-12-09-005520";
    expect(auditSentence("run_step_settled", { step: "s", settled: "carded", run_id: run, questions: [{ lane: "L20", tool_use_id: "toolu_013unnWHVxmYcZF3HLYumoP2" }] }, refs())).toBe(
      "A kernel run step ended only to pass on the question of L20, which its card in Approvals asks, so the kernel woke no coordinator and left the answer to that card.",
    );
    expect(auditSentence("run_step_settled", { step: "s", settled: "carded", run_id: run, questions: [{ lane: "L20", tool_use_id: "a" }, { lane: "L19", tool_use_id: "b" }, { lane: "L20", tool_use_id: "c" }] }, refs())).toBe(
      "A kernel run step ended only to pass on the questions of L20, L19, which their cards in Approvals ask, so the kernel woke no coordinator and left the answer to those cards.",
    );
    expect(auditSentence("run_step_settled", { step: "s", settled: "held", run_id: run, why: "step_loop_hold", approval_id: 203 }, refs())).toBe(
      "A kernel run step ended while the run's step-loop card was waiting on you, so the kernel held it under that card instead of waking the run's coordinator.",
    );
    // Every value `kernel/src/sessions/run-steps.ts` writes: none falls through to "the kernel told you" but told_owner.
    const told = "A kernel run step ended and the kernel told you";
    for (const settled of ["woke", "joined", "looped", "held", "carded", "duplicate"]) expect(auditSentence("run_step_settled", { step: "s", settled, why: "x" }, refs())).not.toContain(told);
    expect(auditSentence("run_step_settled", { step: "s", settled: "told_owner", why: "manual_mode" }, refs())).toContain(told);
    // D114: a wave-build refused on the lock another kernel step of the run holds.
    expect(auditSentence("run_step_settled", { step: "s", settled: "duplicate", why: "lock_refused: held by step 20261216T131515065Z-adcf58", run_id: run, holder: "20261216T131515065Z-adcf58" }, refs())).toBe(
      "A kernel run step was refused because another build of the run was already running (step 20261216T131515065Z-adcf58), so the kernel woke no coordinator: that build's own end reports it.",
    );
  });

  it("D103: a kernel card withdrawn because a wake came, or because the owner's decision on another card moved the run", () => {
    expect(auditSentence("lane_watchdog_settled", { approval_id: 200, lane_run: 2, outcome: "wake_came", why: "coordinator_wake: event 126701 (run_login_card)", decided_by: "kernel" }, refs())).toBe(
      "A resume of the lane's coordinator came after card #200 asked, so the card was withdrawn.",
    );
    expect(auditSentence("run_stall_settled", { approval_id: 203, lane_run: 2, outcome: "wake_came", why: "coordinator_wake: event 1", decided_by: "kernel" }, refs())).toBe("A resume of the run's coordinator came after card #203 asked, so the card was withdrawn.");
    expect(auditSentence("run_step_loop_settled", { approval_id: 201, lane_run: 2, outcome: "withdrawn", why: "owner_decision: event 126699 (#202 run-login, once)", decided_by: "kernel" }, refs())).toBe("The run of card #201 moved on, so the card was withdrawn.");
  });

  it("D149: a lane the watchdog leaves because it waits on purpose says what it waits for", () => {
    const run = "automate-2026-12-17-202218";
    expect(auditSentence("lane_watchdog", { lane_run: 3, parent_run_id: run, lane: "L3", key: "state L3 scope_hold", wait: 133158, step: "waiting", why: "L1 first: a Serialize answer runs L3 after L1, and L1 reads running", quiet_minutes: 20 }, refs())).toBe(
      `The watchdog left L3 of run ${run} alone: it waits on purpose for L1 first: a Serialize answer runs L3 after L1, and L1 reads running.`,
    );
  });

  it("D81: a wake the kernel's own policy spent, re-armed by a later kernel, reads as what happened and claims no wake", () => {
    const run = "automate-2026-12-11-224501";
    expect(auditSentence("run_step_loop", { run_id: run, kind: "automate-lanes.sh lane-wait", chain: "no_progress", repeats: 2, approval_id: 200, card: "raised" }, refs())).toBe(
      `Run ${run}'s step automate-lanes.sh lane-wait woke its coordinator 3 times in a row with nothing in the run moving, so it stopped waking the coordinator and asked you in Approvals (#200).`,
    );
    expect(auditSentence("lane_states_seen", { lane_run: 2, parent_run_id: run, run_status: "running", lanes: { L19: "running", L20: "held_for_load" }, waves: {} }, refs())).toBe(`The kernel saw run ${run}'s lanes change state (2 lanes).`);
    expect(auditSentence("run_states_seen", { workspace_id: 3, seen_at: "2026-12-18T02:18:10.000Z", open: { "automate-2026-12-17-202218": "running" } }, refs())).toBe(
      "The kernel noted where a project's Loomwright runs stand (1 open run), so it wakes the Manager only for a park or finish that is new.",
    );
    expect(auditSentence("coordinator_wake_rearmed", { lane_run: 8, parent_run_id: run, session: 499, denials: ["Bash: checkout_confinement"], keys: ["state L8 ready_for_release"], kernel_started_at: "2026-12-12T09:00:00.000Z" }, refs())).toBe(
      `The kernel's command policy had refused calls of session 499 of run ${run} (Bash: checkout_confinement), and its lanes did not move; this kernel started later, so state L8 ready_for_release can wake the coordinator once more.`,
    );
    expect(auditSentence("coordinator_wake_rearmed", {}, refs())).toBe(
      "The kernel's command policy had refused calls of a session, and its lanes did not move; this kernel started later, so the same state can wake the coordinator once more.",
    );
  });

  it("D180: a merge held for an open owner question, and a kept merge dropped because its lane closed out, read as what happened", () => {
    const run = "automate-2026-12-22-101500";
    expect(auditSentence("coordinator_wake_held", { lane_run: 4, parent_run_id: run, checkout: "/x", keys: ["wave https://x/pull/9 merged"], pr: "https://x/pull/9", lines: ["auto-resume: held — question open"] }, refs())).toBe(
      `Loomwright held the resume of run ${run} after wave https://x/pull/9 merged because a question to you was open; the kernel keeps it and tells the run's coordinator once the question is answered.`,
    );
    expect(auditSentence("coordinator_wake_held", {}, refs())).toBe(
      "Loomwright held the resume of a run after a merge because a question to you was open; the kernel keeps it and tells the run's coordinator once the question is answered.",
    );
    expect(auditSentence("coordinator_wake_held_released", { lane_run: 4, parent_run_id: run, keys: ["wave https://x/pull/9 merged"], why: "closed_out" }, refs())).toBe(
      `The kernel dropped a kept merge (wave https://x/pull/9 merged) of run ${run}: its lane was already closed out, so there is nothing left to tell the coordinator.`,
    );
    expect(auditSentence("coordinator_wake_held_released", {}, refs())).toBe(
      "The kernel dropped a kept merge: its lane was already closed out, so there is nothing left to tell the coordinator.",
    );
    expect(auditSentence("coordinator_wake_held_blocked", { lane_run: 4, parent_run_id: run, keys: ["state L24 merged"], why: "the fire for https://x/pull/9 answered auto-resume: held — claimed by pid (install, since <time>)" }, refs())).toBe(
      `The kernel still keeps state L24 merged of run ${run} and has not told the coordinator yet: the fire for https://x/pull/9 answered auto-resume: held — claimed by pid (install, since <time>).`,
    );
    expect(auditSentence("coordinator_wake_held_blocked", {}, refs())).toBe("The kernel still keeps a merge and has not told the coordinator yet.");
  });

  it("D68: a session held open for its background work, and its release, read as what happened", () => {
    const r = refs();
    const held = auditSentence("session_input_held", { tasks: ["b1"], ceiling_ms: 7_200_000 }, r);
    expect(held).toMatch(/stayed open after its turn while a background task runs\.$/);
    expect(auditSentence("session_input_released", { reason: "background_done", tasks: [] }, r)).toMatch(/background work ended, so it was told to finish\.$/);
    expect(auditSentence("session_input_released", { reason: "ceiling", tasks: ["b1"] }, r)).toMatch(/time limit for background work, so it was told to finish\.$/);
  });

  it("automate_attempt_discarded and loomwright_finding_filed have sentences", () => {
    const kinds = kernelKinds();
    expect([...(kinds.get("automate_attempt_discarded") ?? [])]).toEqual(["gui/discard-attempt.ts"]);
    expect([...(kinds.get("loomwright_finding_filed") ?? [])]).toEqual(["gui/discard-attempt.ts"]);
    const all = {
      checkout: "/w/studio-sandbox",
      run_id: "automate-2026-11-17-001",
      branch: [{ name: "feature/cheer-sh", outcome: "done" }],
      remote_deleted: "feature/cheer-sh",
      remote: { name: "feature/cheer-sh", outcome: "done" },
      approvals: [56],
      leftovers: [{ id: "cfgbak-874013cb", outcome: "done" }],
      findings: ["/data/loomwright-findings/2026-11-28-automate-2026-11-17-001-no_sanctioned_step.md"],
    };
    expect(auditSentence("automate_attempt_discarded", all, refs())).toBe(
      "You discarded the attempt of run automate-2026-11-17-001: deleted branch feature/cheer-sh; deleted feature/cheer-sh on origin; withdrew approval 56; cleared 1 Loomwright leftover; filed 1 Loomwright finding.",
    );
    const kept = { ...all, remote_deleted: null, remote: { name: "feature/cheer-sh", outcome: "skipped" }, approvals: [56, 57], leftovers: [{ id: "a", outcome: "failed: row_still_listed" }], findings: [] };
    expect(auditSentence("automate_attempt_discarded", kept, refs())).toBe(
      "You discarded the attempt of run automate-2026-11-17-001: deleted branch feature/cheer-sh; kept feature/cheer-sh on origin; withdrew approvals 56, 57; 1 Loomwright leftover was not cleared.",
    );
    const failed = { run_id: "r1", branch: [{ name: "feature/x", outcome: "failed: error: branch not found" }], remote: { name: "feature/x", outcome: "failed: timeout" }, remote_deleted: null };
    expect(auditSentence("automate_attempt_discarded", failed, refs())).toBe("You discarded the attempt of run r1: could not delete branch feature/x; could not delete feature/x on origin.");
    expect(auditSentence("automate_attempt_discarded", { run_id: "r1", branch: [], approvals: [], leftovers: [], findings: [] }, refs())).toBe("You discarded the attempt of run r1: nothing was left to remove.");

    expect(auditSentence("loomwright_finding_filed", { path: "/data/loomwright-findings/f.md", run_id: "r1", kind: "no_sanctioned_step", checkout: "/w" }, refs())).toBe(
      "The kernel filed a Loomwright finding for run r1: no sanctioned step (/data/loomwright-findings/f.md). Nothing was sent anywhere.",
    );
    expect(auditSentence("loomwright_finding_filed", {}, refs())).toBe("The kernel filed a Loomwright finding. Nothing was sent anywhere.");
    // lc-2: a cockpit action run's command session.
    expect(auditSentence("loomwright_action_started", { source: "cockpit", run_id: 4, workspace_id: 2, action: "janitor-act" }, refs())).toBe("A Loomwright cockpit action janitor-act started as run 4 in workspace 2.");
    expect(auditSentence("loomwright_action_started", {}, refs())).toBe("A Loomwright cockpit action started.");
    expect(auditSentence("loomwright_action_ended", { source: "cockpit", run_id: 4, status: "done" }, refs())).toBe("A Loomwright cockpit action run 4 ended: done.");
    expect(auditSentence("loomwright_action_ended", {}, refs())).toBe("A Loomwright cockpit action run ended.");
    // Branch names are data: markup stays literal.
    expect(auditSentence("automate_attempt_discarded", { run_id: "r1", branch: [{ name: "<b>x</b>", outcome: "done" }] }, refs())).toBe("You discarded the attempt of run r1: deleted branch <b>x</b>.");
  });
});

describe("System health's kill sentences (D70)", () => {
  it("say what was asked, what the kernel signalled and how it ended", () => {
    expect(auditSentence("health_kill_requested", { approval_id: 42, pid: 10550, started_at: "2026-12-09T17:00:00.000Z", cmd_hash: "0123456789abcdef" }, refs())).toBe(
      "You asked to kill leftover process 10550 from System health; card #42 holds it for your approval.",
    );
    expect(auditSentence("health_kill_asking", { approval_id: 42, pid: 10550 }, refs())).toBe("After looking again, Studio is about to ask a process that looks stuck to end (card #42).");
    expect(auditSentence("health_kill_signalled", { approval_id: 42, pid: 10550, signal: "SIGTERM" }, refs())).toBe("After its re-check, the kernel sent TERM to leftover process 10550 (card #42).");
    expect(auditSentence("health_kill_settled", { approval_id: 42, pid: 10550, outcome: "terminated", text: "PID 10550 ended after TERM." }, refs())).toBe("Kill of leftover process 10550 ended terminated: PID 10550 ended after TERM.");
    expect(auditSentence("health_kill_settled", { approval_id: 42, pid: 10550, outcome: "denied", text: null }, refs())).toBe("Kill of leftover process 10550 ended denied.");
  });
});

describe("D90: who chose an answer", () => {
  it("names the Manager in auto mode on a decided card, the hold and its lift, and a relayed lane answer", () => {
    const r = refs();
    expect(AUDIT_SENTENCES.approval_decided!({ id: 164, decision: "approved", by: "lw-manager", answered_by: { role: "manager", agent: "lw-manager", mode: "auto" } }, r)).toBe(
      "Approval 164 was approved by the Manager (auto mode), lw-manager.",
    );
    expect(AUDIT_SENTENCES.approval_decided!({ id: 7, decision: "approved", by: "owner", answered_by: { role: "owner", agent: "owner", mode: null } }, r)).toBe("Approval 7 was approved by owner.");
    expect(AUDIT_SENTENCES.approval_held!({ id: 164, by: "owner", client: "desktop" }, r)).toContain("You held question card 164");
    expect(AUDIT_SENTENCES.approval_hold_lifted!({ id: 164, by: "owner" }, r)).toContain("question card 164 again");
    // D92: a hold the kernel set when the Manager picked an owner-only option is never read as the owner's.
    expect(AUDIT_SENTENCES.approval_held!({ id: 201, by: "kernel", rule: "owner_only_option", kind: "AUT-CONFLICT", option: "Resolve with my note", proposed_by: "lw-manager" }, r)).toBe(
      'Studio held question card 201 for you: lw-manager picked "Resolve with my note" on AUT-CONFLICT, which Loomwright marks owner-only, so it was not applied.',
    );
    // D105: a Fix none that would leave a flagged AUT-DISMISS finding unfixed.
    expect(AUDIT_SENTENCES.approval_held!({ id: 191, by: "kernel", rule: "dismiss_flagged_finding", kind: "AUT-DISMISS", option: "Fix none (follow-up all)", proposed_by: "lw-manager" }, r)).toBe(
      'Studio held question card 191 for you: lw-manager picked "Fix none (follow-up all)" on AUT-DISMISS, which would leave a finding marked for your ruling, or introduced by the PR, unfixed, so it was not applied.',
    );
    // D224: a question that asks for the owner's ruling, held before the Manager was asked, and instead of its pick.
    expect(AUDIT_SENTENCES.approval_held!({ id: 380, by: "kernel", rule: "owner_ruling", kind: "AUT-DISMISS", lane: "L37" }, r)).toBe("Studio held question card 380 for you: it asks for your ruling.");
    expect(AUDIT_SENTENCES.approval_held!({ id: 380, by: "kernel", rule: "owner_ruling", kind: "AUT-DISMISS", option: "Fix all listed on this PR", proposed_by: "lw-manager" }, r)).toBe(
      'Studio held question card 380 for you: it asks for your ruling, so lw-manager\'s pick "Fix all listed on this PR" was not applied.',
    );
    // D206: help on a question card, and until when the Manager waits.
    expect(AUDIT_SENTENCES.approval_help_started!({ id: 276, check: 1, by: "owner", until: "x", manager_waits: true }, r)).toBe("You asked for help with question card 276: a read-only check started, and the Manager waits while you read it.");
    expect(AUDIT_SENTENCES.approval_help_ended!({ id: 276, check: 1, status: "done" }, r)).toBe("The check of question card 276 is done.");
    expect(AUDIT_SENTENCES.approval_help_ended!({ id: 276, check: 1, status: "failed" }, r)).toBe("The check of question card 276 ended without an answer.");
    expect(AUDIT_SENTENCES.approval_help_hold_ended!({ id: 276, why: "time_up", manager_waits: true }, r)).toBe("The time to read the help on question card 276 ran out: the Manager may answer it again.");
    expect(AUDIT_SENTENCES.approval_help_hold_ended!({ id: 276, why: "time_up", manager_waits: false }, r)).toBe("The time to read the help on question card 276 ran out: it is still yours to answer.");
    expect(AUDIT_SENTENCES.approval_help_hold_ended!({ id: 276, why: "kept_for_owner", manager_waits: true }, r)).toBe("You kept question card 276 for yourself after asking for help with it.");
    expect(AUDIT_SENTENCES.help_hold_minutes_set!({ workspace_id: 3, minutes: 30 }, r)).toBe('You set the Manager to wait 30 minutes after "Help me decide" for one project.');
    // D304: a card for changed setup. The live feed leaves only the card's number, and every sentence is still true.
    const setup = (kind: string, more: Record<string, unknown> = {}): string => AUDIT_SENTENCES[`approval_setup_${kind}`]!({ approval_id: 7, ...more }, r);
    expect(setup("updated")).toBe("Setup card 7 was updated.");
    expect(setup("left")).toBe("You left setup card 7 for later.");
    expect(setup("started")).toBe("You pressed Approve on setup card 7. Loomwright checks everything again before it records that.");
    expect(setup("tried", { outcome: "recorded" })).toBe("Loomwright recorded your approval of setup card 7.");
    for (const outcome of ["moved", "refused"]) expect(setup("tried", { outcome })).toContain("nothing was approved");
    expect(setup("tried", { outcome: "partly" })).toContain("only a part");
    expect(setup("tried", { outcome: "unknown" })).toContain("no clear answer");
    expect(setup("tried")).toBe("Loomwright answered your approval of setup card 7.");
    expect(setup("settled", { outcome: "recorded" })).toBe("Setup card 7 was approved by you.");
    expect(setup("settled", { outcome: "matches" })).toBe("Setup card 7 closed: nothing is different any more. Nothing was approved.");
    expect(setup("settled")).toBe("Setup card 7 closed.");
    expect(setup("resumed", { outcome: "started", run_id: "automate-1", lane: "L2" })).toBe("For setup card 7: Studio started lane L2 of run automate-1 again.");
    expect(setup("resumed", { outcome: "not_started", run_id: "automate-1", lane: null })).toBe("For setup card 7: Studio did not start run automate-1 again. Resume it yourself.");
    expect(setup("resumed")).toBe("For setup card 7: Studio looked again at what waited for it.");
    expect(AUDIT_SENTENCES.approval_decided!({ id: 7, decision: "deny", by: "kernel", action: "x", withdrawn_question: "setup_over" }, r)).toBe("The kernel closed setup card 7 without an answer.");
    // D190: a kept answer, what became of it, and the card that asks again.
    expect(AUDIT_SENTENCES.approval_answer_held!({ id: 356, lane: "L31", label: "Push and open PR" }, r)).toBe('The answer "Push and open PR" to question card 356 is waiting to reach lane L31: Loomwright hands it over when it can start the lane again.');
    expect(AUDIT_SENTENCES.approval_answer_settled!({ id: 356, lane: "L31", label: "Push and open PR", outcome: "delivered" }, r)).toBe('The answer "Push and open PR" to question card 356 reached lane L31.');
    expect(AUDIT_SENTENCES.approval_answer_settled!({ id: 356, lane: "L31", label: "Push and open PR", outcome: "lost", returned_as: 361 }, r)).toBe('The answer "Push and open PR" to question card 356 never reached lane L31, so card 361 asks you again.');
    expect(AUDIT_SENTENCES.approval_answer_settled!({ id: 356, lane: "L31", label: "Push and open PR", outcome: "run_closed" }, r)).toContain("the run closed first");
    expect(AUDIT_SENTENCES.approval_held!({ id: 361, by: "kernel", rule: "held_answer_lost", kind: "SUP-PUBLISH", option: "Push and open PR", lane: "L31" }, r)).toBe('Studio asks you again on question card 361: the earlier answer "Push and open PR" never reached lane L31.');
    expect(
      AUDIT_SENTENCES.lane_answer_relayed!(
        { by: "lw-coordinator", session: 551, lane: "L10", parent_run_id: "automate-x", label: "Re-plan now", answered_by: { role: "manager", agent: "lw-manager", mode: "auto", session: 550 } },
        r,
      ),
    ).toBe("L10's question in run automate-x was answered by the Manager (auto mode), lw-manager, sent by session #551: Re-plan now.");
  });
});

describe("D140: relays of a decided card, several-lane relay cards and deferred notices", () => {
  it("a relay of the owner's card answer reads as the owner's; a several-lane card's withdraw names each lane; a released notice says why", () => {
    const r = refs();
    expect(
      AUDIT_SENTENCES.lane_answer_relayed!(
        { by: "owner", session: 740, approval_id: 233, answered_by: { role: "owner", agent: null, mode: null, session: 740 }, lane: "L4", parent_run_id: "automate-2026-12-17-202218", label: "Save" },
        r,
      ),
    ).toMatch(/^L4's question in run automate-2026-12-17-202218 was answered by you/);
    expect(
      AUDIT_SENTENCES.approval_decided!(
        {
          id: 231, decision: "deny", by: "kernel", action: "Question: LP-RULE-OVR (+2 more)", withdrawn_question: "relayed_lane_questions_settled",
          relayed_lanes: [{ question: 1, lane: "L2", label: "honor-rule (Recommended)", by: "lw-manager" }, { question: 2, lane: "L3", label: null, by: null }],
        },
        r,
      ),
    ).toBe("The kernel withdrew approval 231: every lane question it relayed is settled (L2 answered honor-rule (Recommended) by lw-manager; L3 no longer asks) · Question: LP-RULE-OVR (+2 more).");
    expect(AUDIT_SENTENCES.owner_question_relays!({ approval_id: 231, relays: [{ lane: "L2" }, { lane: "L3" }, { lane: "L1" }] }, r)).toContain("231");
    expect(AUDIT_SENTENCES.approval_notice_released!({ id: 233 }, r)).toBe("Question card 233 was still waiting after the Manager's time to answer it, so you were notified.");
    expect(AUDIT_SENTENCES.approval_notice_released!({ id: 233, skipped: "escalated" }, r)).toContain("no second notice");
  });
});

describe("D161's usage-check sentences", () => {
  it("say the owner's setting, an alert opened (nothing stopped), and why one cleared", () => {
    expect(auditSentence("usage_checks_set", { checks: { every_minutes: 5 } }, refs())).toBe("You set the usage checks (config/usage-checks.json).");
    expect(auditSentence("usage_checks_set", { checks: null }, refs())).toBe("You turned the usage checks off; none runs.");
    expect(auditSentence("usage_alert_opened", { alert: 4, rule: "repeat_wake", key: "repeat_wake:3:state L7 stalled" }, refs())).toBe("A usage check (repeat_wake) found unusual use and opened an alert; nothing was stopped.");
    expect(auditSentence("usage_alert_cleared", { alert: 4, by: "owner_dismissed" }, refs())).toBe("An unusual-use alert cleared: you dismissed it.");
    expect(auditSentence("usage_alert_cleared", { alert: 4, by: "owner_muted" }, refs())).toBe("An unusual-use alert cleared: you muted its rule.");
    expect(auditSentence("usage_alert_cleared", { alert: 4, by: "cause_stopped" }, refs())).toBe("An unusual-use alert cleared: its cause stopped.");
  });
});

it("D303: says when the owner changed the minutes before a process looks stuck", () => {
  expect(auditSentence("stuck_process_set", { after_min: 20 }, refs())).toBe("You set a process to look stuck after 20 minutes.");
  expect(auditSentence("stuck_process_set", { after_min: null }, refs())).toBe("You set the minutes before a process looks stuck back to the default.");
});

it("D222: says what the owner chose for keep awake, and why it ended", () => {
  const say = (kind: string, payload: unknown): string | undefined => AUDIT_SENTENCES[kind]?.(payload as never, undefined as never);
  expect(say("keep_awake_set", { choice: "hour" })).toBe("You set the Mac to stay awake for 1 hour.");
  expect(say("keep_awake_set", { on_battery: "low" })).toBe("You set keep awake to keep going on battery until it is low.");
  expect(say("keep_awake_ended", { choice: "until", why: "app_gone", back_to: "run" })).toBe("Keep awake ended: Studio was closed. It is back to while a run is working.");
  expect(say("power_stretch_started", { percent: 35, runs: [], keep_awake: true })).toBe("The Mac was unplugged while keep awake was on, with the battery at 35%.");
});

describe("D197's effort sentence", () => {
  const at = (payload: unknown): string => auditSentence("session_effort", payload, refs({ sessionId: 7 }));

  it("says the level a session started with", () => {
    expect(at({ saved: "low", sent: "low", model: "claude-sonnet-5-5", reason: null, checked: true })).toBe("Session 7 was started at low effort on claude-sonnet-5-5.");
  });

  it("doesn't claim a level it could not check", () => {
    for (const payload of [{ saved: "high", sent: "high", model: "claude-haiku-4-5", reason: null, checked: false }, { sent: "high", model: "claude-haiku-4-5" }])
      expect(at(payload)).toBe("Session 7 asked for high effort on claude-haiku-4-5; Studio could not check that it takes one.");
  });

  it("says why a saved level was not used, each reason in words", () => {
    const unused = (reason: string | null): string => at({ saved: "xhigh", sent: null, model: "claude-haiku-4-5", reason, checked: true });
    const lead = "Session 7 ran at its model's default effort: the saved effort, xhigh, was not used because ";
    expect(unused("model_takes_none")).toBe(`${lead}claude-haiku-4-5 takes no effort level.`);
    expect(unused("level_not_offered")).toBe(`${lead}claude-haiku-4-5 doesn't offer it.`);
    expect(unused("not_a_level")).toBe(`${lead}it is not an effort level.`);
    expect(unused(null)).toBe(`${lead}the reason was not recorded.`);
  });
});

it("D235: the fence's switch, a session without it, and what it stopped, read as what happened", () => {
  const say = (kind: string, payload: unknown): string => auditSentence(kind, payload, refs({ sessionId: 7 }));
  expect(say("fence_set", { sessions: "off" })).toBe("The fence around Studio's saved keys was turned off.");
  expect(say("session_unfenced", { reason: "loomwright_run" })).toContain("Loomwright runs are not fenced yet");
  expect(say("session_unfenced", { reason: "older_work" })).toContain("work from while the fence was turned off");
  expect(say("session_unfenced", { reason: "loomwright_run", noted: true })).toContain("was only watched");
  expect(say("session_fence_noted", { noted: [{ program: "git", what: "tried to change git's hooks or settings: /w/.git/config" }], more: 2 })).toMatch(/^The fence would have stopped .* in 3 things: git tried .*\. Nothing was refused\.$/);
  expect(say("session_fence_refused", { refused: [{ program: "cat", what: "tried to read a file" }, {}] })).toMatch(/^The fence stopped .*: cat tried to read a file, and 1 more\.$/);
});

it("D240: a failure the owner was shown can be found later, an email's reason too, and a lane whose stop failed never reads as stopped", () => {
  expect(auditSentence("app_failure", { action: "Retire a run", happened: "unknown", code: "timeout", request: "POST /automate/paused-runs/:run_id/retire" }, refs())).toBe("“Retire a run” failed in the app; Studio can't tell if it was done. The error: timeout, POST /automate/paused-runs/:run_id/retire.");
  expect(auditSentence("app_failure", { action: "Allow a card", happened: "no", code: "busy", status: 409 }, refs())).toBe("“Allow a card” failed in the app; nothing was done. The error: busy, status 409.");
  expect(auditSentence("email_send_settled", { approval_id: 12, outcome: "refused", reason: { case: "sign_in", http_status: 403 } }, refs())).toBe("Email, card #12: Gmail did not send the email. The error: sign in, status 403.");
  const stop = (extra: object): string => auditSentence("lane_stop", { parent_run_id: "r1", why: "stop_all", lanes: [{ lane: "L1", outcome: "removed" }], ...extra }, refs());
  expect(stop({})).toMatch(/^The kernel stopped the lanes/);
  expect(stop({ lanes: [{ lane: "L1", outcome: "failed" }] })).toMatch(/^The kernel tried to stop the lanes/);
  expect(stop({ lanes: [], error: "the lane table cannot be read" })).toMatch(/^The kernel tried to stop the lanes/);
});

it("D311: a stop tried again says which try it was, and one that gave up names the lanes left", () => {
  const p = { parent_run_id: "r1", why: "owner_stop", lanes: [{ lane: "L2", outcome: "term_sent" }] };
  expect(auditSentence("lane_stop", { ...p, try: 1 }, refs())).not.toContain("try 1");
  expect(auditSentence("lane_stop", { ...p, try: 3 }, refs())).toMatch(/^The kernel tried to stop .* \(try 3\)\.$/);
  expect(auditSentence("lane_stop", { ...p, lanes: [{ lane: "L1", outcome: "stopped" }, { lane: "L2", outcome: "started_again" }], try: 2 }, refs())).toBe("The kernel stopped the lanes of run r1 (owner_stop): L1 stopped, L2 was started again after the stop and left running (try 2).");
  expect(auditSentence("lane_stop_gave_up", { parent_run_id: "r1", tries: 5, left: ["L2"] }, refs())).toBe("The kernel tried 5 times to stop the lanes of run r1 and could not confirm that L2 stopped, so it told you.");
  expect(auditSentence("lane_stop_gave_up", { parent_run_id: "r1", tries: 5, left: [] }, refs())).toContain("that every lane stopped");
});

it("D240: stop_all_completed names what could not be confirmed stopped", () => {
  const said = (payload: object): string => auditSentence("stop_all_completed", payload, refs());
  expect(said({ sessions: [{ id: 1, status: "stopped" }] })).toBe("Stop all finished for 1 session.");
  expect(said({ sessions: [], lanes: [{ parent_run_id: "r1", lanes: [{ lane: "L2", outcome: "failed", detail: "" }] }] })).toBe("Stop all finished for 0 sessions, but the kernel couldn't confirm that lane L2 of run r1 stopped.");
});

it("D230: says that a browser task started and how it ended, with counts only", () => {
  expect(auditSentence("browser_task_started", { id: 1, agent: "mason" }, refs())).toBe("Mason started a task in Studio's browser.");
  expect(auditSentence("browser_task_ended", { id: 1, status: "done", outcome: "reported", pages: 1, tokens: 12_345 }, refs())).toBe("A task in Studio's browser finished with a report, after 1 page and 12,345 tokens.");
  expect(auditSentence("browser_task_ended", { id: 1, status: "failed", outcome: "token_limit", pages: 3, tokens: 900 }, refs())).toBe("A task in Studio's browser ended without a report (token limit), after 3 pages and 900 tokens.");
  expect(auditSentence("browser_task_ended", {}, refs())).toBe("A task in Studio's browser ended without a report.");
});

it("D273: says when Studio stopped requests in a row, and why a question in another chat was refused", () => {
  expect(auditSentence("agent_chain_stopped", { agent: "mason", limit: 20, own: false }, refs())).toBe("Studio stopped Mason: 20 requests between agents in a row, with no word from you.");
  expect(auditSentence("agent_chain_stopped", { agent: "mason", limit: 1, own: true }, refs())).toBe("Studio stopped Mason: 1 request between agents in a row, the most you allow, with no word from you.");
  expect(auditSentence("agent_chain_stopped", {}, refs())).toBe("Studio stopped an agent: too many requests between agents in a row, with no word from you.");
  expect(auditSentence("agent_message_queued", { from: "mason", to: "wright", depth: 1, queue_id: 3, chat: 7 }, refs())).toBe("Mason sent a message to wright, in a chat it already has.");
  expect(auditSentence("agent_message_refused", { from: "mason", to: "wright", depth: 1, reason: "still_open" }, refs())).toBe("Mason's message to wright was refused: its last question there has no answer yet.");
  expect(auditSentence("agent_message_refused", { from: "mason", to: "wright", depth: 1, reason: "agent_off" }, refs())).toContain("was refused: agent off");
});

it("D268: says that an answer started a new conversation, and why when the payload tells", () => {
  const said = (payload: object): string => auditSentence("answer_new_conversation", payload, refs());
  expect(said({ from: "mason", message_id: 4, why: "chat_not_continued" })).toBe("Mason's answer started a new conversation: the chat that asked is too long to read again.");
  expect(said({ from: "mason", message_id: 4, why: "playbook_asked", playbook: "nightly" })).toBe("Mason's answer started a new conversation: it was asked by a run of the playbook nightly, not in a chat.");
  expect(said({ from: "mason", message_id: 4, why: "playbook_asked" })).toBe("Mason's answer started a new conversation: it was asked by a run of a playbook, not in a chat.");
  expect(said({ from: "mason", message_id: 4, why: "not_a_chat" })).toBe("Mason's answer started a new conversation: it was not asked in a chat.");
  expect(said({})).toBe("An agent's answer started a new conversation.");
});

it("D327: says what happened at a token limit", () => {
  expect(auditSentence("token_limit_told", { name: "Mason", limit: 50_000 }, refs())).toBe("Mason reached its number of 50,000 tokens. You were told, and the work went on.");
  expect(auditSentence("token_limit_stopped", { name: "Mason", counted_tokens: 250_000 }, refs())).toBe("Mason used 250,000 tokens, five times its number, and waits for your answer.");
  const closed = (outcome: string): string => auditSentence("token_limit_stop_closed", { name: "Mason", outcome }, refs());
  expect(["went_on", "ended", "changed", "over"].map(closed)).toEqual(["you let it go on", "you stopped it", "you changed the limit", "the task was over"].map((w) => `Mason no longer waits at five times its number: ${w}.`));
  expect(auditSentence("token_limit_let_on", { name: "Mason" }, refs())).toBe("You let Mason start again today, past its number.");
  expect(auditSentence("token_limit_choice_set", { name: "Mason", choice: "tell" }, refs())).toBe("You chose what Mason does at its number of tokens: tell you and go on.");
  expect(auditSentence("token_limit_choice_set", { name: "Mason", choice: "wait" }, refs())).toContain("finish, then wait.");
  for (const kind of ["token_limit_told", "token_limit_stopped", "token_limit_stop_closed", "token_limit_let_on", "token_limit_choice_set"]) expect(auditSentence(kind, {}, refs())).not.toMatch(/undefined|null/);
});
