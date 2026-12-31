// Builds Studio's own Linux: the disk that WSL2 brings in on the owner's PC. See docs/architecture/studios-linux.md.
//
//   sudo node windows/linux/build.mjs --out <dir> [--own-use]
//
// Runs on Linux and builds for the chip it runs on. It takes the kernel as it is committed, not the working tree.
//
// --own-use is for a build its maker keeps to themself: it adds the Claude tool, whose terms for passing it on to
// others are not checked, and the kernel's personal build (D29). Without it, neither is inside.
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CHIP, PARTS, archive, archivePlaces, download, fetchPart, run, sha256 } from "./parts.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const { values: options } = parseArgs({ options: { out: { type: "string" }, "own-use": { type: "boolean", default: false } } });
if (options.out === undefined) throw new Error("--out needs a folder");
if (process.platform !== "linux" || process.getuid() !== 0) throw new Error("this needs Linux, and root for the files' owners");
const out = resolve(options.out);
const ownUse = options["own-use"];

const [, year, month, day] = /^(\d{4})(\d\d)(\d\d)T/.exec(PARTS.ubuntu.day);
/** No file is newer than the day of the packages, so the same parts give the same disk. In seconds. */
const EPOCH = String(Date.UTC(year, month - 1, day) / 1000);

const work = mkdtempSync(join(tmpdir(), "studio-linux-"));
const root = join(work, "root");
const inRoot = (path) => join(root, path);
const say = (what) => console.log(`\n== ${what}`);

/** Runs `script` inside the new Linux, with no network: all it needs is already there. */
const inside = (script) =>
  run("unshare", ["--mount", "--net", "--pid", "--fork", "bash", "-ec", 'mount -t proc proc "$0/proc"; mount --rbind /dev "$0/dev"; exec chroot "$0" bash -ec "$1"', root, script], {
    env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C.UTF-8", DEBIAN_FRONTEND: "noninteractive", SOURCE_DATE_EPOCH: EPOCH },
  });

async function ubuntu() {
  say("Ubuntu");
  mkdirSync(root);
  run("tar", ["-xzf", await fetchPart("base", work), "-C", root]);
  const debs = inRoot("debs");
  mkdirSync(debs);
  const waiting = packages().map(({ path, sum }) => () => download(archivePlaces(path), sum, debs));
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) await next();
  }));
  inside("apt-get install -qq -y --no-install-recommends /debs/*.deb >&2");
  rmSync(debs, { recursive: true });
}

const packages = () =>
  readFileSync(join(here, `packages-${CHIP}.txt`), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const [name, version, sum, path] = line.split(" ");
      return { name, version, sum, path };
    });

async function tools() {
  say("Node and gh");
  run("tar", ["-xzf", await fetchPart("node", work), "-C", inRoot("usr/local"), "--strip-components=1", "--no-same-owner", "--exclude=*/include", "--exclude=*/share", "--exclude=*/README.md", "--exclude=*/CHANGELOG.md"]);
  licence("node", inRoot("usr/local/LICENSE"));
  const gh = join(work, "gh");
  mkdirSync(gh);
  run("tar", ["-xzf", await fetchPart("gh", work), "-C", gh, "--strip-components=1"]);
  run("install", ["-m", "755", join(gh, "bin/gh"), inRoot("usr/local/bin/gh")]);
  licence("gh", join(gh, "LICENSE"));
}

function licence(name, from) {
  mkdirSync(inRoot(`usr/share/doc/${name}`), { recursive: true });
  run("mv", [from, inRoot(`usr/share/doc/${name}/copyright`)]);
}

