// Probe 24 (D199): does the SDK's `tools` option leave a session with only the built-in tools it names, and the kernel's
// in-process MCP tools beside them? "Help me decide"'s check passes it, so it is told of no write, shell or web tool.
//   default : a kernel-style launch (allowedTools Glob, Grep; one in-process MCP tool), no `tools`.
//   only    : the same with `tools: ["Read", "Glob", "Grep"]`.
// Records the `system/init` tool list, then aborts. No model call is needed, and no credential is used (as p21).
// Usage: cd probes && npm install && node p24-only-listed-tools.mjs > out.json
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.on('unhandledRejection', (e) => { console.log(`THREW: ${String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300)}`); process.exit(1); });

const STRIP = /^(ANTHROPIC_|CLAUDE_CODE_OAUTH|CLAUDE_CONFIG_DIR$|AWS_|GOOGLE_|VERTEX|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$)/;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !STRIP.test(k)));
env.ANTHROPIC_API_KEY = 'sk-ant-api03-probe24-invalid-stub';
env.ENABLE_TOOL_SEARCH = 'false'; // as the kernel launches (tool deferral off)

async function variant(name, extra) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `p24-${name}-`)));
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 60_000);
  const kernel = createSdkMcpServer({ name: 'kernel', version: '1', tools: [tool('kernel_note', 'Record.', {}, async () => ({ content: [] }))] });
  const row = { variant: name, ...extra };
  try {
    for await (const m of query({
      prompt: 'Reply OK.',
      options: { cwd: dir, model: 'claude-sonnet-5-5', settingSources: [], strictMcpConfig: true, permissionMode: 'default', allowedTools: ['Glob', 'Grep'], mcpServers: { kernel }, maxTurns: 1, abortController: ac, env: { ...env, CLAUDE_CONFIG_DIR: dir }, ...extra },
    })) {
      if (m.type === 'system' && m.subtype === 'init') {
        Object.assign(row, { cli_version: m.claude_code_version ?? null, model: m.model, session_tools: [...(m.tools ?? [])].sort() });
        ac.abort();
        break;
      }
    }
  } catch (e) {
    if (row.session_tools === undefined) row.error = String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300);
  } finally {
    clearTimeout(timer);
  }
  return row;
}

console.log(JSON.stringify({ date: new Date().toISOString(), node: process.version, runs: await Promise.all([variant('default', {}), variant('only', { tools: ['Read', 'Glob', 'Grep'] })]) }, null, 2));
