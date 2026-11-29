SYSTEM_CONTRACT:
schema_version: 1
subsystem: "docs/evidence/wa-b-role-upgrade.md"
invariants:
  - "SCOPE NOTE: evidence doc for wa-b; named by this run's incident map."
  - "Its hash table (17 commits of kernel/src/brain/templates.ts) must match PAST_ROLE_TEMPLATE_HASHES in kernel/src/brain/past-templates.ts row for row: rows 1-16 in the list, row 17 (37d46b7e, the current template) not."
  - "Hashes were recovered by evaluating ROLE_TEMPLATE per historical commit, never by regex matching its text."
  - "Validation 3 read the owner's real role.md only (sha256, size, mtime, listing before and after); the upgrade ran on a byte copy in a temporary data dir."
dependencies:
  - "kernel/src/brain/past-templates.ts"
  - "kernel/src/brain/memory.ts"
  - "kernel/src/gui/memory.ts"
  - "kernel/test/brain-role-upgrade.test.ts"
behavioral_specs:
  - "Records Validation 3 PASS: the owner's 4864-byte file (sha256 8819eec9...) is the d739dfb2 template, unchanged by the check; the copy upgraded to the 580-byte current template with one wright_role_upgraded event and a 0600 backup."
  - "Maps each owner condition (provably unedited only, owner edit untouched, audited with backup, visible to owner) to its enforcing code and test."
incident_history:
  - {date: "2026-11-28T12:36:00Z", kind: self_heal_fix, summary: "self-heal fixed 1 issue(s) in docs/evidence/wa-b-role-upgrade.md", source: "eeb88145-d90d-416c-b0f9-96deb1a07526"}
provenance:
  derived_from: "26ccecdd033593b6081fbe98502fe43efb838707 (git diff origin/main...HEAD)"
  written_at: "2026-11-28T12:36:00Z"
  source: "eeb88145-d90d-416c-b0f9-96deb1a07526"
