# D135 live check: a requirement talked through and published through its approval card

Run on 2026-12-18 with the Requirements tab built from this branch, against a scratch repository. The scratch repo is
`notes-app`, with a bare local `origin`, Loomwright branch mode on and a `loomwright-meta` branch holding one
sign-in story. It was not under `~/studio-work/` and had no GitHub remote. The kernel ran in-process on a scratch data
dir with the owner's API key read from the Keychain (read-only). Wright's settings file was copied into the scratch data
dir, and desktop notifications were silenced. Loomwright 18.28.0 and the model `claude-opus-5-5` were used. The app was
this branch's Electron build, driven through the UI by a Playwright script. Every click was a real click on the tab.

## What happened (final run)

| Step | What the owner saw | What the kernel did |
|---|---|---|
| 1 | The list: the meta branch's stories (`live-1-list`) | `GET /requirements` read `loomwright-meta` |
| 2 | **New requirement**: "Let writers tag notes and filter the note list by one tag…" | Started `/loomwright:product-owner feature: "…" --brainstorm` as session 1 |
| 3 | A question card in the thread, answered in place (`live-2-card-1`) | The `owner_question` approval was answered inline |
| 4 | Two held-step cards, `plan-waves` and `right-size` (`live-3`, `live-4`), allowed once | Loomwright declares `automate-helpers.sh` an approval step except `backlog` and `item-state`, so both were held. Each decision was relayed to the conversation (`requirement_relays`), not to Wright's chat. One continuation turn re-ran both, which the one-shot grants let through |
| 5 | The reply with the draft (`live-5-turn-2`). The owner wrote "Publish the draft to the loomwright-meta branch now." | A turn continued the same session |
| 6 | A publish card: `loomwright_step automate-helpers.sh meta-publish` (`live-6-card-4`), allowed once | The released subcommand was held as a card. The decision was relayed, and the next turn ran the exact approved command |
| 7 | The file reads **Published**, with its preview (`live-7-published`, `live-8-list-after`) | `meta-publish: pushed loomwright-meta ed39472… (1 path(s))`. The bare origin's `loomwright-meta` now holds the story |

Four sessions ran in all, each as `wright` on the conversation's policy. Wright's chat started no session (no
`brain_messages` rows). `live-thread.json` is the thread as the API returned it at the end, with home and scratch paths
redacted.

## What the earlier runs found (fixed on this branch)

1. **The publish was refused, never held.** `meta-publish` is on the kernel's fixed refused list (28j). That refusal
   fires before any hold, so Loomwright's declared approval step never raised a card. Every try was refused
   `bash_prefix_not_allowed`, and the product-owner reported that Studio refused it. Fix: the conversation's policy
   releases exactly that subcommand, and only as a held step (`releasedLoomwrightSubcommands`, see D135).
2. **A card's decision went to Wright's chat.** The approval's queued message started a Wright brain session, whose
   policy then refused the approved `plan-waves`. Fix: a decision on a conversation's card is that conversation's
   (`relayRequirementDecision`), and an approval continues it under the same policy.
3. **The window jumped to Chat mid-run.** This came from a real macOS notification from the scratch kernel, whose deep
   link navigated the app. That is harness noise, so the script silences notifications. It also showed the cards
   polling at the idle rate while a turn ran, which is fixed in 3d28b40f.
4. **`<details><summary>` showed as literal tags** in the product-owner's replies. Fix: the preview builds that one
   pattern as a collapsible, and every other tag stays text. **Double-backtick code** showed stray backticks. Fix: it is
   read as one code span.

## Observed, not changed

- Before the owner asked, the product-owner's first attempt at the publish was a shell compound
  (`lf="$(mktemp)"; printf … > "$lf"; bash …meta-publish --paths-from "$lf" …`). The rail refuses it
  (`bash_shell_metacharacter`), and the product-owner then told the owner to run the push themselves. Once the owner asked
  for it in the thread, it used the admitted one-command form and the card followed. Loomwright's instructions shape
  that first form, so it is a Loomwright matter.
- `plan-waves --lint` and `right-size` are held because Loomwright declares the whole helper an approval step (see the
  design doc's known limits).
