// Every committed incident fixture (test/fixtures/incidents/*/fixture.json) is scrubbed: no machine paths, e-mail
// addresses or tokens, every JSON column still JSON, and every row loadable at its last moment. See ./replay/README.md.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanUpMoments, loadIncident, momentOf } from "./replay/harness.js";

const ROOT = join(dirname(new URL(import.meta.url).pathname), "fixtures", "incidents");
const NAMES = readdirSync(ROOT).filter((n) => existsSync(join(ROOT, n, "fixture.json")));

const LEAKS: readonly [string, RegExp][] = [
  ["a home path", /\/Users\/|\/home\/[a-z]/],
  ["the live data dir", /\.loomwright-studio/],
  ["the live checkout", /studio-work/],
  ["an e-mail address", /[A-Za-z0-9._%+-]+@(?!example\.invalid)[A-Za-z0-9-]+\.[A-Za-z]{2,}/],
  ["a GitHub token", /\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]{10,}/],
  ["an Anthropic key", /\bsk-ant-/],
  ["a Slack token", /\bxox[abprs]-/],
  ["a per-user temp folder", /\/var\/folders\/(?!xx\/yy)/],
];

afterEach(cleanUpMoments);

describe("incident fixtures are scrubbed and loadable", () => {
  it("there is at least one", () => {
    expect(NAMES.length).toBeGreaterThan(0);
  });

  for (const name of NAMES) {
    it(`${name}: no machine path, e-mail or token`, () => {
      const text = readFileSync(join(ROOT, name, "fixture.json"), "utf8");
      for (const [what, re] of LEAKS) expect(re.test(text), `${name} holds ${what}: ${re.exec(text)?.[0] ?? ""}`).toBe(false);
    });

    it(`${name}: every JSON column parses, and the whole fixture loads at its last event`, () => {
      const fx = loadIncident(name);
      for (const rows of Object.values(fx.tables)) for (const row of rows) for (const [k, v] of Object.entries(row)) if (k.endsWith("_json") && typeof v === "string") expect(() => JSON.parse(v), `${name} ${k}`).not.toThrow();
      const last = Math.max(...fx.tables.events.map((e) => e.id as number));
      const m = momentOf(fx, { cut: last + 1, now: "2999-01-01T00:00:00.000Z", coordinator: fx.tables.lane_runs[0]?.coordinator_session as number });
      expect(m.store.prepare("SELECT COUNT(*) FROM events").pluck().get()).toBe(fx.tables.events.length);
      m.close();
    });
  }
});
