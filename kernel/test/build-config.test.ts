// D134: where a build's values come from, and how install's carry is decided.
// The build tests run the REAL scripts/build.mjs, copied into a fake kernel tree
// under mkdtemp with a stub tsc (as build-guard.test.ts does), with HOME,
// XDG_CONFIG_HOME and STUDIO_BUILD_CONFIG pointed into the temp dir, so the
// owner's own build values file is never read. Every id here is fake.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { renderPlist } from "../src/service/launchd.js";
import { carriedBuildValuesWarning, carryBuildConfig, plistDistDir, readBuildConfigObject } from "../src/service/build-config.js";

const REAL_SCRIPTS = fileURLToPath(new URL("../scripts/", import.meta.url));
const STUB_TSC = `
const args = process.argv.slice(2);
const out = args[args.indexOf("--outDir") + 1];
require("node:fs").writeFileSync(require("node:path").join(out, "stub-output.js"), "// stub\\n");
`;
const FILE_ID = "1111111111.2222222222";
const ENV_ID = "5555555555.6666666666";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A temp root holding a fake kernel (real build scripts, stub tsc) and an empty home. */
function setup(): { root: string; kernel: string; home: string } {
  const root = mkdtempSync(join(tmpdir(), "studio-build-config-"));
  roots.push(root);
  const kernel = join(root, "kernel");
  mkdirSync(join(kernel, "scripts"), { recursive: true });
  for (const f of ["build.mjs", "out-dir-guard.mjs"]) copyFileSync(join(REAL_SCRIPTS, f), join(kernel, "scripts", f));
  const ts = join(kernel, "node_modules", "typescript");
  mkdirSync(join(ts, "bin"), { recursive: true });
  writeFileSync(join(ts, "package.json"), '{"name":"typescript","version":"0.0.0-stub"}\n');
  writeFileSync(join(ts, "bin", "tsc"), STUB_TSC);
  const home = join(root, "home");
  mkdirSync(home);
  return { root, kernel, home };
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value)}\n`);
}

/** Runs the build with only the env given (plus PATH and HOME), never the test process's own. */
function build(kernel: string, home: string, env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [join(kernel, "scripts", "build.mjs")], {
    cwd: kernel,
    env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home, ...env },
    encoding: "utf8",
    timeout: 20_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const builtId = (kernel: string): unknown => {
  const path = join(kernel, "dist", "build-config.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)["slack_client_id"] : undefined;
};

describe("scripts/build.mjs build values (D134)", () => {
  it("with no variable, reads ~/.config/loomwright-studio/build.json and names the file, never the value", () => {
    const { kernel, home } = setup();
    const file = join(home, ".config", "loomwright-studio", "build.json");
    writeJson(file, { slack_client_id: FILE_ID });
    const r = build(kernel, home);
    expect(r.status, r.stderr).toBe(0);
    expect(builtId(kernel)).toBe(FILE_ID);
    expect(r.stdout).toContain(`with a Slack app (from ${file})`);
    expect(r.stdout + r.stderr).not.toContain(FILE_ID);
  });

  it("reads $XDG_CONFIG_HOME/loomwright-studio/build.json when XDG_CONFIG_HOME is set", () => {
    const { root, kernel, home } = setup();
    const xdg = join(root, "xdg");
    writeJson(join(xdg, "loomwright-studio", "build.json"), { slack_client_id: FILE_ID });
    const r = build(kernel, home, { XDG_CONFIG_HOME: xdg });
    expect(r.status, r.stderr).toBe(0);
    expect(builtId(kernel)).toBe(FILE_ID);
  });

  it("reads the file STUDIO_BUILD_CONFIG names", () => {
    const { root, kernel, home } = setup();
    const file = join(root, "elsewhere.json");
    writeJson(file, { slack_client_id: FILE_ID });
    const r = build(kernel, home, { STUDIO_BUILD_CONFIG: file });
    expect(r.status, r.stderr).toBe(0);
    expect(builtId(kernel)).toBe(FILE_ID);
  });

  it("STUDIO_SLACK_CLIENT_ID wins over the file", () => {
    const { kernel, home } = setup();
    writeJson(join(home, ".config", "loomwright-studio", "build.json"), { slack_client_id: FILE_ID });
    const r = build(kernel, home, { STUDIO_SLACK_CLIENT_ID: ENV_ID });
    expect(r.status, r.stderr).toBe(0);
    expect(builtId(kernel)).toBe(ENV_ID);
    expect(r.stdout).toContain("with a Slack app (from STUDIO_SLACK_CLIENT_ID)");
    expect(r.stdout).not.toContain(ENV_ID);
  });

  it("no variable and no file: no build-config.json, and the build says it carries no Slack app", () => {
    const { kernel, home } = setup();
    const r = build(kernel, home);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(kernel, "dist", "build-config.json"))).toBe(false);
    expect(r.stdout).toContain("with no Slack app");
  });

  it("a distribution build never reads the owner's file", () => {
    const { kernel, home } = setup();
    writeJson(join(home, ".config", "loomwright-studio", "build.json"), { slack_client_id: FILE_ID });
    const r = build(kernel, home, { STUDIO_DISTRIBUTION: "1" });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(kernel, "dist", "build-config.json"))).toBe(false);
  });

  it("a file without slack_client_id carries no Slack app", () => {
    const { kernel, home } = setup();
    writeJson(join(home, ".config", "loomwright-studio", "build.json"), {});
    const r = build(kernel, home);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(kernel, "dist", "build-config.json"))).toBe(false);
  });

  for (const [name, body] of [
    ["is not JSON", "{not json"],
    ["holds a value not in Slack's shape", `${JSON.stringify({ slack_client_id: "xoxb-1" })}\n`],
  ] as const) {
    it(`a file that ${name} stops the build before the last dist is removed, and never echoes the value`, () => {
      const { kernel, home } = setup();
      mkdirSync(join(kernel, "dist"));
      writeFileSync(join(kernel, "dist", "sentinel.txt"), "keep\n");
      const file = join(home, ".config", "loomwright-studio", "build.json");
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, body);
      const r = build(kernel, home);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(file);
      expect(r.stderr).not.toContain("xoxb-1");
      expect(existsSync(join(kernel, "dist", "sentinel.txt"))).toBe(true);
    });
  }
});

describe("build-config.ts (D134)", () => {
  it("carryBuildConfig carries an installed value the new build lacks, and only that", () => {
    expect(carryBuildConfig({ slack_client_id: FILE_ID }, undefined)).toEqual({ text: `${JSON.stringify({ slack_client_id: FILE_ID })}\n`, carried: ["slack_client_id"] });
    expect(carryBuildConfig({ slack_client_id: FILE_ID }, { slack_client_id: ENV_ID })).toBeUndefined();
    expect(carryBuildConfig(undefined, undefined)).toBeUndefined();
    expect(carryBuildConfig({ slack_client_id: 12 }, undefined)).toBeUndefined();
    expect(carryBuildConfig({ other: "x" }, undefined)).toBeUndefined();
  });

  it("the warning names the key and where to set it, never a value", () => {
    const line = carriedBuildValuesWarning(["slack_client_id"]);
    expect(line).toContain("slack_client_id");
    expect(line).toContain("~/.config/loomwright-studio/build.json");
    expect(line.split("\n")).toHaveLength(1);
  });

  it("readBuildConfigObject: an object, or undefined for absent, broken or non-object files", () => {
    expect(readBuildConfigObject("x", () => '{"a":1}')).toEqual({ a: 1 });
    expect(readBuildConfigObject("x", () => "[1]")).toBeUndefined();
    expect(readBuildConfigObject("x", () => "{")).toBeUndefined();
    expect(
      readBuildConfigObject("x", () => {
        throw new Error("ENOENT");
      }),
    ).toBeUndefined();
  });

  it("plistDistDir finds the dist dir a rendered plist runs, escaped characters included", () => {
    const daemonPath = "/Users/o/a&b <c>/app/1.0.0/dist/daemon.js";
    const plist = renderPlist({ nodePath: "/usr/local/bin/node", daemonPath, dataDir: "/Users/o/data", env: {} });
    expect(plistDistDir(plist)).toBe("/Users/o/a&b <c>/app/1.0.0/dist");
    expect(plistDistDir(undefined)).toBeUndefined();
    expect(plistDistDir("<plist>someone else's</plist>")).toBeUndefined();
    const other = renderPlist({ nodePath: "/usr/local/bin/node", daemonPath: "/Users/o/elsewhere/run.js", dataDir: "/Users/o/data", env: {} });
    expect(plistDistDir(other)).toBeUndefined();
  });
});