function kernel() {
  say("Studio's kernel");
  const source = join(work, "source");
  mkdirSync(source);
  run("bash", ["-c", 'set -o pipefail; git -C "$0" archive HEAD:kernel | tar -x -C "$1"', join(here, "../.."), source]);
  // The new Linux's own Node and npm. Nothing of this computer's settings: a build must not depend on who makes it.
  const env = { PATH: `${inRoot("usr/local/bin")}:/usr/bin:/bin`, HOME: work, ...(ownUse ? {} : { STUDIO_DISTRIBUTION: "1" }) };
  const npm = (...args) => run("npm", args, { cwd: source, env, stdio: ["ignore", "inherit", "inherit"] });
  // `--ignore-scripts`: better-sqlite3 brings its Linux build with it, and compiling it would need a compiler.
  npm("ci", "--ignore-scripts", "--no-audit", "--no-fund");
  npm("run", "build");
  rmSync(join(source, "node_modules"), { recursive: true });
  npm("ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund");

  // The Claude tool is one package for each kind of Linux.
  const tool = `claude-agent-sdk-linux-${process.arch}`;
  const anthropic = join(source, "node_modules/@anthropic-ai");
  for (const name of readdirSync(anthropic)) {
    if (name.startsWith("claude-agent-sdk-") && !(ownUse && name === tool)) rmSync(join(anthropic, name), { recursive: true });
  }
  const to = inRoot("opt/studio/kernel");
  mkdirSync(to, { recursive: true });
  for (const part of ["dist", "node_modules", "package.json", "package-lock.json"]) renameSync(join(source, part), join(to, part));
  if (ownUse) symlinkSync(`/opt/studio/kernel/node_modules/@anthropic-ai/${tool}/claude`, inRoot("usr/local/bin/claude"));
}

function settings() {
  say("Users and settings");
  // `studio` runs the kernel and holds its data. `studio-work` is for the sessions. Neither has a password or a way to
  // become root, and neither can open the other's home.
  inside(`
    ! id ubuntu 2>/dev/null || userdel -r ubuntu
    useradd --create-home --uid 1000 --shell /bin/bash studio
    useradd --create-home --uid 1001 --shell /bin/bash studio-work
    chmod 700 /home/studio /home/studio-work
  `);
  cpSync(join(here, "files"), root, { recursive: true });
  for (const name of ["closed", "project-box", "start", "unsaved", "views"]) chmodSync(inRoot(`opt/studio/${name}`), 0o755);
  chmodSync(inRoot("usr/local/bin/git"), 0o755);
  chmodSync(inRoot("etc/wsl.conf"), 0o644);
  run("chown", ["-R", "0:0", inRoot("opt/studio"), inRoot("etc/wsl.conf"), inRoot("usr/local")]);
  run("chmod", ["-R", "u=rwX,go=rX", inRoot("opt/studio")]);
  // Programs that run as root whoever starts them (su, mount, passwd). Nobody here needs one: Windows can be root.
  run("find", [root, "-xdev", "-type", "f", "-perm", "/6000", "-exec", "chmod", "ug-s", "{}", "+"]);
  // The one exception: the kernel's only way to the sessions' user.
  const starter = inRoot("opt/studio/as-work");
  run("gcc", ["-static", "-Os", "-Wall", "-Wextra", "-Werror", "-s", "-Wl,--build-id=none", "-o", starter, join(here, "as-work.c")]);
  run("chown", ["0:1000", starter]);
  chmodSync(starter, 0o4750);
}

function clean() {
  const gone = ["var/cache/apt", "var/lib/apt/lists", "var/log", "var/cache/ldconfig", "var/cache/debconf", "var/backups", "tmp", "run", "root/.npm"];
  for (const path of gone) {
    if (!existsSync(inRoot(path))) continue;
    for (const name of readdirSync(inRoot(path))) rmSync(join(inRoot(path), name), { recursive: true });
  }
  mkdirSync(inRoot("var/cache/apt/archives/partial"), { recursive: true });
  mkdirSync(inRoot("var/lib/apt/lists/partial"), { recursive: true });
  for (const path of ["etc/passwd-", "etc/shadow-", "etc/group-", "etc/gshadow-", "etc/subuid-", "etc/subgid-", "var/lib/dpkg/status-old", "var/lib/dpkg/diversions-old", "var/lib/dpkg/statoverride-old"]) rmSync(inRoot(path), { force: true });
  // Each Linux makes its own on its first start.
  writeFileSync(inRoot("etc/machine-id"), "");
}

