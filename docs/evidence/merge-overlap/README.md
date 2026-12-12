# Merge overlap with a live wave (D80), Studio side

The Lanes page, the merge approval card and Run settings, in the built app against the fixture kernel (`app/e2e/merge-overlap.spec.ts`, `OVERLAP_SHOTS=<dir> npm run e2e -- e2e/merge-overlap.spec.ts`).

**Everything D80 shows here is stubbed.** No installed Loomwright ships the check yet: the active install on the owner's Mac is 18.17.0, which has no `merge-overlap` and doesn't declare `MERGE_OVERLAP_JSON` (the contract is unmerged loomwright#1168). The fixture serves what the kernel would serve from Loomwright's `merge-overlap --json`, `merge-overlap-policy get --json` and `lane-status --json --scope`, shaped as the schema doc's example (`kernel/test/fixtures/merge-overlap/schema-example.json`). The kernel's own reading of those scripts is covered by `kernel/test/merge-overlap.test.ts` against a stubbed runner. The "404 · not_found" lines at the top of the Lanes page are other cockpit reads this fixture doesn't answer; they are not D80's.

| File | What it shows |
|---|---|
| `merge-overlap-lanes-light.png` / `-dark.png` | A live wave of two lanes. Each shows **Files**: what its plan declares and what it has changed (Loomwright's `lane-status --scope`). Above the lanes, "Merges into the base: 2 open PRs checked: 1 shares files with a live lane" with **Check merges again**. Under L6, PR #1150 shares 4 files with a **complex conflict** (1 file, 1 hunk, largest 65 lines, above the 20-line limit). L7 shares nothing, so it shows no PR. |
| `merge-overlap-lanes-no-github-*.png` | GitHub isn't connected: the page says the open PRs into the base can't be read, and the lanes' files still show (invariant 5). |
| `merge-overlap-merge-card-*.png` | The merge approval card for PR #1150 with the new **Overlaps live lanes** row: L6, its PR, the shared files, the grade and size, and the repo's mode (Warn). "Approving does not merge" is unchanged; the row changes nothing about what approving does. |
| `merge-overlap-settings-*.png` | Run settings, Merging: **When a merge overlaps a live lane**, Warn (default) / Refuse / Off, and the three simple-conflict limits at Loomwright's defaults (2 files, 3 hunks, 20 lines). Refuse is picked but not saved: the page says "You have unsaved changes" and the test checks no PUT was sent. Save goes through Loomwright's `merge-overlap-policy set … --owner-command` only. |
