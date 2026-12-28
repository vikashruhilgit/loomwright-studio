// Writes packages-<chip>.txt: every Ubuntu package that goes on top of the base, with its version, checksum and place.
// Run it on Linux of that chip after changing the day or the wanted packages in parts.json:
//
//   sudo node windows/linux/pin-packages.mjs
//
// Ubuntu keeps every day of its archive at snapshot.ubuntu.com. apt checks Ubuntu's signature with the key inside the
// base, whose checksum is in parts.json, so what is written here comes from Ubuntu.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHIP, PARTS, SNAPSHOT, fetchPart, run } from "./parts.mjs";

const dir = mkdtempSync(join(tmpdir(), "studio-pin-"));
const root = join(dir, "root");
run("mkdir", [root]);
run("tar", ["-xzf", await fetchPart("base", dir), "-C", root]);
// The computer's own apt reads the lists for that folder: the base has no certificates, so it can't open https itself.
const sources = ["noble", "noble-updates", "noble-security"].map((suite) => `deb [signed-by=${root}/usr/share/keyrings/ubuntu-archive-keyring.gpg] ${SNAPSHOT} ${suite} main universe\n`);
rmSync(join(root, "etc/apt/sources.list.d"), { recursive: true });
run("mkdir", [join(root, "etc/apt/sources.list.d")]);
writeFileSync(join(root, "etc/apt/sources.list"), sources.join(""));
const apt = (tool, args) => run(tool, ["-o", `Dir=${root}`, "-o", `Dir::State::status=${root}/var/lib/dpkg/status`, "-o", `APT::Architecture=${CHIP}`, "-o", `APT::Architectures::=${CHIP}`, "-o", "Acquire::Languages=none", "-o", "APT::Sandbox::User=root", ...args]);
apt("apt-get", ["update"]);
// Newer versions of what the base has, and the wanted packages with what they need.
const uris = apt("apt-get", ["--print-uris", "-qq", "-y", "--no-install-recommends", "dist-upgrade", ...PARTS.ubuntu.wanted]);
const lines = [...uris.matchAll(/^'([^']+)' (\S+?)_/gm)].map(([, uri, name]) => {
  const path = decodeURIComponent(uri).slice(SNAPSHOT.length + 1);
  const stanza = apt("apt-cache", ["show", name]).split("\n\n").find((s) => s.includes(`Filename: ${path}\n`));
  const field = (key) => new RegExp(`^${key}: (\\S+)`, "m").exec(stanza ?? "")?.[1];
  if (!uri.startsWith(`${SNAPSHOT}/`) || field("SHA256") === undefined) throw new Error(`apt named no checksum for ${uri}`);
  return `${name} ${field("Version")} ${field("SHA256")} ${path}\n`;
});
if (lines.length === 0) throw new Error("apt named no packages");
writeFileSync(new URL(`packages-${CHIP}.txt`, import.meta.url), lines.sort().join(""));
rmSync(dir, { recursive: true });
console.log(`${lines.length} packages`);
