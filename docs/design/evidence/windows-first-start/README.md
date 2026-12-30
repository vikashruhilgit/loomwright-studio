# Studio's first start on Windows

**Status: approved by the owner on 2026-12-28 and built.** Job 13 of Studio on Windows ([D238](../../../decisions/D238.md), [D256](../../../decisions/D256.md), [D267](../../../decisions/D267.md)). How it works: [the first start](../../../architecture/windows-setup.md). The approved pages are [`windows-first-start.html`](../../mockups/windows-first-start.html). No new token.

The pictures are of the built app, against a played PC (`app/e2e/windows-setup.spec.ts`). They were taken on a Mac, so the letters are the Mac's, and Windows' own three buttons at the top right are missing.

| | Light | Dark |
|---|---|---|
| The one yes | ![](check-light.png) | ![](check-dark.png) |
| Windows asks | ![](asking-light.png) | ![](asking-dark.png) |
| Windows turns it on | ![](turning-on-light.png) | ![](turning-on-dark.png) |
| Windows' question stays open | ![](asking-long-light.png) | ![](asking-long-dark.png) |
| Windows takes long | ![](turning-on-long-light.png) | ![](turning-on-long-dark.png) |
| The administrator said no | ![](said-no-light.png) | ![](said-no-dark.png) |
| Restart | ![](restart-light.png) | ![](restart-dark.png) |
| Studio's Linux | ![](linux-light.png) | ![](linux-dark.png) |
| The kernel starts | ![](kernel-light.png) | ![](kernel-dark.png) |
| A step failed | ![](failed-light.png) | ![](failed-dark.png) |
| Virtualization is off | ![](virtualization-light.png) | ![](virtualization-dark.png) |
| Not allowed | ![](not-allowed-light.png) | ![](not-allowed-dark.png) |
| Not enough space | ![](no-space-light.png) | ![](no-space-dark.png) |
| Windows didn't answer | ![](no-answer-light.png) | ![](no-answer-dark.png) |

| Accounts | ![](accounts-light.png) | ![](accounts-dark.png) |
| First project | ![](project-light.png) | ![](project-dark.png) |
| A copy failed | ![](project-failed-light.png) | ![](project-failed-dark.png) |
| GitHub shows no project | ![](project-none-light.png) | ![](project-none-dark.png) |
| Settings, Workspaces | ![](settings-light.png) | ![](settings-dark.png) |

In one of Windows' contrast themes: [the one yes](check-contrast.png). The last five rows were taken in a browser without a window, with a played kernel.

**Different from the drawing:**

- A copy says "Copying, 42% (40 MB so far)" where the drawing said "40 of 96 MB". Git doesn't say how big the whole is before the end.
- Settings → Workspaces has the same list of projects, in place of **Add folder…**. The drawing said that all of it can be done later in Settings, and had no picture of that.
- Reasons why a copy failed, and what to do when GitHub shows no project, weren't drawn.
- While Windows works after the administrator's yes, there is a page that says so. The drawing had only the waiting one.
- When Windows takes long there is a page that says so, with what to do. It wasn't drawn. Its pictures were taken in a browser without a window.
- It says "quit Studio" where the drawing said "close", because closing the window doesn't end Studio.
- A PC on which Windows' part is already on says so, and has a shorter list.

**Chosen with it:**

- Studio's Linux comes inside the installer (about 150 MB), so Studio downloads nothing of its own and nothing has to be published.
- The limits are chosen, not measured: Windows 11, 8 GB of memory, 10 GB free. Microsoft's own minimum for WSL2 is lower, and includes Windows 10.
- The Claude key is pasted into Studio and goes to the keeper. Only an API key: a field for the subscription token was rejected in [D42](../../../decisions/D42.md).

**Agreed with the installer (job 14):**

- The installed app has the Linux file for its chip at `resources\studio-linux.tar.gz`. The installer never imports it.
- Studio's Linux goes in `%LOCALAPPDATA%\LoomwrightStudio\linux`. Never in the app's install folder, which every update and uninstall deletes, and never in `%APPDATA%\Loomwright Studio`.
- An uninstall keeps the Linux unless the owner chooses otherwise. So a first start that finds `LoomwrightStudio` goes on with it and never imports over it. Only one that Studio itself left half-made is removed, and WSL's own record tells the two apart.
