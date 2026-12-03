# Phase 8 item 28g: Loomwright's PR claim holder, probed

**Date:** 2026-12-03. **Loomwright:** 18.3.0 (`~/.claude/plugins/cache/atelier/loomwright/18.3.0`, the active install). **Host:** `hostname -s` = `MacBook-Pro`.

This records how the facts the kernel builds on in 28g were derived. They come from the installed Loomwright scripts and from running them, not from memory. Re-run these probes when the active Loomwright version changes (`docs/OPEN_QUESTIONS.md` NEEDS VERIFICATION).

## The failure that started it

Run session 281 (crew `p8-26-1`, run `20261203-163153`, sandbox `vikashruhilgit/studio-sandbox`) ran `automate-next-step.sh … --start pick … --inline-phases`, which answered:

```
next-step: claim_holder_not_in_session — claim holder loomwright@MacBook-Pro/20261203-163153 is not this session's: --inline-phases runs every drain in this session, whose PR writes the claim guard refuses; start Claude Code with LOOMWRIGHT_CLAIM_HOLDER=loomwright@<host>/<label> in its env, or drop --inline-phases
```

No item was picked and no PR was opened.

## Which versions have the guard

`grep -c claim_holder_not_in_session scripts/automate-next-step.sh` in each cached install gives 0 for 17.36.2, 17.37.0, 17.38.0 and 18.1.2, and 5 for 18.2.0 and 18.3.0. The 2026-11-24 ticket run ran on 18.1.2, which explains why it passed PICK.

## Read off the scripts (18.3.0)

- `scripts/automate-next-step.sh` header, lines 56-62: in claim scope, PICK resolves the run's holder once with `pr-claim.sh holder --run-id <run_id>` (the session's `LOOMWRIGHT_CLAIM_HOLDER` when set). It writes `- claim_holder:` to `## Run Config`, and every later call reads that line. Under `--inline-phases`, a session whose environment doesn't carry the holder stops with `claim_holder_not_in_session`, with nothing written. `ns_claim_init`, lines 1443-1470, does exactly this.
- `scripts/adapters/orca/pr-claim.sh`:
  - Holder source: `--holder`, else `$LOOMWRIGHT_CLAIM_HOLDER`, else, for `holder` only, the generated `loomwright@<hostname -s>/<run-id>` (lines 248-268).
  - An explicit holder must start `loomwright@` (lines 269-273), and `valid_holder` (lines 204-207) allows 1 to 100 characters of `[A-Za-z0-9._:@/+-]`.
  - The claim scope's default owner list is `DEFAULT_OWNERS='vikashruhilgit'` (line 121), overridden by `LOOMWRIGHT_CLAIM_OWNERS`.

## Probes (run against `scripts/adapters/pr-claim.sh`, 18.3.0)

Two paths, one script. `scripts/adapters/pr-claim.sh` is Loomwright's vendor-neutral entry point, the one `automate-next-step.sh` calls (`NS_CLAIM_SH`, line 1382). It `exec`s the adapter that implements the claim, `scripts/adapters/orca/pr-claim.sh`, adding and rewriting nothing, and the rule above lives in that adapter. Probe through the entry point, as Loomwright does. Read the rule in the adapter.

| Probe | Answer |
|---|---|
| `holder --holder loomwright@MacBook-Pro/studio-vikashruhilgit-studio-sandbox` (the holder `studioClaimHolder` builds for the sandbox) | prints it, exit 0 |
| `holder --holder someone@h/x` | `--holder must start with loomwright@`, exit 2 |
| `holder --holder 'loomwright@h x'` | `--holder fails ^[A-Za-z0-9._:@/+-]{1,100}$ (refused, never rewritten)`, exit 2 |
| `session-check <that holder>` with `LOOMWRIGHT_CLAIM_HOLDER` set to it | exit 0 |
| `session-check <that holder>` with it unset | `session_mismatch session=unset holder=…`, exit 13 |
| `scope https://github.com/vikashruhilgit/studio-sandbox/pull/1` | `in_scope` |
| `scope https://github.com/someone/x/pull/1` | `skipped reason=out_of_scope` |

The kernel's `isClaimHolder` (`kernel/src/sessions/kernel-env.ts`) is the same rule: `loomwright@` followed by 1 to 89 allowed characters, so at most 100 in all. It accepts and refuses the same holders as the probes above (`kernel/test/sessions-claim-holder.test.ts`).

## Still to check on the running system

After the kernel is reinstalled with 28g, the next ticket run must pass PICK, and its run file must record `- claim_holder: loomwright@MacBook-Pro/studio-vikashruhilgit-studio-sandbox` (28g Validation 2).
