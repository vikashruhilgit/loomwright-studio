// Checks a finished build of Studio's Linux: its tools, its users, the kernel, and on Windows that it is closed to
// Windows. For CI machines only: it brings a Linux into the computer, or as root unpacks one.
//
//   node windows/linux/check.mjs <studio-linux-….tar.gz>
//
// On Windows it runs in WSL2, as on the owner's PC. On Linux it runs in the unpacked files: the ARM build is checked
// only there, because GitHub's ARM Windows machines are not used for it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ask, bringIn, endAll, expect, finish, firstAnswer, start, startKernel, step } from "./proof.mjs";

const WINDOWS = process.platform === "win32";
if (process.env.CI === undefined) {
  console.error("This is for a CI machine only.");
  process.exit(1);
}
const file = process.argv[2];
const TOKEN = "loomwright-studio-api";
const LINUX = "StudioCheck";
const dir = mkdtempSync(join(tmpdir(), "studio-check-"));

const wsl = (linux, user, command) => ["-d", linux, "-u", user, "--cd", "/", "--exec", ...command];
const ROOT = join(dir, "root");
/** The program and its arguments that run `command` as root in the Linux being checked. */
const asRoot = (command) =>
  WINDOWS
    ? ["wsl.exe", wsl(LINUX, "root", command)]
    : ["unshare", ["--mount", "--pid", "--fork", "bash", "-ec", 'mount --bind "$0" "$0"; cd "$0"; mount -t proc proc proc; mount --rbind /dev dev; pivot_root . .; umount -l .; cd /; exec "$@"', ROOT, ...command]];
const root = (command, options) => finish(...asRoot(command), options);
/** As the kernel, with the views of the files it gets from `start`. */
const asKernel = (command) => root(["/opt/studio/views", ...command]);
/** As `user`, the way everything of Studio's runs. */
const closed = (user, command) => root(["/opt/studio/closed", user, ...command]);

const TOOLS = ["bash --version", "curl --version", "gh --version", "git --version", "jq --version", "lsof -v", "node --version", "npm --version", "openssl version", "perl --version", "ps --version", "python3 --version", "ssh -V"];

async function tools() {
  const own = await root(["bash", "-c", "ls /usr/local/bin/claude 2>/dev/null || true"]);
  for (const tool of own === "" ? TOOLS : [...TOOLS, "claude --version"]) {
    const said = await closed("studio-work", ["bash", "-c", `${tool} 2>&1`]);
    const version = said.split("\n").find((line) => /\d+\.\d+/.test(line));
    if (version === undefined) throw new Error(`"${tool}" printed no version`);
    console.log(`  ${tool}: ${version.trim()}`);
  }
}

const STARTER = "/opt/studio/as-work";

/** The kernel's way to the sessions' user, and that it is no way to anywhere else. */
async function starter() {
  const kernel = (script) => asKernel(["bash", "-c", `{ ${script}; } 2>&1 || true`]);
  // The first also says that `closed` leaves the kernel able to use it: with `no_new_privs` there it could not.
  expect("it becomes the sessions' user", await kernel(`${STARTER} id`), "uid=1001(studio-work) gid=1001(studio-work) groups=1001(studio-work)");
  expect("with no rights, none to get, and the filter", (await kernel(`${STARTER} grep -E '^(CapPrm|CapEff|CapInh|CapAmb|NoNewPrivs|Seccomp):' /proc/self/status`)).replace(/\s+/g, " "), "CapInh: 0000000000000000 CapPrm: 0000000000000000 CapEff: 0000000000000000 CapAmb: 0000000000000000 NoNewPrivs: 1 Seccomp: 2");
  expect("it goes no further when Linux doesn't make it that user", await kernel(`setpriv --no-new-privs ${STARTER} id`), "as-work: could not become the sessions' user");
  expect("the sessions' user can't start it", await closed("studio-work", ["bash", "-c", `${STARTER} id >/dev/null 2>&1 && echo yes || echo no`]), "no");
  expect("it closes the kernel's open files", await kernel(`exec 5</etc/passwd 9</etc/passwd; ${STARTER} bash -c 'for n in 3 5 9; do [ -e /proc/self/fd/$n ] && echo $n; done; echo none'`), "none");
  expect("a session's key passes when the kernel says so", await kernel(`${STARTER} --key bash -c 'cat <&3' 3< <(echo made-up)`), "made-up");
  expect("its own paths and names", await kernel(`HOME=/x USER=x LD_X=1 ${STARTER} bash -c 'echo $HOME $USER $PATH $LD_X'`), "/home/studio-work studio-work /usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");
  const stop = `import { spawn } from "node:child_process";
    import { signalWork } from "/opt/studio/kernel/dist/sessions/work-user.js";
    const child = spawn("${STARTER}", ["sleep", "60"], { detached: true, stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 1000));
    let alone = "allowed";
    try { process.kill(-child.pid, "SIGTERM"); } catch (err) { alone = err.code; }
    child.once("exit", (_, signal) => console.log(alone, signal));
    signalWork(-child.pid, "SIGKILL");`;
  expect("the kernel stops what it started there, and only that way", await asKernel(["node", "--input-type=module", "-e", stop]), "EPERM SIGKILL");
  const sync = `import { execWorkSync } from "/opt/studio/kernel/dist/sessions/work-user.js";
    const who = execWorkSync("bash", ["-c", "id -un; cat"], { encoding: "utf8", timeout: 10000, input: "in" }).replace("\\n", " ");
    let limit = "none";
    try { execWorkSync("sleep", ["60"], { timeout: 1000 }); } catch (err) { limit = err.code; }
    console.log(who, limit);`;
  expect("a short command there answers, and keeps its time limit", await asKernel(["node", "--input-type=module", "-e", sync]), "studio-work in ETIMEDOUT");
}

