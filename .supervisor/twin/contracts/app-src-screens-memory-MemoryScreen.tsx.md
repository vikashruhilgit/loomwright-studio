SYSTEM_CONTRACT:
schema_version: 1
subsystem: "app/src/screens/memory/MemoryScreen.tsx"
invariants:
  - "SCOPE NOTE: derived from the wa-b diff (the old_manual note above the file view)."
  - "The note's text and its show condition come from model.ts (OLD_MANUAL_TEXT, hasOldManual); the screen holds no copy of either."
  - "The note is a single plain <p class='memory-stale'> with no child elements; the file's own text is still rendered as written below it."
dependencies:
  - "app/src/screens/memory/model.ts"
  - "app/src/api/contract.ts"
behavioral_specs:
  - "Opening a file whose tree entry has old_manual === true shows exactly one note (data-testid memory-old-manual) above FileView; the overview (no file open) and every unmarked file show none."
provenance:
  derived_from: "26ccecdd033593b6081fbe98502fe43efb838707 (git diff origin/main...HEAD)"
  written_at: "2026-11-28T12:36:00Z"
  source: "eeb88145-d90d-416c-b0f9-96deb1a07526"
