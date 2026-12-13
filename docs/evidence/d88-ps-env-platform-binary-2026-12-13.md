# D88 evidence: `ps -E` hides an Apple platform binary's environment (2026-12-13)

**What it shows.** On macOS, `ps -E` prints a process's environment after its arguments for a non-platform binary, such as Homebrew's bash. For an Apple platform binary such as `/bin/bash`, it prints no environment at all. So the D88 environment probe (`pidsHoldingEnv` in `kernel/src/sessions/spawner.ts`) cannot see a helper run by `/bin/bash`. That is why D88 also tracks the processes left running in a session's recorded tool groups (`#leftRunning` in `kernel/src/sessions/manager.ts`).

**Host.** macOS 26.6.2 (build 25G83), Darwin 25.6.0 arm64. `/bin/bash` is GNU bash 3.2.57, signed `com.apple.bash` with `Platform identifier=26`. `/opt/homebrew/bin/bash` is GNU bash 5.3.20, ad-hoc signed and not a platform binary. Captured at 2026-12-13T10:58:18Z from a shell in a Claude Code session.

**Commands.** Two children were started with the same environment, one under each bash:

```bash
env -i PATH=/usr/bin:/bin GH_CONFIG_DIR=/tmp/d88-evidence/brew/gh /opt/homebrew/bin/bash -c 'sleep 30; :' &
env -i PATH=/usr/bin:/bin GH_CONFIG_DIR=/tmp/d88-evidence/platform/gh /bin/bash -c 'sleep 30; :' &
```

**Output, verbatim.** Homebrew bash first, then `/bin/bash`. Each pair is the plain read and then the `-E` read, which are the two reads `pidsHoldingEnv` makes:

```text
$ /bin/ps -ww -o pid= -o command= -p 39774
39774 /opt/homebrew/bin/bash -c sleep 30; :
$ /bin/ps -E -ww -o pid= -o command= -p 39774
39774 /opt/homebrew/bin/bash -c sleep 30; : PATH=/usr/bin:/bin GH_CONFIG_DIR=/tmp/d88-evidence/brew/gh
$ /bin/ps -ww -o pid= -o command= -p 39775
39775 /bin/bash -c sleep 30; :
$ /bin/ps -E -ww -o pid= -o command= -p 39775
39775 /bin/bash -c sleep 30; :
```

The Homebrew bash child's `-E` line adds `PATH=… GH_CONFIG_DIR=/tmp/d88-evidence/brew/gh` after its arguments. The `/bin/bash` child's `-E` line is identical to its plain line.

**The live case.** Loomwright's merge watcher, pid 95750, ran as `bash …/automate-merge-watch.sh`, started through `#!/usr/bin/env bash`. On this Mac that resolves to Homebrew's bash. `ps eww 95750` showed `GH_CONFIG_DIR=/Users/…/.loomwright-studio/session-github/session-532/gh` when read from this session before the Mac rebooted at about 09:18Z. On a Mac whose `bash` is `/bin/bash`, the same watcher's environment would be hidden.

**Also seen.** In one `ps -E -U <uid>` read of the owner's processes (446 of them), `/bin/sleep` and the sampled `/usr/sbin`, `/usr/libexec` and `/System` daemons showed no environment. Homebrew `git`, `node` and app binaries did (69 processes in all).

**What each platform's tests exercise.**
- **macOS:** the real-process tests in `kernel/test/sessions-github-session-auth.test.ts` (the D88 block) idle in `node`, not `/bin/sleep`, so the `ps -E` branch is exercised against a real detached child. Only macOS runs that branch.
- **Linux CI (ubuntu):** the same tests take the `/proc/<pid>/environ` branch, which reads every environment exactly, platform binary or not.
- **Both:** the `ps -E` parser (`envTailsFromPs`, `envTailHolds`) is tested on real lines captured here, padding included, on every platform.
