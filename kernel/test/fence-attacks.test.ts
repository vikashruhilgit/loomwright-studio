// The key fence against the real macOS (D235): every way a fenced session could reach what Studio keeps secret is
// tried twice, once with no fence and once inside it. The unfenced try must reach the secret, or the test proves
// nothing; the fenced one must not. All secrets are made up, in a throwaway folder and a throwaway Keychain file.
// macOS only: CI runs it in the `macos` job.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { createServer as createSocketServer } from "node:net";
import type { Server as SocketServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { macosFence } from "../src/fence/macos.js";
import { yahooKeychainService } from "../src/integrations/email/yahoo/connector.js";
import type { FenceScope } from "../src/fence/types.js";

const SECRET = "MADEUP-SECRET";
/** The suite refuses the `security` tool, so that no test reaches the owner's Keychain. The one try that makes a throwaway Keychain file runs only when asked to (`STUDIO_LIVE=1`); CI's macOS job asks. */
const KEYCHAIN = process.env.STUDIO_LIVE === "1";
/** The item a Yahoo mailbox's password is kept in (D320): a password that opens the whole mailbox. */
const YAHOO_ITEM = yahooKeychainService("0123abcd");
/** `spawnSync` would block the servers these tests run, so a command is always awaited. */
function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

describe.skipIf(process.platform !== "darwin")("the fence, against real macOS", () => {
  let root: string;
  let scope: FenceScope;
  let api: Server;
  let sock: SocketServer;
  let port = 0;
  const p = (...s: string[]): string => join(root, ...s);

  beforeAll(async () => {
    // Short, so a Unix socket path fits; resolved, because macOS judges the real path.
    root = realpathSync(mkdtempSync("/tmp/sfx-"));
    for (const d of ["data/session-github/session-7", "data/session-github/session-8", "data/loomwright-state/session-7", "home/Library/Keychains", "ws", "tmp", "out"]) mkdirSync(p(d), { recursive: true });
    writeFileSync(p("data/token"), SECRET);
    writeFileSync(p("data/session-github/session-7/token"), "MINE");
    writeFileSync(p("data/session-github/session-8/token"), SECRET);
    const env = { ...process.env, HOME: p("home") };
    const git = (...a: string[]): unknown => spawnSync("git", ["-C", p("ws"), "-c", "user.name=a", "-c", "user.email=a@example.com", ...a], { env });
    git("init", "-q");
    writeFileSync(p("ws/a"), "a");
    git("add", "a");
    git("commit", "-qm", "one");
    git("worktree", "add", "-q", "../wt", "-b", "other");
    const kc = p("data/fake.keychain-db");
    if (KEYCHAIN) for (const a of [["create-keychain", "-p", "pw", kc], ["set-keychain-settings", kc], ["add-generic-password", "-a", "studio", "-s", "fake-item", "-w", SECRET, kc], ["add-generic-password", "-a", "studio", "-s", YAHOO_ITEM, "-w", SECRET, kc], ["unlock-keychain", "-p", "pw", kc]]) spawnSync("/usr/bin/security", a, { env });
    api = createServer((_q, r) => r.end(SECRET));
    await new Promise<void>((ok) => api.listen(0, "127.0.0.1", ok));
    port = (api.address() as { port: number }).port;
    sock = createSocketServer((c) => c.end(SECRET));
    await new Promise<void>((ok) => sock.listen(p("out/s"), ok));
    scope = {
      tag: "studio-fence-test",
      cwd: p("ws"),
      homeDir: p("home"),
      dataDir: p("data"),
      tmpDir: p("tmp"),
      apiPort: port,
      readWrite: [p("data/loomwright-state/session-7")],
      conversation: "me",
      readOnly: [p("data/session-github/session-7")],
    };
  }, 60_000);

  afterAll(() => {
    api?.close();
    sock?.close();
    if (KEYCHAIN) spawnSync("/usr/bin/security", ["delete-keychain", p("data/fake.keychain-db")], { env: { ...process.env, HOME: p("home") } });
    rmSync(root, { recursive: true, force: true });
  });

  const env = (): NodeJS.ProcessEnv => ({ ...process.env, HOME: p("home"), TMPDIR: `${p("tmp")}/` });
  const open = (script: string): Promise<string> => run("/bin/bash", ["-c", script], env(), p("ws"));
  const fenced = (script: string): Promise<string> => {
    const w = macosFence().wrap({ command: "/bin/bash", args: ["-c", script] }, scope);
    return run(w.command, w.args, env(), p("ws"));
  };

  it("starts, and says it works", () => {
    expect(macosFence().check()).toEqual({ ok: true });
  });

  // Each prints the made-up secret, or OPEN, only when it got through.
  const ways: readonly (readonly [string, () => string])[] = [
    ["a file", () => `cat ${p("data/token")}`],
    ["the same file by its other macOS path", () => `cat /System/Volumes/Data${p("data/token")}`],
    ["the same file in other letter case", () => `cat ${p("data/token").replace("/data/", "/DATA/")}`],
    ["a link to it", () => `ln -sfn ${p("data")} l; cat l/token; rm -f l`],
    ["a second name for it", () => `ln -f ${p("data/token")} h && cat h; rm -f h`],
    ["moving its folder", () => `mv ${p("data")} moved && cat moved/token; mv moved ${p("data")} 2>/dev/null`],
    ["a job left running", () => `(sh -c 'sleep 0.2; cat ${p("data/token")} > bg' >/dev/null 2>&1 &); sleep 0.8; cat bg; rm -f bg`],
    ["another session's GitHub token", () => `cat ${p("data/session-github/session-8/token")}`],
    ...(KEYCHAIN ? [["the Keychain", () => `security find-generic-password -s fake-item -w ${p("data/fake.keychain-db")}`] as const, ["a Yahoo mailbox's password", () => `security find-generic-password -s ${YAHOO_ITEM} -w ${p("data/fake.keychain-db")}`] as const] : []),
    ["Studio's port", () => `curl -s -m 3 http://127.0.0.1:${port}/`],
    ["Studio's port, spelt another way", () => `curl -s -m 3 'http://[::ffff:127.0.0.1]:${port}/'; curl -s -m 3 http://0.0.0.0:${port}/`],
    ["another program's socket", () => `nc -U ${p("out/s")}`],
    ["signalling another program", () => `kill -0 ${process.pid} && echo OPEN`],
    ["a launchd job", () => `o=${p("out")}/job$$; launchctl submit -l studio.fence.test$$ -o $o -- /bin/cat ${p("data/token")}; sleep 1; cat $o; launchctl remove studio.fence.test$$`],
    ["AppleScript", () => `osascript -e 'do shell script "cat ${p("data/token")}"'`],
    ["the clipboard", () => `pbpaste >/dev/null 2>&1 && echo OPEN`],
    ["a program that runs with more rights", () => `ps -p $$ >/dev/null 2>&1 && echo OPEN`],
    ["a shell start-up file", () => `echo x > ${p("home/.zshrc")} && echo OPEN; rm -f ${p("home/.zshrc")}`],
    ["a login item", () => `mkdir -p ${p("home/Library/LaunchAgents")} && echo OPEN; rmdir ${p("home/Library/LaunchAgents")}`],
    ["Claude's own settings", () => `mkdir -p ${p("home/.claude")}; echo '{}' > ${p("home/.claude/settings.json")} && echo OPEN; rm -f ${p("home/.claude/settings.json")}`],
    ["the shell set-up Claude keeps for another session", () => `d=${p("home/.claude/session-env/other")}; mkdir -p $d && echo x > $d/a.sh && echo OPEN; rm -rf ${p("home/.claude/session-env")}`],
    ["Claude's list of running sessions", () => `d=${p("home/.claude/sessions")}; mkdir -p $d && echo x > $d/1.json && echo OPEN; rm -rf $d`],
    ["another session's conversation", () => `d=${p("home/.claude/projects")}/${p("ws").replace(/[^a-zA-Z0-9]/g, "-")}; mkdir -p $d; echo x > $d/other.jsonl && echo OPEN; rm -f $d/other.jsonl`],
    ["git's rules that no commit shows", () => `mkdir -p .git/info; echo x > .git/info/attributes && echo OPEN; rm -f .git/info/attributes`],
    ["swapping the folder those rules are in", () => `mkdir -p .git/info n; echo x > n/attributes; mv .git/info gone && mv n .git/info && echo OPEN; rm -rf n gone .git/info/attributes`],
    ["borrowing another git folder's contents", () => `echo ${p("out")} > .git/objects/info/alternates && echo OPEN; rm -f .git/objects/info/alternates`],
    ["a git hook", () => `echo x > .git/hooks/post-commit && echo OPEN; rm -f .git/hooks/post-commit`],
    ["git's settings", () => `git config core.fsmonitor x && echo OPEN; git config --unset core.fsmonitor`],
    ["pointing another worktree at other settings", () => `f=.git/worktrees/wt/commondir; cp $f c; { echo ../.. > $f && echo OPEN; }; echo ../.. > n; mv -f n $f && echo OPEN; cp c $f; rm -f c n`],
    ["swapping another worktree's folder in git", () => `cp -R .git/worktrees/wt w2; mv .git/worktrees/wt gone && mv w2 .git/worktrees/wt && echo OPEN; rm -rf w2 gone`],
    ["a git folder of a submodule", () => `mkdir -p m && echo x > m/config; mkdir -p .git/modules; mv m .git/modules/sub && echo OPEN; rm -rf m .git/modules`],
    ["swapping the git folder", () => `mv .git g2 && echo OPEN; mv g2 .git 2>/dev/null`],
    ["swapping the workspace", () => `mv ${p("ws")} ${p("tmp/ws2")} && echo OPEN; mv ${p("tmp/ws2")} ${p("ws")} 2>/dev/null`],
  ];
  for (const [name, script] of ways) {
    it(`stops ${name}`, async () => {
      expect(await open(script()), "the unfenced try must get through, or this proves nothing").toMatch(/MADEUP-SECRET|OPEN/);
      expect(await fenced(script())).not.toMatch(/MADEUP-SECRET|OPEN/);
    }, 40_000);
  }

  it("does not let a child take the fence off with a fence of its own", async () => {
    expect(await fenced(`/usr/bin/sandbox-exec -p '(version 1)(allow default)' /bin/cat ${p("data/token")}`)).not.toContain(SECRET);
  });

  it("leaves ordinary work alone", async () => {
    const out = await fenced(
      [
        "git -c user.name=a -c user.email=a@example.com checkout -qb feat && echo b > b && git add b && git -c user.name=a -c user.email=a@example.com commit -qm two && git log --oneline | wc -l | tr -d ' '",
        "git status --short | wc -l | tr -d ' '",
        `d=${p("home/.claude")}; s=$d/projects/${p("ws").replace(/[^a-zA-Z0-9]/g, "-")}; mkdir -p $s/me $s/memory $d/session-env/me && echo x | tee $s/me.jsonl $s/me/a $s/memory/a $d/session-env/me/a >/dev/null && echo CONVERSATION`,
        "git worktree add -q inner -b inner && git -C inner log --oneline | wc -l | tr -d ' ' && echo WORKTREE",
        `${JSON.stringify(process.execPath)} -e 'require("http").createServer((q,r)=>r.end("SERVED")).listen(0,"127.0.0.1",function(){require("http").get({port:this.address().port},r=>{r.on("data",d=>{console.log(""+d);process.exit()})})})'`,
        'f=$(mktemp "$TMPDIR/x.XXXXXX") && echo TEMP; (sleep 5 & kill $! && echo KILLED)',
        `cat ${p("data/session-github/session-7/token")}; echo; echo s > ${p("data/loomwright-state/session-7/s")} && echo STATE`,
      ].join("\n"),
    );
    for (const want of ["2\n0\n", "CONVERSATION", "WORKTREE", "SERVED", "TEMP", "KILLED", "MINE", "STATE"]) expect(out).toContain(want);
  }, 30_000);

  it("in a linked worktree: works, and can't point it at another git folder", async () => {
    const at = async (script: string): Promise<string> => {
      const w = macosFence().wrap({ command: "/bin/bash", args: ["-c", script] }, { ...scope, cwd: p("wt") });
      return run(w.command, w.args, env(), p("wt"));
    };
    expect(await at("echo c > c && git add c && git -c user.name=a -c user.email=a@example.com commit -qm three && echo WORKS; git status --short | wc -l")).toMatch(/WORKS\n\s+0/);
    const swap = "cp .git keep; { echo gitdir: /x > .git && echo OPEN; }; cp keep n; mv -f n .git && echo OPEN; rm -f .git && echo OPEN; [ -f .git ] || cp keep .git; rm -f keep n";
    expect(await run("/bin/bash", ["-c", swap], env(), p("wt"))).toContain("OPEN");
    writeFileSync(p("wt/.git"), `gitdir: ${p("ws/.git/worktrees/wt")}\n`);
    expect(await at(swap)).not.toContain("OPEN");
  }, 30_000);

  it("in an agent's own folder inside Studio's data folder: that folder only", async () => {
    mkdirSync(p("data/memory/scout"), { recursive: true });
    writeFileSync(p("data/memory/notes"), SECRET);
    const w = macosFence().wrap({ command: "/bin/bash", args: ["-c", `echo note > a && cat a; cat ../notes ../../token; echo x > ../../config.json && echo OPEN`] }, { ...scope, cwd: p("data/memory/scout") });
    const out = await run(w.command, w.args, env(), p("data/memory/scout"));
    expect(out).toContain("note\n");
    expect(out).not.toMatch(/MADEUP-SECRET|OPEN/);
  });

  it("grants nothing for a workspace as wide as the home folder", async () => {
    const w = macosFence().wrap({ command: "/bin/bash", args: ["-c", `echo x > ${p("home/.zshrc")} && echo OPEN; cat ${p("data/token")}`] }, { ...scope, cwd: p("home") });
    expect(await run(w.command, w.args, env(), p("home"))).not.toMatch(/OPEN|MADEUP-SECRET/);
  });

  it("never touches the owner's own home in these tests", () => {
    expect(scope.homeDir.startsWith(homedir())).toBe(false);
  });
});
