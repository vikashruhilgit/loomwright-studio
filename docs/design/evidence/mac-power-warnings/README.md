# Warnings to plug in the Mac (D222, part 4)

Screenshots of the built app against the fixture kernel. Every power figure is a stand-in. Made with
`POWER_SHOTS="$PWD/../docs/design/evidence/mac-power-warnings" npx playwright test e2e/power-warnings.spec.ts --workers=1`
in `app/`, after `npm run build`.

| Where | Light | Dark | Narrow, light | Narrow, dark |
|---|---|---|---|---|
| Charger out, on Runs | [light](runs-unplugged-wide-light.png) | [dark](runs-unplugged-wide-dark.png) | [light](runs-unplugged-narrow-light.png) | [dark](runs-unplugged-narrow-dark.png) |
| Battery low, on Lanes | [light](lanes-low-wide-light.png) | [dark](lanes-low-wide-dark.png) | [light](lanes-low-narrow-light.png) | [dark](lanes-low-narrow-dark.png) |
| After a night asleep, in System health, with the Power card | [light](health-after-sleep-wide-light.png) | [dark](health-after-sleep-wide-dark.png) | [light](health-after-sleep-narrow-light.png) | [dark](health-after-sleep-narrow-dark.png) |
| Settings, This Mac, Power | [light](settings-wide-light.png) | [dark](settings-wide-dark.png) | [light](settings-narrow-light.png) | [dark](settings-narrow-dark.png) |
