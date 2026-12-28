# Studio's kernel in WSL2: what a Windows machine showed

Run on 2026-12-27 on GitHub's `windows-latest` (Windows Server 2025, WSL 3.0.5, 8 GB for Linux), three runs, on a throwaway branch (`probe/windows-wsl`) that is not merged. No secrets and no model: the access token was made up for each run. For [D238](../decisions/D238.md).

| Question | Answer |
|---|---|
| Does the kernel start in WSL2, and does Windows reach it? | Yes. A bare Ubuntu was brought in and started in 9 to 45 seconds. `GET /status` on `127.0.0.1` answered 200 with the token and 401 with a wrong one, 0.8 seconds after the kernel was ready |
| Is it there after idle time, held by one program? | Yes, after 2 and after 10 minutes with nothing asked in between. It started once |
| And with nothing holding it? | Also yes, after 2 and 10 minutes. Microsoft's settings page gives idle limits of 15 and 60 seconds, so this was not expected and is not relied on |
| Can a normal Linux user get out to Windows? | **Wrong, see [the correction](#correction-of-2026-12-28).** No program and no mounted drive, once `interop` and `automount` are off in `/etc/wsl.conf`. With the default settings the same user ran `cmd.exe` and listed `C:` |
| Does stopping a session leave anything? | A whole process group ended, background children too. A child that left the group on purpose stayed, as on the Mac; the kernel tracks those separately |
| What does Windows itself say to a group kill? | `ESRCH`, "no such process", while the leader was still alive. `kernel/src/sessions/spawner.ts` reads that as "already gone". `taskkill /T /F` did end the tree |
| Does the app open, and does the installer build? | Yes. One 218 MB file for Intel and ARM installed for one user in 15 seconds, opened its window, and was removed with nothing left behind. The ARM half was built, not run |

## The ways out that were tried

As a second Linux user, with the kernel running as the first one. Every one was refused:

- a Windows program: directly, through `/init`, through the open `/run/WSL/1_interop` socket, and from a user namespace
- a Windows drive: looking for one, mounting it, and mounting it from a user namespace
- administrator rights through `su` (`sudo` is not installed)
- the kernel's environment, memory and open files under `/proc`, and its data folder
- a signal to the kernel. Its arguments can be read and don't hold the token

That socket can be written by every user. Nothing answered on it here, but a Linux started with the default settings would answer, so the two settings are part of the fence.

## The pipe

- The token went in as the first line of the kernel's input. A search of the Linux disk did not find it.
- When the pipe closed, the kernel stopped cleanly.
- When the Windows program that held it was killed, the kernel was gone within 8 seconds.

## The kernel's own tests there

83 of 84 tests on stopping and cleaning up sessions passed. The other one, "reaps it once that parent is gone", found a real fault: after a kernel dies, its leftover session is reported `owner_alive` and left running. `#checkGroup` (`kernel/src/sessions/manager.ts`) takes a parent other than process 1 for another live kernel. In WSL2 an orphan is given to a different process, which stays alive.

**Fixed the same day.** The real kernel was then killed there in the middle of a session (`kernel/test/crash-resume.test.ts`, with a stand-in for Claude). Before the fix ([run](https://github.com/vikashruhilgit/loomwright-studio/actions/runs/52172928807)), the restarted kernel left the session running and the work it was doing ended as failed. The kernel now records its own pid with each session it starts (`sessions.owner_pid`), and only that parent counts as a live owner. With the fix ([run](https://github.com/vikashruhilgit/loomwright-studio/actions/runs/52173276505)), the leftover was ended, the session went on and the work finished.

## What this does not show

- Days of running, sleep, battery, or a Windows update.
- Windows 11, or a person using it.
- A real session: no model was called.
- That two users can work together. The kernel must still be able to stop the second user's processes, and as a plain user it can't.

## Correction of 2026-12-28

**The two settings don't close the Windows drives.** WSL's file server for them listens on a vsock, the socket between a virtual machine and its host (ports 50002 and 50003), whatever the settings say. The ways tried on 27 December didn't include asking it directly. An ordinary user did, and read `C:\Windows\win.ini`, also from inside a new user and network namespace ([run](https://github.com/vikashruhilgit/loomwright-studio/actions/runs/52220820157)). Windows' driver folder and the files of its desktop were open too.

Studio's own Linux was then built and tried on GitHub's Windows machine ([run](https://github.com/vikashruhilgit/loomwright-studio/actions/runs/52222934481), WSL 3.0.5), beside a copy of itself with WSL's usual settings:

| Way out | Usual settings | Studio's settings | Studio's settings and filter |
|---|---|---|---|
| Start a Windows program (4 ways) | open | closed | closed |
| A drive that is mounted | open | closed | closed |
| Mount a drive as an ordinary user | closed | closed | closed |
| Ask the drives' file server | open | **open** | closed |
| Windows' driver folder and desktop | open | closed | closed |
| A connection to Windows handed down by `wsl.exe` | open | **open** | closed |
| Any vsock, or `io_uring`, which can open one | open | **open** | closed |

The last column was tried as both users. `windows/linux/ways-out.py` has every try, and the `Studio's Linux` workflow repeats them. [D245](../decisions/D245.md) has what follows from it.
