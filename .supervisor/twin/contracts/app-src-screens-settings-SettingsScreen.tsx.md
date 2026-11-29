SYSTEM_CONTRACT:
schema_version: 1
subsystem: "app/src/screens/settings/SettingsScreen.tsx"
invariants:
  - "SCOPE NOTE: derived from the wa-c diff only (WrightToolsSection)."
  - "The Wright's tools block renders only when view.wrightTools is neither undefined nor null, between Kernel and This app."
  - "The block is read-only: values render as React text children, the file is named as plain text (no link, no Copy), and Studio never changes the list."
  - "The missing-tools heading, list and file note render only when missing has at least one entry."
dependencies:
  - "app/src/screens/settings/tool-policy.ts"
  - "app/src/screens/settings/model.ts"
behavioral_specs:
  - "Each missing tool is an li with the purpose (or name) in bold and a caption of job label and tool name joined by ' · ' when present."
provenance:
  derived_from: "72fd31020d633a95c46495b0b7e59749f4ee6e1a (git diff origin/main...72fd3102)"
  written_at: "2026-11-28T10:56:00Z"
  source: "1d40aedd-2410-4d25-8d84-4158718a8402"
