// D235, Loomwright runs: noted, never refused. The first half runs anywhere; the second asks macOS itself, with
// made-up secrets in throwaway folders (CI's `fence-macos` job).
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { macosFence } from "../src/fence/macos.js";
import { FENCE_NOTED_EVENT, RunNotes } from "../src/fence/run-notes.js";
import { writeFenceSetting } from "../src/fence/setting.js";
import type { Fence, FenceNote, FenceScope } from "../src/fence/types.js";
import { Store } from "../src/store/index.js";
import { events } from "./loop-helpers.js";

let root: string;
let store: Store;
beforeEach(() => {
  root = realpathSync(mkdtempSync(process.platform === "darwin" ? "/private/tmp/sfn-" : join(tmpdir(), "sfn-")));
  store = new Store({ dataDir: join(root, "data") });
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});
const session = (): number => Number(store.prepare("INSERT INTO sessions (agent, cwd, status, created_at, updated_at) VALUES ('a', '/', 'running', '2026-01-01', '2026-01-01')").run().lastInsertRowid);
const command = { command: "/bin/bash", args: ["-c", "true"] };

describe("what a run is noted for", () => {
  function setup(over: Partial<Fence> = {}) {
    let hear: ((tag: string, note: FenceNote) => void) | undefined;
    const scopes: FenceScope[] = [];
    let stops = 0;
    const fence: Fence = {
      check: () => ({ ok: true }),
      wrap: () => {
        throw new Error("a run is never refused anything");
      },
      listen: () => ({ stop: async () => [] }),
      note: (c, scope) => {
        scopes.push(scope);
        return { command: "NOTE", args: [c.command, ...c.args] };
      },
      follow: (_prefix, onNote) => {
        hear = onNote;
        return () => void (stops += 1);
      },
      ...over,
    };
    const notes = new RunNotes({ store, fence, homeDir: root, apiPort: () => 4321, now: () => new Date("2026-01-02T00:00:00Z") });
    return { notes, scopes, say: (tag: string, note: FenceNote) => hear?.(tag, note), stops: () => stops };
  }

  it("counts what was heard for each session and writes it once, the serious things first", () => {
    const t = setup();
    const [a, b] = [session(), session()];
    expect(t.notes.wrap(command, { sessionId: a, cwd: root })).toEqual({ command: "NOTE", args: ["/bin/bash", "-c", "true"] });
    t.notes.wrap(command, { sessionId: b, cwd: root });
    const [ta, tb] = t.scopes.map((s) => s.tag) as [string, string];
    t.say(ta, { program: "npm", what: "w", serious: false });
    t.say(ta, { program: "npm", what: "w", serious: false });
    t.say(ta, { program: "git", what: "s", serious: true });
    t.say(tb, { program: "x", what: "y", serious: false });
    t.notes.write();
    t.notes.write();
    expect(events(store, FENCE_NOTED_EVENT).map((e) => e.payload)).toEqual([
      { noted: [{ program: "git", what: "s", serious: true, count: 1 }, { program: "npm", what: "w", serious: false, count: 2 }], more: 0 },
      { noted: [{ program: "x", what: "y", serious: false, count: 1 }], more: 0 },
    ]);
    t.say(ta, { program: "late", what: "z", serious: false });
    t.notes.stop();
    expect(t.stops()).toBe(1);
    expect(events(store, FENCE_NOTED_EVENT)).toHaveLength(3);
  });

  it("keeps a noisy run's notes small and says how many are left out", () => {
    const t = setup();
    const id = session();
    t.notes.wrap(command, { sessionId: id, cwd: root });
    for (let i = 0; i < 700; i += 1) t.say((t.scopes[0] as FenceScope).tag, { program: "p", what: `w${i}`, serious: false });
    t.notes.stop();
    const p = events(store, FENCE_NOTED_EVENT)[0]?.payload as { noted: unknown[]; more: number };
    expect([p.noted.length, p.more]).toEqual([40, 660]);
  });

  it("lets the run start as it is when the switch is off, when it can't note, and when noting fails", () => {
    const id = session();
    expect(setup({ note: () => undefined }).notes.wrap(command, { sessionId: id, cwd: root })).toBeUndefined();
    expect(setup({ note: () => { throw new Error("no"); } }).notes.wrap(command, { sessionId: id, cwd: root })).toBeUndefined();
    writeFenceSetting(store, "off", new Date());
    expect(setup().notes.wrap(command, { sessionId: id, cwd: root })).toBeUndefined();
  });
});

