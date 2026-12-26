# Wright's look: what was checked

The second part of [talking to Wright](../voice-mode/README.md): the owner picks how Wright looks ([D216](../../../decisions/D216.md)). It has no sound and needs no kernel change.

**What it does.** Settings, Talk, Wright's look: the whale, the spool or the jellyfish. Every place that draws Wright changes at once, older messages too. The crown, the accent colour, the name and Studio's own icons stay as they are.

| Checked | How |
|---|---|
| Each look keeps the crown and the accent colour, and shows the same five thread shapes for its states | `app/src/components/Avatar/Avatar.test.tsx` |
| Chat, Team and Settings change together; the pick is there after a restart; the crew don't change | `app/e2e/settings-look.spec.ts` |
| A creature a crew member wears can't be picked, and the page names who wears it. While the crew can't be read, only the whale and the spool can be picked | `app/src/screens/settings/LookSection.test.tsx`, and the real window for the first half |
| A new crew member isn't offered the jellyfish while Wright wears it | `app/src/screens/team/team.test.tsx` |
| An unknown stored value is the whale; a pick that can't be saved says so | `app/src/components/Avatar/look.test.ts`, `LookSection.test.tsx` |

**Where it is kept:** in the app window's own storage, like the folded sidebar, so the right look is there on the first draw. The kernel doesn't know it.

**Limits.**

- The kernel doesn't refuse a jellyfish for a crew member that Wright drafts, or for one brought back from the archive. The crown and the accent colour still tell them apart, and Settings says who wears it too.
- The larger Wright in the sidebar, with listening and speaking poses, isn't part of this. It comes with "Wright hears you", the first part that needs those poses.
- `npm run e2e` normally shares the installed Studio's window storage. This test uses its own, so it can't change the owner's pick.

| | Light | Dark |
|---|---|---|
| Every look and state, large and small | [light](looks-light.png) | [dark](looks-dark.png) |
| Settings, narrow: whale | [light](settings-whale-narrow-light.png) | [dark](settings-whale-narrow-dark.png) |
| Settings, narrow: spool | [light](settings-spool-narrow-light.png) | [dark](settings-spool-narrow-dark.png) |
| Settings, narrow: jellyfish | [light](settings-jellyfish-narrow-light.png) | [dark](settings-jellyfish-narrow-dark.png) |
| Chat: whale | [light](chat-whale-light.png) | [dark](chat-whale-dark.png) |
| Chat: spool | [light](chat-spool-light.png) | [dark](chat-spool-dark.png) |
| Chat: jellyfish | [light](chat-jellyfish-light.png) | [dark](chat-jellyfish-dark.png) |
| Worn by a crew member | [light](settings-worn-light.png) | [dark](settings-worn-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/settings-look.spec.ts e2e/components.avatar.spec.ts` in `app/`.
