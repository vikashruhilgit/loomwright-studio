# Keep this Mac awake (D222, part 5)

Screenshots of the built app against the fixture kernel. Every power figure is a stand-in, and nothing kept the Mac awake. Made with
`KEEP_AWAKE_SHOTS="$PWD/../docs/design/evidence/mac-keep-awake" npx playwright test e2e/power-warnings.spec.ts --workers=1`
in `app/`, after `npm run build`.

| Where | Light | Dark | Narrow, light | Narrow, dark |
|---|---|---|---|---|
| Settings, This Mac, Power: Off | [light](settings-off-wide-light.png) | [dark](settings-off-wide-dark.png) | [light](settings-off-narrow-light.png) | [dark](settings-off-narrow-dark.png) |
| While a run is working, on now | [light](settings-on-wide-light.png) | [dark](settings-on-wide-dark.png) | [light](settings-on-narrow-light.png) | [dark](settings-on-narrow-dark.png) |
| The offer, on Runs | [light](offer-wide-light.png) | [dark](offer-wide-dark.png) | [light](offer-narrow-light.png) | [dark](offer-narrow-dark.png) |
