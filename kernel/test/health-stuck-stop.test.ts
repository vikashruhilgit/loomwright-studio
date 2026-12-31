// Stopping a process that looks stuck, by approval card (`../src/health/stuck-stop.ts` and `kill.ts`, D227 part 5, D318).
// The machine is faked and the signaller only records: no test here signals a process.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideApproval, getApproval } from "../src/approvals/store.js";
import { approvalCard } from "../src/gateway/cards.js";
import { makeHealthPart } from "../src/console/health.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { HealthSampler, commandHash } from "../src/health/index.js";
import type { ExecResult, HealthContext, HealthDeps, StuckProcess } from "../src/health/index.js";
import { FORCE_WITHIN_MS, KILL_GRACE_MS, recentKills, requestKill, settleKills } from "../src/health/kill.js";
import type { KillTarget } from "../src/health/kill.js";
import type { PsRow } from "../src/health/parse.js";
import { BusyWatch } from "../src/health/stuck.js";
import { parseAppPids, parseLsofPlaces, mayBeSessions, parsePsCloser } from "../src/health/stuck-stop.js";
import { Store } from "../src/store/store.js";

const T0 = Date.UTC(2026, 11, 31, 12, 0, 0);
const MIN = 60_000;
const SELF = 900;
const DATA = "/Users/o/.loomwright-studio";
const VITEST = "node /Users/o/shop/node_modules/.bin/vitest run --token SECRET";

interface Proc {
  row: PsRow;
  cores: number;
  cpu: number;
  uid: number;
  tty: string;
  cwd: string | undefined;
  program: string | undefined;
  /** Lines of `lsof` for its connections. */
  net?: string;
}

