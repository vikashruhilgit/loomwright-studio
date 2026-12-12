// Probe 19: is the kernel's context-size reading (the newest main-loop assistant message's
// input + cache-read + cache-write + output tokens, `kernel/src/sessions/context-size.ts`) close to what
// the CLI itself counts as the conversation's context (`query.getContextUsage()`)? Raised by the PR #451
// review: p3 found that a streamed assistant message's own `usage` under-reports OUTPUT (and thinking).
// One streaming-input session, three owner turns on Haiku: a short answer, a long answer (so a large
// output lands in context), then a tool call. After each `result` it prints the kernel's reading, the
// same reading with the newest call's output left out, and getContextUsage()'s totalTokens and its
// 'used' categories.
// Normal login (settingSources ['user']), as p5/p7/p17.
// Usage: cd probes && npm install && node p19-context-size.mjs
// Result (2026-12-12): recorded in docs/OPEN_QUESTIONS.md, "Is the newest assistant message's `usage` a sound context-size reading?"
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MODEL = 'claude-haiku-4-5-20251001';
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'p19-')));
const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

const TURNS = [
  'Reply with exactly: OK',
  'Write a numbered list of 60 different fruits, each with a one-sentence description. No preamble.',
  'Use the Bash tool to run `echo probe-19`, then reply with exactly: DONE',
];

let push;
let finished = false;
const inbox = [];
async function* prompts() {
  for (;;) {
    if (inbox.length > 0) { yield inbox.shift(); continue; }
    if (finished) return;
    await new Promise((r) => { push = r; });
  }
}
const say = (text) => { inbox.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' }); push?.(); };

const q = query({ prompt: prompts(), options: { model: MODEL, cwd, settingSources: ['user'], permissionMode: 'default', allowedTools: ['Bash(echo:*)'], maxTurns: 6 } });
let turn = 0;
let last;
say(TURNS[0]);
for await (const m of q) {
  if (m.type === 'assistant' && m.parent_tool_use_id === null && m.message?.usage) last = m.message.usage;
  if (m.type === 'result') {
    const kernel = n(last?.input_tokens) + n(last?.cache_read_input_tokens) + n(last?.cache_creation_input_tokens) + n(last?.output_tokens);
    const noOutput = kernel - n(last?.output_tokens);
    const ctx = await q.getContextUsage();
    const used = ctx.categories.filter((c) => c.kind === 'used').map((c) => `${c.name}=${c.tokens}`).join(', ');
    const resultOutput = Object.values(m.modelUsage ?? {}).reduce((a, u) => a + n(u.outputTokens), 0);
    console.log(JSON.stringify({
      turn: turn + 1,
      kernel_reading: kernel,
      kernel_reading_without_output: noOutput,
      newest_call_usage: last,
      getContextUsage_totalTokens: ctx.totalTokens,
      getContextUsage_rawMaxTokens: ctx.rawMaxTokens,
      getContextUsage_used: used,
      modelUsage_output_cumulative: resultOutput,
      kernel_minus_cli: kernel - ctx.totalTokens,
    }));
    turn += 1;
    last = undefined;
    if (turn < TURNS.length) say(TURNS[turn]);
    else { finished = true; push?.(); break; }
  }
}
q.close?.();
