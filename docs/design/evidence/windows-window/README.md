# Studio's window, tray and links on Windows: what was checked

Job 07 of Studio on Windows ([D238](../../../decisions/D238.md)). Seen on 2026-12-28 on GitHub's free Windows machine (Windows Server 2025, one screen at 100%), with the test kernel and made-up data. The pictures are of the real desktop there, and the contrast themes are Windows' own.

| Light | Dark |
|---|---|
| ![The window in light](light.png) | ![The window in dark](dark.png) |

| A dark contrast theme | A light contrast theme |
|---|---|
| ![Tasks in a dark contrast theme](contrast-dark.png) | ![Tasks in a light contrast theme](contrast-light.png) |

**The tray's picture**, first from the left, on a light taskbar, a dark one, and under the two contrast themes (four times its size):

![The tray's picture on four taskbars](tray.png)

**Settings, Talk:**

![Settings says talking is not available yet](settings-talk.png)

**Tried there, in `app/e2e/windows.spec.ts`:**

- Studio started a second time with a link: one window, on the page the link names. The second one ended.
- Studio started with a link, from nothing: the same.
- The window closed: the tray stayed, opened the window again, and its Quit ended the app.
- Ctrl+1, 2, 3, 6 and Ctrl+, opened their screens, and Ctrl+A in the palette selected its text.
- Under a contrast theme, as Playwright gives one to a page, every word on all 12 main screens stands out by 4.5 to 1 or more, and the first 30 focus stops of each have a ring.

**Tried there by hand:** Windows took a notification made as `notices.ts` makes it.

**The Mac:** 19 views were compared with `main` (`2e301fc1`). Only the clock times in the test data differ.

**A fault found on the way, on the Mac too:** a link that started Studio opened two windows, neither on the link's page. It was sent while the preferences were still being read. Fixed for both.

**On the Tasks board, on the Mac too:** in a narrow window a card's state ("interrupted") stuck out of its card. It now goes under the kind when there is no room beside it. This changed after the 19 views were compared, and `app/e2e/tasks.spec.ts` measures it at three widths.

**Not proven:**

- Nothing here ran on a real PC, or on Windows 10 or 11 as people have it. No screen above 100% and no second screen was tried.
- No notification was seen: notifications are off on that machine. So its look, the name on it and a press on it are not tried.
- Links were tried by starting Studio with one. Windows itself opening one from another app needs the installed app (job 09).
- A real mouse click on the tray's picture. The test presses the menu's items.