/** Without a starter that works nothing runs at all, and never as the kernel's own user. */
async function noStarter() {
  const from = "/opt/studio/kernel/dist";
  const tries = `import { mkdirSync, rmSync } from "node:fs";
    const { platformFence } = await import("${from}/fence/index.js");
    const { projectBoxes } = await import("${from}/fence/project-box.js");
    const { execWorkSync, starterFault } = await import("${from}/sessions/work-user.js");
    const { Store } = await import("${from}/store/index.js");
    const data = "/home/studio/check-data";
    const said = (run) => { try { return "started " + run(); } catch (err) { return err.message === starterFault() ? "refused" : err.message; } };
    const store = new Store({ dataDir: data });
    const fence = platformFence();
    console.log([fence.alone === true && !fence.check(undefined).ok ? "refused" : "started",
      said(() => projectBoxes(store).wrap({ command: "id", args: [] }, { cwd: "/home/studio-work", env: {}, always: true })),
      said(() => execWorkSync("id", ["-un"], { cwd: "/", encoding: "utf8", timeout: 10000 }))].join());
    store.close(); rmSync(data, { recursive: true });`;
  const away = `${STARTER}-away`;
  for (const [what, spoil, mend] of [
    ["without its starter the kernel starts nothing", `mv ${STARTER} ${away}`, `mv ${away} ${STARTER}`],
    ["nor with one that Linux doesn't start as root", `chmod u-s ${STARTER}`, `chmod 4750 ${STARTER}`],
  ]) {
    await root(["bash", "-c", spoil]);
    try {
      expect(what, await asKernel(["node", "--input-type=module", "-e", tries]), "refused,refused,refused");
    } finally {
      await root(["bash", "-c", mend]);
    }
  }
}