/** Every file: rights, owner, content's checksum or a link's target, and path. */
function fileList() {
  const lines = run("find", [root, "-xdev", "-mindepth", "1", "-printf", "%y %m %U:%G %P\\0"]).split("\0").filter(Boolean);
  return lines
    .map((line) => {
      const [, kind, mode, owner, path] = /^(\S+) (\S+) (\S+) ([^]*)$/.exec(line);
      const what = kind === "f" ? sha256(readFileSync(inRoot(path))) : kind === "l" ? `-> ${readlinkSync(inRoot(path))}` : kind;
      return `${path}  ${mode} ${owner} ${what}\n`;
    })
    .sort()
    .join("");
}

/** What is inside, with its licence and where it came from. */
function partList() {
  const rows = [];
  const from = new Map(packages().map((p) => [p.name, archive(p.path)]));
  for (const line of inside(`dpkg-query -W -f '\${Package}\\t\${Version}\\n'`).trim().split("\n")) {
    const [name, version] = line.split("\t");
    const file = inRoot(`usr/share/doc/${name}/copyright`);
    const names = existsSync(file) ? [...readFileSync(file, "utf8").matchAll(/^License: *(\S.*)$/gm)].map((m) => m[1].trim()) : [];
    rows.push([name, version, [...new Set(names)].sort().join(", ") || `see /usr/share/doc/${name}/copyright`, from.get(name) ?? `Ubuntu base ${PARTS.base.version}`]);
  }
  for (const name of ["node", "gh"]) rows.push([name, PARTS[name].version, "MIT, and its parts' own: see /usr/share/doc", PARTS[name].from.replace("{chip}", CHIP).replace("{node}", process.arch)]);
  rows.push(["Loomwright Studio's kernel", ownUse ? "own use" : "for others", "PolyForm Shield 1.0.0", "this repository"]);
  const modules = inRoot("opt/studio/kernel/node_modules");
  for (const path of run("find", [modules, "-name", "package.json", "-path", "*/node_modules/*"]).trim().split("\n")) {
    // Only a package's own file, not one of the many inside it.
    if (!/\/node_modules\/(@[^/]+\/)?[^/@]+\/package\.json$/.test(path)) continue;
    const { name, version, license } = JSON.parse(readFileSync(path, "utf8"));
    if (name !== undefined && version !== undefined) rows.push([name, version, typeof license === "string" ? license : "see its folder", `npm: ${name}@${version}`]);
  }
  const head = `What is inside Studio's Linux (${CHIP}): name, version, licence, where it came from.\nUbuntu's sources, as they were on this day: ${archive("pool/")}\n\n`;
  return head + [...new Set(rows.map((row) => row.join("\t")))].sort().map((row) => `${row}\n`).join("");
}

async function build() {
  await ubuntu();
  await tools();
  kernel();
  settings();
  clean();
  say("Lists");
  mkdirSync(out, { recursive: true });
  const name = `studio-linux-${CHIP}`;
  const parts = partList();
  writeFileSync(join(out, `${name}.parts.txt`), parts);
  writeFileSync(inRoot("opt/studio/parts.txt"), parts);
  chmodSync(inRoot("opt/studio/parts.txt"), 0o644);
  // Which build Studio's own folder is, by all that is in it: an update asks for it (docs/architecture/windows-updates.md).
  const own = fileList().split("\n").filter((line) => line.startsWith("opt/studio/"));
  writeFileSync(inRoot("opt/studio/build"), `${createHash("sha256").update(own.join("\n")).digest("hex")}\n`);
  chmodSync(inRoot("opt/studio/build"), 0o644);
  writeFileSync(join(out, `${name}.files.txt`), fileList());
  say("The file");
  const file = join(out, `${name}.tar.gz`);
  run("bash", ["-c", 'set -o pipefail; tar --one-file-system --sort=name --numeric-owner --clamp-mtime --mtime="@$2" -C "$0" -c . | gzip -9n > "$1"', root, file, EPOCH]);
  const sum = sha256(readFileSync(file));
  writeFileSync(`${file}.sha256`, `${sum}  ${name}.tar.gz\n`);
  console.log(`${file}\n${Math.round(lstatSync(file).size / 1e6)} MB, sha256 ${sum}${ownUse ? "\nOWN USE: has the Claude tool inside. Don't pass this file on." : ""}`);
}

try {
  await build();
} finally {
  rmSync(work, { recursive: true, force: true });
}
