SYSTEM_CONTRACT:
schema_version: 1
subsystem: "kernel/src/brain/memory.ts"
invariants:
  - "SCOPE NOTE: derived from the wa-b diff (the Wright role.md upgrade); pre-existing memory-file behaviour summarised only where it touches it."
  - "Imports only node:*, its siblings and ../tools/handoff.ts (the studio CLI loads this module)."
  - "ensureMemoryFiles creates absent files with exclusive create (wx) and never overwrites an existing one; its only rewrite is Wright's role.md via upgradeWrightRole, which never throws and is never in the returned paths."
  - "The upgrade touches wright/role.md only; a crew member's role.md (approved charter, D22) is never read or written by it."
  - "Only bytes whose whole-file sha256 is in PAST_ROLE_TEMPLATE_HASHES are replaced; any owner edit (any changed byte) leaves the file untouched."
  - "readWrightRoleForUpgrade refuses a symlink at memory/wright or role.md (lstat), opens with O_NOFOLLOW|O_NONBLOCK, requires fstat regular file with nlink == 1 and size <= MAX_ROLE_UPGRADE_BYTES; anything else throws and the upgrade silently does nothing."
  - "Runs only under roleUpgradeRegistration (sink registered, no open store transaction): never unaudited, never inside an outer transaction whose rollback could drop the event while the rename stays."
  - "Order: backup (role.bak-<UTC stamp>-<hex>.md, wx, 0600) -> temp sibling with ROLE_TEMPLATE (wx, 0600) -> inside sink.transaction: re-read, append wright_role_upgraded, rename last."
  - "If the in-transaction re-read differs (owner edited, file gone, became a link): no rename, no event, the backup stays."
  - "A failure before the rename leaves role.md byte-for-byte, removes temp and backup, remembers the digest in the registration's failed set (before recording) and records wright_role_upgrade_failed {file, step, code}; a remembered digest is never retried under that registration."
  - "If the rename ran but the COMMIT threw, wright_role_upgraded is recorded on its own (role.md holds the new template)."
  - "Error codes in events are cut to 64 chars; a missing code is 'error'."
dependencies:
  - "kernel/src/brain/past-templates.ts"
  - "kernel/src/brain/templates.ts"
  - "kernel/src/tools/handoff.ts"
behavioral_specs:
  - "An unedited past role.md upgrades on the first ensureMemoryFiles after the kernel registers its sink (first Wright message / playbook run); a second call returns [] and records nothing more."
  - "wright_role_upgraded payload: {file: 'wright/role.md', old_hash: <sha256>, backup: 'wright/role.bak-...md'}."
  - "wright_role_upgrade_failed payload: {file: 'wright/role.md', step: backup|write|rename|record, code}."
  - "Without a registered sink (studio CLI, tests without a kernel) the file is left as it is."
provenance:
  derived_from: "26ccecdd033593b6081fbe98502fe43efb838707 (git diff origin/main...HEAD)"
  written_at: "2026-11-28T12:36:00Z"
  source: "eeb88145-d90d-416c-b0f9-96deb1a07526"
