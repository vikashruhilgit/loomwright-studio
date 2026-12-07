// Probe 18 (lq8, D60): does a fully isolated Agent SDK session (settingSources [], Loomwright by path, nothing else of
// the user's) authenticate on the Mac's stored CLI login when its env carries NO credential at all, as the `cli-login`
// run provider builds it? And does a `claude -p` child of such a session (a Loomwright lane) inherit no key?
// D27's probe 4 (2026-09-29) found `settingSources: []` failing with "OAuth session expired and could not be
// refreshed" while `['user']` worked; this re-asks that question on SDK 0.3.284.
//
// Run from a plain terminal (not inside another Claude session, whose host auth would answer instead):
//   env -i HOME="$HOME" PATH="$PATH" USER="$USER" LW_PATH="$HOME/.claude/plugins/cache/atelier/loomwright/<version>" \
//     node p18-cli-login-isolated-auth.mjs
// It makes two tiny calls on the stored login. It prints only `apiKeySource`, success and the first words of each
// answer, never an account or a token.
//
// Not answered here (NEEDS VERIFICATION, docs/OPEN_QUESTIONS.md): whether an isolated session can REFRESH an expired
// stored access token. Re-run this the day after `claude auth status`'s `loginExpiresAt` passes, before any normal CLI
// use refreshes it.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const credentialVars = Object.keys(process.env).filter((k) => k.startsWith('ANTHROPIC_') || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDE_CONFIG_DIR');
if (credentialVars.length > 0) {
  console.log(`refusing: the env carries ${credentialVars.join(', ')}; run it under env -i (see header).`);
  process.exit(2);
}
const env = { HOME: process.env.HOME, PATH: process.env.PATH, USER: process.env.USER };
const cwd = mkdtempSync(join(tmpdir(), 'p18-'));
const plugins = process.env.LW_PATH ? [{ type: 'local', path: process.env.LW_PATH }] : [];

async function once(label, prompt, extra = {}) {
  let apiKeySource = null;
  let result = null;
  try {
    for await (const m of query({ prompt, options: { settingSources: [], plugins, env, cwd, maxTurns: 3, ...extra } })) {
      if (m.type === 'system' && m.subtype === 'init') apiKeySource = m.apiKeySource;
      if (m.type === 'result') result = { is_error: m.is_error, subtype: m.subtype, text: String(m.result ?? '').slice(0, 60) };
    }
  } catch (err) {
    result = { threw: String(err?.message ?? err).split('\n')[0].slice(0, 160) };
  }
  console.log(JSON.stringify({ label, settingSources: [], apiKeySource, result }));
}

await once('isolated session on the stored login', 'Reply with the single word ok.');
// A lane is a `claude -p` the session starts from its Bash tool: it must see no key in its env.
await once('a Bash child sees no key', 'Run exactly this bash command and reply with only its output: printenv ANTHROPIC_API_KEY || echo no-key', { allowedTools: ['Bash'] });