// macOS always reports what Apple's own programs do, but can leave out single reports about others (key-fence.md, "What
// macOS doesn't tell"). So what a test expects in the notes is done by Apple's: `bash`, `cat`, `curl`, `/usr/bin/git`.
describe.skipIf(process.platform !== "darwin")("noting on macOS itself", () => {
  it("refuses nothing, and writes down what the fence would have refused", async () => {
    const p = (r: string): string => join(root, r);
    for (const d of ["ws", "home", "out"]) mkdirSync(p(d));
    writeFileSync(p("data/token"), "MADEUP-SECRET");
    const server = createServer((_q, r) => r.end("API-ANSWER"));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const port = (server.address() as { port: number }).port;
    spawnSync("/bin/bash", ["-c", "git init -q; git config user.name a; git config user.email a@example.com; git commit -q --allow-empty -m one"], { cwd: p("ws") });
    const notes = new RunNotes({ store, fence: macosFence(), homeDir: p("home"), apiPort: () => port, now: () => new Date() });
    const id = session();
    const script = [
      `cat ${p("data/token")}; echo`,
      `curl -s -m 5 http://127.0.0.1:${port}/; echo`,
      `echo x > ${p("out/file")} && echo WROTE`,
      "git config studio.test 1 && echo CONFIG; echo '# x' >> .git/config",
      `kill -0 ${process.pid} && echo SIGNAL`,
      "ps -p $$ >/dev/null && echo PS",
      "/usr/bin/sandbox-exec -p '(version 1)(allow default)(deny file-read* (literal \"/x\"))' /bin/echo NESTED",
      "f=$(mktemp) && rm $f && echo TEMP",
      "git worktree add -q wt -b other && git worktree remove wt && echo WORKTREE",
      `(sh -c 'sleep 0.3; cat ${p("data/token")} > ${p("out/late")}' &)`,
    ].join("\n");
    const w = notes.wrap({ command: "/bin/bash", args: ["-c", script] }, { sessionId: id, cwd: p("ws") });
    if (w === undefined) throw new Error("this Mac can't note");
    // The listener needs a moment before it hears anything; a real run lasts longer than that.
    await new Promise((r) => setTimeout(r, 2_000));
    const out = await new Promise<string>((ok) => {
      let s = "";
      const c = spawn(w.command, w.args, { cwd: p("ws"), stdio: ["ignore", "pipe", "inherit"] });
      c.stdout.on("data", (d: Buffer) => (s += d.toString()));
      c.once("close", () => ok(s));
    });
    for (const want of ["MADEUP-SECRET", "API-ANSWER", "WROTE", "CONFIG", "SIGNAL", "PS", "NESTED", "TEMP", "WORKTREE"]) expect(out).toContain(want);
    await new Promise((r) => setTimeout(r, 2_500));
    notes.stop();
    server.close();
    const said = JSON.stringify(events(store, FENCE_NOTED_EVENT).map((e) => e.payload));
    for (const want of ["data/token", "tried to start /bin/ps", "tried to start /usr/bin/sandbox-exec", "tried to call Studio itself", "outside its own folders", "git's hooks or settings"]) expect(said).toContain(want);
  }, 40_000);

  // `/usr/bin` has Apple's, which start from inside Xcode when that is the chosen one.
  const there = (c: string): boolean => spawnSync(c, ["--version"], { timeout: 20_000 }).status === 0;
  const PY = (secret: string): string => `import subprocess, time; print(open(${JSON.stringify(secret)}).read(), flush=True); subprocess.run(["/bin/echo", "CHILD"]); time.sleep(1)`;
  const cases: readonly (readonly [string, (secret: string) => string[], string])[] = [
    ...["/usr/bin/python3", "/opt/homebrew/bin/python3", "/opt/homebrew/bin/python3.13"].map((c) => [c, (secret: string) => ["-c", PY(secret)], "MADEUP-SECRET\nCHILD\n"] as const),
    ["/usr/bin/git", (secret) => ["-c", `alias.x=!sleep 1; /bin/echo CHILD`, "-c", `include.path=${secret}`, "x"], "CHILD\n"],
  ];
  it.each(cases.filter(([c]) => there(c)))("starts %s, lets it start a program, and keeps it in the notes if it is Apple's", async (program, args, says) => {
    const secret = join(root, "data", "token");
    writeFileSync(secret, program.endsWith("git") ? "" : "MADEUP-SECRET");
    const notes = new RunNotes({ store, fence: macosFence(), homeDir: join(root, "home"), apiPort: () => undefined, now: () => new Date() });
    const w = notes.wrap({ command: program, args: args(secret) }, { sessionId: session(), cwd: root });
    if (w === undefined) throw new Error("this Mac can't note");
    await new Promise((r) => setTimeout(r, 2_000));
    const r = spawnSync(w.command, w.args, { cwd: root, encoding: "utf8", timeout: 20_000 });
    expect([r.status, r.stdout]).toEqual([0, says]);
    await new Promise((ok) => setTimeout(ok, 2_500));
    notes.stop();
    const noted = events(store, FENCE_NOTED_EVENT).flatMap((e) => (e.payload as { noted: { program: string; what: string }[] }).noted);
    if (program.startsWith("/usr/bin/")) expect(noted.filter((n) => /python|git/i.test(n.program)).map((n) => n.what).join("\n")).toContain("data/token");
  }, 60_000);
});
