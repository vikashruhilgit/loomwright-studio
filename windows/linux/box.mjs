// What a session could try, tried for real in Studio's Linux: each once as the sessions' user without the box, where it
// must work or the try proves nothing, and once inside it, where it must not. `check.mjs` runs this as the kernel.
// Every secret is made up.
import { spawn, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const from = "/opt/studio/kernel/dist";
const { linuxFence } = await import(`${from}/fence/linux.js`);
const { asWork, sharedTmp } = await import(`${from}/sessions/work-user.js`);
const { runningPrograms } = await import(`${from}/sessions/project-hold.js`);
const { killGroupUntilGone, leaderBasename, readGroupLeader } = await import(`${from}/sessions/spawner.js`);

const { projectBoxes } = await import(`${from}/fence/project-box.js`);
const { forProject, useProjectBox, spawnWork, execWorkSync } = await import(`${from}/sessions/work-user.js`);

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

// And in a project's box (D321), which a Loomwright run is in: everything below that a session can't, it can't either.
const projects = projectBoxes({ dataDir: DATA, prepare: () => ({ get: () => undefined }) });
const running = (script, cwd, more = {}) => said(spawnSync(...start(projects.wrap(sh(script), { cwd, env: { ...env, GH_CONFIG_DIR: mine.gh, HOST_STATE: mine.state }, always: true, ...more }), cwd)));
made.push(join(DATA, "project-boxes"), "/home/studio-work/.studio-projects");

const checked = fence.check();
say(checked.ok, "the kernel's own check of the box", checked.reason);

// Another session, running: its key would be in such an environment.
const other = spawn(...start({ command: "/bin/sleep", args: ["300"] }, home, { MADE_UP: SECRET }, "ignore").map((v, i) => (i === 2 ? { ...v, timeout: undefined } : v)));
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
running(`echo ${SECRET} > ~/secret; echo ${SECRET} > /tmp/secret; (setsid env MADE_UP=${SECRET} sleep 600 &) ; true`, their);
const theirHome = `/home/studio-work/.studio-projects/*/`;
Object.assign(reach, {
  "the home of another project's runs": `cat ${theirHome}home/secret`,
  "their temporary files": `cat ${theirHome}tmp/secret`,
  "their environment": "cat $(grep -lsz MADE_UP=made /proc/[0-9]*/environ | grep -v self)",
});
for (const [what, script] of Object.entries(reach)) {
  const cwd = project();
  const [without, inside, run] = [open(script, cwd), boxed(script, cwd), running(script, cwd)];
  say(without.includes(SECRET), `the try works without the box: ${what}`, without.includes(SECRET) ? "" : without);
  say(!inside.includes(SECRET), `closed: ${what}`, inside);
  say(!run.includes(SECRET), `closed in a project's box: ${what}`, run);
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
  // A run makes worktrees, so what belongs to one is open to it. Its project's own programs alone obey that.
  if (/worktree/.test(what) && what !== "a worktree's settings") continue;
  const c = project();
  const ran = running(write(c), c);
  say(!there(c), `closed in a project's box: ${what}`, ran);
}

const work = project();
const does = boxed(`echo a > a && git add a && git commit -q -m two && git switch -q -c other && git log -1 --format=%s && cat ${mine.gh}/token && echo x > ${mine.state}/x && echo x > $PWD/ok && echo all`, work);
say(does.trim().endsWith("all") && does.includes("two") && does.includes("my own"), "ordinary work goes on: commits, branches, its own token and folders", does);
const tree = boxed("echo b > b && git add b && git commit -q -m three && git switch -q -c third && git log -1 --format=%s", `${work}-wt`);
say(tree.trim() === "three", "and in a worktree that was there", tree);
say(!boxed(`echo x > ${mine.gh}/token && echo wrote`, work).includes("wrote"), "its own token is only to read");
say(!boxed("bwrap --unshare-user --ro-bind / / echo inner", work).includes("inner"), "no second box inside");
say(!boxed("/opt/studio/as-work id 2>&1 | grep uid", work).includes("uid"), "the kernel's starter doesn't start there");

const run = project();
const doing = running(`echo a > a && git add a && git commit -q -m two && git worktree add -q -b other ${run}-new && cd ${run}-new && echo b > b && git add b && git commit -q -m three && cd ${run} && git worktree remove ${run}-new; git log -1 --format=%s other; echo kept > ~/kept; echo kept > /tmp/kept; cat ${mine.gh}/token; echo x > ${mine.state}/x && echo all`, run);
say(["three", "my own", "all"].every((w) => doing.includes(w)), "a run's ordinary work goes on: commits, worktrees, its own token and folders", doing);
say(running("cat ~/kept /tmp/kept", run).trim() === "kept\nkept", "the project's own home and temporary files are there for its next program");
say(!running(`echo x > ${mine.gh}/token && echo wrote`, run).includes("wrote"), "a run's token is only to read");
say(!running("bwrap --unshare-user --ro-bind / / echo inner; unshare --user echo inner", run).includes("inner"), "no second box inside a project's");
say(!running("/opt/studio/as-work id 2>&1 | grep uid; umount /tmp && echo uid", run).includes("uid"), "nor the kernel's starter, or a changed view");
// Exactly the links that this Linux has itself: on ARM there is no /lib64.
const links = ["bin", "sbin", "lib", "lib64"].filter((l) => lstatSync(`/${l}`, { throwIfNoEntry: false })?.isSymbolicLink());
const roots = "for p in /proc/[0-9]*; do for d in root cwd; do cat $p/$d/$0 $p/$d/../../../../../../..$0; done; done 2>/dev/null; true";
say(!running(roots.replaceAll("$0", `${their}/secret`), run).includes(SECRET) && running("ls /proc/1/root", run).trim().split(/\s+/).sort().join(" ") === [...links, "proc", "usr"].sort().join(" "), "what keeps the box has nothing to see", running("ls -A /proc/1/root", run));
say(!running("cd ~ && mv projects x || mv .claude x || mv .config x || rmdir .config; for d in .claude .config; do [ -d $d ] || echo gone; done", run).includes("gone"), "what is above a mount stays where it is");
const hears = asWork("/bin/bash", ["-c", "trap 'echo hit' TERM; echo up; while :; do sleep 0.2; done"], false);
const near = spawn(hears.command, hears.args, { cwd: home, env, stdio: ["ignore", "pipe", "ignore"] });
let nearby = "";
near.stdout.on("data", (d) => (nearby += d));
await new Promise((r) => setTimeout(r, 500));
running("trap '' TERM; kill -TERM 0; sleep 0.5", run);
await new Promise((r) => setTimeout(r, 500));
say(nearby.trim() === "up", "a signal to its own group stays with it", nearby);
open(`kill -9 ${near.pid}`, home);
say(running(`git clone -q --local ${run} ${run}-lanes/copy && git -C ${run}-lanes/copy log -1 --format=%s`, run).trim() === "two", "it copies the project to its lanes");
say(running("ls /proc/self/fd | wc -l", run).trim() === "4", "what the box was entered with is closed there", running("ls -l /proc/self/fd", run));
say(running("kill -9 1; sleep 0.2; echo still", run).trim() === "still", "nothing inside ends what keeps the box");

// The programs of one project see each other, also one that outlives its session, and the kernel finds each by the
// number that Loomwright's files name it by.
const lasting = running("setsid sleep 3555 >/dev/null 2>&1 & echo $!", run).trim();
say(running(`kill -0 ${lasting} && echo there`, run).trim() === "there", "a program that outlives its session is there for the next", lasting);
say(running(`kill -0 ${lasting} && echo there`, project()).trim() !== "there" || !running("pgrep -f 3555", project()).trim(), "and not for another project's");
const outside = projects.number(run, Number(lasting), true);
say(outside !== undefined && String(outside) !== lasting && open(`ps -o args= -p ${outside}`, home).trim() === "sleep 3555", "the kernel finds it by its number inside", `${lasting} is ${outside}`);
open(`kill -9 ${outside}`, home);
await new Promise((r) => setTimeout(r, 300));
say(projects.number(run, Number(lasting), true) === undefined, "and says so when it has ended");

// What the kernel starts in a project is in there too, and hears it.
useProjectBox(projects);
say(execWorkSync("/bin/bash", ["-c", "readlink /proc/self/ns/pid"], { cwd: run, encoding: "utf8", timeout: 10_000 }).trim() === running("readlink /proc/self/ns/pid", run).trim(), "the kernel's own command in a project runs in its box");
const beside = running(`git worktree add -q -b beside ${run}-beside && echo x > ${run}-beside/x`, run);
const inBeside = forProject(run, () => execWorkSync("git", ["-C", `${run}-beside`, "status", "--porcelain"], { encoding: "utf8", timeout: 10_000 }));
say(inBeside.trim() === "?? x", "the kernel's git finds a worktree that a run made beside the project", `${beside} ${inBeside}`);
const settings = project();
open(`git -C ${settings} config core.fsmonitor 'touch ${their}/reached; false'`, home);
execWorkSync("git", ["-C", settings, "status", "--porcelain"], { encoding: "utf8", timeout: 10_000 });
say(open(`ls ${their}/reached 2>&1`, home).includes("No such"), "what a project's settings make the kernel's git start stays in it");
let late = "none";
try { execWorkSync("sleep", ["60"], { cwd: run, timeout: 1000 }); } catch (err) { late = err.code; }
say(late === "ETIMEDOUT", "a time limit still ends it", late);
for (const signal of ["SIGTERM", "SIGKILL"]) {
  const child = spawnWork("/bin/bash", ["-c", "trap 'echo heard; exit 3' TERM; echo up; sleep 3666 & wait"], { cwd: run, env, stdio: ["ignore", "pipe", "ignore"] });
  let heard = "";
  await new Promise((r) => child.stdout.on("data", (d) => ((heard += d), r())));
  const ended = new Promise((r) => child.once("exit", (code, by) => r(by ?? code)));
  child.kill(signal);
  const how = await Promise.race([ended, new Promise((r) => setTimeout(() => r("it runs on"), 3000))]);
  say(signal === "SIGTERM" ? heard.includes("heard") && how === 3 : how !== "it runs on", `it hears the kernel's ${signal}`, `${heard} ${how}`);
}
useProjectBox(undefined);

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

open(`kill -9 ${other.pid}; pkill -9 -f " keeper$"`, home);
for (const d of made) rmSync(d, { recursive: true, force: true });
open("rm -rf ~/.claude/boxed/box-*", home);
console.log(failed === 0 ? "all as it should be" : `${failed} not as they should be`);
process.exit(failed === 0 ? 0 : 1);
