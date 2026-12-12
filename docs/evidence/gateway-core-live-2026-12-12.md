# Live check: the messaging gateway's core, D77 build 2 (2026-12-12)

Branch `feat/gateway-core`. This branch's kernel (`kernel/dist`, built in the worktree with `npm run build`) was
started **in-process** with `startKernel` against a scratch data dir under the OS temp dir, removed afterwards. The
in-memory `FakeAdapter` was the one channel, passed through the new `KernelDeps.gatewayAdapters` seam. The kernel's
own event loop ran the gateway's due work on its 1-second tick; the script never calls `runGatewayPass`.

Not used: the live kernel (pid running from `~/.loomwright-studio/app`, untouched), `~/studio-work/`, the live store,
any model or network beyond the kernel's own `127.0.0.1` API. Desktop notifications were stubbed to a no-op exec.

## What was driven

1. **A held approval through the real tool path:** the kernel's own `kernel_approval_request` handler, taken from
   `kernel.contributions.tools`, ran against a `sessions` row. No SDK session ran, because a model call is not what
   is under test.
2. **Remote mode off:** the loop sent nothing.
3. **Remote mode on**, through the owner API (`POST /gateway/remote`). The card went out on the next tick:
   - its text and buttons carry no approval id;
   - its button data is `g1:<nonce>:<i>`.
4. **A stranger's press** was refused, and the card stayed pending.
5. **The owner's two taps:**
   - the first tap (pick) left the approval pending;
   - the second tap (Send) decided it through `decideApproval`, with `by: owner` and `client: fake`;
   - the channel's message was edited to say who answered and where;
   - the owner API's `GET /approvals` shows it approved;
   - pressing the old button afterwards answers "Already answered".
6. **A run question:** the `owner_question` card that the session manager holds for `AskUserQuestion`, with the same
   `questionPayload` / `questionAction` and source `rail` (`sessions/manager.ts:3174`).
   - It offered Other, because no `other_refused` was set.
   - The two taps recorded the answer on `approval_decided`.
7. **Typed text decides nothing:** the owner typing "Allow once" got the fixed reply, and the card stayed pending.
8. **Answered in Studio:** a third card denied through the owner API (`POST /approvals/3/deny`) was edited on the
   channel to "by you in Studio".
9. **`/back` from the channel** turned Remote mode off.

The run found one bug, and it was fixed before this evidence was recorded.
- **What it was:** a question card's title read "Question: Question: Base", because `questionAction` already
  starts with "Question:".
- **The fix:** `cards.ts` now prefixes only when the action lacks it.
- **The pin:** `gateway.test.ts`, the one-question card test.

## Output

