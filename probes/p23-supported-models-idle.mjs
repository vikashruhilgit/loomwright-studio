// Probe 23 (D143): does the Agent SDK's `Query.supportedModels()` answer from an idle session, before any prompt is
// sent, so a model picker can be filled without spending usage? And does the answer depend on the credential?
//
// The session's prompt is a stream that never yields a message, so no turn runs. The probe asks for the models, then
// interrupts and ends the stream. It prints each model's `value`, `displayName` and effort levels, plus whether any
// assistant or result message arrived (none should), and never an account or a credential.
//
// PROBE_WAIT_INIT=1 waits for `initializationResult()` before asking (the list answered early can be a shorter fallback).
//
// Run from a plain terminal, isolated like the kernel runs sessions:
//   env -i HOME="$HOME" PATH="$PATH" USER="$USER" node p23-supported-models-idle.mjs            # the Mac's stored login
//   env -i HOME="$HOME" PATH="$PATH" USER="$USER" PROBE_FAKE_KEY=1 node p23-supported-models-idle.mjs   # a fake API key
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = { HOME: process.env.HOME, PATH: process.env.PATH, USER: process.env.USER };
// A key of the right shape that no account holds: if the list needs a server call with the key, this fails.
if (process.env.PROBE_FAKE_KEY === '1') env.ANTHROPIC_API_KEY = `sk-ant-api03-${'x'.repeat(95)}`;
const cwd = mkdtempSync(join(tmpdir(), 'p23-'));

let release;
const never = new Promise((resolve) => { release = resolve; });
async function* idle() { await never; }

const q = query({ prompt: idle(), options: { settingSources: [], env, cwd, maxTurns: 1 } });
let turnMessages = 0;
const drain = (async () => {
  try {
    for await (const m of q) if (m.type === 'assistant' || m.type === 'result') turnMessages += 1;
  } catch { /* interrupted */ }
})();

const started = Date.now();
try {
  // PROBE_WAIT_INIT=1: wait for the session's initialize answer first, then ask. The kernel reads its rows from
  // `initializationResult().models` (kernel/src/detect/models.ts), so the probe logs that list's own fields and
  // compares them, field for field, with `supportedModels()`'s.
  const fields = (m) => ({ value: m.value, resolvedModel: m.resolvedModel, displayName: m.displayName, effort: m.supportedEffortLevels ?? null });
  let initRows = null;
  if (process.env.PROBE_WAIT_INIT === '1') initRows = (await q.initializationResult()).models.map(fields);
  if (initRows !== null) console.log(JSON.stringify({ initModels: initRows.length, msToInit: Date.now() - started, initRows }, null, 1));
  const models = await Promise.race([q.supportedModels(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout after 60 s')), 60_000))]);
  const rows = models.map(fields);
  if (initRows !== null) console.log(JSON.stringify({ initFieldsEqualSupported: JSON.stringify(initRows) === JSON.stringify(rows) }));
  console.log(JSON.stringify({ fakeKey: env.ANTHROPIC_API_KEY !== undefined, ms: Date.now() - started, count: rows.length, rows }, null, 1));
} catch (err) {
  console.log(JSON.stringify({ fakeKey: env.ANTHROPIC_API_KEY !== undefined, threw: String(err?.message ?? err).split('\n')[0].slice(0, 200) }));
}
release();
try { await q.interrupt(); } catch { /* not running */ }
q.close?.();
await Promise.race([drain, new Promise((r) => setTimeout(r, 3000))]);
console.log(JSON.stringify({ turnMessages }));
process.exit(0);
