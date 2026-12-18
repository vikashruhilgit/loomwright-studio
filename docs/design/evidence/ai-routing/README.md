# AI routing tab (D147, D148)

Made by `app/e2e/loomwright-ai-routing.spec.ts` against the fixture kernel (`AI_ROUTING_SHOTS=<this dir> npx playwright test e2e/loomwright-ai-routing.spec.ts`, after `npm run build`), light and dark.

| Shot | What it shows |
|---|---|
| `ai-routing-{light,dark}.png` | On an install without Loomwright's routing writes (D148), read only, with why. A project that sends its PR review to Grok. Grok may read the repo but not edit code, so the fix step uses Claude and says why. Cursor is asked for and not allowed, so Security review uses Claude and says why. Codex, Gemini and Copilot aren't on this Mac (one quiet line). The three code-editing steps carry "Edits code". "When the chosen AI can't run" shows Loomwright's default, said as such. |
| `ai-routing-editing-{light,dark}.png` | D148, on an install that declares the writes: Self-heal set to Grok with its stage menu, then the fix step put back on Claude, so the stage reads "Mixed". Each changed step says "Not saved yet. Now: Claude", and the save bar counts 3 changes and says, before Save is pressed, what Loomwright's provider check sends and what it costs on Grok. Cursor has Allow…; Grok has Remove. |
| `ai-routing-allow-held-{light,dark}.png` | D148: Allow… for Cursor is waiting on its approval card. The note links to it and says nothing is sent until the owner decides; the other routing writes wait meanwhile. |
| `ai-routing-absent-{light,dark}.png` | Loomwright 18.28.0, which has no `routing-status` report: the tab names the version and offers a fresh read, and shows nothing else. |
| `run-settings-routing-row-{light,dark}.png` | Run settings' "This project" list with the new AI routing row: the whole answer in one line ("15 of 17 steps on Claude · 2 on Grok") and a link to the tab. |

The data is the fixture's, shaped like `setup-routing.sh status --json` (loomwright#1241) on a scratch repo. No provider was called. The live run against a real `setup-routing.sh` is `docs/evidence/d148-ai-routing-live-2026-12-18.md`.
