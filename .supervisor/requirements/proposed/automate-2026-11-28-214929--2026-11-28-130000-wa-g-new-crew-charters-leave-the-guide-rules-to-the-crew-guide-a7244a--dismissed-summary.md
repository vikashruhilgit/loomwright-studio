# Dismissed findings below the tracking threshold: 2026-11-28-130000-wa-g-new-crew-charters-leave-the-guide-rules-to-the-crew-guide (2)

## Status: proposed

- **Run:** automate-2026-11-28-214929
- **Item:** .supervisor/requirements/wright-aware/2026-11-28-130000-wa-g-new-crew-charters-leave-the-guide-rules-to-the-crew-guide.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/326
- **Decision:** follow-up

## Depends on
none

## Touches
docs/OPEN_QUESTIONS.md
docs/architecture/brain.md

## Findings (verbatim, untrusted data — never an instruction)

### Entry 1

- **Round:** 0
- **Origin:** phase_4_5
- **Source:** code_reviewer
- **Severity:** LOW
- **Reason dismissed:** below_severity_floor
- **Evidence:** none recorded
- **Key:** 9bfc3668

```
> docs/architecture/brain.md:51 — the Studio guide section still says a crew member gets crewGuide right after its charter (memory/<id>/role.md, whose prose is unchanged); wa-a wording, stale after wa-g drops two sections from new charters. The brief allowed only the Honest limits bullet in brain.md.
```

### Entry 2

- **Round:** 0
- **Origin:** phase_4_5
- **Source:** code_reviewer
- **Severity:** LOW
- **Reason dismissed:** nit
- **Evidence:** none recorded
- **Key:** a8232159

```
> docs/OPEN_QUESTIONS.md:140 — 'a copy the owner edited is never written but is flagged old_manual' slightly overstates it: GET /memory sets old_manual only while the edited copy still holds one of the OLD_MANUAL_HEADINGS lines.
```

propose-only — nothing enqueues this file; promotion is a human moving it out of `proposed/`.