```
kernel started in-process: data dir <scratch>/data, API on 127.0.0.1:<port>
contributors: loomwright, notifications, triggers, approvals, brain, playbooks, agents, console, integrations, gui, gateway, automate
channel 'fake' paired to the owner (user 4242, private chat)

1. A held approval through the real kernel_approval_request handler: #1 pending
   Remote mode off, 2.5 s of loop ticks: 0 messages sent (outbound only through Remote mode or the timer)

2. POST /gateway/remote {on:true} -> 200, remote=true
   the loop sent the card:
    | [Studio] Approval: Push feat/gateway-live to origin
    | From: wright, session 1 in <scratch>
    | 
    | What you would approve:
    | {
    |   "branch": "feat/gateway-live",
    |   "repo": "owner/sandbox"
    | }
    | 
    | Pick an answer, then confirm it.
    | 
    | Open in Studio: loomwright-studio://approvals
    buttons: ["Allow once","Deny"]
   approval id in the message text or button data: no
   button data: ["g1:XBxlSC7knyKmXxOTIGYAfA:0","g1:XBxlSC7knyKmXxOTIGYAfA:1"]

3. A stranger presses Allow once -> gateway_inbound_refused {"channel":"fake","reason":"not_owner","kind":"press"}; approval still pending

4. The owner taps Allow once (tap 1): the card now reads
    | [Studio] Approval: Push feat/gateway-live to origin
    | From: wright, session 1 in <scratch>
    | 
    | What you would approve:
    | {
    |   "branch": "feat/gateway-live",
    |   "repo": "owner/sandbox"
    | }
    | 
    | You picked: Allow once. Send it?
    | 
    | Open in Studio: loomwright-studio://approvals
    buttons: ["Send","Back"]
   approval still pending
   tap 2 (Send): approval #1 is approved; approval_decided {"id":1,"decision":"once","by":"owner","client":"fake","action":"Push feat/gateway-live to origin"}
   the message was edited to:
    | [Studio] Approval: Push feat/gateway-live to origin
    | 
    | Answered: allowed once, by you in fake at 19:05.
    buttons: []
   GET /approvals shows #1: "approved"
   pressing the old Allow once again -> "Already answered. Answered: allowed once, by you in fake at 19:05."

5. A run question held as approval #2 (Question: Base); the loop sent:
    | [Studio] Question: Base
    | From: wright, session 1 in <scratch>
    | 
    | Base
    | Which base branch should the fix target?
    | 1. main — The default branch
    | 2. release/1.2 — The maintenance branch
    | 
    | Open in Studio: loomwright-studio://approvals
    buttons: ["main","release/1.2","Other…","Decline"]
   tap 1 (release/1.2):
    | [Studio] Question: Base
    | From: wright, session 1 in <scratch>
    | 
    | Base
    | Which base branch should the fix target?
    | 1. main — The default branch
    | 2. release/1.2 — The maintenance branch
    | 
    | Your answer: release/1.2
    | Send it?
    | 
    | Open in Studio: loomwright-studio://approvals
    buttons: ["Send","Add a note","Back"]
   tap 2 (Send): #2 is approved
   approval_decided: {"id":2,"decision":"once","by":"owner","client":"fake","action":"Question: Base","answers":{"Which base branch should the fix target?":"release/1.2"}}
   edited to:
    | [Studio] Question: Base
    | 
    | Answered: release/1.2, by you in fake at 19:05.
    buttons: []

6. Third card #3 sent. The owner types "Allow once" -> reply "Messages to Wright from here arrive in a later build: for now, use Chat in Studio. Nothing was decided: only a card's own buttons answer a card."; #3 still pending
   POST /approvals/3/deny (Studio) -> 200 denied
   the channel's message was edited to:
    | [Studio] Approval: Delete branch old/experiment
    | 
    | Answered: denied, by you in Studio at 19:05.
    buttons: []

7. The owner sends /back -> gateway_remote_mode_set {"on":false,"via":"fake"}
   ledger rows (gateway_messages):
     {"decision_ref":"approval:1","channel":"fake","role":"card","state":"answered_here","nonce_len":22}
     {"decision_ref":"approval:2","channel":"fake","role":"q:0","state":"answered_here","nonce_len":22}
     {"decision_ref":"approval:3","channel":"fake","role":"card","state":"answered_elsewhere","nonce_len":22}
   inbound rows: 8, confirmed updates: 8
   due_work_failed events from the gateway: 0
   messagesOf approval:1: answered_here

kernel stopped; scratch dir removed
```

## The script

Run from `kernel/` after `npm run build`: `node gateway-live.mjs "$PWD/dist"`.

As run, the script imported `FakeAdapter` from `gateway/index.js`. A later commit dropped that re-export so the feature's
entry point ships no test fixture; to re-run it, import `FakeAdapter` from `${DIST}/gateway/fake-adapter.js` instead.

```js
// D77 build 2 live check: this branch's kernel (kernel/dist, built from the worktree) started in-process with
// startKernel against a scratch data dir, the in-memory fake adapter as the one channel, and the kernel's own
// loop driving the gateway (no runGatewayPass call here). No model, no network beyond 127.0.0.1.
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIST = process.argv[2];
const { startKernel } = await import(`${DIST}/kernel.js`);
const { FakeAdapter, pinChannel, messagesOf } = await import(`${DIST}/gateway/index.js`);
const { requestApproval, getApproval } = await import(`${DIST}/approvals/store.js`);
const { questionPayload, questionAction } = await import(`${DIST}/sessions/owner-question.js`);
const { SHIPPED_CONTRIBUTIONS } = await import(`${DIST}/features/index.js`);
const { notificationsContribution } = await import(`${DIST}/notifications/index.js`);
const { createDeliveryDueWork } = await import(`${DIST}/notifications/deliver.js`);
const { API_TOKEN_KEYCHAIN_SERVICE } = await import(`${DIST}/api/token.js`);

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

const tmp = mkdtempSync(join(tmpdir(), "studio-gateway-live-"));
const dataDir = join(tmp, "data");
mkdirSync(join(dataDir, "config"), { recursive: true });
const OWNER = { userId: "4242", chatId: "4242", chatType: "private" };
const STRANGER = { userId: "999", chatId: "999", chatType: "private" };
const fake = new FakeAdapter("fake");
const items = new Map();
// No desktop notification from this check: the notifier's delivery runs against a no-op exec (as the tests do).
const exec = async () => ({ status: 0, signal: null, timedOut: false, stdout: "", stderr: "" });
const contributions = SHIPPED_CONTRIBUTIONS.map((c) => (c === notificationsContribution ? { ...c, dueWork: [createDeliveryDueWork({ platform: "linux", exec })] } : c));

const kernel = await startKernel(
  { dataDir, env: { PATH: "/usr/bin:/bin" }, sessions: { installedPluginsPath: join(tmp, "none.json"), stopGraceMs: 10 }, contributions },
  {
    keychain: { read: (s) => items.get(s) },
    keychainWriter: { add: (s, _a, secret) => items.set(s, secret) },
    selectAuthProvider: async () => ({ id: "stub-provider", account: "owner@example.test", buildEnv: () => ({ PATH: "/usr/bin" }), health: () => ({ status: "ok" }) }),
    availableProviderIds: async () => ["api-key"],
    gatewayAdapters: [fake],
  },
);
const store = kernel.store;
const token = items.get(API_TOKEN_KEYCHAIN_SERVICE);
async function api(method, path, body) {
  const res = await fetch(`http://127.0.0.1:${kernel.api.port}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const show = (m) => `${m.message.text.split("\n").map((l) => `    | ${l}`).join("\n")}\n    buttons: ${JSON.stringify(m.message.buttons.flat().map((b) => b.label))}`;
