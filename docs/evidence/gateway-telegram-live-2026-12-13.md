# Live check: the Telegram adapter, D77 build 3 (2026-12-13)

Branch `claude/gateway-telegram-7e5772` at `afa7a2c8` (origin/main merged in). It was run through the product path
this build adds: the owner pasted a real BotFather token into Studio's own **Integrations > Telegram** pane, paired
their phone from it, and answered every card on the phone. No token was in a file, in chat or in a terminal.

How it ran:

- **The kernel:** this branch's `kernel/dist` was started **in-process** with `startKernel`, against a scratch data
  dir under the OS temp dir that was removed afterwards. The real `TelegramAdapter` was its one channel, on the real
  Bot API (bot `@LoomWrightBot`), with its own default Keychain: the macOS `security` CLI, item
  `loomwright-studio-gateway-telegram`, the path the shipped kernel uses.
- **The app:** this branch's `app/` was built in the worktree and opened unpackaged (`electron app
  --user-data-dir=<scratch>`) with `STUDIO_DATA_DIR` set to that data dir, beside the installed app, which was not
  touched. The kernel's API token reached it through the app's unpackaged fixture-token seam, so the real Keychain's
  API item was never read or written.
- **What the script did:** it read the kernel's events and recorded the Bot API calls (method, status, params; never
  the URL, so never the token). It held four decisions through the kernel's own paths: the `kernel_approval_request`
  tool handler and `requestApproval` with `questionPayload`. Each card's text told the owner what to tap.
- **Not used:** the live kernel and the live store, `~/studio-work/`, and any model.

## What was driven, and what it showed

1. **Token, from the pane.** Save called `POST /gateway/telegram/token`:
   - `getMe` answered 200 for `@LoomWrightBot`, and `gateway_token_set` was recorded with the channel only;
   - the Keychain item held `<digits>.<secret>`, with the colon encoded as `WRITE_ARG` requires;
   - the secret was in no event, and (checked at the end) in no file under the data dir or the app's user data.
2. **Pairing, from the pane.** Pair started a 10-minute code:
   - `gateway_pairing_started` carries the expiry only, not the code;
   - the owner opened the link and pressed Start, which pinned one account in a private chat (user == chat), status
     `connected`.
3. **Remote mode off:** a held approval sent nothing.
4. **`/away` from the phone** turned Remote mode on (`via: telegram`), and the card went out:
   - it was sent with no `parse_mode` and no entities, so `<b>`, `*…*`, a markdown link and `@nobody` in the payload
     arrived as literal text;
   - neither its text nor its buttons carry the approval id; the button data is `g1:<nonce>:<i>`.
5. **Two taps:**
   - Allow once turned the buttons into Send and Back;
   - Send decided it through `decideApproval` with `by: owner`, `client: telegram`;
   - the message was edited to "Answered: allowed once, by you in telegram at 20:23." with no buttons;
   - the press answers were "" and then "Sent.".
6. **A run question with a note:**
   - the buttons were main, release/1.2, Other… and Decline (a rail question offers Other);
   - Add a note sent a force-reply prompt;
   - the owner's reply filled the draft only, and Send recorded the answer `main` with the note "Rebase first".
7. **A lane scope hold** (`source: lane-question`, `tool_use_id: scope_hold`):
   - it offered Release, Serialize and Decline, with no Other… (D85);
   - Release showed Send and Back, with no Add a note;
   - Back restored the choices, and the hold stayed pending.
8. **Typed text decides nothing:**
   - the owner typed "approve" under the fourth card, which stayed pending;
   - it was then denied in Studio (`POST /approvals/4/deny`, 200);
   - the Telegram message was edited to "Answered: denied, by you in Studio at 20:28.".
9. **`/back` from the phone** turned Remote mode off.
10. **Unpair, from the pane:**
    - it recorded `gateway_channel_unpaired` with `was_paired: true`;
    - the owner's "hello" afterwards was refused as `not_paired`, and nothing was sent to the chat.
11. **Disconnect, from the pane:** it recorded `gateway_token_deleted`, and the Keychain item was gone. The script
    also deletes it on a failed run.

Totals:

- **Ledger:** every row ended `answered_here` or `answered_elsewhere`, each with a 22-character nonce.
- **Inbound:** 15 handled, 1 paired, 2 refused.
- **Failures:** no `due_work_failed` from the gateway and no `gateway_send_failed`.

Two lines of the output say "reply sent: undefined" and show a card under "Typed approve -> reply". In both places the
script read the wire in the same moment the update was handled. The reply is a separate effect that runs after the
step commits, so it had not been sent yet. The totals bear that out: 9 `sendMessage` calls, all 200. Four were the cards and one
was the note prompt. The other four were the replies: "Paired", the `/away` and `/back` confirmations, and the fixed
answer to the typed text.

## Found and fixed

- **The pane read "no token" for up to 50 seconds after Save.**
  - Why: the poll state changed only when `getUpdates` answered, and the first long poll waits up to 50 s.
  - Fix: it now reads `polling` as soon as a token is in hand.
  - Pinned by `gateway-telegram.test.ts`: "once a token is saved the state leaves no_token…".
- **8 `editMessageText` calls answered 400.**
  - The run did not record Telegram's description for them, so which edit Telegram refused is not shown here.
  - Their count and spacing fit the core's closing retry: a failed closing edit was tried again once a minute, for as
    long as the kernel ran, and a 400 never passes on retry.
  - The likeliest row is the note prompt. It is the one message sent with a force-reply markup and later closed with
    an inline keyboard, which the test fake accepts.
  - Fix, whatever the edit was: the adapter now turns a 400 on an edit into `EditRefusedError`. The core then closes
    that message and records `gateway_edit_refused` with Telegram's own reason, instead of retrying forever. Network
    failures, 429 and 5xx are still retried.
  - Pinned by `gateway-telegram.test.ts`: "an edit Telegram refuses for good is not tried again". Its two tests cover
    a deleted message, refused once, and a network failure, retried.
  - **Still open:** the next live run's `gateway_edit_refused` event will name the edit and the reason
    (`docs/OPEN_QUESTIONS.md`).

## Output

The scratch dir's path is shown as `<scratch>`. The app's own log lines (its tray reads after the kernel stopped)
are left out.

```
kernel started in-process: data dir <scratch>/data, API on 127.0.0.1:<port>
contributors: loomwright, notifications, triggers, approvals, brain, playbooks, agents, console, integrations, gui, gateway, automate
app started: pid 41729, data dir <scratch>/data, user data <scratch>/app-user-data