const lstart = (ms: number): string => {
  const d = new Date(ms).toUTCString(); // Thu, 31 Dec 2026 12:00:00 GMT
  const [, wd, day, mon, year, time] = /^(\w+), (\d+) (\w+) (\d+) ([\d:]+)/.exec(d) as RegExpExecArray;
  return `${wd} ${mon} ${day} ${time} ${year}`;
};
const cpuTime = (s: number): string => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`;

class World {
  now = T0;
  uid: number | undefined = 501;
  platform: NodeJS.Platform = "darwin";
  apps: string | undefined = '    pid = 413 type="UIElement"\n';
  readonly procs: Proc[] = [];
  readonly signals: string[] = [];
  readonly watch = new BusyWatch();
  signalWorks = true;
  /** Runs before each program the kernel runs, so a test can change the machine in the middle of a check. */
  before: (file: string, args: readonly string[]) => void = () => undefined;

  add(over: Partial<PsRow> = {}, rest: Partial<Omit<Proc, "row">> = {}): Proc {
    const row: PsRow = { pid: 4001, ppid: 1, pgid: 4000, cpu_pct: 99, rss_kb: 1024, startedAtMs: T0 - 60 * MIN, args: VITEST, ...over };
    const p: Proc = { row, cores: 1, cpu: 100, uid: 501, tty: "??", cwd: "/Users/o/shop", program: "/opt/homebrew/bin/node", ...rest };
    this.procs.push(p);
    return p;
  }
  readonly deps: HealthDeps & { signaller: { signal: (pid: number, signal: string) => boolean } } = {
    exec: async (file, args): Promise<ExecResult> => {
      this.before(file, args);
      const out = (stdout: string): ExecResult => ({ ok: true, stdout, message: "" });
      const pids = args.includes("-p") ? new Set(args[args.indexOf("-p") + 1]?.split(",").map(Number)) : undefined;
      const some = this.procs.filter((p) => pids === undefined || pids.has(p.row.pid));
      if (file === "/bin/ps" && pids === undefined) return out(["1 0 1 0.1 100 9:00.00 Mon Dec 28 08:00:00 2026 /sbin/launchd"].concat(some.map((p) => `${p.row.pid} ${p.row.ppid} ${p.row.pgid} ${p.row.cpu_pct} ${p.row.rss_kb} ${cpuTime(p.cpu)} ${lstart(p.row.startedAtMs)} ${p.row.args}`)).join("\n"));
      if (file === "/bin/ps") return out(some.map((p) => `${p.row.pid} ${p.uid} ${p.uid} ${p.tty} ${lstart(p.row.startedAtMs)} ${p.row.args}`).join("\n"));
      if (file.endsWith("lsof")) return out(some.map((p) => `p${p.row.pid}\n${p.cwd === undefined ? "" : `fcwd\nn${p.cwd}\n`}${p.program === undefined ? "" : `ftxt\nn${p.program}\nftxt\nn/usr/lib/dyld\n`}${p.net ?? ""}`).join(""));
      if (file.endsWith("lsappinfo") && this.apps !== undefined) return out(this.apps);
      return { ok: false, stdout: "", message: "none" };
    },
    os: { platform: "darwin", loadavg: () => [1, 1, 1], cpus: () => 12, totalmem: () => 2 ** 34, freemem: () => 2 ** 30, homedir: "/Users/o", tmpdir: "/tmp" },
    readText: () => undefined,
    fileExists: () => false,
    now: () => new Date(this.now),
    asleepSinceBoot: () => 0,
    selfPid: SELF,
    ownUid: () => this.uid,
    signaller: {
      signal: (pid, signal) => {
        this.signals.push(`${signal} ${pid}`);
        return this.signalWorks;
      },
    },
  };
  pass(ms: number): void {
    this.now += ms;
    for (const p of this.procs) p.cpu += (ms / 1000) * p.cores;
  }
  run(minutes: number): void {
    for (let t = 0; t < minutes * MIN; t += 15_000) {
      this.pass(15_000);
      this.watch.observe(this.procs.map((p) => ({ ...p.row, cpu_s: p.cpu })), this.now, this.now, () => 0);
    }
  }
  readonly rule = { busy: this.watch, afterMin: () => 10 };
  target(p: Proc = this.procs[0] as Proc): KillTarget {
    return { pid: p.row.pid, started_at: new Date(p.row.startedAtMs).toISOString(), cmd_hash: commandHash(p.row.args), stuck: true };
  }
}

const ctx: HealthContext = { checkouts: [], sessions: [], loomwright: { status: "absent", message: "" }, studio: { selfPid: SELF, dataDir: DATA } };

let dir: string;
let store: Store;
let w: World;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "studio-stuck-stop-"));
  store = new Store({ dataDir: dir });
  w = new World();
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
const ask = (target = w.target(), c = ctx) => requestKill(store, target, c, w.deps, w.rule);
const settle = (c = ctx) => settleKills(store, () => c, { ...w.deps, stuck: w.rule });
const cards = () => store.prepare("SELECT count(*) FROM approvals").pluck().get();
/** A card for the one stuck process, and the owner's answer to it. */
async function decided(decision: "once" | "deny"): Promise<number> {
  const a = await ask();
  if (!a.ok) throw new Error(a.message);
  decideApproval(store, { id: a.approval_id, decision, by: "owner", client: "app" }, new Date(w.now));
  return a.approval_id;
}
/** Why there is no card, or "offered". */
async function why(c = ctx): Promise<string> {
  const a = await ask(w.target(), c);
  return a.ok ? "offered" : a.message;
}

describe("the card", () => {
  it("names the process, its folder, its age and what is lost, never the command line, and is asked once", async () => {
    w.add();
    w.run(12);
    const a = await ask();
    expect(a).toMatchObject({ ok: true, deduped: false });
    const card = getApproval(store, a.ok ? a.approval_id : 0);
    const text = `${card?.action}\n${card?.payload_json}\n${store.prepare("SELECT payload_json FROM events WHERE kind = 'approval_requested'").pluck().get() as string}`;
    for (const part of ["Stop node, process 4001, which looks stuck", "/Users/o/shop", '"age_s":4320', "What is lost", "Vitest", "Only this one is stopped", "what started it has ended"]) expect(text).toContain(part);
    expect(text).not.toContain("SECRET");
    expect(text).not.toMatch(/\bTERM\b|\bPID\b/);
    expect(await ask()).toMatchObject({ deduped: true });
    expect(w.signals).toEqual([]);
  });

  it("is one card for two presses at once, and only text in a messaging app", async () => {
    w.add();
    w.run(12);
    const [a, b] = await Promise.all([ask(), ask()]);
    expect(cards()).toBe(1);
    expect([a, b].map((x) => x.ok && x.deduped).sort()).toEqual([false, true]);
    const card = approvalCard(store, a.ok ? a.approval_id : 0);
    expect(card).toMatchObject({ kind: "health_kill", shape: "text", reason: "pick" });
    expect(JSON.stringify(card)).not.toContain("cmd_hash");
  });

  it("can't be answered with always, and an answered card is no yes for the next one", async () => {
    w.add();
    w.run(12);
    const a = await ask();
    const id = a.ok ? a.approval_id : 0;
    expect(() => decideApproval(store, { id, decision: "always", by: "owner", client: "app" }, new Date(w.now))).toThrow();
    decideApproval(store, { id, decision: "once", by: "owner", client: "app" }, new Date(w.now));
    await settle();
    w.procs.splice(0);
    await settle();
    w.add({ startedAtMs: w.now });
    w.run(14);
    expect(await ask()).toMatchObject({ ok: true, deduped: false });
    await settle();
    expect(w.signals).toEqual(["SIGTERM 4001"]);
  });
});

describe("who can say yes", () => {
  it("only the owner's press in the Studio app; a no is taken from anywhere", async () => {
    w.add();
    w.run(12);
    const a = await ask();
    const id = a.ok ? a.approval_id : 0;
    const yes = { id, decision: "once", by: "owner", client: "app" } as const;
    const others = [
      { ...yes, client: undefined },
      { ...yes, client: "cli" },
      { ...yes, client: "telegram" },
      { ...yes, client: "session" },
      { ...yes, by: "manager" },
      { ...yes, via: "voice" as const },
      { ...yes, via: "recommended" as const },
    ];
    for (const { client, ...other } of others) expect(() => decideApproval(store, { ...other, ...(client === undefined ? {} : { client }) }, new Date(w.now)), JSON.stringify({ client, ...other })).toThrow("in the Studio app");
    expect(getApproval(store, id)?.status).toBe("pending");
    await settle();
    expect(w.signals).toEqual([]);
    decideApproval(store, { id, decision: "deny", by: "owner" }, new Date(w.now));
    expect(getApproval(store, id)?.status).toBe("denied");
  });
});

describe("after the yes", () => {
  it("asks only that one process to end, and says so", async () => {
    w.add();
    w.add({ pid: 4002, ppid: 4001, args: "node (vitest 1)" }, { cores: 0 });
    w.run(12);
    const id = await decided("once");
    expect(await settle()).toEqual([]);
    expect(w.signals).toEqual(["SIGTERM 4001"]);
    w.procs.splice(0, 1);
    w.now += 1_000;
    expect(await settle()).toEqual([{ approval_id: id, outcome: "terminated" }]);
    expect(w.signals).toEqual(["SIGTERM 4001"]);
    expect(recentKills(store)[0]).toMatchObject({ stuck: "node", outcome: "terminated", text: "It ended when Studio asked it to." });
  });

  it("forces the same process after the grace, not before", async () => {
    w.add();
    w.run(12);
    await decided("once");
    await settle();
    w.now += KILL_GRACE_MS - 1;
    expect(await settle()).toEqual([]);
    w.now += 1;
    expect(await settle()).toMatchObject([{ outcome: "killed" }]);
    expect(w.signals).toEqual(["SIGTERM 4001", "SIGKILL 4001"]);
    expect(await settle()).toEqual([]);
  });

  it("does nothing on a no", async () => {
    w.add();
    w.run(12);
    await decided("deny");
    expect(await settle()).toMatchObject([{ outcome: "denied" }]);
    expect(w.signals).toEqual([]);
  });

  const between: [string, () => void, string][] = [
    ["another process has the number, with the same command", () => void ((w.procs[0] as Proc).row = { ...(w.procs[0] as Proc).row, startedAtMs: T0 }), "changed"],
    ["the same number and start, another command", () => void ((w.procs[0] as Proc).row = { ...(w.procs[0] as Proc).row, args: "node server.js" }), "changed"],
    ["it ended", () => void w.procs.splice(0), "gone"],
    ["it went quiet", () => { (w.procs[0] as Proc).cores = 0; w.run(1); }, "not_offered"],
    ["Studio was not watching for a while", () => w.pass(10 * MIN), "not_offered"],
    ["a Claude session opened in its folder", () => void w.add({ pid: 50, pgid: 50, args: "/Users/o/.local/bin/claude" }, { cores: 0 }), "not_offered"],
    ["a terminal holds it", () => void ((w.procs[0] as Proc).tty = "ttys003"), "not_offered"],
  ];
  for (const [what, change, outcome] of between) {
    it(`stops nothing when ${what} since the card`, async () => {
      w.add();
      w.run(12);
      await decided("once");
      change();
      expect(await settle()).toMatchObject([{ outcome }]);
      expect(w.signals).toEqual([]);
    });
  }

  it("stops nothing after a kernel restart, which has counted nothing yet", async () => {
    w.add();
    w.run(12);
    await decided("once");
    expect(await settleKills(store, () => ctx, { ...w.deps, stuck: { busy: new BusyWatch(), afterMin: () => 10 } })).toMatchObject([{ outcome: "not_offered" }]);
    expect(w.signals).toEqual([]);
  });

  it("looks once more right before it signals: the number passed on in the middle of the check", async () => {
    for (const second of [false, true]) {
      w = new World();
      w.add();
      w.run(12);
      await decided("once");
      if (second) await settle();
      w.now += second ? KILL_GRACE_MS : 0;
      w.before = (file, args) => {
        if (file === "/bin/ps" && args.at(-1) === "4001" && (second || lsofRan)) (w.procs[0] as Proc).row = { ...(w.procs[0] as Proc).row, startedAtMs: w.now };
        if (file.endsWith("lsof")) lsofRan = true;
      };
      let lsofRan = false;
      const out = await settle();
      expect(out).toMatchObject(second ? [] : [{ outcome: "changed" }]);
      expect(w.signals).toEqual(second ? ["SIGTERM 4001"] : []);
    }
  });

  it("neither forces it nor says it ended when it only calls itself something else", async () => {
    w.add({}, { net: "f3\ntIPv4\nn127.0.0.1:50000->127.0.0.1:5432\nTST=ESTABLISHED\nf4\ntunix\nn->0xabc\n" });
    w.run(12);
    await decided("once");
    await settle();
    (w.procs[0] as Proc).row = { ...(w.procs[0] as Proc).row, args: "node (shutting down)" };
    expect(await settle()).toEqual([]);
    w.now += KILL_GRACE_MS;
    expect(await settle()).toMatchObject([{ outcome: "signal_failed" }]);
    expect(recentKills(store)[0]?.text).toContain("It is still running.");
    expect(w.signals).toEqual(["SIGTERM 4001"]);
  });

  // The kernel ends right before TERM, or after TERM and before it wrote that down.
  for (const sent of [false, true]) {
    const crash = async (): Promise<void> => {
      w.add();
      w.run(12);
      await decided("once");
      const signal = (pid: number, sig: string): boolean => {
        if (sent) w.signals.push(`${sig} ${pid}`);
        throw new Error("the kernel ended");
      };
      await expect(settleKills(store, () => ctx, { ...w.deps, stuck: w.rule, signaller: { signal } })).rejects.toThrow("the kernel ended");
    };
    const before = sent ? ["SIGTERM 4001"] : [];

    it(`asks again, and counts from there, when the kernel ended ${sent ? "after" : "before"} it asked`, async () => {
      await crash();
      w.pass(15_000);
      expect(await settle()).toEqual([]);
      expect(w.signals).toEqual([...before, "SIGTERM 4001"]);
      w.now += KILL_GRACE_MS - 1;
      expect(await settle()).toEqual([]);
      w.now += 1;
      expect(await settle()).toMatchObject([{ outcome: "killed" }]);
      expect(w.signals).toEqual([...before, "SIGTERM 4001", "SIGKILL 4001"]);
    });

    it(`never says that nothing was done, nor forces it, when it can't check again after it ended ${sent ? "after" : "before"} it asked`, async () => {
      await crash();
      const fresh = { ...w.deps, stuck: { busy: new BusyWatch(), afterMin: () => 10 } };
      expect(await settleKills(store, () => ctx, fresh)).toMatchObject([{ outcome: "signal_failed" }]);
      expect(recentKills(store)[0]?.text).toContain("it may have asked");
      expect(recentKills(store)[0]?.text).not.toContain("Nothing was stopped");
      w.now += KILL_GRACE_MS;
      expect(await settleKills(store, () => ctx, fresh)).toEqual([]);
      expect(w.signals).toEqual(before);
    });

    it(`says that it ended, and that Studio may have asked, when it is gone after the kernel ended ${sent ? "after" : "before"} it asked`, async () => {
      await crash();
      w.procs.splice(0, 1);
      expect(await settle()).toMatchObject([{ outcome: "gone" }]);
      expect(recentKills(store)[0]?.text).toBe("It has ended. Studio may have asked it to, right before Studio itself stopped.");
      expect(w.signals).toEqual(before);
    });
  }


  it("does not force it once it lost sight of it, and does not say it ended when it can't see", async () => {
    w.add();
    w.run(12);
    await decided("once");
    await settle();
    const { exec } = w.deps;
    const blind = { ...w.deps, stuck: w.rule, exec: async (f: string, a: readonly string[]) => (f === "/bin/ps" ? { ok: false, stdout: "", message: "" } : exec(f, a)) };
    w.now += KILL_GRACE_MS;
    expect(await settleKills(store, () => ctx, blind)).toEqual([]);
    w.now += FORCE_WITHIN_MS;
    expect(await settle()).toMatchObject([{ outcome: "signal_failed" }]);
    expect(recentKills(store)[0]?.text).toContain("It is still running.");
    expect(w.signals).toEqual(["SIGTERM 4001"]);
  });
});