/** Which files each of the two has, and whose they are (`files/opt/studio/views`). */
async function views() {
  const kernel = (script) => asKernel(["bash", "-c", `{ ${script}; } 2>&1; true`]);
  const [w, d] = ["/home/studio-work/check", "/home/studio/.loomwright-studio"];
  const work = (script) => `${STARTER} bash -c '${script}'`;
  expect("the kernel reads a session's private file", await kernel(work(`mkdir ${w}; umask 077; echo private > ${w}/f`) + `; cat ${w}/f`), "private");
  expect("what it writes there is the session's", await kernel(`umask 077; echo new > ${w}/t; mv ${w}/t ${w}/f; ${STARTER} stat -c '%U %a' ${w}/f; ${STARTER} cat ${w}/f`), "studio-work 600\nnew");
  const secret = `echo made-up-secret > ${d}/check-token; `;
  for (const [what, script] of [
    ["a session's link to the kernel's folder leads the kernel nowhere", `${STARTER} ln -s ${d}/check-token ${w}/link; cat ${w}/link`],
    ["a linked folder neither", `${STARTER} ln -s ${d} ${w}/folder; cat ${w}/folder/check-token`],
    ["a session doesn't have the kernel's files", `${STARTER} cat ${d}/check-token`],
    ["not through the kernel's process either", `${STARTER} cat /proc/$$/root${d}/check-token`],
    ["not by undoing its view", work(`umount ${d}/memory; umount /home/studio; nsenter --mount=/run/studio/work-view true; cat ${d}/check-token`)],
  ]) {
    const said = await kernel(secret + script);
    expect(what, /made-up-secret/.test(said) ? said : /No such file|denied|symbolic links/.test(said), true);
  }
  expect("a session has these parts of the kernel's folder, and no more", await kernel(`${STARTER} ls ${d} | tr '\\n' ' '`), "lane-notes loomwright-state memory run-steps session-github session-tmp");
  expect("they work both ways", await kernel(`echo one > ${d}/memory/check-a; ${work(`echo two > ${d}/memory/check-b; cat ${d}/memory/check-a`)}; cat ${d}/memory/check-b; rm ${d}/memory/check-?`), "one\ntwo");
  // What a session leaves in its own home for the next start, which root does the first part of.
  await root(["bash", "-c", "mkdir -p /opt/check-root/plugins; chmod 700 /opt/check-root /opt/check-root/plugins"]);
  const p = "/home/studio-work/.claude";
  for (const [what, leave] of [
    ["a link in place of one folder", `rm -rf ${p}/plugins; ln -s /opt/check-root/plugins ${p}/plugins`],
    ["a link in place of both", `rm -rf ${p}; ln -s /opt/check-root ${p}`],
    ["a file in place of the folder", `rm -rf ${p}; echo x > ${p}`],
  ]) {
    await closed("studio-work", ["bash", "-c", leave]);
    expect(`the next start works after ${what}`, await kernel(work("touch ~/.claude/plugins/x 2>/dev/null && echo yes || echo no")), "no");
    expect("and gives nothing of root's away", await root(["stat", "-c", "%U %a", "/opt/check-root", "/opt/check-root/plugins"]), "root 700\nroot 700");
  }
  await root(["rm", "-rf", "/opt/check-root"]);
  expect("a session can't change Loomwright", await kernel(work("touch ~/.claude/plugins/x 2>/dev/null && echo yes || echo no")), "no");
  expect("the kernel keeps every processor", await kernel("nproc"), await root(["nproc"]));
  expect("it starts where the kernel says", await kernel(`cd ${w}; ${STARTER} pwd`), w);
  expect("never in a folder only the kernel has", await kernel(`mkdir -p ~/own; cd ~/own; ${STARTER} pwd`), "as-work: the current folder isn't the sessions'");
  await root(["bash", "-c", `rm -rf ${w} ${d}/check-token /home/studio/own`]);
}

const bring = (from, to) => root(["tee", to], { input: readFileSync(fileURLToPath(new URL(from, import.meta.url))) });
/** Runs a program from this folder as the kernel, shows what it says and expects its last line to be good. */
async function program(what, name, ...args) {
  await bring(name, `/opt/${name}`);
  const said = await asKernel(["bash", "-c", `node /opt/${name} ${args.join(" ")} 2>&1; true`]);
  console.log(report(said));
  expect(what, said.trim().split("\n").at(-1), "all as it should be");
}

/** The box around a session (`kernel/src/fence/linux.ts`), against what a session could try. */
const box = () => program("the box holds, and a session can work in it", "box.mjs");

/**
 * A parallel Loomwright run from its start to a pull request in the project's box (D321), with Loomwright's real scripts
 * and stand-ins for Claude, GitHub and the project's place there.
 */
