// Probe 24 (D197): what the SDK's `effort` option does to the request a kernel session sends, per model and level.
//
// Default mode costs nothing: the bundled CLI is pointed at a stub Messages API on 127.0.0.1 with a fake key, and the
// probe reads `output_config.effort` in the request bodies the CLI sends. Sessions are isolated like the kernel's
// (`settingSources: []`, minimal env). It asks:
//   1. each model x level, supported or not, and no option at all;
//   2. a level that is not one of the SDK's;
//   3. a resume with another level, and a resume with none, after a start with `low`;
//   4. which wins: the option, or an inherited CLAUDE_CODE_EFFORT_LEVEL.
// PROBE_MODELS=a,b names other models; PROBE_ALL_LEVELS=1 tries all five levels (about 3 minutes, else about 1).
// `--real` instead runs a few one-line turns on the Mac's stored login and reads the level the Stop hook reports.
//
//   env -i HOME="$HOME" PATH="$PATH" USER="$USER" node p24-effort-option.mjs [--real]
import { query } from '@anthropic-ai/claude-agent-sdk';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const real = process.argv.includes('--real');
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'p24-')));
const base = { HOME: process.env.HOME, PATH: process.env.PATH, USER: process.env.USER };
// Each case has its own path on the stub, so cases can run side by side.
const bodies = new Map();
let nextCase = 0;

const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const at = /^\/c(\d+)\/v1\/messages(\?|$)/.exec(req.url);
    if (at === null) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}'); return; }
    const body = JSON.parse(raw);
    bodies.get(Number(at[1])).push({ model: body.model, effort: body.output_config?.effort ?? null, thinking: body.thinking?.type ?? null });
    const usage = { input_tokens: 1, output_tokens: 1 };
    const events = [
      { type: 'message_start', message: { id: 'msg_p24', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
      { type: 'message_stop' },
    ];
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    res.end();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const stubEnv = { ...base, ANTHROPIC_API_KEY: `sk-ant-api03-${'x'.repeat(95)}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };

async function run(label, options, extraEnv = {}) {
  const n = nextCase++;
  bodies.set(n, []);
  const mine = bodies.get(n);
  const out = { case: label };
  let stderr = '';
  try {
    const q = query({
      prompt: 'Reply with exactly: OK',
      options: {
        settingSources: [], strictMcpConfig: true, maxTurns: 1, cwd, env: { ...(real ? base : { ...stubEnv, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}/c${n}` }), ...extraEnv }, stderr: (d) => { stderr += d; },
        hooks: { Stop: [{ hooks: [async (input) => { out.hook_effort = input.effort?.level ?? null; return {}; }] }] },
        ...options,
      },
    });
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') { out.session = m.session_id; out.init_model = m.model; out.init_effort = m.effort; }
      if (m.type === 'result') { out.result = m.subtype; out.is_error = m.is_error; if (m.is_error) out.text = String(m.result ?? m.errors).slice(0, 200); if (real) out.output_tokens = m.usage?.output_tokens; }
    }
  } catch (err) { out.threw = String(err?.message ?? err).slice(0, 300); }
  if (!real) out.sent = mine;
  const warned = stderr.split('\n').find((l) => l.includes('effort'));
  if (warned) out.stderr = warned.slice(0, 300);
  console.log(JSON.stringify(out));
  return out;
}

/** Four sessions at a time: quick, without loading the machine. */
async function pool(jobs) {
  const left = [...jobs];
  await Promise.all(Array.from({ length: 4 }, async () => { while (left.length > 0) await left.shift()(); }));
}

if (real) {
  await pool([['claude-haiku-4-5-20251001', 'high'], ['claude-sonnet-5', undefined]].map(([model, effort]) => () => run(`${model} ${effort ?? '(none)'}`, { model, ...(effort ? { effort } : {}) })));
  const s = await run('real start low', { model: 'claude-sonnet-5', effort: 'low' });
  await run('real resume high', { model: 'claude-sonnet-5', effort: 'high', resume: s.session });
} else {
  const MODELS = (process.env.PROBE_MODELS ?? 'claude-opus-5-5,claude-sonnet-5-5,claude-sonnet-4-6,claude-haiku-4-5-20251001').split(',');
  const LEVELS = process.env.PROBE_ALL_LEVELS === '1' ? [undefined, 'low', 'medium', 'high', 'xhigh', 'max'] : [undefined, 'low', 'xhigh'];
  const model = 'claude-sonnet-5';
  await pool([
    ...MODELS.flatMap((m) => LEVELS.map((effort) => () => run(`${m} ${effort ?? '(none)'}`, { model: m, ...(effort ? { effort } : {}) }))),
    () => run('not a level: turbo', { model, effort: 'turbo' }),
    () => run('env max, option low', { model, effort: 'low' }, { CLAUDE_CODE_EFFORT_LEVEL: 'max' }),
    () => run('env max, no option', { model }, { CLAUDE_CODE_EFFORT_LEVEL: 'max' }),
    () => run('CLAUDE_EFFORT max, no option', { model }, { CLAUDE_EFFORT: 'max' }),
  ]);
  const s = await run('start low', { model, effort: 'low' });
  await run('resume high', { model, effort: 'high', resume: s.session });
  await run('resume none', { model, resume: s.session });
}
server.close();
rmSync(cwd, { recursive: true, force: true });
process.exit(0);
