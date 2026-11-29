SYSTEM_CONTRACT:
schema_version: 1
subsystem: "app/src/screens/settings/model.ts"
invariants:
  - "SCOPE NOTE: derived from the wa-c diff only."
  - "SETTINGS_TEST_IDS spreads WRIGHT_TOOLS_TEST_IDS; isRecord is re-exported from ./tool-policy.ts (its definition moved there because tool-policy.ts cannot import this module)."
  - "parseSettings sets wrightTools = wrightToolsOf(body.wright_tools), null for absent, null or malformed input, without failing the rest of the parse."
dependencies:
  - "app/src/screens/settings/tool-policy.ts"
  - "app/src/api/contract.ts"
  - "app/src/screens/approvals/printable.ts"
behavioral_specs:
  - "A malformed wright_tools never makes parseSettings return undefined."
provenance:
  derived_from: "72fd31020d633a95c46495b0b7e59749f4ee6e1a (git diff origin/main...72fd3102)"
  written_at: "2026-11-28T10:56:00Z"
  source: "1d40aedd-2410-4d25-8d84-4158718a8402"
