# Wright above other apps (D323)

The owner approved the first two pictures on 31 December 2026. The others show what was built: the app's own page and components in a headless browser, with made-up words. In the headless ones the shadow round the window is drawn in; on the screen it is the system's own.

| Picture | What it shows |
|---|---|
| `approved-states`, `approved-controls` | Approved: every state, the three buttons, made small, Studio's menu and Settings |
| `built-states-light`, `built-states-dark` | Built: every state, pointed at, with the keyboard, and made small |
| `built-settings-light`, `built-settings-dark` | Built: Settings, Talk |
| `screen-listening`, `screen-muted`, `screen-small` | The real window on GitHub's Mac, above another app, with the pointer on it: the shadow is macOS's |

## At rest

On GitHub's Mac (macOS 26), a talk on, another app in front, nobody speaking, for 5 minutes (`e2e/floating.spec.ts`):

| | Limit | Measured |
|---|---|---|
| Draws, in a recording of 10 seconds | 0 | 0 |
| Its process, of one core | under 0.1 % | 0.03 % |
| Memory of the whole app, against the same talk without it | under 60 MB | 25 MB |

CI measures the same for one minute each time.