describe("never offered", () => {
  it("one that doesn't look stuck: quiet, or its starter still runs", async () => {
    w.add({}, { cores: 0 });
    w.run(12);
    expect(await why()).toContain("doesn't look stuck");
    w = new World();
    w.add();
    w.add({ pid: 4000, pgid: 4000, args: "/bin/zsh" }, { cores: 0 });
    w.run(12);
    expect(await why()).toContain("doesn't look stuck");
    expect(cards()).toBe(0);
  });

  const cases: [string, () => HealthContext | void, string][] = [
    ["another user's", () => void w.add({}, { uid: 0 }), "another user"],
    ["with a child of another user's", () => { w.add(); w.add({ pid: 4002, ppid: 4001 }, { uid: 0 }); }, "another user"],
    ["when Studio doesn't know its own user", () => { w.add(); w.uid = undefined; }, "can't see enough"],
    ["when Studio runs as root", () => { w.add({}, { uid: 0 }); w.uid = 0; }, "can't see enough"],
    ["a program of the system", () => void w.add({}, { program: "/usr/libexec/indexer" }), "belongs to the system"],
    ["with a terminal", () => void w.add({}, { tty: "ttys001" }), "terminal"],
    ["under tmux", () => { w.add({ ppid: 4002 }); w.add({ pid: 4002, args: "tmux new -s work" }, { cores: 0 }); }, "terminal"],
    ["part of an app, by its file", () => void w.add({}, { program: "/Applications/Xcode.app/Contents/MacOS/Xcode" }), "part of an app"],
    ["part of an app made for a phone", () => void w.add({}, { program: "/private/var/folders/x/Wrapper/ntfy.app/ntfy" }), "part of an app"],
    ["a helper installed for the whole computer", () => void w.add({}, { program: "/Library/Application Support/Forti/bin/store" }), "belongs to the system"],
    ["the agent that holds the keys", () => void w.add({ args: "ssh-agent -l" }, { program: "/usr/bin/ssh-agent" }), "terminal"],
    ["with a child that is an app", () => { w.add(); w.add({ pid: 413, ppid: 4001, args: "/x/browser" }, { cores: 0 }); }, "part of an app"],
    ["when the list of apps can't be read", () => { w.add(); w.apps = undefined; }, "can't see enough"],
    ["when the list of apps is empty", () => { w.add(); w.apps = ""; }, "can't see enough"],
    ["when its folder can't be read", () => void w.add({}, { cwd: undefined }), "can't see enough"],
    ["when its program can't be read", () => void w.add({}, { program: undefined }), "can't see enough"],
    ["with a child whose program can't be read", () => { w.add(); w.add({ pid: 4002, ppid: 4001 }, { cores: 0, program: undefined }); }, "can't see enough"],
    ["another kernel of Studio's", () => void w.add({ args: "node /Users/o/other/dist/daemon.js" }), "belongs to Studio"],
    ["one that uses Studio's data folder", () => void w.add({ args: `node ${DATA}/tools/x.js` }), "belongs to Studio"],
    ["above a Claude session", () => { w.add(); w.add({ pid: 4002, ppid: 4001, args: "/Users/o/.local/bin/claude -p" }, { cores: 0 }); }, "Claude session"],
    ["a script of Loomwright's", () => void w.add({ args: "bash /Users/o/.claude/plugins/cache/atelier/loomwright/19.5.2/scripts/x.sh" }), "Loomwright"],
    ["in the folder of an open session", () => { w.add(); w.add({ pid: 50, pgid: 50, args: "/Users/o/.local/bin/claude" }, { cores: 0 }); }, "same folder"],
    ["beside a session whose folder can't be read", () => { w.add(); w.add({ pid: 50, pgid: 50, args: "/Users/o/.local/bin/claude" }, { cores: 0, cwd: undefined }); }, "can't see where"],
    ["in a worktree of an open session's project", () => { w.add({}, { cwd: "/Users/o/shop/.claude/worktrees/a" }); w.add({ pid: 50, pgid: 50, args: "/Users/o/.local/bin/claude" }, { cores: 0 }); }, "same folder or above"],
    ["below the home folder with a session open there", () => { w.add(); w.add({ pid: 50, pgid: 50, args: "/Users/o/.local/bin/claude" }, { cores: 0, cwd: "/Users/o" }); }, "same folder or above"],
    ["one that listens on a port", () => void w.add({}, { net: "f12\ntIPv4\nn*:3000\nTST=LISTEN\n" }), "Other programs can use it"],
    ["with a child that has a named socket", () => { w.add(); w.add({ pid: 4002, ppid: 4001 }, { cores: 0, net: "f9\ntunix\nn/tmp/x.sock\n" }); }, "Other programs can use it"],
    ["a database that nobody is connected to", () => void w.add({ args: "postgres: checkpointer" }, { program: "/opt/homebrew/bin/postgres" }), "Other programs can use it"],
    ["another AI tool", () => void w.add({ args: "codex exec" }), "another AI tool"],
    ["started together with a Claude session elsewhere", () => { w.add(); w.add({ pid: 50, args: "/Users/o/.local/bin/claude" }, { cores: 0, cwd: "/Users/o/other" }); }, "Claude session"],
    ["with too many programs below it", () => { w.add(); for (let i = 0; i < 50; i += 1) w.add({ pid: 5000 + i, ppid: 4001 }, { cores: 0 }); }, "Too many"],
    ["when Studio doesn't know itself", () => { w.add(); return { ...ctx, studio: undefined } as unknown as HealthContext; }, "can't see enough"],
  ];
  for (const [what, make, reason] of cases) {
    it(what, async () => {
      const c = make() ?? ctx;
      w.run(12);
      expect(await why(c)).toContain(reason);
      expect(cards()).toBe(0);
    });
  }

  it("while a script run by the Python that macOS keeps in an app of its own is no app", async () => {
    w.add({ args: "/Library/Frameworks/Python.framework/Versions/3.13/Resources/Python.app/Contents/MacOS/Python train.py" }, { program: "/Library/Frameworks/Python.framework/Versions/3.13/Resources/Python.app/Contents/MacOS/Python" });
    w.run(12);
    expect(await why()).toBe("offered");
  });

  it("while an open session elsewhere, or one in a worktree of the project, doesn't stand in the way", async () => {
    w.add();
    w.add({ pid: 50, pgid: 50, args: "/Users/o/.local/bin/claude" }, { cores: 0, cwd: "/Users/o/shop/.claude/worktrees/a" });
    w.add({ pid: 51, pgid: 51, args: "/Users/o/.local/bin/claude" }, { cores: 0, cwd: "/Users/o/other" });
    w.run(12);
    expect(await why()).toBe("offered");
  });
});

