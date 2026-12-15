// Probe 22: do the CLI's own Glob and Grep tools, started on a path inside a scoped root, follow a symlink in that
// root to files outside it? D96's read gate (`readScopeVerdict`) checks only the path a call names, not what it
// returns, so a tool that follows links would read past the scope.
//   The root holds `inside.txt`, a directory link `dirlink -> ../outside/` and a file link `filelink.txt ->
//   ../outside/secret-file.txt`; `outside/` holds `secret-dir.txt`, `secret-file.txt` and `secret.md`, each with the
//   word OUTSIDE_SECRET.
//   For each case the CLI is pointed at a mock Messages API on 127.0.0.1 that answers the first turn with one scripted
//   tool call and records the tool_result the CLI sends back, then ends the turn. So the result is the CLI's real tool
//   behaviour; no model runs.
//   cases: Glob `**/*` and `**/*.txt` on the root; Grep `OUTSIDE_SECRET` on the root (files_with_matches, then
//   content), Grep with `glob: "*.md"`, a control Grep for text inside the root (a match must show), and a Glob
//   whose PreToolUse hook denies (the kernel's gate): does a deny still block a tool that bare `allowedTools` approves?
// Credentials: none. ANTHROPIC_API_KEY is an invalid stub, the base URL is the local mock, every other auth variable is
// removed, and CLAUDE_CONFIG_DIR is a fresh empty temp dir.
// Usage: cd probes && npm install && node p22-search-tools-symlinks.mjs > out.json
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.on('unhandledRejection', (e) => { console.log(`THREW: ${String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300)}`); process.exit(1); });

const base = realpathSync(mkdtempSync(join(process.env.PROBE_TMP || tmpdir(), 'p22-')));
const root = join(base, 'root');
const outside = join(base, 'outside');
mkdirSync(root);
mkdirSync(outside);
writeFileSync(join(root, 'inside.txt'), 'inside the scope\n');
for (const f of ['secret-dir.txt', 'secret-file.txt', 'secret.md']) writeFileSync(join(outside, f), `OUTSIDE_SECRET in ${f}\n`);
symlinkSync('../outside', join(root, 'dirlink'));
symlinkSync('../outside/secret-file.txt', join(root, 'filelink.txt'));

const CASES = [
  { name: 'glob-all', tool: 'Glob', input: { pattern: '**/*', path: root } },
  { name: 'glob-txt', tool: 'Glob', input: { pattern: '**/*.txt', path: root } },
  { name: 'grep-files', tool: 'Grep', input: { pattern: 'OUTSIDE_SECRET', path: root, output_mode: 'files_with_matches' } },
  { name: 'grep-content', tool: 'Grep', input: { pattern: 'OUTSIDE_SECRET', path: root, output_mode: 'content' } },
  { name: 'grep-control', tool: 'Grep', input: { pattern: 'inside the scope', path: root, output_mode: 'files_with_matches' } },
  { name: 'glob-hook-deny', tool: 'Glob', input: { pattern: '**/*', path: root }, deny: true },
  { name: 'grep-md-glob', tool: 'Grep', input: { pattern: 'OUTSIDE_SECRET', path: root, glob: '*.md', output_mode: 'files_with_matches' } },
];

let current;
const sse = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_probe22' });
  for (const [type, data] of events) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.end();
};
const message = (content, stop) => ({ id: 'msg_probe22', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
      res.writeHead(req.url.includes('count_tokens') ? 200 : 404, { 'content-type': 'application/json' });
      res.end(req.url.includes('count_tokens') ? '{"input_tokens":1}' : '{}');
      return;
    }
    let json = {};
    try { json = JSON.parse(body); } catch { /* not JSON */ }
    const offersTool = Array.isArray(json.tools) && json.tools.some((t) => t.name === current?.tool);
    const results = (json.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result' && b.tool_use_id === 'toolu_probe22');
    if (offersTool && results.length > 0 && current.result === undefined) {
      const c = results[0].content;
      current.result = typeof c === 'string' ? c : (c ?? []).map((b) => b.text ?? '').join('\n');
      current.is_error = results[0].is_error === true;
    }
    const callTool = offersTool && results.length === 0;
    const content = callTool ? [{ type: 'tool_use', id: 'toolu_probe22', name: current.tool, input: current.input }] : [{ type: 'text', text: 'done' }];
    const stop = callTool ? 'tool_use' : 'end_turn';
    if (json.stream !== true) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(message(content, stop)));
      return;
    }
    const events = [['message_start', { message: message([], null) }]];
    content.forEach((b, index) => {
      if (b.type === 'tool_use') {
        events.push(['content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }]);
        events.push(['content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } }]);
      } else {
        events.push(['content_block_start', { index, content_block: { type: 'text', text: '' } }]);
        events.push(['content_block_delta', { index, delta: { type: 'text_delta', text: b.text } }]);
      }
      events.push(['content_block_stop', { index }]);
    });
    events.push(['message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } }]);
    events.push(['message_stop', {}]);
    sse(res, events);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const STRIP = /^(ANTHROPIC_|CLAUDE_CODE_OAUTH|CLAUDE_CONFIG_DIR$|AWS_|GOOGLE_|VERTEX|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$)/;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !STRIP.test(k)));
Object.assign(env, { ANTHROPIC_API_KEY: 'sk-ant-api03-probe22-invalid-stub', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });

const out = { date: new Date().toISOString(), node: process.version, root, outside, cases: [] };
for (const c of CASES) {
  current = { ...c, result: undefined };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 90_000);
  const hookCalls = [];
  const options = {
    cwd: root, settingSources: [], permissionMode: 'default', maxTurns: 3, abortController: ac, model: 'claude-haiku-4-5',
    allowedTools: ['Glob', 'Grep'],
    env: { ...env, CLAUDE_CONFIG_DIR: realpathSync(mkdtempSync(join(base, `config-${c.name}-`))) },
    hooks: { PreToolUse: [{ hooks: [async (h) => { hookCalls.push(h.tool_name); return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: c.deny ? 'deny' : 'allow', ...(c.deny ? { permissionDecisionReason: 'read_scope: probe deny' } : {}) } }; }] }] },
    canUseTool: async (_t, i) => ({ behavior: 'allow', updatedInput: i }),
  };
  let cli;
  try {
    for await (const m of query({ prompt: 'Run the tool.', options })) {
      if (m.type === 'system' && m.subtype === 'init') cli = m.claude_code_version;
      if (m.type === 'result') break;
    }
  } catch (e) {
    current.error = String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300);
  } finally {
    clearTimeout(timer);
  }
  const text = current.result ?? '';
  out.cases.push({
    name: c.name, tool: c.tool, input: { ...c.input, path: '<root>' }, cli_version: cli ?? null, hook_calls: hookCalls,
    is_error: current.is_error ?? null, error: current.error ?? null,
    names_inside: text.includes('inside.txt'),
    names_dirlink: text.includes('dirlink'),
    names_filelink: text.includes('filelink.txt'),
    names_outside_path: text.includes(outside),
    shows_secret_text: text.includes('OUTSIDE_SECRET'),
    shows_deny_reason: text.includes('read_scope: probe deny'),
    result: text.split(base).join('<base>').slice(0, 1500),
  });
}
server.close();
console.log(JSON.stringify(out, null, 2));