>>> OWNER, PLEASE: STEP 2: in the new Loomwright Studio window, Integrations > Telegram: paste the token, Save, press Pair, open the pairing link and press Start

1. gateway_token_set {"channel":"telegram"}
   real Keychain item loomwright-studio-gateway-telegram: present, stored as <digits>.<secret> (colon encoded: true)
   getMe on the wire: 200 @LoomWrightBot
   refused saves before it: none recorded as set; the secret in the store: no

2. gateway_pairing_started {"channel":"telegram","expires_at":"2026-12-13T14:59:54.751Z"} (no 22-char code in it: true)
   paired: user == chat (a private chat), status connected; gateway_channel_paired {"channel":"telegram","kind":"telegram","text_mode":"full"}
   reply sent: undefined…

3. Approval #1 held with Remote mode off; 3 s of loop ticks sent 0 card messages

>>> OWNER, PLEASE: STEP 3: on the phone send /away to the bot, then do what each card says

4. /away -> gateway_remote_mode_set {"on":true,"via":"telegram"}
   the loop sent:
    | [Studio] Approval: Push feat/telegram-live to origin (live check: tap Allow once, then Send)
    | From: wright, session 1 in <scratch>
    | 
    | What you would approve:
    | {
    |   "branch": "feat/telegram-live",
    |   "note": "<b>not bold</b> *not italic* [a link](https://example.com) @nobody",
    |   "repo": "owner/sandbox"
    | }
    | 
    | Pick an answer, then confirm it.
    | 
    | Open in Studio: loomwright-studio://approvals
    buttons: ["Allow once","Deny"]
    parse_mode: none, entities: none
   approval id in text or buttons: no; button data ["g1:46cLYl5yIcWCTeTAEq8lmA:0","g1:46cLYl5yIcWCTeTAEq8lmA:1"]

