# The cup in the bottom bar (D222, part 6)

Screenshots of the built app against the fixture kernel. Every power figure is a stand-in, and nothing kept the Mac awake. Made with
`CUP_SHOTS="$PWD/../docs/design/evidence/mac-keep-awake-cup" npx playwright test e2e/power-warnings.spec.ts -g "cup" --workers=1`
in `app/`, after `npm run build`.

| Where | Light | Dark | Narrow, light | Narrow, dark |
|---|---|---|---|---|
| The menu, with Settings showing the same choice | [light](menu-wide-light.png) | [dark](menu-wide-dark.png) | [light](menu-narrow-light.png) | [dark](menu-narrow-dark.png) |

The five looks, with the words each shows when pointed at. The bar's left end is the same at both widths.

| Look | Light | Dark |
|---|---|---|
| Off | [light](look-off-light.png) | [dark](look-off-dark.png) |
| Ready: no run is working | [light](look-ready-light.png) | [dark](look-ready-dark.png) |
| On | [light](look-on-light.png) | [dark](look-on-dark.png) |
| Paused on battery | [light](look-paused-light.png) | [dark](look-paused-dark.png) |
| Stopped at low battery | [light](look-low-light.png) | [dark](look-low-dark.png) |
