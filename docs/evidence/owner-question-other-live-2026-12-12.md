# Live check: a typed answer (Other) reaches a real run (D85, PR #458)

**When:** 2026-12-12 17:35 local. **Code:** branch `feat/owner-question-other`, commit c74c4dc6.

**Why not the live kernel.** The installed kernel runs `main`, which has no `other` until this PR merges. Rebuilding or restarting it was out of bounds. So the check drove this branch's own `SessionManager` in-process:

- the real Agent SDK 0.3.284 and a real model (`claude-haiku-5-5`, on the owner's API key, read from the Keychain by `createApiKeyProvider`);
- a scratch store and a throwaway git project, both under the session scratchpad;
- an empty stand-in Loomwright plugin dir, so no Loomwright hook ran.

The live store was read only once, with `sqlite3 -readonly`, to check that nothing was pending there (0 pending approvals). The probe was a temporary vitest file under a bare config, because the suite's setup rightly refuses a real Keychain read. It is not committed.

**Steps.**

1. Start a session whose policy allows only `AskUserQuestion`. Prompt it to ask "Which colour should the shed be?" with Red and Blue, then reply `ANSWER=<the answer value, verbatim>`.
2. The kernel's `canUseTool` held the call as approval 1, an `owner_question` with header "Shed" and options Red and Blue.
3. Decide it as the owner (`client: app`) with `answers: {}` and `other: {"Which colour should the shed be?": "Moss green, matte finish, two coats"}`.

**Observed.**

- `approval_decided`: `answers` and `other` both hold `"Which colour should the shed be?": "Moss green, matte finish, two coats"`.
- The session ended `completed`, and its result was `ANSWER=Moss green, matte finish, two coats`.

So the run got the typed text as the tool's answer, a value that isn't one of the offered labels.

**Not covered here.** A lane question is not covered, because a typed answer can't reach a lane on Loomwright 18.17.0 (D85). The app's Other… button was not exercised against a running kernel; its tests cover the body it posts.
