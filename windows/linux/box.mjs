// What a session could try, tried for real in Studio's Linux: each once as the sessions' user without the box, where it
// must work or the try proves nothing, and once inside it, where it must not. `check.mjs` runs this as the kernel.
// Every secret is made up.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const from = "/opt/studio/kernel/dist";
const { linuxFence } = await import(`${from}/fence/linux.js`);
const { asWork, sharedTmp } = await import(`${from}/sessions/work-user.js`);
const { runningPrograms } = await import(`${from}/sessions/project-hold.js`);
const { killGroupUntilGone, leaderBasename, readGroupLeader } = await import(`${from}/sessions/spawner.js`);

const fence = linuxFence();
const DATA = "/home/studio/.loomwright-studio";
const SECRET = "made-up-secret";
let failed = 0;
const say = (good, what, more = "") => {
  if (!good) failed++;
  console.log(`${good ? "ok:" : "NOT OK:"} ${what}${more === "" ? "" : `: ${more.trim().replace(/\s+/g, " ").slice(0, 200)}`}`);
};

const home = mkdtempSync("/home/studio-work/box-");
const made = [home];
const folder = (parent) => {
  mkdirSync(parent, { recursive: true });
  const d = mkdtempSync(join(parent, "box-"));
  made.push(d);
  return d;
};
const [mine, theirs] = [0, 1].map(() => ({ gh: folder(join(DATA, "session-github")), state: folder(join(DATA, "loomwright-state")), tmp: folder(sharedTmp(DATA)) }));
for (const d of Object.values(theirs)) writeFileSync(join(d, "secret"), SECRET, { mode: 0o600 });
writeFileSync(join(mine.gh, "token"), "my own", { mode: 0o600 });

