// Run-wide setup (wired by `kernel/vitest.config.ts`): every git repository a test creates starts with
// `maintenance.auto = false` in its own `.git/config`, so no `git commit`, `merge` or `fetch` in it starts a detached
// `git maintenance run --auto`. That background process's worktree-prune task deleted a `.git/worktrees/<x>` entry a
// test was still forging (ENOENT on its HEAD write, under load). See `docs/evidence/kernel-load-flakes.md`.
//
// The mechanism is `GIT_TEMPLATE_DIR`, the template `git init` and `git clone` copy into a new `.git`, including its
// `config`. It is not a `GIT_CONFIG_*` variable: the kernel sets that family in a session's env, treats every name in
// it as its own (`isKernelSessionEnvVar`), and tests assert a session env carries none of it; `GIT_CONFIG_GLOBAL` is
// read by `writeTargetInGitConfig`. The template is a copy of what `git init` makes here (hooks, `info/exclude`,
// `description`), plus that one config line. Once in a repository's config, the setting holds for every git process
// run there, whatever env that process gets. Not covered: a repository made by a child whose env is built from an
// allow-list (no `GIT_TEMPLATE_DIR`), and a `git init` over a `.git/config` a fixture wrote by hand (`makeCheckout`):
// git re-initialises it and keeps that config, so such a fixture sets the line itself.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const PREFIX = "studio-git-template-";

/** Builds the template once per test process; a later test file in the same process reuses it. */
function installTemplate(): void {
  const current = process.env.GIT_TEMPLATE_DIR;
  if (current !== undefined && basename(current).startsWith(PREFIX) && existsSync(join(current, "config"))) return;
  const root = mkdtempSync(join(tmpdir(), PREFIX));
  try {
    const probe = join(root, "probe");
    execFileSync("git", ["init", "-q", probe], { stdio: "ignore" });
    const template = join(root, `${PREFIX}dir`);
    mkdirSync(template);
    for (const name of readdirSync(join(probe, ".git"))) {
      if (!["HEAD", "config", "objects", "refs"].includes(name)) cpSync(join(probe, ".git", name), join(template, name), { recursive: true });
    }
    writeFileSync(join(template, "config"), "[maintenance]\n\tauto = false\n");
    rmSync(probe, { recursive: true, force: true });
    process.env.GIT_TEMPLATE_DIR = template;
    process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  } catch {
    // No git here: leave the env as it was; a test that needs git fails on its own.
    rmSync(root, { recursive: true, force: true });
  }
}

installTemplate();
