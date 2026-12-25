# Setup checks, Cleanup and AI for each step (D211): the third of three changes

The built app on the test kernel's data, light and dark. Taken by `app/e2e/loomwright-design-pass.spec.ts`
(`DESIGN_PASS_SHOTS=<dir>`) and `app/e2e/loomwright-ai-routing.spec.ts` (`AI_ROUTING_SHOTS=<dir>`), cut to the first
1900 px.

| What | Pictures |
|---|---|
| Cleanup with its folds open | `cleanup-open-*` |
| Cleanup with nothing to clear | `cleanup-empty-*` |
| Cleanup when the last read failed | `cleanup-old-*` |
| Setup checks with nothing left to fix | `setup-ready-*` |
| AI for each step, its stages opened | `ai-routing-*` |
| AI for each step, changes not saved | `ai-routing-editing-*` |

Each section as it opens, wide and narrow, is in [project-settings-one-tab](../project-settings-one-tab/README.md). The
approved design is in [project-settings-mockup](../project-settings-mockup/README.md).
