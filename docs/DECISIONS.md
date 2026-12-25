# Decisions

These are the owner's settled decisions, starting with the founding design session (2026-09-26 → 28). Each one records what was decided, why, and what was rejected. **Each decision is its own file in [`decisions/`](decisions/)**, for example [D31](decisions/D31.md).

Don't reopen a decision without new evidence. If you have it, add a new decision that supersedes the old one; don't edit the old one.

## Read them

- Every decision, one line each: `bash scripts/decisions.sh`. It marks only the amendments written in the line form shown under "Add one".
- One decision, then every later one that amends it, then every later one that mentions it: `bash scripts/decisions.sh D135`. Before 2026-12-24 an amendment was written only in the text, so read the ones that mention it too.
- By word: search `docs/decisions/`.

Read the list first, then the ones your work touches.

## Add one

1. `bash scripts/decisions.sh new "The decision in one sentence."` claims the next free number and writes the file. Never pick a number yourself.
2. Fill in the text, **Why** and **Rejected**.
3. If it changes an older decision, leave the older file alone. Put one line for each in the new file, and the script above shows it with the older decision:
   - `- Amends D135: the tab is first, and holds the Backlog tab's rows.`
   - `- Supersedes D36: the App may write.`

There is no list to update here. A list that every pull request edits puts all the open ones in conflict each time one merges.
