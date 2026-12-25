# One Settings tab (D202): the first of three changes

The built app on the test kernel's data, light and dark. `1280` and `760` are window widths; the page itself is narrower
by the sidebar. Taken by `app/e2e/loomwright-design-pass.spec.ts` (`DESIGN_PASS_SHOTS=<dir>`) and, for AI for each step,
`app/e2e/loomwright-ai-routing.spec.ts` (`AI_ROUTING_SHOTS=<dir>`), cut to the first 1320 px. The specs write each file
with a `settings-` prefix, which is dropped here: `settings-manager-1280-dark.png` is saved as `manager-1280-dark.png`,
so a retaken picture replaces the one in this folder.

| Section | Pictures |
|---|---|
| Merging and lanes | `run-settings-*` |
| Manager and questions | `manager-*` |
| AI for each step | `ai-routing-*` |
| Setup checks | `setup-*` |
| Cleanup | `cleanup-*` |
| Setup never checked, no janitor report | `not-known-*` |

Merging and lanes, and Manager and questions, were retaken with the second change's wording (D203); its own states are in
[project-settings-choices](../project-settings-choices/README.md). AI for each step, Setup checks and Cleanup were retaken with the third
change (D211), the last two cut to 1620 px; its other states are in [project-settings-upkeep](../project-settings-upkeep/README.md). The approved design is in
[project-settings-mockup](../project-settings-mockup/README.md).
