SYSTEM_CONTRACT:
schema_version: 1
subsystem: "app/src/screens/settings/tool-policy.ts"
invariants:
  - "Plain TypeScript: no React, no DOM, and no import that reaches a .tsx file, so ./model.ts (imported by the e2e project) can spread WRIGHT_TOOLS_TEST_IDS; it must not import ./model.ts (isRecord lives here and model.ts re-exports it)."
  - "Every kernel string is untrusted data (invariant 3): names, jobs, purposes and status pass through printable; nothing builds markup."
  - "wrightToolsOf never throws and returns null (no block, never a failed reply) for an absent, null or malformed wright_tools: not an object, missing not an array, or status neither string nor null."
  - "Studio changes nothing in Wright's tool list (mechanism only, invariant 1); the UI only names missing tools and the file config/agents/wright.json."
dependencies:
  - "app/src/screens/approvals/printable.ts"
  - "app/src/components/format.ts"
  - "app/src/api/contract.ts"
behavioral_specs:
  - "wrightToolsOf skips entries with a non-string or blank name; job/purpose that are not non-blank strings become null; a blank status reads as null."
  - "missingToolWords: with no purpose the line is the tool name and name is undefined; otherwise line is the purpose and name is the tool name."
  - "toolPolicyStatusText: null -> 'Tool policy: not set', 'proposed' -> 'Tool policy: proposed by the kernel', else 'Tool policy: <status>'."
  - "wrightToolsSummary says the list has every proposed tool when none are missing, else counts the missing tools and explains the kernel only updates an unedited proposed list."
provenance:
  derived_from: "72fd31020d633a95c46495b0b7e59749f4ee6e1a (git diff origin/main...72fd3102)"
  written_at: "2026-11-28T10:56:00Z"
  source: "1d40aedd-2410-4d25-8d84-4158718a8402"