describe("the page and the route", () => {
  it("say per process whether it can be stopped or why not, look closer only when something looks stuck, and refuse a session", async () => {
    let looks = 0;
    w.before = (file) => void (looks += file.endsWith("lsappinfo") ? 1 : 0);
    const sampler = new HealthSampler(0, w.deps, { clock: () => w.now });
    const make = () => makeHealthPart({ deps: w.deps, minIntervalMs: 0, sampler, signaller: w.deps.signaller });
    let part = make();
    const call = async (method: string, path: string, body?: unknown, client = "app") =>
      part.routes.find((r) => r.method === method && r.path === path)?.handler({ store, params: {}, query: {}, body, now: () => new Date(w.now), caller: { client } } as unknown as ContributedRouteRequest);
    w.add();
    w.add({ pid: 4005, pgid: 4004, args: "node watch.js" }, { tty: "ttys002" });
    await call("GET", "/health/groups");
    expect(looks).toBe(0);
    part = make();
    for (let i = 0; i < 12 * 4; i += 1) {
      w.pass(15_000);
      await call("GET", "/health/summary");
      await new Promise((r) => setImmediate(r));
    }
    const { stuck } = ((await call("GET", "/health/groups"))?.body as { groups: { stuck: { processes: StuckProcess[] } } }).groups;
    expect(stuck.processes.map((p) => [p.pid, p.kill.offered])).toEqual([[4001, true], [4005, false]]);
    expect(stuck.processes[1]?.kill.why).toContain("terminal");
    const body = { ...w.target(), cmd_hash: stuck.processes[0]?.cmd_hash };
    expect((await call("POST", "/health/kill", body, "session"))?.status).toBe(403);
    expect((await call("POST", "/health/kill", { ...body, stuck: "yes" }))?.status).toBe(400);
    // Without `stuck` it is the old question, and this is no leftover of a saved project.
    expect((await call("POST", "/health/kill", { ...body, stuck: undefined }))?.body).toMatchObject({ error: "not_offered" });
    expect((await call("POST", "/health/kill", body))?.body).toMatchObject({ deduped: false });
  });
});

