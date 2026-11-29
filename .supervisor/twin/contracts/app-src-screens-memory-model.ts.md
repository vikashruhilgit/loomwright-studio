SYSTEM_CONTRACT:
schema_version: 1
subsystem: "app/src/screens/memory/model.ts"
invariants:
  - "SCOPE NOTE: derived from the wa-b diff (old_manual note helpers)."
  - "Every kernel string is untrusted data (invariant 3); names and codes pass through printable before display."
  - "hasOldManual(entry) is true only for a literal old_manual === true; any other value (string 'true', 1, false, absent) is no mark."
  - "MEMORY_TEST_IDS.oldManual = 'memory-old-manual'."
dependencies:
  - "app/src/api/contract.ts"
behavioral_specs:
  - "OLD_MANUAL_TEXT = 'The Studio guide now comes from the kernel, so the old rule sections in this file can be removed.'"
provenance:
  derived_from: "26ccecdd033593b6081fbe98502fe43efb838707 (git diff origin/main...HEAD)"
  written_at: "2026-11-28T12:36:00Z"
  source: "eeb88145-d90d-416c-b0f9-96deb1a07526"
