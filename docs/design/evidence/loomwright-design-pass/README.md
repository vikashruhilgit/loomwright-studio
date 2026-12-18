# Loomwright pages: design pass (D130)

Before and after shots of the Loomwright overview, a project page with its Run settings and Queue tabs, and a parallel
run's Lanes page, each in light and dark. Both sets come from the same fixture kernel and the same spec, so the only
difference is the app.

| Page | Before | After |
|---|---|---|
| Overview (machine settings, workspaces) | [light](before-overview-light.png) · [dark](before-overview-dark.png) | [light](after-overview-light.png) · [dark](after-overview-dark.png) |
| Project page: Run settings | [light](before-project-run-settings-light.png) · [dark](before-project-run-settings-dark.png) | [light](after-project-run-settings-light.png) · [dark](after-project-run-settings-dark.png) |
| Project page: Queue | [light](before-project-queue-light.png) · [dark](before-project-queue-dark.png) | [light](after-project-queue-light.png) · [dark](after-project-queue-dark.png) |
| Run page: Lanes | [light](before-run-lanes-light.png) · [dark](before-run-lanes-dark.png) | [light](after-run-lanes-light.png) · [dark](after-run-lanes-dark.png) |

## What changed

- **This machine.** Runs at once, Lanes at once, Watch this machine and Stuck lanes form one group under the saved
  workspaces. Each row shows its title and its state on the left and its control on the right. The paragraph that
  explained each one is behind **About this**, with its text unchanged.
- **Catch up.** It was a primary "Catch up Loomwright 18.28.0", and the owner read it as an update. It is now a
  secondary "Refresh reports on 18.28.0", and its tooltip says it installs nothing.
- **Update Loomwright.** The unattended switch is one line. Its detail, and the hold's "what it stops and what keeps
  running", are behind About. Every confirm step is unchanged.
- **Run settings.** Auto mode, the wave PR, merging, the merge-overlap limits and standing answers keep their state
  and their control in view, and their explanations are behind About. "Studio itself never merges" stays in view. The
  auto-mode label now says "human-only ones included; approval cards stay yours".
- **Automate runs.** The badge legend is behind "What the badges mean".
- **Lanes.** "Tell this lane" folds to one line with its reason while the lane can't be told, drawn quietly rather
  than in the danger colour. It opens for a draft, and by itself when the lane can be told.

## Regenerate

```bash
cd app && npm run build && DESIGN_PASS_SHOTS=../docs/design/evidence/loomwright-design-pass npx playwright test e2e/loomwright-design-pass.spec.ts --workers=1
```

That writes the `after` set as `<page>-<theme>.png`; rename them with an `after-` prefix. The `before` set was taken
from `origin/main` at 3306b92d with the same spec, without its D130 assertions.
