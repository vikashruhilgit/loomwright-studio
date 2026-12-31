// A Studio with a made-up Yahoo mailbox connected (D320): never the real Yahoo, the Keychain or a mailbox.
import { emailTools } from "../src/integrations/email/tools.js";
import { createYahooConnector } from "../src/integrations/email/yahoo/connector.js";
import type { YahooConnector } from "../src/integrations/email/yahoo/connector.js";
import type { YahooDeps } from "../src/integrations/email/yahoo/service.js";
import type { ContributedToolContext } from "../src/features/index.js";
import { fakeKeychain } from "./fixtures/mcp-fake.js";
import type { FakeKeychain } from "./fixtures/mcp-fake.js";
import { startFakeYahoo } from "./fixtures/yahoo-fake.js";
import type { FakeYahoo } from "./fixtures/yahoo-fake.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

export const HOME = "sam.home@example.test";
export const PASSWORD = "abcdefghijklmnop";
export const ALL = ["email_search", "email_read", "email_draft", "email_send"];

export interface YahooRig {
  readonly env: LoopEnv;
  readonly y: FakeYahoo;
  readonly kc: FakeKeychain;
  readonly deps: YahooDeps;
  readonly connector: YahooConnector;
  readonly session: number;
  connect(address?: string, password?: string): ReturnType<YahooConnector["connect"]>;
  tool(action: string, args: Record<string, unknown>, mailboxes?: Record<string, readonly string[]>): Promise<string>;
  close(): Promise<void>;
}

export async function yahooRig(): Promise<YahooRig> {
  const env = loopEnv("2026-12-28T10:00:00.000Z");
  const y = await startFakeYahoo();
  y.passwords.set(HOME, PASSWORD);
  const kc = fakeKeychain();
  const deps: YahooDeps = { servers: y.servers, times: { wholeMs: 8_000, lookMs: 6_000 }, smtpTimes: { answerMs: 400, acceptMs: 400 }, copyWaitMs: 5 };
  const connector = createYahooConnector({ ...deps, keychain: kc.reader, writer: kc.writer, deleter: kc.deleter });
  const session = Number(env.store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
  return {
    env,
    y,
    kc,
    deps,
    connector,
    session,
    connect: (address = HOME, password = "abcd efgh ijkl mnop") => connector.connect(env.store, { address, password }, env.now),
    async tool(action, args, mailboxes = { [HOME]: ALL }) {
      const found = emailTools(env.store, { gmail: [...new Set(Object.values(mailboxes).flat())], mailboxes }, { keychain: kc.reader, yahoo: deps }).find((t) => t.serverTool === action);
      if (found === undefined) throw new Error(`no tool ${action}`);
      for (const [key, schema] of Object.entries(found.shape as unknown as Record<string, { parse(v: unknown): unknown }>)) schema.parse(args[key]);
      return String(await found.handler(args as never, { store: env.store, sessionId: session, now: env.now, stepKey: (k: string) => k } as unknown as ContributedToolContext));
    },
    async close() {
      await y.close();
      env.cleanup();
    },
  };
}

/** What the untrusted wrapper of a tool's answer holds. */
export function inside(result: string): unknown {
  const m = /<untrusted-data source="[^"]*">\n?([\s\S]*?)\n?<\/untrusted-data>/.exec(result);
  if (m === null) throw new Error(`no wrapper in: ${result}`);
  return JSON.parse(m[1] as string);
}
