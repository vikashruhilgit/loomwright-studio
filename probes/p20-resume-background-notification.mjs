// Probe 20: when a session left a background Bash task unfinished, what does a RESUME stream first, and what happens
// to the resumed prompt's tool calls when the host closes its input at the stream's first `result` (the session
// manager's `closeInputOnResult`)? Live case: session 605 (2026-12-15), a reply that resumed session 602's CLI session.
//   seed   : streaming input; the prompt starts `sleep 300` with run_in_background, then replies STARTED. At the first
//            result the input is closed (the background task is still running), as the kernel's hold ceiling did.
//   resume : a new query() resumes the seed's session id with one user message that carries a uuid and asks for a Bash
//            `echo`. A PreToolUse hook (the kernel's gate stand-in) logs and allows every call; canUseTool allows.
//            mode `first`: the input closes at the stream's first result (the kernel's rule before D94).
//            mode `own`  : the input closes at the first result whose user_message_uuid(s) names the prompt's uuid.
// For every streamed message it records type/subtype, and for each result: num_turns, usage totals, user_message_uuid,
// user_message_uuids, queued_turn_count, result_index; plus every hook call and every tool_result.
// Usage: cd probes && npm install && node p20-resume-background-notification.mjs first|own > out.json
// Normal login; Haiku; two short sessions.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.on('unhandledRejection', (e) => { console.log(`THREW: ${String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300)}`); process.exit(1); });

const MODEL = 'claude-haiku-4-5-20251001';
const mode = process.argv[2] === 'own' ? 'own' : 'first';
const cwd = realpathSync(mkdtempSync(join(process.env.PROBE_TMP || tmpdir(), 'p20-')));
const one = (s, n = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

class Input {
  #queue = []; #wait; #closed = false;
  push(m) { this.#queue.push(m); this.#wait?.(); }
  close() { this.#closed = true; this.#wait?.(); }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      if (this.#queue.length > 0) { yield this.#queue.shift(); continue; }
      if (this.#closed) return;
      await new Promise((r) => { this.#wait = r; });
      this.#wait = undefined;
    }
  }
}

async function session(prompt, { resume, uuid, closeAt }) {
  const input = new Input();
  const log = { seq: [], hooks: [], toolResults: [], sessionId: null, closedAt: null };
  const hook = async (h) => { log.hooks.push({ tool: h.tool_name, input: one(JSON.stringify(h.tool_input), 160) }); return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }; };
  const options = {
    model: MODEL, cwd, settingSources: [], permissionMode: 'default', maxTurns: 6,
    hooks: { PreToolUse: [{ hooks: [hook] }] },
    canUseTool: async (_t, i) => ({ behavior: 'allow', updatedInput: i }),
    ...(resume ? { resume } : {}),
  };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 180_000);
  const q = query({ prompt: input, options: { ...options, abortController: ac } });
  input.push({ type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null, ...(uuid ? { uuid } : {}) });
  let results = 0;
  try {
    for await (const m of q) {
      const row = { type: m.type, subtype: m.subtype };
      if (m.type === 'system' && m.subtype === 'init') { log.sessionId = m.session_id; row.tools = m.tools?.length; }
      if (m.type === 'system' && m.subtype === 'background_tasks_changed') row.tasks = m.tasks?.map((t) => t.task_id);
      if (m.type === 'system' && m.subtype === 'task_notification') row.status = m.status;
      if (m.type === 'user' && Array.isArray(m.message?.content)) {
        for (const c of m.message.content) if (c.type === 'tool_result') log.toolResults.push({ is_error: c.is_error === true, content: one(typeof c.content === 'string' ? c.content : JSON.stringify(c.content)) });
        row.text = one(JSON.stringify(m.message.content), 120);
      } else if (m.type === 'user') row.text = one(m.message?.content, 120);
      if (m.type === 'assistant') row.content = m.message.content.map((c) => c.type === 'text' ? `text:${one(c.text, 80)}` : c.type === 'tool_use' ? `tool_use:${c.name}` : c.type);
      if (m.type === 'result') {
        results += 1;
        const u = m.usage || {};
        Object.assign(row, {
          num_turns: m.num_turns, usage_total: (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
          user_message_uuid: m.user_message_uuid ?? null, user_message_uuids: m.user_message_uuids ?? null,
          queued_turn_count: m.queued_turn_count ?? null, result_index: m.result_index ?? null, result: one(m.result, 80),
        });
        const own = uuid !== undefined && (m.user_message_uuid === uuid || (m.user_message_uuids ?? []).includes(uuid));
        if (log.closedAt === null && (closeAt === 'first' || own)) { log.closedAt = results; input.close(); }
      }
      log.seq.push(row);
    }
  } catch (e) { log.threw = one(e?.message); }
  clearTimeout(timer);
  return log;
}

const seed = await session('Use the Bash tool with run_in_background true to run exactly: sleep 300. Do not wait for it. Then reply with exactly: STARTED', { closeAt: 'first' });
const uuid = randomUUID();
const resumed = await session('Use the Bash tool to run exactly: echo PROBE_OK. Then reply with its output.', { resume: seed.sessionId, uuid, closeAt: mode });
console.log(JSON.stringify({ probe: 'p20', mode, sdk: '0.3.284', model: MODEL, prompt_uuid: uuid, seed, resumed }, null, 2));
process.exit(0);
