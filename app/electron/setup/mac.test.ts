// What the first start reads from a Mac and how it unpacks the archive. The install itself runs on GitHub's Mac
// (`.github/workflows/mac-dmg.yml`).
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { macKernelPlace } from "../kernel-place";
import { agentOf, cameWith, installsIn, kernelOf, placeOf, sessionsAt, unpack } from "./mac";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "studio-mac-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("where Studio was opened from", () => {
  it("knows the disk file and macOS's hidden place", () => {
    expect(placeOf("/Applications/Loomwright Studio.app/Contents/MacOS/Loomwright Studio", true)).toBe("applications");
    expect(placeOf("/Volumes/Loomwright Studio/Loomwright Studio.app/Contents/MacOS/Loomwright Studio", false)).toBe("disk");
    expect(placeOf("/private/var/folders/x/AppTranslocation/y/d/Loomwright Studio.app/Contents/MacOS/Loomwright Studio", false)).toBe("elsewhere");
  });
});

describe("the kernel macOS starts", () => {
  const plist = (...program: unknown[]): string => JSON.stringify({ ProgramArguments: program, EnvironmentVariables: { PATH: "/bin", N: 1 } });

  it("is a DMG's when it runs on the Node beside it", () => {
    const agent = agentOf(plist("/h/app/0.0.5+abc/runtime/node", "/h/app/0.0.5+abc/dist/daemon.js"));
    expect(agent).toEqual({ program: ["/h/app/0.0.5+abc/runtime/node", "/h/app/0.0.5+abc/dist/daemon.js"], env: { PATH: "/bin" } });
    expect(kernelOf(agent!)).toEqual({ ours: true, version: "0.0.5+abc" });
  });

  it("is the owner's own when it runs on a Node of the Mac, or is something else", () => {
    expect(kernelOf(agentOf(plist("/opt/homebrew/bin/node", "/h/app/0.0.0/dist/daemon.js"))!)).toEqual({ ours: false, version: "0.0.0" });
    expect(kernelOf(agentOf(plist("/bin/other"))!)).toEqual({ ours: false, version: undefined });
    for (const json of ["", "null", "{}", plist(1)]) expect(agentOf(json)).toBeUndefined();
  });
});

describe("an install that goes on from before", () => {
  const SETTINGS = "/Users/someone/Library/Application Support/Loomwright Studio";

  it("is found by the folder it was unpacked to", () => {
    const install = `${SETTINGS}/new-kernel-a1/runtime/node ${SETTINGS}/new-kernel-a1/dist/cli/index.js service install`;
    expect(installsIn(SETTINGS, `/sbin/launchd\n${install}\n`)).toBe(true);
    for (const other of ["", "/opt/homebrew/bin/node dist/cli/index.js service install", `grep ${install}`, `${SETTINGS}/new-kernel-a1/runtime/node -v`]) expect(installsIn(SETTINGS, other)).toBe(false);
  });

  it.skipIf(process.platform === "win32")("is seen in this computer's own list", async () => {
    const folder = mkdtempSync(join(dir, "new-kernel-"));
    const program = join(folder, "node");
    symlinkSync(process.execPath, program);
    const child = spawn(program, ["-e", "setInterval(() => {}, 1000)", "x", "service", "install"], { stdio: "ignore" });
    try {
      await once(child, "spawn");
      await expect.poll(() => installsIn(dir, execFileSync("/bin/ps", ["-xwwo", "command="], { encoding: "utf8", maxBuffer: 32 * 1024 ** 2 }))).toBe(true);
    } finally {
      child.kill();
      await once(child, "exit");
    }
    expect(installsIn(dir, execFileSync("/bin/ps", ["-xwwo", "command="], { encoding: "utf8", maxBuffer: 32 * 1024 ** 2 }))).toBe(false);
  });
});

describe("what runs in the kernel", () => {
  const ask = (o: { alive?: boolean; token?: () => Promise<string | undefined>; count?: number }): ReturnType<typeof sessionsAt> =>
    sessionsAt(macKernelPlace({ dataDir: dir, readToken: o.token ?? (async () => "t"), isPidAlive: () => o.alive ?? true }), async () => o.count);
  const told = (text = JSON.stringify({ port: 4100, pid: 7 })): void => writeFileSync(join(dir, "api.json"), text);

  it("is no kernel only when there is surely none", async () => {
    expect(await ask({})).toBe("no_kernel");
    told();
    expect(await ask({ alive: false })).toBe("no_kernel");
  });

  it("is what a living one says, and not known when it says nothing", async () => {
    told();
    expect(await ask({ count: 0 })).toBe(0);
    expect(await ask({ count: 2 })).toBe(2);
    expect(await ask({})).toBeUndefined();
    expect(await ask({ count: 0, token: async () => undefined })).toBeUndefined();
    expect(await ask({ count: 0, token: () => Promise.reject(new Error("no")) })).toBeUndefined();
    told("{");
    expect(await ask({ count: 0 })).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32")("the archive", () => {
  const make = (): { archive: string; sha256: string; version: string } => {
    mkdirSync(join(dir, "in", "dist"), { recursive: true });
    writeFileSync(join(dir, "in", "dist", "a.js"), "a".repeat(200_000));
    const archive = join(dir, "a.tar.gz");
    execFileSync("/usr/bin/tar", ["-czf", archive, "-C", join(dir, "in"), "."]);
    mkdirSync(join(dir, "out"));
    return { archive, sha256: createHash("sha256").update(readFileSync(archive)).digest("hex"), version: "1" };
  };

  it("is unpacked when it is whole", async () => {
    const shown: number[] = [];
    expect(await unpack(make(), join(dir, "out"), (percent) => shown.push(percent), () => false)).toBe("ok");
    expect(readFileSync(join(dir, "out", "dist", "a.js"), "utf8")).toHaveLength(200_000);
    expect(shown.at(-1)).toBe(99);
  });

  it("writes nothing when its checksum is another one", async () => {
    expect(await unpack({ ...make(), sha256: "0".repeat(64) }, join(dir, "out"), () => undefined, () => false)).toBe("damaged");
    expect(() => readFileSync(join(dir, "out", "dist", "a.js"))).toThrow();
  });

  it("stops when it is told to, and says when it can't be written", async () => {
    const came = make();
    expect(await unpack(came, join(dir, "out"), () => undefined, () => true)).toBe("stopped");
    expect(await unpack(came, join(dir, "not-there"), () => undefined, () => false)).toBe("copy");
  });
});

describe("what came with Studio", () => {
  it("is only taken with its checksum and version", async () => {
    expect(await cameWith(dir)).toBeUndefined();
    mkdirSync(join(dir, "kernel"));
    const about = join(dir, "kernel", "studio-kernel.json");
    writeFileSync(about, JSON.stringify({ sha256: "x", version: "1" }));
    expect(await cameWith(dir)).toBeUndefined();
    writeFileSync(about, JSON.stringify({ sha256: "a".repeat(64), version: "1" }));
    expect(await cameWith(dir)).toEqual({ archive: join(dir, "kernel", "studio-kernel.tar.gz"), sha256: "a".repeat(64), version: "1" });
  });
});
