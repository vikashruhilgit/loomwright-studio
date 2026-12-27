// Probe 26 (D216, "Answers as they're written"): what the SDK's `includePartialMessages` sends, and whether it changes
// what is asked of the model.
//
// Costs nothing: the bundled CLI is pointed at a stub Messages API on 127.0.0.1 with a fake key and an empty config dir.
// The stub answers a turn with a tool call in the middle, a word every 40 ms. Each case is one session, flag off and on.
//
//   env -i HOME="$HOME" PATH="$PATH" node p26-partial-messages.mjs
import { query } from '@anthropic-ai/claude-agent-sdk';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'p26-')));
writeFileSync(join(dir, 'a.txt'), 'hello\n');
let bodies = [];
const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', async () => {
    if (!/^\/v1\/messages(\?|$)/.test(req.url)) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}'); return; }
    const body = JSON.parse(raw);
    bodies.push(body);
    const first = bodies.length === 1;
    const send = (type, more) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    send('message_start', { message: { id: `msg_p26_${bodies.length}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } });
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    for (const text of (first ? 'Let me look at that. ' : 'There are three lanes open now.').match(/\S+\s*/g)) {
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
      await new Promise((r) => setTimeout(r, 40));
    }
    send('content_block_stop', { index: 0 });
    if (first) {
      send('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'toolu_p26', name: 'Read', input: {} } });
      send('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: join(dir, 'a.txt') }) } });
      send('content_block_stop', { index: 1 });
    }
    send('message_delta', { delta: { stop_reason: first ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } });
    send('message_stop', {});
    res.end();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

async function run(partial) {
  bodies = [];
  const env = { HOME: process.env.HOME, PATH: process.env.PATH, CLAUDE_CONFIG_DIR: join(dir, `cfg-${partial}`), ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: `sk-ant-api03-${'x'.repeat(95)}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const messages = [];
  let result = null;
  for await (const m of query({ prompt: 'Reply with exactly: OK', options: { model: 'claude-haiku-4-5', cwd: dir, settingSources: [], strictMcpConfig: true, permissionMode: 'default', env, maxTurns: 3, ...(partial ? { includePartialMessages: true } : {}) } })) {
    if (m.type === 'stream_event') {
      const e = m.event;
      messages.push(`stream ${e.type}${e.content_block ? ` ${e.content_block.type}` : ''}${e.delta?.type ? ` ${e.delta.type}` : ''}${e.delta?.text ? ` ${JSON.stringify(e.delta.text)}` : ''} parent=${m.parent_tool_use_id}`);
    } else if (m.type === 'assistant') messages.push(`assistant ${m.message.content.map((b) => b.type).join(',')}`);
    else if (m.type === 'result') result = { subtype: m.subtype, result: m.result };
  }
  // What the model is asked, without the ids and paths that differ between any two sessions.
  const asked = bodies.map((b) => ({ model: b.model, max_tokens: b.max_tokens, stream: b.stream, tools: b.tools?.length ?? 0, messages: b.messages.length, thinking: b.thinking ?? null }));
  return { partial, asked, result, messages };
}

const off = await run(false);
const on = await run(true);
console.log(JSON.stringify({ off, on, same_requests: JSON.stringify(off.asked) === JSON.stringify(on.asked) }, null, 1));
server.close();
rmSync(dir, { recursive: true, force: true });
process.exit(0);
