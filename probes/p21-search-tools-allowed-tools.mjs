// Probe 21: does a kernel-style session (settingSources: [], no tools option) get the Glob and Grep tools, and does
// naming them in `allowedTools` change that? Live case: event 122534 (2026-12-14), where Manager session 601 could only
// Read paths it already knew and escalated `cannot_answer`; D96's fix passes `allowedTools` with the policy's own Glob
// and Grep.
//   none      : no `allowedTools`.
//   search    : `allowedTools: ["Glob", "Grep"]`.
//   read      : `allowedTools: ["Read"]` (does naming any tool change the set, or only the search tools?).
// For each variant it records the `system/init` tool list (count, and whether Glob, Grep, Read, Bash are in it) and
// the CLI version, then aborts. `system/init` arrives before any model call, so the probe needs no working credential.
// Credentials: none. ANTHROPIC_API_KEY is an invalid stub, every other auth variable is removed, and CLAUDE_CONFIG_DIR
// is a fresh empty temp dir, so the CLI cannot read the owner's login. A model call, if one is made, fails auth.
// Usage: cd probes && npm install && node p21-search-tools-allowed-tools.mjs > out.json
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.on('unhandledRejection', (e) => { console.log(`THREW: ${String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300)}`); process.exit(1); });

const base = process.env.PROBE_TMP || tmpdir();
const STRIP = /^(ANTHROPIC_|CLAUDE_CODE_OAUTH|CLAUDE_CONFIG_DIR$|AWS_|GOOGLE_|VERTEX|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$)/;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !STRIP.test(k)));
env.ANTHROPIC_API_KEY = 'sk-ant-api03-probe21-invalid-stub';

async function variant(name, allowedTools) {
  const cwd = realpathSync(mkdtempSync(join(base, `p21-${name}-`)));
  const config = realpathSync(mkdtempSync(join(base, `p21-config-${name}-`)));
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 60_000);
  const options = {
    cwd, settingSources: [], permissionMode: 'default', maxTurns: 1, abortController: ac,
    env: { ...env, CLAUDE_CONFIG_DIR: config },
    ...(allowedTools === undefined ? {} : { allowedTools }),
  };
  const row = { variant: name, allowedTools: allowedTools ?? null };
  try {
    for await (const m of query({ prompt: 'Reply OK.', options })) {
      if (m.type === 'system' && m.subtype === 'init') {
        const tools = m.tools ?? [];
        Object.assign(row, {
          cli_version: m.claude_code_version ?? null,
          tool_count: tools.length,
          has: Object.fromEntries(['Glob', 'Grep', 'Read', 'Bash', 'Edit', 'Write'].map((t) => [t, tools.includes(t)])),
          tools: [...tools].sort(),
        });
        ac.abort();
        break;
      }
    }
  } catch (e) {
    if (row.tool_count === undefined) row.error = String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300);
  } finally {
    clearTimeout(timer);
  }
  return row;
}

const out = { date: new Date().toISOString(), node: process.version, runs: [] };
for (const [name, allowed] of [['none', undefined], ['search', ['Glob', 'Grep']], ['read', ['Read']]]) out.runs.push(await variant(name, allowed));
console.log(JSON.stringify(out, null, 2));
