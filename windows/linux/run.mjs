// A parallel Loomwright run in its project's box (D321), from its start to a pull request, with the kernel killed in the
// middle. Loomwright's scripts are the real ones; `run-claude.sh` and `run-gh.sh` stand in for Claude and GitHub, and a
// folder that git serves on this computer for the project's place there. `check.mjs` runs this as the kernel.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const from = "/opt/studio/kernel/dist";
const { projectBoxes } = await import(`${from}/fence/project-box.js`);
const { asWork, execWorkSync, runsOwn, signalWork, useProjectBox } = await import(`${from}/sessions/work-user.js`);
const { runningPrograms } = await import(`${from}/sessions/project-hold.js`);
const { laneAnswer, readLaneTable, readLanesOf, realStopDeps, runScript, stopLane, psRead } = await import(`${from}/loomwright/lanes.js`);
const { RUN_STEP_ENDED_EVENT, RUN_STEP_SETTLED_EVENT, realRunStepProcs, startRunStep, sweepRunStepFolders } = await import(`${from}/sessions/run-steps.js`);
const { Store } = await import(`${from}/store/index.js`);

const DATA = "/home/studio/.loomwright-studio";
const HOME = "/home/studio-work/check-run";
const SHOP = `${HOME}/shop`;
const RUN = "automate-2026-12-31-120000";
const LANE = (n) => `${SHOP}-lanes/${RUN}/L${n}`;
const LOOMWRIGHT = "/opt/check-run/loomwright";
const SCRIPT = `${LOOMWRIGHT}/scripts/automate-lanes.sh`;
const STATE = `${DATA}/loomwright-state/session-700001`;
const GH = `${DATA}/session-github/run`;
const PORT = 9418;
const OWNER = "/automate --parallel 2";
const names = Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap((w) => [[`GIT_${w}_NAME`, "a"], [`GIT_${w}_EMAIL`, "a@example.com"]]));
// Three of Loomwright's own places for a stand-in: its notes' branch, and how busy the machine is.
const env = { ...names, GH_CONFIG_DIR: GH, LOOMWRIGHT_HOST_MODE: "1", LOOMWRIGHT_HOST_STATE_DIR: STATE, LOOMWRIGHT_LANES_META_SYNC: `${SHOP}/.supervisor/none.sh`, LOOMWRIGHT_LANES_SETUP_MEMORY: `${SHOP}/.supervisor/mode.sh`, LOOMWRIGHT_MACHINE_LOAD_CMD: `${SHOP}/.supervisor/load.sh`, LOOMWRIGHT_LANE_RECHECK_S: "0" };
const kernel = () => {
  const store = new Store({ dataDir: DATA });
  const box = projectBoxes(store);
  useProjectBox(box);
  return { store, box };
};