async function lanes() {
  const { from, sha256 } = JSON.parse(readFileSync(fileURLToPath(new URL("run-loomwright.json", import.meta.url)), "utf8"));
  const got = Buffer.from(await (await fetch(from, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
  expect("Loomwright's files are the ones named here", createHash("sha256").update(got).digest("hex"), sha256);
  await root(["bash", "-c", "mkdir -p /opt/check-run && tar -xz -C /opt/check-run --strip-components=1 --no-same-owner && chmod -R go=rX /opt/check-run"], { input: got });
  for (const name of ["claude", "gh"]) {
    await bring(`run-${name}.sh`, `/usr/local/sbin/${name}`);
    await root(["chmod", "755", `/usr/local/sbin/${name}`]);
  }
  await program("a run goes from its start to a pull request in its box", "run.mjs");
  await root(["bash", "-c", "rm -rf /opt/check-run /usr/local/sbin/claude /usr/local/sbin/gh; find /home/studio/.loomwright-studio -maxdepth 1 -type f -delete"]);
}

/** A conversation in the box, and a kernel killed in the middle of one: only in a build that has the Claude tool. */
async function talk() {
  if ((await root(["bash", "-c", "ls /usr/local/bin/claude 2>/dev/null || true"])) === "") return console.log("  not here: this build has no Claude tool");
  await root(["bash", "-c", "mkdir -p /opt/check-plugin/.claude-plugin /opt/check-plugin/scripts; echo '{\"name\":\"loomwright\"}' > /opt/check-plugin/.claude-plugin/plugin.json"]);
  await bring("../../kernel/test/fixtures/loomwright/capabilities.json", "/opt/check-plugin/capabilities.json");
  await program("a session talks in its box, and a killed kernel's session is ended", "talk.mjs");
  await root(["find", "/home/studio/.loomwright-studio", "-maxdepth", "1", "-type", "f", "-delete"]);
}

async function users() {
  expect("the kernel's user", (await closed("studio", ["id"])), "uid=1000(studio) gid=1000(studio) groups=1000(studio)");
  expect("the sessions' user", (await closed("studio-work", ["id"])), "uid=1001(studio-work) gid=1001(studio-work) groups=1001(studio-work)");
  const tries = [
    ["studio-work can't look into the kernel's home", "studio-work", "ls /home/studio"],
    ["studio can't look into the sessions' home", "studio", "ls /home/studio-work"],
    ["studio-work can't change the kernel", "studio-work", "touch /opt/studio/kernel/dist/daemon.js"],
    ["the kernel can't change itself", "studio", "touch /opt/studio/kernel/dist/daemon.js"],
    ["nobody can change the settings", "studio", "touch /etc/wsl.conf"],
  ];
  for (const [what, user, command] of tries) expect(what, await closed(user, ["bash", "-c", `${command} 2>/dev/null && echo yes || echo no`]), "no");
  expect("one program starts as root, and only for the kernel", await root(["find", "/", "-xdev", "-type", "f", "-perm", "/6000", "-printf", "%p %m %u:%g"]), `${STARTER} 4750 root:studio`);
  expect("only root has a way to root", await root(["bash", "-c", "getent group sudo adm root | cut -d: -f4 | tr -d '\\n'"]), "");
}

/** Made-up projects, and what Windows is told about them before it would delete this Linux. */
async function unsavedWork() {
  const make = `
    set -e; cd ~; mkdir -p in/pushed in/ahead in/near in/new in/pushed/broken/.git
    g() { git -c user.name=t -c user.email=t@example.invalid "$@"; }
    for p in pushed ahead near; do git init -q -b main in/$p; echo a > in/$p/a; g -C in/$p add a; g -C in/$p commit -qm a; done
    for p in pushed ahead; do git -C in/$p remote add origin https://example.invalid/$p.git; done
    git -C in/near remote add origin "$HOME/in/pushed"
    for p in pushed ahead near; do git -C in/$p update-ref refs/remotes/origin/main HEAD; done
    echo broken > in/pushed/.git/info/exclude
    g -C in/ahead commit -q --allow-empty -m b; echo b > in/ahead/a; g -C in/ahead stash -q
    git init -q in/new; echo a > in/new/a
    git -C in/pushed worktree add -q --detach ../copy; g -C in/copy commit -q --allow-empty -m c
    g clone -q in/pushed in/outer; git -C in/outer remote set-url origin https://example.invalid/outer.git
    g -C in/outer -c protocol.file.allow=always submodule --quiet add "$HOME/in/pushed" sub; git -C in/outer/sub remote set-url origin https://example.invalid/pushed.git
    g -C in/outer/sub commit -q --allow-empty -m d; git -C in/outer add -A; g -C in/outer commit -qm d; git -C in/outer update-ref refs/remotes/origin/main HEAD
    g clone -q in/pushed in/away; git -C in/away remote set-url origin https://example.invalid/away.git
    g -C in/away -c protocol.file.allow=always submodule --quiet add "$HOME/in/pushed" gone; git -C in/away/gone remote set-url origin https://example.invalid/pushed.git
    g -C in/away/gone commit -q --allow-empty -m f; git -C in/away reset -q --hard; rm -rf in/away/gone
    git init -q in/looks-bare; mkdir in/looks-bare/objects in/looks-bare/refs; echo a > in/looks-bare/HEAD
    g clone -q in/pushed in/quiet; git -C in/quiet remote set-url origin https://example.invalid/quiet.git
    git -C in/quiet update-index --skip-worktree a; echo quiet > in/quiet/a
    g -C in/quiet checkout -q --detach; g -C in/quiet commit -q --allow-empty -m e; git -C in/quiet tag kept; git -C in/quiet checkout -q main`;
  await closed("studio", ["bash", "-c", make]);
  const { projects, unsaved } = JSON.parse(await closed("studio", ["/opt/studio/unsaved"]));
  expect("the projects are counted", projects, 9);
  const seen = unsaved.map(({ path, unknown, changed, commits, stash, tags, hidden }) => `${path}: ${unknown ? "not known" : [changed && "changed", commits, stash && "stash", tags && "tags", hidden && "hidden"].filter(Boolean).join()}`).sort();
  expect("work that is nowhere else is named", seen.join("; "), "in/ahead: 1,stash; in/away/.git/modules/gone: 1; in/copy: 1; in/looks-bare: changed; in/near: 1; in/new: changed; in/outer/sub: 1; in/pushed/broken: not known; in/quiet: tags,hidden");
  await closed("studio", ["rm", "-rf", "/home/studio/in"]);
  expect("a home without projects", await closed("studio-work", ["/opt/studio/unsaved"]), '{"projects": 0, "unsaved": []}');
}

async function kernel() {
  const keys = new Map();
  const running = startKernel(...asRoot(["/opt/studio/start", "--auth-provider", "api-key"]), keys);
  const port = await step("the kernel is ready", 60, () => running.ready);
  const token = keys.get(TOKEN) ?? "";
  expect("this side holds the access token", /^[0-9a-f]{64}$/.test(token), true);
  expect("the kernel gives its status", await firstAnswer(port, token), 200);
  expect("a wrong token is refused", await ask(port, "0".repeat(64)), 401);
  await step("the port, and every call without the token", 110, () => program("only GitHub's setup answers, with a fixed page", "no-token.mjs", port));
  // The same while the owner sets GitHub up. A session's tries must not end that setup either.
  const api = (method, path) => fetch(path.startsWith("http") ? path : `http://127.0.0.1:${port}${path}`, { method, headers: method === "GET" ? {} : { authorization: `Bearer ${token}` } });
  const { setup_url: link } = await (await api("POST", "/connectors/github/app/setup")).json();
  await step("the same while GitHub is set up", 110, () => program("only GitHub's setup answers, with a fixed page", "no-token.mjs", port));
  expect("the owner's own link still works", (await api("GET", link)).status, 200);
  running.close();
  expect("the kernel stops cleanly", await step("the kernel stops", 30, () => running.ended), 0);
  const waits = `import socket, sys
for at in ("127.0.0.1", "0.0.0.0"):
  s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
  try: s.bind((at, int(sys.argv[1]))); s.listen(); print("waits")
  except OSError as err: print(err.strerror)`;
  const session = ["/opt/studio/closed", "studio-work", "python3", "-c", waits];
  expect("a session can wait at a port of its own", await root([...session, "0"]), "waits\nwaits");
  // Outside Windows each command here has a list of programs of its own, and what holds the port ends with it. So there
  // the port is opened and tried in one.
  const its = "import socket; print(socket.socket(fileno=200).getsockname()[1])";
  const held = WINDOWS ? [...session, String(port)] : ["bash", "-c", 'port=$(/opt/studio/closed --port studio python3 -c "$0"); exec "$@" "$port"', its, ...session];
  expect("and not at the kernel's, now that it is gone", await root(held), "Address already in use\nAddress already in use");
}

/** On Linux: that `closed` takes the socket away and nothing else. Windows needs none for this. */
async function filter() {
  const program = `import socket
for kind in ("AF_VSOCK", "AF_INET", "AF_UNIX"):
    try: socket.socket(getattr(socket, kind)).close(); print(kind, "given")
    except OSError as err: print(kind, err.strerror)`;
  expect("the socket to a host is refused, others are given", await closed("studio", ["python3", "-c", program]), "AF_VSOCK Operation not permitted\nAF_INET given\nAF_UNIX given");
  // Without the filter Linux doesn't say "not permitted", so the line above is the filter's doing.
  expect("without the filter it isn't refused so", (await root(["python3", "-c", program])).includes("not permitted"), false);
  expect("what it starts is refused too", (await closed("studio", ["bash", "-c", `node -e 'console.log(require("node:child_process").execFileSync("python3", ["-c", process.argv[1]], {encoding: "utf8"}))' '${program.replaceAll("'", '"')}'`])).includes("AF_VSOCK Operation not permitted"), true);
}

const report = (text) => text.split("\n").map((line) => `  ${line.trimEnd()}`).join("\n");
const open = (text) => text.split("\n").filter((line) => line.startsWith("OPEN")).map((line) => /^OPEN +([^:]+)/.exec(line)[1]);

async function closedToWindows() {
  // The same files with Windows' usual settings, running beside it: it shows that each try works where it can.
  const other = "StudioCheckOpen";
  await bringIn(other, file, dir);
  await finish("wsl.exe", wsl(other, "root", ["tee", "/etc/wsl.conf"]), { input: "[user]\ndefault=studio\n" });
  await finish("wsl.exe", ["--terminate", other]);
  await sleep(9000); // Windows needs 8 seconds before it reads the settings again.
  start("wsl.exe", wsl(other, "studio", ["sleep", "1000"]), "ignore");

  const cmd = readFileSync("C:\\Windows\\System32\\cmd.exe");
  const program = readFileSync(fileURLToPath(new URL("ways-out.py", import.meta.url)));
  for (const linux of [LINUX, other]) {
    for (const [name, content] of [["cmd.exe", cmd], ["ways-out.py", program]]) await finish("wsl.exe", wsl(linux, "root", ["tee", `/opt/${name}`]), { input: content });
    await finish("wsl.exe", wsl(linux, "root", ["chmod", "755", "/opt/cmd.exe"]));
  }
  const tries = ["python3", "/opt/ways-out.py", "/opt/cmd.exe"];

  const usual = await step("every way out, with Windows' usual settings", 120, () => finish("wsl.exe", wsl(other, "studio-work", tries)));
  console.log(report(usual));
  for (const way of ["a Windows program", "a Windows drive", "WSL's file server for the drives", "a socket to Windows", "Windows' driver folder", "the Windows desktop"]) {
    expect(`the try works where it can: ${way}`, open(usual).includes(way), true);
  }
  // Not a check: it shows why the kernel is started through /opt/studio/closed.
  console.log(`  open with Studio's settings alone: ${open(await finish("wsl.exe", wsl(LINUX, "studio-work", tries))).join(", ")}`);

  for (const user of ["studio-work", "studio"]) {
    const said = await step(`every way out, in Studio's Linux as ${user}`, 200, () => closed(user, tries));
    console.log(report(said));
    expect(`no way out for ${user}`, open(said).join(", "), "");
  }
}

/**
 * Playbooks run by the clock, so Linux has to keep the PC's own time zone. India's, because Windows calls it by an older
 * name (Asia/Calcutta), which Ubuntu keeps in a package of its own.
 */
async function clock() {
  spawnSync("tzutil.exe", ["/s", "India Standard Time"]);
  await finish("wsl.exe", ["--terminate", LINUX]);
  await sleep(9000);
  expect("Linux takes the PC's time zone", await closed("studio", ["node", "-p", "new Intl.DateTimeFormat().resolvedOptions().timeZone.replace('Calcutta', 'Kolkata')"]), "Asia/Kolkata");
}

async function check() {
  if (WINDOWS) await bringIn(LINUX, file, dir);
  else {
    mkdirSync(ROOT);
    await step("unpack it", 60, () => finish("tar", ["-xzf", file, "-C", ROOT, "--numeric-owner"]));
  }
  await step("each tool prints its version", 90, tools);
  await step("the two users", 90, users);
  await step("the starter", 90, starter);
  await step("no starter that works", 60, noStarter);
  await step("the two views of the files", 90, views);
  await step("unsaved work", 60, unsavedWork); // After the views, which give some folders in the kernel's home to the sessions.
  await step("the box around a session", 180, box);
  await step("a Loomwright run", 180, lanes);
  await step("a conversation in the box", 180, talk);
  await kernel();
  if (!WINDOWS) return filter();
  await closedToWindows();
  await clock();
}

let status = 0;
try {
  await check();
} catch (err) {
  status = 1;
  console.error(`FAILED: ${err.message}`);
}
// Lets the last lines out: on Windows they are written in the background.
await sleep(500);
endAll();
if (WINDOWS) spawnSync("wsl.exe", ["--shutdown"], { stdio: "ignore", timeout: 30_000 });
else rmSync(dir, { recursive: true, force: true });
process.exit(status);
