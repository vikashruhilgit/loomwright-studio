# Copy and paste: evidence

Since D227 System health shows no command line, so the spec copies a storage folder's path instead. The pictures below are from before that.

Written by `app/e2e/selection.spec.ts` (`SELECTION_SHOTS=<this folder> npx playwright test e2e/selection.spec.ts -g "right-click"`, after `npm run build`), against the fixture kernel.

- `selection-health-light.png`, `selection-health-dark.png`: System health's "Heaviest processes" with the first row hovered. The Command cell is cut off with "…"; its Copy control shows the check after copying the full command, and the PID and folder show their own Copy controls. The second row, not hovered, shows none.
