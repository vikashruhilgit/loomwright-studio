SYSTEM_CONTRACT:
schema_version: 1
subsystem: "kernel/src/agents/settings.ts"
invariants:
  - "SCOPE NOTE: derived from the wa-c diff only (the proposed-tools upgrade hook in readAgentSettings)."
  - "A malformed settings file is a refusal naming the file and field, never a rewrite; the single kernel rewrite is wa-c's upgrade of an unedited proposed Wright tool list, delegated to ./past-tool-lists.ts."
  - "upgradeProposedTools is called for Wright only, only after every refusal check (size, schema, never/workspaces, connectors) has passed, and before the model check (a file with no model is still upgraded)."
  - "The upgrade receives the exact bytes read (base) and the raw JSON parse, never the schema output."
  - "Wright's file is created once with exclusive create (wx) when absent; a crew member's file is never created here (absence is settings_missing)."
  - "Imports only zod, node:*, ../protected-paths.ts, ../sessions/policy.ts, ../integrations/types.ts, ./past-tool-lists.ts and ../brain/settings.ts (call-time cycle only); never the Agent SDK, the session manager or kernel.ts, because the studio CLI loads this module."
dependencies:
  - "kernel/src/agents/past-tool-lists.ts"
  - "kernel/src/brain/settings.ts"
  - "kernel/src/integrations/types.ts"
  - "kernel/src/protected-paths.ts"
  - "kernel/src/sessions/policy.ts"
behavioral_specs:
  - "readAgentSettings(dataDir, WRIGHT_ID) returns policy.allowedTools from the upgraded list when the upgrade rewrote the file, else from the parsed tool_policy.allowedTools; allowedBashPrefixes and policyStatus are unchanged by the upgrade."
  - "A file over MAX_SETTINGS_BYTES (checked by stat before reading and by length after) is settings_invalid for 'the file'."
provenance:
  derived_from: "72fd31020d633a95c46495b0b7e59749f4ee6e1a (git diff origin/main...72fd3102)"
  written_at: "2026-11-28T10:56:00Z"
  source: "1d40aedd-2410-4d25-8d84-4158718a8402"