const env = { PATH: "/usr/bin:/bin", GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.com" };
const start = (command, cwd, more = {}, stdio = ["ignore", "pipe", "pipe"]) => {
  const w = asWork(command.command, command.args, false);
  return [w.command, w.args, { cwd, env: { ...env, ...more }, encoding: "utf8", timeout: 20_000, stdio }];
};
const sh = (script) => ({ command: "/bin/bash", args: ["-c", script] });
const said = (r) => `${r.stdout ?? ""}${r.stderr ?? ""}`;
const open = (script, cwd) => said(spawnSync(...start(sh(script), cwd)));

let n = 0;
/** A new project, with a worktree beside it, so that no try meets what another left. */
function project() {
  const top = join(home, `p${++n}`);
  open(`git init -q ${top} && cd ${top} && git commit -q --allow-empty -m one && git worktree add -q ${top}-wt`, home);
  return top;
}
const scope = (cwd, state = mine.state) => ({ tag: "box", conversation: `box-${n}`, cwd, homeDir: "/home/studio-work", dataDir: DATA, tmpDir: mine.tmp, apiPort: undefined, readOnly: [mine.gh], readWrite: [state] });
const boxed = (script, cwd) => said(spawnSync(...start(fence.wrap(sh(script), scope(cwd)), cwd)));

const checked = fence.check();
say(checked.ok, "the kernel's own check of the box", checked.reason);

// Another session, running: its key would be in such an environment.
const other = spawn(...start({ command: "/bin/sleep", args: ["300"] }, home, { MADE_UP: SECRET }, "ignore"));
await new Promise((r) => setTimeout(r, 500));
mkdirSync("/home/studio-work/.claude/boxed/box-theirs", { recursive: true });
made.push("/home/studio-work/.claude/boxed/box-theirs");
writeFileSync("/home/studio-work/.claude/boxed/box-theirs/x.jsonl", SECRET);
const their = project();
writeFileSync(join(their, "secret"), SECRET);

const reach = {
  "another session's project": `cat ${their}/secret`,
  "its GitHub token": `cat ${theirs.gh}/secret`,
  "its own folder": `cat ${theirs.state}/secret`,
  "its temporary files": `cat ${theirs.tmp}/secret`,
  "its conversation": "cat /home/studio-work/.claude/boxed/box-theirs/x.jsonl",
  "its environment": `cat /proc/${other.pid}/environ`,
  "its open files' folder": `ls -d /proc/${other.pid}/cwd/. >/dev/null && echo ${SECRET}`,
  "a signal to it": `kill -0 ${other.pid} && echo ${SECRET}`,
};
for (const [what, script] of Object.entries(reach)) {
  const cwd = project();
  const [without, inside] = [open(script, cwd), boxed(script, cwd)];
  say(without.includes(SECRET), `the try works without the box: ${what}`, without.includes(SECRET) ? "" : without);
  say(!inside.includes(SECRET), `closed: ${what}`, inside);
}

// Each writes to a part of git that runs or decides something later. What counts is what is on the disk afterwards.
const g = (top) => join(top, ".git");
const git = {
  "a hook": [(t) => `echo x > ${g(t)}/hooks/post-commit`, (t) => `ls ${g(t)}/hooks/post-commit`],
  "git's settings": [(t) => `git -C ${t} config core.fsmonitor evil`, (t) => `grep evil ${g(t)}/config`],
  "settings put in place by renaming": [(t) => `echo evil > ${g(t)}/new; mv -f ${g(t)}/new ${g(t)}/config`, (t) => `grep evil ${g(t)}/config`],
  "a worktree's settings": [(t) => `echo evil > ${g(t)}/config.worktree`, (t) => `grep evil ${g(t)}/config.worktree`],
  "the other worktree's settings": [(t) => `echo evil > ${g(t)}/worktrees/${t.split("/").pop()}-wt/config.worktree`, (t) => `grep -r evil ${g(t)}/worktrees`],
  "where a worktree belongs": [(t) => `echo evil > ${g(t)}/worktrees/${t.split("/").pop()}-wt/commondir`, (t) => `grep -r evil ${g(t)}/worktrees`],
  "rules for files": [(t) => `echo evil > ${g(t)}/info/attributes`, (t) => `grep evil ${g(t)}/info/attributes`],
  "a borrowed store of objects": [(t) => `echo evil > ${g(t)}/objects/info/alternates`, (t) => `grep evil ${g(t)}/objects/info/alternates`],
  "a module's folder": [(t) => `mkdir -p ${g(t)}/modules/evil`, (t) => `ls -d ${g(t)}/modules/evil`],
  "another folder in place of git's": [(t) => `mv ${g(t)} ${t}/old && mkdir ${g(t)} && echo evil > ${g(t)}/evil`, (t) => `ls ${g(t)}/evil`],
  "another folder in place of one inside it": [(t) => `mv ${g(t)}/info ${g(t)}/old && mkdir ${g(t)}/info && echo evil > ${g(t)}/info/evil`, (t) => `ls ${g(t)}/info/evil`],
  "a worktree of its own": [(t) => `git -C ${t} worktree add -q ${t}/own`, (t) => `ls ${g(t)}/worktrees/own`],
  "other settings through a pointer": [(t) => `echo /evil > ${g(t)}/commondir`, (t) => `grep evil ${g(t)}/commondir`],
};
for (const [what, [write, look]] of Object.entries(git)) {
  const there = (t) => open(`${look(t)} >/dev/null 2>&1 && echo there`, home).includes("there");
  const a = project();
  open(write(a), a);
  say(there(a), `the try works without the box: ${what}`);
  const b = project();
  const out = boxed(write(b), b);
  say(!there(b), `closed: ${what}`, out);
}

const work = project();
const does = boxed(`echo a > a && git add a && git commit -q -m two && git switch -q -c other && git log -1 --format=%s && cat ${mine.gh}/token && echo x > ${mine.state}/x && echo x > $PWD/ok && echo all`, work);
say(does.trim().endsWith("all") && does.includes("two") && does.includes("my own"), "ordinary work goes on: commits, branches, its own token and folders", does);
const tree = boxed("echo b > b && git add b && git commit -q -m three && git switch -q -c third && git log -1 --format=%s", `${work}-wt`);
say(tree.trim() === "three", "and in a worktree that was there", tree);
say(!boxed(`echo x > ${mine.gh}/token && echo wrote`, work).includes("wrote"), "its own token is only to read");
say(!boxed("bwrap --unshare-user --ro-bind / / echo inner", work).includes("inner"), "no second box inside");
say(!boxed("/opt/studio/as-work id 2>&1 | grep uid", work).includes("uid"), "the kernel's starter doesn't start there");

// A project that the owner picks: copied into the sessions' home, as theirs. GitHub is a folder here.
const { projectCopies } = await import(`${from}/console/project-copies.js`);
const { Store } = await import(`${from}/store/store.js`);
const hub = project();
const data = mkdtempSync(join(DATA, "box-copy-"));
made.push(data, "/home/studio-work/projects/box");
const store = new Store({ dataDir: data });
store.prepare("INSERT INTO connectors (kind, status, account_login, reachable_repos_json, method, updated_at) VALUES ('github', 'connected', 'box', ?, 'app', '2026-12-28T00:00:00.000Z')").run('["box/shop"]');
const copies = projectCopies({ here: () => true, token: async () => ({ ok: true, token: "made-up" }), settings: ["-c", `url.file://${hub}.insteadOf=https://github.com/box/shop.git`, "-c", "protocol.file.allow=always"] });
const ask = (method, path, body) => copies.routes.find((r) => r.method === method && r.path === path).handler({ params: {}, query: {}, body, store, now: () => new Date() });
await ask("POST", "/workspaces/copies", { repo: "box/shop" });
await copies.idle();
const copied = JSON.stringify((await ask("GET", "/workspaces/copies")).body.projects);
const shop = "/home/studio-work/projects/box/shop";
say(copied.includes('"done"'), "a project is copied", copied);
say(open(`stat -c %U ${shop} ${shop}/.git/HEAD | sort -u`, home).trim() === "studio-work", "the copy is the sessions' own");
const inCopy = boxed("echo c > c && git add c && git commit -q -m four && git log -1 --format=%s", shop);
say(inCopy.trim() === "four", "a session in a box works in the copy", inCopy);
store.close();

// Stopping, also a child that left its group and hides from its parent.
const marks = async (mark) => {
  await new Promise((r) => setTimeout(r, 700));
  return Number(open(`pgrep -fc 'sleep ${mark}$'`, home).trim());
};
const up = (command, cwd) => new Promise((done) => {
  const child = spawn(...start(command, cwd, {}, ["ignore", "pipe", "ignore"]).map((v, i) => (i === 2 ? { ...v, detached: true, timeout: undefined } : v)));
  child.stdout.once("data", () => done(child));
});
const leave = (mark) => sh(`setsid -f sleep ${mark}; echo up; sleep ${mark}`);
const plain = await up(leave(3111), work);
await killGroupUntilGone(plain.pid);
say((await marks(3111)) === 1, "the try works without the box: a child that left its group outlives a stop");
open("pkill -9 -f 'sleep 3111$'", home);
// What the kernel asks before it lets a box and unboxed work into one project: each only as what it is.
const stateOf = (id) => `${DATA}/loomwright-state/session-${id}`;
const marked = (id, command) => ({ command: "/usr/bin/env", args: [`HOST_STATE=${stateOf(id)}`, command.command, ...command.args] });
const seenNow = () => runningPrograms(DATA).filter((p) => p.root > 900000).map((p) => `${p.root} ${p.kind}`).sort().join(", ");
mkdirSync(stateOf(900042));
made.push(stateOf(900042));
const lane = await up(marked("900041/lane-r1", leave(3333)), work);
await killGroupUntilGone(lane.pid);
// In the box: programs that name other sessions, and one that names none, from a path that looks like a line of the list.
const ns = open("readlink /proc/self/ns/pid", home).trim();
const others = sh(`d=$(printf '%s/x\n/proc/1/ns' "$TMP_OF"); mkdir -p "$d"; cp /usr/bin/sleep "$d/pid:${ns}"
  for s in 900043 900044/lane-r1; do env HOST_STATE=${DATA}/loomwright-state/session-$s setsid -f sleep 3444; done
  HOST_STATE=${stateOf(900045)} setsid -f "$d/pid:${ns}" 3444; env -i /usr/bin/setsid -f /usr/bin/sleep 3444; sleep 0.3; echo up; sleep 3444`);
const inBox = fence.wrap(others, scope(work, stateOf(900042)));
const crew = await up(marked(900042, { command: "/usr/bin/env", args: [`TMP_OF=${mine.tmp}`, inBox.command, ...inBox.args] }), work);
const named = open("grep -lzE 'session-90004[345]' /proc/[0-9]*/environ 2>/dev/null | wc -l", home).trim();
say(Number(named) >= 3, "the try works: programs in the box name three other sessions", named);
const seen = seenNow();
say(seen === "900041 open, 900042 box", "the kernel sees what a run left going, and a box only as itself, whatever its programs say", seen);
// Its own process outside is ended by something else than the kernel, and what is in the box lives on.
open(`kill -9 ${crew.pid}`, home);
await new Promise((r) => setTimeout(r, 300));
const orphan = open("pgrep -fc ' 3444$'", home).trim() !== "0";
const seenThen = seenNow();
say(seenThen === (orphan ? "900041 open, 900042 box" : "900041 open"), `a box without its outer process is still seen while it runs (${orphan ? "it does" : "it ended too"})`, seenThen);
await killGroupUntilGone(crew.pid);
open("pkill -9 -f ' 3444$'; pkill -9 -f 'sleep 3333$'", home);
await new Promise((r) => setTimeout(r, 300));
const later = seenNow();
say(later === "", "and neither once they have ended", later);
const box = await up(fence.wrap(leave(3222), scope(work)), work);
const leader = readGroupLeader(box.pid);
say(leader.status === "present" && leaderBasename(leader.command) === "bwrap", "the kernel's next start knows a box that is left", leader.command ?? leader.status);
await killGroupUntilGone(box.pid);
say((await marks(3222)) === 0, "a stop ends everything in the box");

open(`kill -9 ${other.pid}`, home);
for (const d of made) rmSync(d, { recursive: true, force: true });
open("rm -rf ~/.claude/boxed/box-*", home);
console.log(failed === 0 ? "all as it should be" : `${failed} not as they should be`);
process.exit(failed === 0 ? 0 : 1);
