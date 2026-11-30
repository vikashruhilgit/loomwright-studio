# Domain gap: a playbook can be exported to a file and imported as a draft

## Status: proposed

> **Manual gap read, not Loomwright's domain basis.** Written by hand on 2026-12-01 (orca task task_369281ef321e) because `/loomwright:propose --domain` had no product store or fetcher and its fixed catalogue does not fit Studio. Competitor evidence is external/judgment, the weakest input: vendor docs and third-party write-ups overstate, and no Studio user has been observed asking for this. Public pages only; nothing about the owner or the repo was sent anywhere. Propose-only: nothing enqueues this file; promotion is the owner moving it out of `proposed/`.

- **Classification:** DIFFERENTIATOR (judgment)
- **Rough size:** M (export route and button, an import that creates a draft, the existing dry run and enable approval, a file schema with a version)

## Competitor evidence
- **Goose:** recipes are "portable YAML configs. Share with your team, run in CI, include instructions, extensions, parameters" — https://goose-docs.ai/ ; Desktop "Export to File" as `.yaml` and `goose run --recipe <FILE>`; parameters can be `required`, `optional` or `user_prompt` — https://goose-docs.ai/docs/guides/recipes/session-recipes

## What Studio does today
- Playbooks live in the kernel's SQLite store with versions (`docs/architecture/playbooks.md`). There is no export or import route; a playbook can only be recreated by asking Wright again, then dry-running and approving it.

## Shape (for the owner to decide; not a requirement)
- Export writes one versioned file of a playbook's owner-visible fields: prose, trigger, dedupe spec, model, limits and mode. It writes no secrets and no connection tokens.
- Import creates a **draft** under an agent the owner picks. It then goes through the same dry run and enable approval as any draft (D3, D50), and Live is never imported as live.

## Invariant check
- Invariant 1: nothing ships preinstalled; an import is the owner's explicit act and lands as a draft.
- Invariant 3 / D5: an imported file is untrusted data; it passes the same validation, dry run and approval, and its fields never widen a policy.
- Invariant 9: limits stay tokens and sessions.

## Dismissal token
domain-gap: export-and-import-a-playbook-as-a-file@DIFFERENTIATOR

## Depends on
none

## Touches
unknown

