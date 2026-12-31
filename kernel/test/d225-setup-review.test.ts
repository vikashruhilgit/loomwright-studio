// D225: the kernel's read of Loomwright's setup review. Every script here is a stub in a throwaway folder: no test runs
// Loomwright, reads this Mac's setup or approves anything.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApiServer } from "../src/api/server.js";
import { registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { isSetupReviewAsk, setupReviewPart } from "../src/console/setup-review.js";
import type { ContributedRouteRequest, ContributedRouteResponse, RouteCaller } from "../src/features/contribution.js";
import { parseSetupReview } from "../src/loomwright/setup-review-parse.js";
import type { SetupReview } from "../src/loomwright/setup-review-parse.js";
import { MACHINE_REVIEW_DIR, registerSetupReviews, runReview, setupChangeWaits, setupReviewsOf } from "../src/loomwright/setup-review.js";
import type { SetupReviewDeps } from "../src/loomwright/setup-review.js";
import { matchLoomwrightScript } from "../src/sessions/loomwright-scripts.js";
import { Store } from "../src/store/store.js";

const T0 = new Date("2026-12-27T10:00:00.000Z");
const ID = "b".repeat(64);
const SECRET = "SECRET-LINE-123";
/** A real document (Loomwright branch c0f7ba0f, a throwaway home, no approved file), cut to a few changes. */
const REAL = readFileSync(new URL("./fixtures/loomwright/setup-review-first-approval.json", import.meta.url), "utf8");

const change = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: "instruction", scope: "user:claude", name: "CLAUDE.md", label: "CLAUDE.md", change: "changed", refuses_run: true, cannot_approve: null, source: null, entry: "file", not_shown: null,
  added: [{ text: `token ${SECRET}`, masked: [[6, 21]] }], removed: [{ text: "old", masked: [], cut: true }], lines_added: 1, lines_removed: 1, lines_omitted: 0, ...over,
});
const doc = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema_version: 1, status: "changes", review_id: ID, can_approve: true, lines: "shown", project: "/p", repo_key: "a/b", approved_file: "present", cli: { approved: "1", actual: "2" },
  changes: [change()], counts: { changes: 1, cannot_approve: 0, first_approval: 0, via_git: 0 }, unreadable: [], ...over,
});
const NOTHING = { status: "none", can_approve: false, changes: [], counts: { changes: 0, cannot_approve: 0, first_approval: 0, via_git: 0 } };

let tmp: string;
let install: string;
let project: string;
let store: Store;
let unregister: () => void;

/** The stub Loomwright: `body` is its whole `config-integrity.sh`. */
const script = (body: string): void => writeFileSync(join(install, "scripts", "config-integrity.sh"), `#!/bin/bash\n${body}\n`);
/** A stub that logs its start and end, waits, and prints `document`. */
const answers = (document: Record<string, unknown>, code = 0, wait = "0"): void => {
  writeFileSync(join(tmp, "doc.json"), JSON.stringify(document));
  script(`echo "start $*" >> "${tmp}/log"; sleep ${wait}; cat "${tmp}/doc.json"; echo "noise ${SECRET}" >&2; echo end >> "${tmp}/log"; exit ${code}`);
};
const log = (): string[] => (existsSync(join(tmp, "log")) ? readFileSync(join(tmp, "log"), "utf8").trim().split("\n") : []);

function register(over: Partial<SetupReviewDeps> = {}): void {
  unregister?.();
  unregister = registerSetupReviews({ store, now: () => T0, installOf: () => install, projects: () => [{ workspace_id: 3, path: project }], ...over });
}