const events = (kind) => store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind).map((p) => JSON.parse(p));
const press = (from, needle, label) => {
  const m = fake.find(needle);
  if (m === undefined) throw new Error(`no message shows ${needle}`);
  fake.press(from, m.ref, label);
};

try {
  log(`kernel started in-process: data dir ${dataDir.replace(tmp, "<scratch>")}, API on 127.0.0.1:${kernel.api.port}`);
  log(`contributors: ${kernel.contributions.contributors.join(", ")}`);
  pinChannel(store, { channel: "fake", kind: "fake", userId: OWNER.userId, chatId: OWNER.chatId }, new Date());
  log(`channel 'fake' paired to the owner (user 4242, private chat)`);

  // A session row for the agent whose tool call asks (the kernel's own tool handler; no SDK session runs).
  const sessionId = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('wright', 'running', ?)").run(tmp).lastInsertRowid);
  const tool = kernel.contributions.tools.find((t) => t.name === "kernel_approval_request");
  const ctx = { store, sessions: { stopSession: async () => "stopped", getSession: (id) => kernel.sessions.getSession?.(id) ?? store.prepare("SELECT * FROM sessions WHERE id = ?").get(id) }, sessionId, now: () => new Date(), stepKey: (k) => `kernel_approval_request:session-${sessionId}:${k}` };
  const held = tool.handler({ action: "Push feat/gateway-live to origin", payload: { repo: "owner/sandbox", branch: "feat/gateway-live" }, idempotency_key: "live-1" }, ctx);
  log(`\n1. A held approval through the real kernel_approval_request handler: #${held.id} ${held.status}`);

  // Remote mode off: nothing goes out.
  await sleep(2500);
  log(`   Remote mode off, 2.5 s of loop ticks: ${fake.messages.length} messages sent (outbound only through Remote mode or the timer)`);

  const on = await api("POST", "/gateway/remote", { on: true });
  log(`\n2. POST /gateway/remote {on:true} -> ${on.status}, remote=${on.body.settings?.remote}`);
  const card1 = await until("the held approval's card", () => fake.find("Push feat/gateway-live"));
  log(`   the loop sent the card:\n${show(card1)}`);
  log(`   approval id in the message text or button data: ${card1.message.text.includes(`#${held.id}`) || JSON.stringify(card1.message.buttons).includes(`:${held.id}:`) ? "YES (bad)" : "no"}`);
  const firstData = card1.message.buttons.flat().map((b) => b.data);
  log(`   button data: ${JSON.stringify(firstData)}`);

  // Probe: a stranger presses Allow once.
  press(STRANGER, "Push feat/gateway-live", "Allow once");
  await until("the stranger's refusal", () => events("gateway_inbound_refused").length >= 1);
  log(`\n3. A stranger presses Allow once -> gateway_inbound_refused ${JSON.stringify(events("gateway_inbound_refused").at(-1))}; approval still ${getApproval(store, held.id).status}`);

  // Two taps: pick, then Send.
  press(OWNER, "Push feat/gateway-live", "Allow once");
  const confirm = await until("the Send step", () => { const m = fake.find("Push feat/gateway-live"); return m && m.message.buttons.flat().some((b) => b.label.startsWith("Send")) ? m : undefined; });
  log(`\n4. The owner taps Allow once (tap 1): the card now reads\n${show(confirm)}\n   approval still ${getApproval(store, held.id).status}`);
  press(OWNER, "Push feat/gateway-live", confirm.message.buttons.flat().find((b) => b.label.startsWith("Send")).label);
  await until("the decision", () => getApproval(store, held.id).status !== "pending");
  const closed1 = await until("the closing edit", () => { const m = fake.messages.find((x) => x.ref === card1.ref); return m && m.message.buttons.length === 0 ? m : undefined; });
  log(`   tap 2 (Send): approval #${held.id} is ${getApproval(store, held.id).status}; approval_decided ${JSON.stringify(events("approval_decided").at(-1))}`);
  log(`   the message was edited to:\n${show(closed1)}`);
  const view1 = await api("GET", "/approvals?all=1");
  log(`   GET /approvals shows #${held.id}: ${JSON.stringify((view1.body.approvals ?? []).find((a) => a.id === held.id)?.status)}`);

  // A stale button after the decision.
  fake.pressData(OWNER, firstData[0]);
  await until("the stale ack", () => fake.acks.some((a) => /^Already answered/.test(a.text ?? "")));
  log(`   pressing the old Allow once again -> "${fake.acks.filter((a) => /^Already answered/.test(a.text ?? "")).at(-1).text}"`);

  // 5. A run question (the owner_question card the session manager holds for AskUserQuestion: same payload and action).
  const questions = [{ question: "Which base branch should the fix target?", header: "Base", multiSelect: false, options: [{ label: "main", description: "The default branch" }, { label: "release/1.2", description: "The maintenance branch" }] }];
  const q = requestApproval(store, { agent: "wright", sessionId, action: questionAction(questions), payload: questionPayload(questions), source: "rail" }, new Date());
  const qm = await until("the question card", () => fake.find("Which base branch"));
  log(`\n5. A run question held as approval #${q.id} (${q.action}); the loop sent:\n${show(qm)}`);
  press(OWNER, "Which base branch", "release/1.2");
  const qs = await until("the question's Send", () => { const m = fake.find("Which base branch"); return m && m.message.buttons.flat().some((b) => b.label.startsWith("Send")) ? m : undefined; });
  log(`   tap 1 (release/1.2):\n${show(qs)}`);
  press(OWNER, "Which base branch", qs.message.buttons.flat().find((b) => b.label.startsWith("Send")).label);
  await until("the question's answer", () => getApproval(store, q.id).status !== "pending");
  const qrow = getApproval(store, q.id);
  log(`   tap 2 (Send): #${q.id} is ${qrow.status}`);
  log(`   approval_decided: ${JSON.stringify(events("approval_decided").at(-1))}`);
  const qclosed = await until("the question's closing edit", () => { const m = fake.messages.find((x) => x.ref === qm.ref); return m && m.message.buttons.length === 0 ? m : undefined; });
  log(`   edited to:\n${show(qclosed)}`);

  // 6. Typed text never decides; a card answered in Studio edits the channel's message.
  const other = tool.handler({ action: "Delete branch old/experiment", payload: { branch: "old/experiment" }, idempotency_key: "live-2" }, ctx);
  const om = await until("the third card", () => fake.find("Delete branch old/experiment"));
  fake.type(OWNER, "Allow once");
  await until("the owner text event", () => events("gateway_owner_text").length >= 1);
  log(`\n6. Third card #${other.id} sent. The owner types "Allow once" -> reply "${fake.messages.at(-1).message.text}"; #${other.id} still ${getApproval(store, other.id).status}`);
  const deny = await api("POST", `/approvals/${other.id}/deny`, {});
  log(`   POST /approvals/${other.id}/deny (Studio) -> ${deny.status} ${deny.body.approval?.status}`);
  const oclosed = await until("the cross-client edit", () => { const m = fake.messages.find((x) => x.ref === om.ref); return m && m.message.buttons.length === 0 ? m : undefined; });
  log(`   the channel's message was edited to:\n${show(oclosed)}`);

  // 7. /back from the phone, and the ledger.
  fake.type(OWNER, "/back");
  await until("remote off", () => events("gateway_remote_mode_set").length >= 2);
  log(`\n7. The owner sends /back -> gateway_remote_mode_set ${JSON.stringify(events("gateway_remote_mode_set").at(-1))}`);
  const ledger = store.prepare("SELECT decision_ref, channel, role, state, length(nonce) AS nonce_len FROM gateway_messages ORDER BY id").all();
  log(`   ledger rows (gateway_messages):`);
  for (const r of ledger) log(`     ${JSON.stringify(r)}`);
  log(`   inbound rows: ${store.prepare("SELECT count(*) FROM gateway_inbound").pluck().get()}, confirmed updates: ${fake.confirmed.length}`);
  log(`   due_work_failed events from the gateway: ${events("due_work_failed").filter((e) => e.contributor === "gateway").length}`);
  log(`   messagesOf approval:${held.id}: ${messagesOf(store, `approval:${held.id}`).map((m) => m.state).join(", ")}`);
} finally {
  await kernel.stop();
  rmSync(tmp, { recursive: true, force: true });
  log(`\nkernel stopped; scratch dir removed`);
}
```
