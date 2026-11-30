# 23d — The charter card's tracker panel hangs on its first open

## Status: ready

**Observed live (2026-11-16, setup step 6, app built from `15a865b1`, freshly launched).** On approval 45's card in Chat, Choose access showed "Reading ClickUp's tools…" for over a minute and never loaded. Closing and reopening the panel loaded it in under 5 s. The same kernel call (`GET /connectors`) answered from the CLI in 0.27 s at that moment, and the ClickUp connection was healthy (token to 2036). The panel (`useTrackerConnection`, `app/src/screens/chat/CharterCard.tsx:101`) has no timeout and no retry, so a request that never settles leaves the owner stuck. Not reproduced a second time; the first-open condition is unknown.

**Ask.** Reproduce first (memory: a defect claim needs a reproduction before it becomes a fix requirement); then the panel times out to its existing "Couldn't read the ClickUp connection" state with a retry.

**Code read, 2026-11-17 (main at `7184d57d`), not a reproduction.** The request the panel waits on is already bounded: `GET /connectors` goes renderer → `ipcMain.handle(CHANNELS.request)` (`app/electron/main.ts:74`) → `createKernelConnection.request`, whose keychain token read times out at 10 s (`KEYCHAIN_READ_TIMEOUT_MS`) and whose fetch carries `AbortSignal.timeout(REQUEST_TIMEOUT_MS)` = 10 s (`app/electron/kernel-connection.ts:265`), answering `unreachable: timeout`, which the panel shows as its "Couldn't read" state. So a slow kernel call cannot hold "Reading ClickUp's tools…" for over a minute; the observed hang is something else (the IPC promise itself, or the effect being re-run and its answer dropped by `live = false` before it lands). The bridge object is stable (`window.api`), which makes the second less likely. A renderer-side timeout would hide whichever it is, so none was added. **Next:** reproduce on a fresh launch of a packaged build with a held ClickUp ticket-duty charter, with the renderer's devtools open, and record whether the `request` IPC call was sent and whether it settled.

## Triage (2026-11-30, main `86a787d7`)

Promoted: the panel is unchanged since the observation (`useTrackerConnection`, `app/src/screens/chat/CharterCard.tsx:101`, no deadline, no retry), and the owner can be left on "Reading ClickUp's tools…" with no way out but closing the panel. Evidence class: observed once live (2026-11-16), not reproduced; reproduced by code only in the narrow sense that a `request` promise that never settles keeps the panel in `loading` forever. The owner is away, so no app window may be opened in this item: the live reproduction stays owed.

## Acceptance criteria

- [ ] AC1. A unit test that fails on today's `main`: with an `api.request` for `GET /connectors` that never settles, the panel still reads "Reading …'s tools…" after the deadline chosen in AC2 (fake timers).
- [ ] AC2. The panel's wait is bounded: past a deadline (the implementer picks it, longer than the kernel connection's own 10 s request timeout, and records why), it shows the existing "Couldn't read the … connection" state. A late answer after the deadline is still used if the panel is open.
- [ ] AC3. The error state offers Retry, which re-reads `GET /connectors` and shows loading again; a success replaces the error. Keyboard reachable, with the panel's existing focus order.
- [ ] AC4. When the deadline fires, the renderer logs one line saying the `/connectors` request did not settle, so a later live reproduction can tell an unsettled IPC call from a dropped answer (the hang's cause stays visible, not hidden).
- [ ] AC5. `cd app && npm run typecheck && npx vitest run src/screens/chat` pass, and the full app unit suite passes.

## Owed (not in this item)

- The live reproduction on a freshly launched packaged build with devtools open (the code read's **Next**), owner-watched; record it in the item when run.

## Depends on
none

## Touches
app/src/screens/chat/CharterCard.tsx
app/src/screens/chat/CharterCard.test.tsx

<!-- loomwright:requirement-closeout -->
## Status: done_with_escalation
- **Completed:** 2026-11-30T17:41:09Z
- **Brief:** .supervisor/jobs/done/2026-11-30-charter-tracker-panel-deadline-retry.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/337
- **Owed:** live reproduction of the first-open hang on a freshly launched packaged build with a held ClickUp ticket-duty charter, renderer devtools open, owner-watched: record whether the /connectors request IPC call was sent and settled (the new deadline log line tells an unsettled call from a dropped answer)