async function call(method: "GET" | "POST", path: string, client: RouteCaller["client"] | undefined = "app", body?: unknown): Promise<ContributedRouteResponse> {
  const route = setupReviewPart.routes.find((r) => r.method === method && r.path === `/loomwright/setup-review${path}`)!;
  return route.handler({ store, now: () => T0, body, params: {}, query: new URLSearchParams(), ...(client === undefined ? {} : { caller: { client } }) } as unknown as ContributedRouteRequest);
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d225-review-"));
  install = join(tmp, "loomwright");
  project = join(tmp, "my project");
  mkdirSync(join(install, "scripts"), { recursive: true });
  mkdirSync(project);
  store = new Store({ dataDir: join(tmp, "data") });
  unregister = () => undefined;
  register();
});
afterEach(() => {
  unregister();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("parseSetupReview", () => {
  it("reads Loomwright's real document: names, counts and reasons in the review, the lines apart", () => {
    const { review, lines } = parseSetupReview(0, REAL);
    expect(review).toMatchObject({ state: "changes", reason: null, can_approve: true, approved_file: "absent", counts: { cannot_approve: 1 } });
    expect(review.review_id).toMatch(/^[0-9a-f]{64}$/);
    expect(review.changes.find((c) => c.kind === "mcp_server")).toMatchObject({ name: "demo", cannot_approve: "mcp_entry_unpinned" });
    expect(review.changes.find((c) => c.kind === "instruction")).toMatchObject({ not_shown: "first_approval", lines_omitted: 2 });
    expect(lines).toHaveLength(review.changes.length);
    expect(JSON.stringify(lines)).toContain("API_TOKEN=abcd1234efgh5678");
    expect(JSON.stringify(review)).not.toContain("API_TOKEN");
  });

  it("many files of one dependency folder are one change with their number (Loomwright 19.5.3)", () => {
    const folder = change({ scope: "repo", name: "web/node_modules/", label: "web/node_modules/ (12 instruction files)", change: "new", not_shown: "dependency_files", added: null, removed: null, lines_added: 24, lines_removed: 0, lines_omitted: 24, files: 12 });
    const { review, lines } = parseSetupReview(0, JSON.stringify(doc({ changes: [folder, change()], counts: { changes: 2, cannot_approve: 0, first_approval: 0, via_git: 0 } })));
    expect(review.changes[0]).toMatchObject({ not_shown: "dependency_files", files: 12, lines_omitted: 24 });
    expect(review.changes[1]).not.toHaveProperty("files");
    expect(lines[0]).toEqual({ added: null, removed: null });
    expect(parseSetupReview(0, JSON.stringify(doc({ changes: [change({ files: "many" })] }))).review).toMatchObject({ state: "unreadable", reason: "bad_answer" });
  });

  it("nothing changed is said only by a whole answer that says so", () => {
    expect(parseSetupReview(0, JSON.stringify(doc(NOTHING))).review).toMatchObject({ state: "none", review_id: ID });
    // Loomwright 19.3.0 answers a word it doesn't know with its usage line on stderr and exit 2.
    expect(parseSetupReview(2, "").review).toMatchObject({ state: "not_supported", review_id: null });
    expect(parseSetupReview(0, "").review).toMatchObject({ state: "unreadable", reason: "failed" });
    expect(parseSetupReview(null, "").review).toMatchObject({ state: "unreadable", reason: "failed" });
  });

  it("an unreadable setup keeps Loomwright's reasons and has no fingerprint, whatever the answer says", () => {
    const read = parseSetupReview(1, JSON.stringify(doc({ status: "unreadable", unreadable: [{ kind: "tool", name: "jq", why: "missing" }] })));
    expect(read.review).toMatchObject({ state: "unreadable", reason: "loomwright", review_id: null, can_approve: false, unreadable: [{ kind: "tool", name: "jq", why: "missing" }] });
  });

  it("an answer from inside a Claude session is no reading", () => {
    const hidden = doc({ lines: "in_session", review_id: null, can_approve: false, changes: [change({ added: null, removed: null })] });
    expect(parseSetupReview(0, JSON.stringify(hidden)).review).toMatchObject({ state: "unreadable", reason: "in_session" });
  });

  it("an answer that breaks the contract anywhere is refused whole, and its text is not quoted", () => {
    const bad: readonly [string, number, string][] = [
      ["not JSON", 0, `{"status": ${SECRET}`],
      ["another version", 0, JSON.stringify(doc({ schema_version: 2 }))],
      ["an unknown status", 0, JSON.stringify(doc({ status: "fine" }))],
      ["an exit that disagrees", 1, JSON.stringify(doc())],
      ["no fingerprint", 0, JSON.stringify(doc({ review_id: null }))],
      ["a malformed fingerprint", 0, JSON.stringify(doc({ review_id: "--confirm" }))],
      ["none with a change", 0, JSON.stringify(doc({ status: "none" }))],
      ["changes without one", 0, JSON.stringify(doc({ ...NOTHING, status: "changes" }))],
      ["a count that disagrees", 0, JSON.stringify(doc({ counts: { changes: 2, cannot_approve: 0, first_approval: 0 } }))],
      ["unread items under a good status", 0, JSON.stringify(doc({ unreadable: [{ kind: "a", name: "b", why: "c" }] }))],
      ["a change with no name", 0, JSON.stringify(doc({ changes: [change({ name: undefined })] }))],
      ["a line that is no text", 0, JSON.stringify(doc({ changes: [change({ added: [{ text: 1, masked: [] }] })] }))],
      ["a backwards mask", 0, JSON.stringify(doc({ changes: [change({ added: [{ text: "x", masked: [[3, 1]] }] })] }))],
    ];
    for (const [what, code, text] of bad) {
      const read = parseSetupReview(code, text);
      expect(read.review, what).toMatchObject({ state: "unreadable", reason: "bad_answer", review_id: null, can_approve: false, changes: [] });
      expect(JSON.stringify(read), what).not.toContain(SECRET);
    }
  });
});

describe("the reads", () => {
  it("nothing is read until it is asked for; then this Mac and each project are, one at a time", async () => {
    answers(doc(), 0, "0.2");
    expect((await call("GET", "")).body).toMatchObject({ reading: false, targets: [{ workspace_id: null, review: null }, { workspace_id: 3, review: null }] });
    expect(log()).toEqual([]);

    expect(await call("POST", "/read")).toMatchObject({ status: 202, body: { started: true, reading: true } });
    expect(await call("POST", "/read")).toMatchObject({ status: 202, body: { started: false } });
    const lines = call("POST", "/lines", "app", { workspace_id: 3 });
    await setupReviewsOf(store)!.readAll().done;
    await lines;
    const machine = join(store.dataDir, MACHINE_REVIEW_DIR);
    const [a, b] = [`start review --json --project ${machine}`, `start review --json --project ${project}`];
    expect(log()).toEqual([a, "end", b, "end", b, "end"]);
    const view = (await call("GET", "")).body as { targets: { review: SetupReview }[] };
    expect(view).toMatchObject({ reading: false, targets: [{ review: { state: "changes", review_id: ID, read_at: T0.toISOString() } }, { review: { counts: { changes: 1 } } }] });
    expect(view.targets[0]!.review).not.toHaveProperty("changes");
  });

  it("the lines go to the app that asked and are kept nowhere: not in the view, the database or a file", async () => {
    answers(doc());
    const read = await call("POST", "/lines", "app", { workspace_id: 3 });
    expect(read).toMatchObject({ status: 200, body: { workspace_id: 3, review: { review_id: ID, changes: [{ name: "CLAUDE.md" }] }, lines: [{ added: [{ text: `token ${SECRET}`, masked: [[6, 21]], cut: false }], removed: [{ cut: true }] }] } });
    const reviews = setupReviewsOf(store)!;
    expect(JSON.stringify(reviews.targets().map((t) => reviews.kept(t)))).not.toContain(SECRET);
    expect(reviews.kept(reviews.targets()[1]!)?.changes).toHaveLength(1);
    expect(JSON.stringify((await call("GET", "")).body)).not.toContain(SECRET);
    expect(store.prepare("SELECT count(*) FROM events").pluck().get()).toBe(0);
    store.close();
    for (const f of readdirSync(store.dataDir, { recursive: true, withFileTypes: true })) {
      if (f.isFile()) expect(readFileSync(join(f.parentPath, f.name)).includes(SECRET), f.name).toBe(false);
    }
  });

  it("the running thread stays free while a read runs", async () => {
    answers(doc(), 0, "0.3");
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 10);
    await setupReviewsOf(store)!.readAll().done;
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(5);
  });

  it("a read past its time limit is ended with everything it started, and is no reading", async () => {
    script(`trap 'echo cleaned >> "${tmp}/log"' EXIT; sleep 30 & echo $! > "${tmp}/child"; wait`);
    register({ timeoutMs: 300 });
    const { review } = await setupReviewsOf(store)!.readLines({ workspace_id: 3, path: project });
    expect(review).toMatchObject({ state: "unreadable", reason: "timeout", review_id: null });
    expect(log()).toEqual(["cleaned"]);
    const child = Number(readFileSync(join(tmp, "child"), "utf8"));
    // The signal has gone out, but the system may take a moment to clear the ended process away. Left alone it runs for 30 s.
    await expect.poll(() => { try { return process.kill(child, 0); } catch { return false; } }, { timeout: 2_000, interval: 10 }).toBe(false);
  });

  it("the kernel's stop ends the running read and starts none of the waiting ones", async () => {
    answers(doc(), 0, "30");
    const { done } = setupReviewsOf(store)!.readAll();
    while (log().length === 0) await new Promise((r) => setTimeout(r, 10));
    unregister();
    await done;
    expect(log()).toHaveLength(1);
    expect(setupReviewsOf(store)).toBeUndefined();
    expect(await call("GET", "")).toMatchObject({ status: 503 });
  });

  it("an answer past the size limit is stopped", async () => {
    script("exec yes 0123456789");
    const out = await runReview(join(install, "scripts", "config-integrity.sh"), [], { cwd: tmp, env: { PATH: "/usr/bin:/bin" }, timeoutMs: 20_000, signal: new AbortController().signal });
    expect(out).toEqual({ problem: "too_large" });
  });

  it("says why there is no reading: an old Loomwright, none at all, a folder that is gone", async () => {
    const read = async (path = project): Promise<unknown> => (await setupReviewsOf(store)!.readLines({ workspace_id: 3, path })).review;
    expect(await read()).toMatchObject({ state: "not_supported" });
    script("echo usage >&2; exit 2");
    expect(await read()).toMatchObject({ state: "not_supported" });
    expect(await read(join(tmp, "gone"))).toMatchObject({ state: "unreadable", reason: "no_folder" });
    register({ installOf: () => { throw new Error("none"); } });
    expect(await read()).toMatchObject({ state: "unreadable", reason: "no_loomwright" });
  });

  it("no key reaches the script's environment", async () => {
    script(`env > "${tmp}/env"; exit 2`);
    register({ baseEnv: { PATH: process.env.PATH, ANTHROPIC_API_KEY: "sk-test" } });
    await setupReviewsOf(store)!.readAll().done;
    expect(readFileSync(join(tmp, "env"), "utf8")).not.toContain("sk-test");
  });
});

describe("who may ask", () => {
  it("a session learns only whether a change waits", async () => {
    answers(doc());
    expect((await call("GET", "", "session")).body).toEqual({ waits: null });
    expect(await call("POST", "/read", "session")).toMatchObject({ status: 403, body: { error: "session_refused" } });
    expect(log()).toEqual([]);
    await setupReviewsOf(store)!.readAll().done;
    expect((await call("GET", "", "session")).body).toEqual({ waits: true });
  });

  it("the lines go to the app alone, and an unnamed caller is refused", async () => {
    answers(doc());
    for (const client of ["session", "cli"] as const) expect(await call("POST", "/lines", client, { workspace_id: 3 }), client).toMatchObject({ status: 403 });
    const route = setupReviewPart.routes.find((r) => r.path.endsWith("/lines"))!;
    expect(await route.handler({ store, now: () => T0, body: { workspace_id: 3 } } as unknown as ContributedRouteRequest)).toMatchObject({ status: 403 });
    expect(log()).toEqual([]);
  });

  it("a wrong body or project reads nothing", async () => {
    answers(doc());
    for (const body of [undefined, {}, { workspace_id: "3" }, { workspace_id: 3, path: "/etc" }]) expect(await call("POST", "/lines", "app", body)).toMatchObject({ status: 400 });
    expect(await call("POST", "/lines", "app", { workspace_id: 9 })).toMatchObject({ status: 404 });
    expect(log()).toEqual([]);
  });

  it("the API server refuses a marked session both asks before their body is read", () => {
    expect(isSetupReviewAsk("POST", "/loomwright/setup-review/read")).toBe(true);
    expect(isSetupReviewAsk("POST", "/loomwright/setup-review/lines")).toBe(true);
    expect(isSetupReviewAsk("GET", "/loomwright/setup-review")).toBe(false);
  });

  it("through the real API server: the app gets the lines, a marked session and a caller with no token don't", async () => {
    answers(doc());
    unregister();
    const id = store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, 't', 't') RETURNING id").pluck().get(project) as number;
    unregister = registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: { resumeSession: () => Promise.reject(new Error("never")), startSession: () => Promise.reject(new Error("no session in this test")), getSession: () => undefined },
      wrightSettings: () => undefined,
      baseEnv: { PATH: process.env.PATH },
      resolveInstall: () => ({ installPath: install, contract: {} as never }),
    });
    const server = await startApiServer({
      store,
      sessions: { stopAll: async () => [], abandonSession: () => { throw new Error("not in this test"); } },
      loop: { start: () => undefined, stop: async () => undefined },
      authProviders: [],
      token: "t".repeat(64),
      port: 0,
      routes: setupReviewPart.routes.map((r) => ({ ...r, owner: "console" })),
    });
    try {
      const ask = async (headers: Record<string, string>): Promise<{ status: number; text: string }> => {
        const res = await fetch(`http://127.0.0.1:${server.port}/loomwright/setup-review/lines`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ workspace_id: id }) });
        return { status: res.status, text: await res.text() };
      };
      const auth = { Authorization: `Bearer ${"t".repeat(64)}` };
      expect((await ask({})).status).toBe(401);
      const session = await ask({ ...auth, "x-studio-session": "41" });
      expect(session.status).toBe(403);
      expect(session.text).toContain("session_refused");
      expect(log()).toEqual([]);
      const app = await ask(auth);
      expect(app.status, app.text).toBe(200);
      expect(app.text).toContain(SECRET);
      expect(JSON.stringify(store.prepare("SELECT payload_json FROM events").pluck().all())).not.toContain(SECRET);
    } finally {
      await server.close();
    }
  });

  it("no session's own call reaches approve, review or diff, even where a policy admits the script", () => {
    const path = "/lw/scripts/config-integrity.sh";
    for (const coordinator of [false, true]) {
      const admitted = (args: string): boolean => matchLoomwrightScript(`bash ${path} ${args}`, [path], "automate_run", undefined, coordinator) !== undefined;
      for (const args of ["approve --confirm", "review --json", "diff", '"approve"']) expect(admitted(args), args).toBe(false);
      expect(admitted("check --json")).toBe(true);
    }
  });
});

describe("setupChangeWaits", () => {
  const review = (state: SetupReview["state"], approved_file = "present"): SetupReview => ({ ...parseSetupReview(0, JSON.stringify(doc())).review, state, approved_file, read_at: "", took_ms: 0 });
  it("says no only when everything was read", () => {
    expect(setupChangeWaits([review("none"), review("changes")])).toBe(true);
    expect(setupChangeWaits([review("none"), review("none")])).toBe(false);
    expect(setupChangeWaits([review("none"), undefined])).toBeNull();
    expect(setupChangeWaits([review("none"), review("unreadable")])).toBeNull();
    expect(setupChangeWaits([review("not_supported")])).toBeNull();
    // With no approved list the check is off and stops nothing.
    expect(setupChangeWaits([review("changes", "absent")])).toBe(false);
  });
});
