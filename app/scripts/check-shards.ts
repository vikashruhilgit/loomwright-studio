#!/usr/bin/env node
// CI splits the screen tests over several machines. This asks Playwright what each one would run, and fails unless every
// test, and every spec file in e2e/, runs on exactly one of them. It starts no app.
//
//   node scripts/check-shards.ts
import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const APP = fileURLToPath(new URL("..", import.meta.url));
const SPEC = /\.(spec|test)\.[cm]?[jt]sx?$/;

/** A test's id and its file. */
type Tests = ReadonlyMap<string, string>;
interface Suite {
  readonly specs?: readonly { readonly id: string; readonly file: string }[];
  readonly suites?: readonly Suite[];
}

/** The machines in ci.yml: `[1, 2, …]`. Each has to ask for its own part of as many as there are. */
export function machines(workflow: string): number[] {
  const list = /^ +shard: \[([\d, ]+)\]$/m.exec(workflow)?.[1]?.split(",").map(Number) ?? [];
  if (list.length === 0 || list.some((n, i) => n !== i + 1)) throw new Error("ci.yml has no `shard: [1, 2, …]` that counts up from 1");
  if (!workflow.includes("npm run e2e -- --shard=${{ matrix.shard }}/${{ strategy.job-total }}")) throw new Error("ci.yml doesn't give each machine its own shard of `npm run e2e`");
  return list;
}

/** What is wrong, one line each. `files` are the spec files on disk. */
export function problems(all: Tests, shards: readonly Tests[], files: readonly string[]): string[] {
  const times = new Map([...all.keys()].map((id): [string, number] => [id, 0]));
  for (const id of shards.flatMap((shard) => [...shard.keys()])) times.set(id, (times.get(id) ?? 0) + 1);
  const named = new Map([...shards.flatMap((shard) => [...shard]), ...all]);
  const listed = new Set(all.values());
  return [
    ...(all.size === 0 ? ["there are no tests"] : []),
    ...files.filter((file) => !listed.has(file)).map((file) => `${file}: no test of it is in the full list`),
    ...[...times].filter(([id, n]) => n !== 1 || !all.has(id)).map(([id, n]) => `${named.get(id)}: test ${id} runs ${n} times${all.has(id) ? "" : " and is not in the full list"}`),
  ];
}

/** The same command CI runs, asked only for its list. */
async function list(...options: string[]): Promise<Tests> {
  const { stdout } = await promisify(execFile)("npm", ["run", "--silent", "e2e", "--", "--list", "--reporter=json", ...options], { cwd: APP, maxBuffer: 1 << 28 });
  const tests = new Map<string, string>();
  const read = (suite: Suite): void => {
    for (const spec of suite.specs ?? []) tests.set(spec.id, spec.file);
    for (const inner of suite.suites ?? []) read(inner);
  };
  for (const suite of (JSON.parse(stdout) as { suites: Suite[] }).suites) read(suite);
  return tests;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const count = machines(readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"));
  const [all, ...shards] = await Promise.all([list(), ...count.map((n) => list(`--shard=${n}/${count.length}`))]);
  const files = readdirSync(`${APP}/e2e`, { recursive: true, encoding: "utf8" }).map((file) => `e2e/${file}`).filter((file) => SPEC.test(file));
  const wrong = problems(all, shards, files);
  for (const line of wrong) console.error(`check-shards: ${line}`);
  if (wrong.length > 0) process.exit(1);
  console.log(`check-shards: ok, ${all.size} tests in ${files.length} files, each on one machine (${shards.map((shard) => shard.size).join(" + ")})`);
}