5. #1 is approved; approval_decided {"id":1,"decision":"once","by":"owner","client":"telegram","action":"Push feat/telegram-live to origin (live check: tap Allow once, then Send)"}
   edit 200: "Open in Studio: loomwright-studio://approvals" buttons ["Send","Back"]
   edit 200: "Answered: allowed once, by you in telegram at 20:23." buttons []
   answerCallbackQuery texts: ["","Sent."]

6. Run question #2; sent:
    | [Studio] Question: Base
    | From: wright, session 1 in <scratch>
    | 
    | Base
    | Which base branch should the live fix target? (Live check: tap main, then Add a note, reply to the prompt with: rebase first, then tap Send)
    | 1. main — The default branch
    | 2. release/1.2 — The maintenance branch
    | 
    | Open in Studio: loomwright-studio://approvals
    buttons: ["main","release/1.2","Other…","Decline"]
    parse_mode: none, entities: none
   the note prompt:
    | [Studio] Question: Base
    | Type your note for "Base" as a reply to this message, up to 2,000 characters. Nothing is sent until you press Send.
    buttons: [] (force_reply)
    parse_mode: none, entities: none
   #2 is approved; approval_decided {"id":2,"decision":"once","by":"owner","client":"telegram","action":"Question: Base","answers":{"Which base branch should the live fix target? (Live check: tap main, then Add a note, reply to the prompt with: rebase first, then tap Send)":"main"},"notes":{"Which base branch should the live fix target? (Live check: tap main, then Add a note, reply to the prompt with: rebase first, then tap Send)":"Rebase first"}}

7. Scope hold (lane card) #3; sent:
    | [Studio] Question: Lane L1 asks: Scope
    | From: wright, run automate-2026-12-13-000001, lane L1
    | 
    | Scope
    | Lane L1 is held before it writes code. What now? (Live check: tap Release, check there is no Add a note, then tap Back. Do not tap Send)
    | 1. Release — Let it write
    | 2. Serialize — Wait for the other lane
    | 
    | Open in Studio: loomwright-studio://approvals
    buttons: ["Release","Serialize","Decline"]
    parse_mode: none, entities: none
   Other… offered: no
   edit: buttons ["Send","Back"]
   edit: buttons ["Release","Serialize","Decline"]
   #3 still pending

8. Typed "approve" -> reply "[Studio] Approval: Delete branch old/telegram-experiment (live check: do not tap; type the message: approve)\nFrom: wright, session 1 in <scratch>\n\nWhat you would approve:\n{\n  \"branch\": \"old/telegram-experiment\"\n}\n\nPick an answer, then confirm it.\n\nOpen in Studio: loomwright-studio://approvals"; #4 still pending
   POST /approvals/4/deny (Studio) -> 200 denied
   Telegram message edited to "Answered: denied, by you in Studio at 20:28.", status 200

>>> OWNER, PLEASE: STEP 4: send /back to the bot; then in the Studio window press Unpair, send hello to the bot (Studio should not answer), then press Disconnect

9. /back -> {"on":false,"via":"telegram"}
   the scope hold #3, released then backed out, is still pending

10. gateway_channel_unpaired {"channel":"telegram","was_paired":true,"disconnected":false}
    gateway_inbound_refused {"channel":"telegram","reason":"not_paired","kind":"text"}; messages sent after the unpair: 0

11. gateway_token_deleted {"channel":"telegram"}; real Keychain item now: gone

ledger rows:
  {"decision_ref":"approval:1","role":"card","state":"answered_here","nonce_len":22}
  {"decision_ref":"approval:2","role":"q:0","state":"answered_here","nonce_len":22}
  {"decision_ref":"approval:2","role":"note:0:3","state":"answered_here","nonce_len":22}
  {"decision_ref":"approval:4","role":"card","state":"answered_elsewhere","nonce_len":22}