if (process.argv[2] === "first") {
  // The kernel that will be killed. The run's own session makes two lanes, starts them and stays.
  const { box } = kernel();
  const session = `cd ${SHOP} && for n in 1 2; do bash ${SCRIPT} lane-create .supervisor/automate/${RUN}.md reqs/$n.md $n --parallel 2; done
    for n in 1 2; do setsid bash ${SCRIPT} lane-launch ${LANE("$n")} --owner-command '${OWNER}'; done; echo $$ > .supervisor/session; sleep 6666`;
  const c = box.wrap({ command: "/bin/bash", args: ["-c", session] }, { cwd: SHOP, env, session: true, always: true });
  const w = asWork(c.command, c.args, false);
  const child = spawn(w.command, w.args, { cwd: SHOP, env: { PATH: process.env.PATH, ...env }, detached: true, stdio: ["ignore", "inherit", "inherit"] });
  console.log(`session ${child.pid}`);
  setInterval(() => {}, 1000);
} else {
  let failed = 0;
  const say = (good, what, more = "") => {
    if (!good) failed++;
    console.log(`${good ? "ok:" : "NOT OK:"} ${what}${good ? "" : `: ${String(more).replace(/\s+/g, " ").slice(0, 4000)}`}`);
  };
  /** As the sessions' user, with no box around it. */
  const open = (script) => {
    const w = asWork("/bin/bash", ["-c", script], false);
    const r = spawnSync(w.command, w.args, { cwd: "/home/studio-work", env: { PATH: process.env.PATH, ...names }, encoding: "utf8", timeout: 30_000 });
    return `${r.stdout}${r.stderr}`.trim();
  };
  const until = async (test, seconds) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (test()) return true;
    return false;
  };
  const read = (file) => {
    try { return readFileSync(file, "utf8").trim(); } catch { return ""; }
  };

  console.log(open(`set -e; mkdir -p ${HOME}/remote ${SHOP}; git init -q --bare -b main ${HOME}/remote/shop.git; cd ${SHOP}; git init -q -b main
    printf '.supervisor/*\\n.claude/settings.local.json\\n' > .gitignore; mkdir reqs; echo '# one' > reqs/1.md; echo '# two' > reqs/2.md
    git add -A; git commit -q -m init; git push -q ${HOME}/remote/shop.git main; git remote add origin git://127.0.0.1:${PORT}/shop.git
    mkdir -p .supervisor/automate; printf '# Automate Run: ${RUN}\\n\\n## Progress\\n' > .supervisor/automate/${RUN}.md; echo '{"base_branch":"main"}' > .supervisor/config.json
    echo 'exit 0' > .supervisor/none.sh; echo 'echo "on made-up"' > .supervisor/mode.sh; echo "echo '{\\"state\\":\\"ok\\"}'" > .supervisor/load.sh`));
  for (const d of [STATE, GH]) mkdirSync(d, { recursive: true, mode: 0o700 });
  writeFileSync(`${GH}/token`, "made-up", { mode: 0o600 });
  const d = asWork("git", ["daemon", "--reuseaddr", "--listen=127.0.0.1", `--port=${PORT}`, `--base-path=${HOME}/remote`, "--export-all", "--enable=receive-pack"], false);
  const daemon = spawn(d.command, d.args, { cwd: "/home/studio-work", env: { PATH: process.env.PATH }, detached: true, stdio: ["ignore", "inherit", "inherit"] });

  const first = spawn(process.execPath, ["/opt/run.mjs", "first"], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  first.stdout.on("data", (c) => (out += c));
  const started = await until(() => read(`${SHOP}/.supervisor/session`) !== "", 60);
  say(started, "a run makes its lanes and starts them", out);
  console.log(out.trim());
  first.kill("SIGKILL");
  const session = Number(/^session (\d+)$/m.exec(out)?.[1]);

  // The next kernel. The run's session is ended, as at every start; its lanes work on.
  const { store, box } = kernel();
  say(read(`${STATE}/box-numbers`) === read(`${SHOP}/.supervisor/session`), "the run's session wrote down its number in the box", read(`${STATE}/box-numbers`));
  signalWork(-session, "SIGKILL");
  await new Promise((r) => setTimeout(r, 1000));
  const rows = () => readLaneTable(SHOP, RUN) ?? [];
  const states = () => JSON.stringify(readLanesOf(SHOP, RUN, psRead)?.states.map((s) => `${s.lane} ${s.state}`));
  say(states() === '["L1 running","L2 running"]', "the next kernel finds both lanes at work", `${states()} ${JSON.stringify(rows())}`);
  say(rows().length === 2 && rows().every((r) => box.number(SHOP, r.pid) !== r.pid), "though it knows them by other numbers than Loomwright does");
  const mine = () => runningPrograms(DATA).filter((p) => p.root === 700001);
  say(mine().length === 1 && mine()[0].kind === "open" && mine()[0].inProjectBox === true, "what the run left counts as the run's", JSON.stringify(mine()));
  say(read(`${LANE(1)}/.git/config`).includes(`git://127.0.0.1:${PORT}`), "a lane's copy names the project's place on GitHub");

  execWorkSync("touch", [`${LANE(1)}/.supervisor/go`], { cwd: LANE(1), timeout: 10_000 });
  say(await until(() => states() === '["L1 awaiting_input","L2 running"]', 20), "a lane stops with a question", states());
  const answered = await laneAnswer(runScript, LOOMWRIGHT, SHOP, LANE(1), "toolu_1", ["Red"], OWNER, runsOwn({ PATH: process.env.PATH, ...env, ANTHROPIC_API_KEY: "made-up" }));
  say(answered.ok, "the owner's answer starts it again", answered.line);
  say(await until(() => read(`${LANE(1)}/.supervisor/pull-request`) !== "", 30), "it makes a worktree, commits, pushes and opens a pull request", read(`${LANE(1)}/.supervisor/said`));
  say(read(`${LANE(1)}/.supervisor/signed-in`) === "yes", "with the run's own key, which it signs in with");
  say(open(`git -C ${HOME}/remote/shop.git log -1 --format=%s feature/one`) === "feat: one", "the branch is at the project's place on GitHub");
  say(open(`ls -d ${LANE(1)}-work 2>&1`).includes("No such"), "the worktree is gone again");

  // The same from the project itself, as a run without lanes does it. Its git settings are closed, so git only warns.
  const single = execWorkSync("/bin/bash", ["-c", "git worktree add -q -b feature/two .worktrees/two && cd .worktrees/two && echo b > b && git add b && git commit -q -m 'feat: two' && git push -q -u origin feature/two 2>&1; echo \"push $?\"; cd ../.. && git worktree remove --force .worktrees/two && git status --porcelain | wc -l"], { cwd: SHOP, env: { ...process.env, ...env }, encoding: "utf8", timeout: 30_000 });
  say(single.includes("push 0") && open(`git -C ${HOME}/remote/shop.git log -1 --format=%s feature/two`) === "feat: two", "a run without lanes commits in a worktree and pushes", single);

  const two = rows().find((r) => r.lane === "L2");
  const stopped = await stopLane(realStopDeps, LOOMWRIGHT, SHOP, RUN, two, "stop");
  say(["stopped", "removed"].includes(stopped.outcome) && open("pgrep -fc '^sleep 7777$'") === "0", "the owner's stop reaches a lane", JSON.stringify(stopped));
  // Loomwright's own timer after an answer looks minutes later whether the run goes on. Until then the project stays the run's.
  open("pkill -f '^bash [^ ]*/automate-auto-resume.sh fire '; pkill -xf 'sleep 30[0-9]'");
  say(await until(() => mine().length === 0, 15), "but for Loomwright's timer after an answer, nothing of the run is left", `${JSON.stringify(mine())}\n${open("ps -u studio-work -o pid,ppid,etimes,args | cut -c1-200")}`);

  // A step's folder goes two weeks after its end (D322). It belongs to the sessions' user, and a step can put anything in it.
  const at = new Date();
  const later = new Date(at.getTime() + 15 * 86_400_000);
  const by = Number(store.prepare("INSERT INTO sessions (agent, status, model, cwd, started_at, ended_at, created_at, updated_at) VALUES ('made-up', 'completed', 'm', ?, ?, ?, ?, ?)").run(SHOP, ...Array(4).fill(at.toISOString())).lastInsertRowid);
  const step = await startRunStep(store, { sessionId: by, command: `cd ${DATA}/run-steps/step-* && mkdir -p a/b && echo c > a/b/c && ln -s ${SHOP} a/shop && echo made && sleep 5`, cwd: SHOP, env: { PATH: process.env.PATH, ...env } }, at, undefined, (command, how) => box.wrap(command, { cwd: how.cwd, project: SHOP, env: how.env, writes: [how.dir], always: true }));
  say(await until(() => read(step.output) === "made", 15), "a step writes in its folder", read(step.output));
  for (const kind of [RUN_STEP_ENDED_EVENT, RUN_STEP_SETTLED_EVENT]) store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, ?, 'kernel', ?)").run(at.toISOString(), kind, JSON.stringify({ step: step.step, outcome: "exited" }));
  const swept = async () => (await sweepRunStepFolders(store, later)).join();
  say((await swept()) === "" && read(step.output) === "made", "its folder stays while something of it runs");
  say(await until(() => !realRunStepProcs.isGroupAlive(step.pgid), 20), "the step ends", read(step.exit));
  say((await swept()) === step.step && !existsSync(`${DATA}/run-steps/step-${step.step}`), "then its folder goes");
  say(read(`${SHOP}/reqs/1.md`) === "# one", "and nothing that a link in it names");

  store.close();
  signalWork(-daemon.pid, "SIGKILL");
  open(`pkill -9 -f ' keeper$'; rm -rf ${HOME} ~/.studio-projects`);
  for (const p of [STATE, GH, `${DATA}/project-boxes`]) rmSync(p, { recursive: true, force: true });
  console.log(failed === 0 ? "all as it should be" : `${failed} not as they should be`);
  process.exit(failed === 0 ? 0 : 1);
}
