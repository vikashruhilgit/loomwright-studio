# The switch for the saved keys: pictures

Settings, Kernel, Saved keys ([the key fence](../../../architecture/key-fence.md)).

| | Light | Dark |
|---|---|---|
| On | [light](on-light.png) | [dark](on-dark.png) |
| It asks before it goes off | [light](asks-light.png) | [dark](asks-dark.png) |
| Off | [light](off-light.png) | [dark](off-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/settings-fence.spec.ts` in `app/`.
