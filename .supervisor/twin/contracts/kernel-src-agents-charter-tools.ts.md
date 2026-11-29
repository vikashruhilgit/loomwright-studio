SYSTEM_CONTRACT:
schema_version: 1
subsystem: "kernel/src/agents/charter-tools.ts"
invariants:
  - "SCOPE NOTE: derived from the wa-c diff only (charterList's Wright entry)."
  - "charterList reads Wright's settings only when wright.json exists (a list never creates it) and Wright's entry has no sha256: no tool writes Wright's file."
  - "Wright's displayed settings are parsed from bytes re-read AFTER readAgentSettings ran, because that reader may have upgraded an unedited proposed tool list; the answer shows the list Wright now runs with."
  - "A crew member's file is read once: sha256 and settings from the same bytes, settings_error from the settings reader."
dependencies:
  - "kernel/src/agents/settings.ts"
  - "kernel/src/agents/past-tool-lists.ts"
  - "kernel/src/store/store.ts"
behavioral_specs:
  - "charterList(store) returns Wright first (id WRIGHT_ID, display_name Wright, avatar whale/accent, status active) then every registered member sorted by id."
  - "Wright's settings_error is null when the file is absent or the reader succeeded, else the reader's error."
incident_history:
  - {date: "2026-11-28T10:56:00Z", kind: self_heal_fix, summary: "self-heal fixed 4 issue(s) in kernel/src/agents/charter-tools.ts", source: "1d40aedd-2410-4d25-8d84-4158718a8402"}
provenance:
  derived_from: "72fd31020d633a95c46495b0b7e59749f4ee6e1a (git diff origin/main...72fd3102)"
  written_at: "2026-11-28T10:56:00Z"
  source: "1d40aedd-2410-4d25-8d84-4158718a8402"
