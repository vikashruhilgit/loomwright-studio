```yaml
SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: app/e2e/fixtures/settings.ts
  invariants:
    - "Every fixture time (provider token_created_at, a saved workspace's added_at/last_used_at on POST /workspaces, every appended event's `at`) is derived from one clock: options.now when pinned, else Date.now()."
    - "settingsFixture exposes `now` as exactly options.now (undefined when the fixture follows the real clock); it never invents a pinned instant."
    - "Provider token creation times sit a little under a whole number of days before `now` (made(days) = now - days*DAY + 1h), so 'N days left' is exact however long the spec runs."
    - "Workspaces routes (GET/POST/DELETE /workspaces) are only registered when options.workspaces is given; the saved list is edited in place and the most recently saved folder is listed first."
    - "POST /workspaces refuses a folder in options.notCheckout with 400 not_checkout; folders under the macOS protected locations are refused (D31)."
    - "Fixture shapes are typed against app/src/api/contract.ts; a token-shaped extra field may ride in a body to prove the screen never keeps it."
  dependencies:
    - app/src/api/contract.ts
    - app/e2e/fixture-kernel.ts
  behavioral_specs:
    - "settingsFixture({ now }) with a pinned now yields identical times on every call; without now, times track the real clock (existing specs unchanged)."
    - "update(change, kind, payload) replaces the view (re-deriving provider from the same clock when state changes) and appends the event the screen follows, stamped with the fixture clock."
    - "holdSettings/releaseSettings delay GET /settings (loading state); failSettings answers it 500 (route-failure card)."
    - "savedWorkspaces() returns the kernel-held list after the screen's adds and removes."
    - "Consumed by app/e2e/settings-workspaces.spec.ts, app/e2e/settings.spec.ts and app/e2e/settings-threads.spec.ts."
  provenance:
    derived_from: "588fb89b (git diff origin/main...HEAD)"
    written_at: "2026-11-29T01:37:00Z"
    source: "a01f8795-1885-45de-8aac-9fc318ad3b2b"
```