describe("the readers", () => {
  it("take ps, lsof and lsappinfo as macOS and Linux write them", () => {
    const ps = parsePsCloser("  12   501   501 ??       Thu Dec 31 11:38:23 2026     /bin/zsh -c x\n 13 1000 1000 pts/0 Thu Dec 31 11:38:23 2026 bash\n14 0 0 ? Thu Dec 31 11:38:23 2026 [kthreadd]\nbad\n");
    expect([...ps].map(([pid, p]) => [pid, p.uid, p.tty])).toEqual([[12, 501, false], [13, 1000, true], [14, 0, false]]);
    expect(ps.get(12)?.cmd_hash).toBe(commandHash("/bin/zsh -c x"));
    expect([...parseLsofPlaces("p1\nfcwd\nn/a b\nftxt\nn/bin/x\nftxt\nn/usr/lib/dyld\np2\nfcwd\nn/proc/2/cwd (readlink: Permission denied)\n")]).toEqual([[1, { cwd: "/a b", program: "/bin/x" }], [2, {}]]);
    expect([...(parseAppPids('    pid = 413 type="UIElement" flavor=3\n    pid = 9 type="Foreground"\n') ?? [])]).toEqual([413, 9]);
    expect(parseAppPids("")).toBeUndefined();
  });

  it("take all that is below a session for its work, its worktrees and lanes too, and a worktree's session for its own place", () => {
    const [homes, shop, tree] = [["/Users/o"], "/Users/o/shop", "/Users/o/shop/.claude/worktrees/a"];
    const yes: [string, string][] = [[shop, shop], [`${shop}/app`, shop], [tree, shop], [`${shop}-lanes/run/L1`, shop], [shop, `${shop}/app`], [shop, "/Users/o"], [shop, "/"]];
    const not: [string, string][] = [[`${shop}2`, shop], [shop, tree], [`${tree}b`, tree], ["/Users/o", shop], ["/", shop]];
    expect(yes.filter(([folder, session]) => !mayBeSessions(folder, session, homes))).toEqual([]);
    expect(not.filter(([folder, session]) => mayBeSessions(folder, session, homes))).toEqual([]);
  });

});