inbound rows: handled=15, paired=1, refused:not_paired=2
due_work_failed from the gateway: 0; gateway_send_failed: 0
Bot API calls by method: {"getMe":1,"getUpdates":41,"sendMessage":9,"answerCallbackQuery":11,"editMessageText":19}; non-200s: ["editMessageText 400","editMessageText 400","editMessageText 400","editMessageText 400","editMessageText 400","editMessageText 400","editMessageText 400","editMessageText 400"]
the secret in any file under the data dir or the app's user data: no
the secret anywhere in the store: no

LIVE CHECK DONE
kernel stopped; scratch dir removed
```

## The script

Run with `node telegram-live.mjs "$PWD/kernel/dist" "$PWD/app" <progress file>`, after `npm run build` in `kernel/`
and in `app/`.

```js
// D77 build 3 live check, through the product path: this branch's kernel (kernel/dist) started in-process with
// startKernel against a scratch data dir, with the real TelegramAdapter on the real Bot API and the REAL macOS
// Keychain (item loomwright-studio-gateway-telegram). This branch's app (app/, built in the worktree, unpackaged) is
// opened on that data dir with its own scratch user-data dir, beside the installed app, which is not touched. The owner
// pastes the BotFather token into the app's Integrations > Telegram pane and pairs from it; every card on the phone
// says what to tap. The script only reads the kernel's events and the wire. No model.
//
// Usage: node telegram-live.mjs <kernel dist dir> <app dir> <progress file>
import { mkdtempSync, mkdirSync, rmSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, execFileSync } from "node:child_process";

const [DIST, APP_DIR, PROGRESS] = process.argv.slice(2);
let SECRET = "<none-yet>";
const { startKernel } = await import(`${DIST}/kernel.js`);
const { TelegramAdapter } = await import(`${DIST}/gateway/telegram/adapter.js`);
const { getChannel } = await import(`${DIST}/gateway/index.js`);
const { requestApproval, getApproval } = await import(`${DIST}/approvals/store.js`);
const { questionPayload, questionAction } = await import(`${DIST}/sessions/owner-question.js`);
const { SHIPPED_CONTRIBUTIONS } = await import(`${DIST}/features/index.js`);
const { notificationsContribution } = await import(`${DIST}/notifications/index.js`);
const { createDeliveryDueWork } = await import(`${DIST}/notifications/deliver.js`);
const { API_TOKEN_KEYCHAIN_SERVICE } = await import(`${DIST}/api/token.js`);
const { readBotToken, TELEGRAM_KEYCHAIN_SERVICE } = await import(`${DIST}/gateway/telegram/token.js`);
const { securityCliKeychain, securityCliKeychainDeleter, securityCliKeychainWriter } = await import(`${DIST}/auth/keychain.js`);
const realKeychain = { reader: securityCliKeychain(), writer: securityCliKeychainWriter(), deleter: securityCliKeychainDeleter() };
if (realKeychain.reader.read(TELEGRAM_KEYCHAIN_SERVICE) !== undefined) throw new Error("a Telegram token item already exists in the Keychain; refusing to start");

