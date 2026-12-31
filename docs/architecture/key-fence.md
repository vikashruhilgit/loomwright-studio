# The key fence

Part of [the architecture](../ARCHITECTURE.md). Decisions: [D235](../decisions/D235.md), [D237](../decisions/D237.md), [D259](../decisions/D259.md), [D321](../decisions/D321.md). Code: `kernel/src/fence/`, `kernel/src/sessions/session-fence.ts`, `kernel/src/sessions/credential-pipe.ts`, `kernel/src/console/fence.ts`.

A session that can run commands runs inside a fence held by macOS. It covers the CLI, its hooks, every command and everything those start.

## Which sessions

`canRunCommands` (`session-fence.ts`) reads the session's policy: any Bash prefix, `Bash` or `Monitor` means yes. `#protect` in the session manager's one spawn then decides, for a start and for every resume:

| Session | What happens |
|---|---|
| Wright or a crew member that can run commands | fenced |
| One that can't run commands | no fence |
| A Loomwright run, or a session for any other Loomwright command, reading ones too | on a Mac only noted, nothing refused; a `session_unfenced` event with `loomwright_run`, and `noted` true or false. [On a PC](#on-a-pc) it works in its project's box |
| The owner turned the fence off | no fence; a `session_unfenced` event with `owner_off` |
| The fence is on again, but work from before still runs in the project (on a PC) | no box until that ends; a `session_unfenced` event with `older_work` |
| The fence can't hold, or the session would sign in from the Keychain | it does not start: `fence_unavailable`, and a notification |

## What a fenced session can do

| | Open | Closed |
|---|---|---|
| Read | the Mac's files | Studio's data folder and app folder, the Keychains; inside the data folder, only its own folders |
| Write | its workspace and that workspace's git folder, its own temporary folder, the CLI's record of this conversation and the project's memory | everything else: other sessions' records, git's hooks, settings and unseen rules |
| Network | the internet, and local servers | Studio's API port, and other programs' sockets |
| Other programs | those it started | the rest |
| macOS services | what command-line tools need | the Keychain, opening apps, Apple events, background jobs, the clipboard |

A workspace that is the home folder, holds it, or is one of its hidden folders or Library gets no write access.

## What works differently inside

- **Git signs in with the session's own GitHub token,** not the owner's login in the Keychain.
- **A new branch doesn't record which remote branch it follows,** because that is written in git's settings. The kernel turns that off for the session, so `git checkout -b x origin/main` and `git push -u` succeed.
- **`git config` can't write, and `git worktree remove` can't finish.** Adding a worktree works.
- **`ps`, `sudo` and a terminal inside a terminal don't start.** Plain `mktemp` fails; with a path under `$TMPDIR` it works.

## The key

`credentialByPipe` takes the key or token out of the environment of every session the kernel starts, except a Loomwright run's. The spawner writes it to a pipe the CLI reads once.

## What the owner sees

- **In the app: Settings, Kernel, Saved keys,** one switch (`FenceSection.tsx`). Turning it off asks first. The notifications name that place.
- `studio fence` says whether it is on. `studio fence off` and `studio fence on` change it. The API is `GET /fence` and `PUT /fence {sessions}`; a session's own write gets 403 `session_refused`. The setting is `config/fence.json`; anything but a plain "off" means on.
- After a session, `session_fence_refused` lists what was refused, by program, in plain words. A refusal that looks like a try at a secret also sends a notification. The CLI looks in the Keychain itself at every start, so that one is only written down.

### What macOS doesn't tell

**That something was refused is certain. That Studio hears of it is not.** macOS reports every time what Apple's own programs do, such as `cat`, `curl` and `bash`. About other programs, such as Node and Homebrew's git, it can leave out a single report, or the first few after a quiet spell, and its stored log lacks them too. Measured on macOS 26.6 and 26.7. Reports that follow each other closely do arrive.

So no report is never proof that nothing was tried, and a notification may not come. The same goes for the notes on a run, below.

## Loomwright runs: noted, not refused

A run uses far more of the Mac than a crew member does. So the kernel starts it inside the same rules turned into notes: macOS allows everything and reports what the fence would have refused. **A run can still reach the saved keys and this fence's own switch.** Nothing about it changes: not its environment, its temporary folder or its sign-in.

- **What is noted:** each run session the kernel starts and each background step of one, with everything they start, lanes included. Notes are grouped by program and folder and written every ten minutes and when Studio stops, as `session_fence_noted {noted, more}`. Budget & audit shows them. The kernel keeps at most 40 an event.
- **What is not noted:** Loomwright scripts that Studio runs itself, with no session, such as reading or stopping a lane and updating Loomwright; a lane started again that way, for example after an answer; a run's work while Studio is closed; signals to other programs, opening an app, and background jobs, which macOS doesn't report here.
- **What macOS leaves out:** single things done by programs that aren't Apple's (see above). What a run does often shows; a thing it does once may not.
- **What leaves the notes as it starts:** programs that run with more rights (`ps`, `sudo`), and programs that make a sandbox of their own (browsers, Electron, Xcode's tools other than its git and Python). macOS won't run them inside any rules. Their start is noted, what they do afterwards isn't.
- **If this Mac can't note without getting in the way,** the run starts as it did before. The kernel tries it once, with a made-up secret. The owner's switch turned off stops the notes too.
- **Speed:** writing 8,000 files, starting 300 programs and 40 git calls took the same time with and without notes. One small listener runs while Studio is open, once a run has started.

### Before runs can be refused

The owner decides, from the notes. What is needed first:

1. **Two weeks of ordinary runs with notes,** or 100 run sessions if that takes longer, with lanes, a browser test and a merge among them, on both ways to sign in.
2. **Every thing in the notes sorted:** the run needs it and the fence will allow it, or it doesn't.
3. **An answer for each of these, which a run uses and the crew fence refuses:** the Mac's own Claude login, which is in the Keychain beside Studio's keys; the API key in the environment, which lanes read; `ps` and browsers; git's settings, and removing a worktree.
4. **Owner-only writes in the API told apart by who holds the token,** not by the mark a session puts on its own request.
5. **Runs in a test project with refusing on** that end the same as ones without. The notes can't replace this, because they can miss things.

Then refusing comes as a change of its own, with its own switch in Settings. Until then Settings says that Loomwright runs can still reach the keys.

## On a PC

In [Studio's Linux](studios-linux.md#how-sessions-are-kept-apart) the fence is a closed box (`kernel/src/fence/linux.ts`). The same sessions get it as on the Mac, and none starts without it unless the owner turned it off. What differs:

- **Another Linux user runs every session,** with or without the box. So Studio's folder is closed to a run too, and to sessions while the switch is off.
- **A Loomwright run works in its project's box,** see below. Nothing is noted for it.
- **A crew session and a run wait for each other** when they are in the same project (`kernel/src/sessions/project-hold.ts`, [D259](../decisions/D259.md)). So does anything that has no box. The start is refused as `project_busy` with the words for the owner, and tried again every half minute. What the owner starts by hand is refused instead, with the reason. A crew member in its own memory folder, such as a Manager that answers a run's question, never waits.
- **What isn't the session's own is not there,** instead of refused. `ps` works, and shows only the box's own processes.
- **Studio's API port is closed to every session,** with or without a box, by Linux's firewall (`windows/linux/files/opt/studio/closed`). Nothing of it stays reachable. The tools Studio gives a session go through the pipe to its Claude process.
- **Linux doesn't report what was refused,** so there is no `session_fence_refused` and no notification.
- **Each conversation keeps its own records,** so one started with the box can't go on without it, nor the other way round.
- **Files that git looks for are made, empty, when they are missing,** because only a file that is there can be closed. Git reads an empty one as nothing. The main `.git` also gets a `commondir` file that says `.`, which git reads as the folder itself.
- **A session can't add or remove a worktree,** and writes only in its own one's part of git.

### The box of a project

`kernel/src/fence/project-box.ts` and `/opt/studio/project-box` ([D321](../decisions/D321.md)). In it are a project's Loomwright runs, their lanes and steps, and what the kernel itself starts there: `execWork` and its siblings in `work-user.ts` put it around their command.

- **A small program keeps the box's list of processes** as long as Linux runs, so a lane outlives its session and the kernel. `<data>/project-boxes/` says which program that is. When it is gone, everything in the box has ended, and the next start makes a new one.
- **Which project a place belongs to:** the outermost one around it. A worktree and a lane in `<project>-lanes` belong to the main checkout. A place that names a project which doesn't name it back is not part of it.
- **A place that is only in the box:** inside `forProject` the kernel finds the folder behind it (`seenAt`), and a command elsewhere is refused. The gate uses it for the places that a session names.
- **No box** is an answer only when the switch is off, or in a place where no run can write: the sessions' home itself, the installed plugins, and folders of root's. Anywhere else a command has to be in a project. A folder that isn't there is an error, and so is one without git that no session was started in.
- **What a run writes and the kernel reads** goes through `read-plain.ts`: only a plain file is read, so the kernel never waits for anything else.
- **The program that keeps the box** has a root of its own with nothing but the system's programs.
- **git copies a lane** instead of sharing files with the project (`windows/linux/files/usr/local/bin/git`).
- **Each start says anew what is mounted.** The project's own home and temporary files are in `/home/studio-work/.studio-projects/`.
- **Two numbers for one process.** Loomwright's files name it by its number in the box. `programAt` gives the kernel's number for it, looked up fresh before a signal. When Linux doesn't say, the caller takes the program for running.
- **The switch** counts for a project once nothing of the other kind runs there.

## What the review found

An attack-style review tried the finished fence with made-up secrets. macOS's part held. Fixed after it, each with a test: a session now writes only its own records in Claude's folders, more of git's own files are closed, and a file name can't pass for a line in the notes. Left open, and why:

- **On a Mac, Loomwright's own commands are only noted,** the short reading ones too. They use the same scripts and sign-in as runs, so they are decided together with them.
- **The owner's notification names five refusals and counts the rest.** A noisy session can push a telling one out of the five; it was still refused, and Budget & audit lists up to 20.
- **`canRunCommands` knows today's tools.** A new tool that can start a program must be added there.
- **The fence is tried once each time Studio starts,** not before every session. If macOS dropped it later, a session would fail to start, not run open.

## The interface

`Fence` (`types.ts`) has three parts: `check` tries the fence on a made-up secret, `wrap` puts it around a command, `listen` reports refusals. Two more are optional: `note` and `follow`, the same for a run that is only noted (`run-notes.ts`). `platformFence()` picks one: the Mac's, or the box in Studio's Linux. Elsewhere `check` fails, and the table above says what follows.

## Tests

`fence-attacks.test.ts` tries each way in twice with made-up secrets: without the fence it must get through, with it it must not. `fence-cli.test.ts` runs a session on the real CLI with a stand-in for the model. `fence-notes.test.ts` checks that a noted run is refused nothing. All three need a Mac and run in CI's `macos` job. The Keychain try needs `STUDIO_LIVE=1` and uses a throwaway Keychain file.

The app itself, which is outside the fence, has its own locks: [D244](../decisions/D244.md).

What the fence does not cover is in [D235](../decisions/D235.md#what-it-does-not-cover).
