SYSTEM_CONTRACT:
schema_version: 1
subsystem: "kernel/src/gui/settings.ts"
invariants:
  - "SCOPE NOTE: derived from the wa-c diff only (the wright_tools field of GET /settings)."
  - "GET /settings is read-only: wright_tools reads wright.json raw via readWrightToolPolicy, never through readAgentSettings (which creates and may upgrade the file), so the route never creates or rewrites Wright's settings."
  - "wright_tools is null when the file is absent or not a readable settings object; that case is never a 503."
  - "Every gui route is an owner route requiring the API token; none sets unauthenticated."
  - "The response object is built field by field; missing tools carry only {name, job, purpose}."
dependencies:
  - "kernel/src/agents/past-tool-lists.ts"
  - "kernel/src/features/catalogue.ts"
  - "kernel/src/auth/choice.ts"
  - "kernel/src/notifications/notifier.ts"
behavioral_specs:
  - "wright_tools = {status: tool_policy.status or null, missing: proposedToolsMissing(allowedTools) mapped to {name, job, purpose}}."
  - "job is TOOL_JOBS[tool.job] and purpose is the catalogue purpose line for a name starting with KERNEL_TOOL_PREFIX that catalogueTool resolves; both are null for a non-kernel tool (e.g. Read), an unlisted tool, or when the request carries no catalogue."
  - "Missing pieces (no StatusView, no auth provider, no Loomwright reader) are 503 {error: settings_unavailable, reason}, never a throw."
provenance:
  derived_from: "72fd31020d633a95c46495b0b7e59749f4ee6e1a (git diff origin/main...72fd3102)"
  written_at: "2026-11-28T10:56:00Z"
  source: "1d40aedd-2410-4d25-8d84-4158718a8402"