const redact = (s) => String(s).split(SECRET).join("<secret>");
const log = (...a) => {
  const line = redact(a.join(" "));
  console.log(line);
  if (PROGRESS) appendFileSync(PROGRESS, `${line}\n`);
};
const ask = (text) => log(`\n>>> OWNER, PLEASE: ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WAIT = 21_600_000;
async function until(what, fn, ms = WAIT) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

// Every Bot API call, recorded by method, HTTP status and the params that matter (never the URL, so never the token).
const wire = [];
const recordingFetch = async (url, init) => {
  const method = /\/(\w+)$/.exec(url)?.[1];
  const params = JSON.parse(init.body);
  const res = await fetch(url, init);
  const body = await res.clone().json().catch(() => undefined);
  if (method !== "getUpdates" || (Array.isArray(body?.result) && body.result.length > 0)) {
    wire.push({ method, status: res.status, params, result: body?.result });
  }
  return res;
};

const tmp = mkdtempSync(join(tmpdir(), "studio-telegram-live-"));
const dataDir = join(tmp, "data");
mkdirSync(join(dataDir, "config"), { recursive: true });
// The kernel's API token only: an in-memory item handed to the app through its unpackaged fixture-token seam.
const items = new Map();
const apiKeychain = { read: (s) => items.get(s) };
// The adapter's own default Keychain (the security CLI): the path the shipped kernel uses.
const telegram = new TelegramAdapter({ fetch: recordingFetch });
const exec = async () => ({ status: 0, signal: null, timedOut: false, stdout: "", stderr: "" });
const contributions = SHIPPED_CONTRIBUTIONS.map((c) => (c === notificationsContribution ? { ...c, dueWork: [createDeliveryDueWork({ platform: "linux", exec })] } : c));

const kernel = await startKernel(
  { dataDir, env: { PATH: "/usr/bin:/bin" }, sessions: { installedPluginsPath: join(tmp, "none.json"), stopGraceMs: 10 }, contributions },
  {
    keychain: apiKeychain,
    keychainWriter: { add: (s, _a, secret) => items.set(s, secret) },
    selectAuthProvider: async () => ({ id: "stub-provider", account: "owner@example.test", buildEnv: () => ({ PATH: "/usr/bin" }), health: () => ({ status: "ok" }) }),
    availableProviderIds: async () => ["api-key"],
    gatewayAdapters: [telegram],
  },
);
const store = kernel.store;
const apiToken = items.get(API_TOKEN_KEYCHAIN_SERVICE);
async function api(method, path, body) {
  const res = await fetch(`http://127.0.0.1:${kernel.api.port}${path}`, {
    method,
    headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const events = (kind) => store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind).map((p) => JSON.parse(p));
const sent = (needle) => [...wire].reverse().find((w) => w.method === "sendMessage" && String(w.params.text).includes(needle));
const show = (w) => `${String(w.params.text).split("\n").map((l) => `    | ${l}`).join("\n")}\n    buttons: ${JSON.stringify((w.params.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.text))}${w.params.reply_markup?.force_reply ? " (force_reply)" : ""}\n    parse_mode: ${"parse_mode" in w.params ? w.params.parse_mode : "none"}, entities: ${"entities" in w.params ? "SET" : "none"}`;
const editsOf = (messageId) => wire.filter((w) => w.method === "editMessageText" && w.params.message_id === messageId);

let app;
const userData = join(tmp, "app-user-data");
try {
  log(`kernel started in-process: data dir <scratch>/data, API on 127.0.0.1:<port>`);
  log(`contributors: ${kernel.contributions.contributors.join(", ")}`);

  // The app: this branch's build, unpackaged, on the scratch data dir. The fixture-token seam (unpackaged runs only)
  // hands it the scratch kernel's API token; the real Keychain's API item is not read or written.
  app = spawn(join(APP_DIR, "node_modules", ".bin", "electron"), [APP_DIR, `--user-data-dir=${userData}`], {
    env: { ...process.env, STUDIO_DATA_DIR: dataDir, STUDIO_APP_FIXTURE_TOKEN: apiToken },
    stdio: ["ignore", "ignore", "pipe"],
  });
  app.stderr.on("data", (d) => { if (/loomwright-studio:/.test(String(d))) log(`   [app] ${String(d).trim()}`); });
  log(`app started: pid ${app.pid}, data dir <scratch>/data, user data <scratch>/app-user-data`);

  // 1. The token, pasted in the pane (POST /gateway/telegram/token from the app).
  ask("STEP 2: in the new Loomwright Studio window, Integrations > Telegram: paste the token, Save, press Pair, open the pairing link and press Start");
  await until("the token from the pane", () => events("gateway_token_set").length > 0);
  SECRET = (readBotToken(realKeychain) ?? "").split(":")[1] || "<none>";
  const item = realKeychain.reader.read(TELEGRAM_KEYCHAIN_SERVICE);
  log(`\n1. gateway_token_set ${JSON.stringify(events("gateway_token_set").at(-1))}`);
  log(`   real Keychain item ${TELEGRAM_KEYCHAIN_SERVICE}: ${item === undefined ? "MISSING (bad)" : `present, stored as <digits>.<secret> (colon encoded: ${!item.includes(":")})`}`);
  log(`   getMe on the wire: ${wire.filter((w) => w.method === "getMe").map((w) => `${w.status} @${w.result?.username}`).join(", ")}`);
  log(`   refused saves before it: ${events("gateway_token_set").length === 1 ? "none recorded as set" : "several"}; the secret in the store: ${JSON.stringify(store.prepare("SELECT * FROM events").all()).includes(SECRET) ? "YES (bad)" : "no"}`);

  // 2. Pairing, started from the pane, redeemed from the phone.
  await until("the pairing", () => getChannel(store, "telegram")?.owner_user);
  const ch = getChannel(store, "telegram");
  log(`\n2. gateway_pairing_started ${JSON.stringify(events("gateway_pairing_started").at(-1))} (no 22-char code in it: ${!/[A-Za-z0-9_-]{22}/.test(JSON.stringify(events("gateway_pairing_started")))})`);
  log(`   paired: user ${ch.owner_user === ch.owner_chat ? "== chat (a private chat)" : "!= chat"}, status ${ch.status}; gateway_channel_paired ${JSON.stringify(events("gateway_channel_paired").at(-1))}`);
  log(`   reply sent: ${JSON.stringify(sent("Paired")?.params.text.slice(0, 60))}…`);

  // 3. Remote mode off: a held approval goes nowhere.
  const sessionId = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('wright', 'running', ?)").run(tmp).lastInsertRowid);
  const tool = kernel.contributions.tools.find((t) => t.name === "kernel_approval_request");
  const ctx = { store, sessions: { stopSession: async () => "stopped", getSession: (id) => store.prepare("SELECT * FROM sessions WHERE id = ?").get(id) }, sessionId, now: () => new Date(), stepKey: (k) => `kernel_approval_request:session-${sessionId}:${k}` };
  const push = tool.handler({ action: "Push feat/telegram-live to origin (live check: tap Allow once, then Send)", payload: { repo: "owner/sandbox", branch: "feat/telegram-live", note: "<b>not bold</b> *not italic* [a link](https://example.com) @nobody" }, idempotency_key: "live-1" }, ctx);
  await sleep(3000);
  log(`\n3. Approval #${push.id} held with Remote mode off; 3 s of loop ticks sent ${wire.filter((w) => w.method === "sendMessage" && String(w.params.text).includes("feat/telegram-live")).length} card messages`);

  // 4. /away from the phone.
  ask("STEP 3: on the phone send /away to the bot, then do what each card says");
  await until("Remote mode on", () => events("gateway_remote_mode_set").some((e) => e.on === true));
  log(`\n4. /away -> gateway_remote_mode_set ${JSON.stringify(events("gateway_remote_mode_set").at(-1))}`);
  const card = await until("the card", () => sent("Push feat/telegram-live"));
  log(`   the loop sent:\n${show(card)}`);
  log(`   approval id in text or buttons: ${String(card.params.text).includes(`#${push.id}`) || JSON.stringify(card.params.reply_markup).includes(`:${push.id}:`) ? "YES (bad)" : "no"}; button data ${JSON.stringify((card.params.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.callback_data))}`);

  // 5. Two taps.
  await until("the decision", () => getApproval(store, push.id).status !== "pending");
  log(`\n5. #${push.id} is ${getApproval(store, push.id).status}; approval_decided ${JSON.stringify(events("approval_decided").at(-1))}`);
  const cardId = card.result.message_id;
  await until("the closing edit", () => editsOf(cardId).some((e) => (e.params.reply_markup?.inline_keyboard ?? []).length === 0));
  for (const e of editsOf(cardId)) log(`   edit ${e.status}: ${JSON.stringify(String(e.params.text).split("\n").at(-1))} buttons ${JSON.stringify((e.params.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.text))}`);
  log(`   answerCallbackQuery texts: ${JSON.stringify(wire.filter((w) => w.method === "answerCallbackQuery").map((w) => w.params.text ?? ""))}`);

  // 6. A run question with a note (force-reply).
  const questions = [{ question: "Which base branch should the live fix target? (Live check: tap main, then Add a note, reply to the prompt with: rebase first, then tap Send)", header: "Base", multiSelect: false, options: [{ label: "main", description: "The default branch" }, { label: "release/1.2", description: "The maintenance branch" }] }];
  const q = requestApproval(store, { agent: "wright", sessionId, action: questionAction(questions), payload: questionPayload(questions), source: "rail" }, new Date());
  const qm = await until("the question card", () => sent("Which base branch should the live fix"));
  log(`\n6. Run question #${q.id}; sent:\n${show(qm)}`);
  const prompt = await until("the note prompt", () => sent("Type your note"));
  log(`   the note prompt:\n${show(prompt)}`);
  await until("the question's answer", () => getApproval(store, q.id).status !== "pending");
  log(`   #${q.id} is ${getApproval(store, q.id).status}; approval_decided ${JSON.stringify(events("approval_decided").at(-1))}`);

  // 7. A lane card refuses Other; a scope hold offers no note.
  const run = Number(store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, 'automate-2026-12-13-000001', ?, 'wright', '/automate', ?)").run(tmp, sessionId, new Date().toISOString()).lastInsertRowid);
  const laneQ = [{ question: "Lane L1 is held before it writes code. What now? (Live check: tap Release, check there is no Add a note, then tap Back. Do not tap Send)", header: "Scope", multiSelect: false, options: [{ label: "Release", description: "Let it write" }, { label: "Serialize", description: "Wait for the other lane" }] }];
  const hold = requestApproval(store, { agent: "wright", sessionId: null, action: "Lane L1 asks: Scope", payload: { ...questionPayload(laneQ), source: "lane-question", lane_run: run, parent_run_id: "automate-2026-12-13-000001", lane: "L1", tool_use_id: "scope_hold" }, source: "tool", notify: false }, new Date());
  const hm = await until("the scope hold card", () => sent("held before it writes code"));
  log(`\n7. Scope hold (lane card) #${hold.id}; sent:\n${show(hm)}`);
  log(`   Other… offered: ${JSON.stringify(hm.params.reply_markup).includes("Other") ? "YES (bad)" : "no"}`);
  const hEdits = await until("the hold's pick and back", () => { const e = editsOf(hm.result.message_id); return e.length >= 2 ? e : undefined; });
  for (const e of hEdits.slice(0, 2)) log(`   edit: buttons ${JSON.stringify((e.params.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.text))}`);
  log(`   #${hold.id} still ${getApproval(store, hold.id).status}`);

  // 8. Answered in Studio; typed text decides nothing.
  const del = tool.handler({ action: "Delete branch old/telegram-experiment (live check: do not tap; type the message: approve)", payload: { branch: "old/telegram-experiment" }, idempotency_key: "live-2" }, ctx);
  const dm = await until("the fourth card", () => sent("old/telegram-experiment"));
  await until("the owner's text", () => events("gateway_owner_text").length >= 1);
  log(`\n8. Typed "approve" -> reply ${JSON.stringify(wire.filter((w) => w.method === "sendMessage").at(-1).params.text)}; #${del.id} still ${getApproval(store, del.id).status}`);
  const deny = await api("POST", `/approvals/${del.id}/deny`, {});
  log(`   POST /approvals/${del.id}/deny (Studio) -> ${deny.status} ${deny.body.approval?.status}`);
  await until("the cross-client edit", () => editsOf(dm.result.message_id).length > 0);
  log(`   Telegram message edited to ${JSON.stringify(String(editsOf(dm.result.message_id).at(-1).params.text).split("\n").at(-1))}, status ${editsOf(dm.result.message_id).at(-1).status}`);

  // 9. /back. (A stale press is covered by the automated suite; the live check does not ask for one.)
  ask("STEP 4: send /back to the bot; then in the Studio window press Unpair, send hello to the bot (Studio should not answer), then press Disconnect");
  await until("Remote mode off", () => events("gateway_remote_mode_set").length >= 2);
  log(`\n9. /back -> ${JSON.stringify(events("gateway_remote_mode_set").at(-1))}`);
  log(`   the scope hold #${hold.id}, released then backed out, is still ${getApproval(store, hold.id).status}`);

  // 10. Unpair from the pane, then the old chat is refused; Disconnect from the pane deletes the Keychain item.
  await until("the unpair from the pane", () => events("gateway_channel_unpaired").some((e) => e.disconnected === false));
  const sendsAtUnpair = wire.filter((w) => w.method === "sendMessage").length;
  log(`\n10. gateway_channel_unpaired ${JSON.stringify(events("gateway_channel_unpaired").find((e) => e.disconnected === false))}`);
  await until("the refusal", () => events("gateway_inbound_refused").some((e) => e.reason === "not_paired"));
  log(`    gateway_inbound_refused ${JSON.stringify(events("gateway_inbound_refused").at(-1))}; messages sent after the unpair: ${wire.filter((w) => w.method === "sendMessage").length - sendsAtUnpair}`);
  await until("the disconnect from the pane", () => events("gateway_token_deleted").length > 0);
  log(`\n11. gateway_token_deleted ${JSON.stringify(events("gateway_token_deleted").at(-1))}; real Keychain item now: ${realKeychain.reader.read(TELEGRAM_KEYCHAIN_SERVICE) === undefined ? "gone" : "STILL THERE (bad)"}`);

  log(`\nledger rows:`);
  for (const r of store.prepare("SELECT decision_ref, role, state, length(nonce) AS nonce_len FROM gateway_messages ORDER BY id").all()) log(`  ${JSON.stringify(r)}`);
  log(`inbound rows: ${store.prepare("SELECT outcome, count(*) AS n FROM gateway_inbound GROUP BY outcome").all().map((r) => `${r.outcome}=${r.n}`).join(", ")}`);
  log(`due_work_failed from the gateway: ${events("due_work_failed").filter((e) => e.contributor === "gateway").length}; gateway_send_failed: ${events("gateway_send_failed").length}`);
  log(`Bot API calls by method: ${JSON.stringify(wire.reduce((m, w) => ({ ...m, [w.method]: (m[w.method] ?? 0) + 1 }), {}))}; non-200s: ${JSON.stringify(wire.filter((w) => w.status !== 200).map((w) => `${w.method} ${w.status}`))}`);
  let inFiles = "no";
  try { execFileSync("/usr/bin/grep", ["-rqF", SECRET, dataDir, userData]); inFiles = "YES (bad)"; } catch { /* exit 1: not found */ }
  log(`the secret in any file under the data dir or the app's user data: ${inFiles}`);
  log(`the secret anywhere in the store: ${JSON.stringify(store.prepare("SELECT * FROM events").all()).includes(SECRET) || JSON.stringify(store.prepare("SELECT * FROM gateway_channels").all()).includes(SECRET) ? "YES (bad)" : "no"}`);
  log(`\nLIVE CHECK DONE`);
} catch (err) {
  log(`\nLIVE CHECK FAILED: ${redact(err?.stack ?? err)}`);
} finally {
  if (app !== undefined) app.kill();
  // Never leave the bot token behind, even on a failed run.
  if (realKeychain.reader.read(TELEGRAM_KEYCHAIN_SERVICE) !== undefined) { realKeychain.deleter.delete(TELEGRAM_KEYCHAIN_SERVICE); log("cleanup: deleted the Telegram Keychain item"); }
  await kernel.stop();
  rmSync(tmp, { recursive: true, force: true });
  log(`kernel stopped; scratch dir removed`);
}
```
