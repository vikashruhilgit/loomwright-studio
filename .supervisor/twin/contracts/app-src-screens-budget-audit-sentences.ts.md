SYSTEM_CONTRACT:
schema_version: 1
subsystem: "app/src/screens/budget/audit-sentences.ts"
invariants:
  - "SCOPE NOTE: derived from the wa-c diff (wright_tool_policy_* sentences) and the wa-b diff (wright_role_* sentences, shared stepFailed)."
  - "AUDIT_SENTENCES has one entry per audit kind the kernel writes, including wright_tool_policy_upgraded / wright_tool_policy_upgrade_failed (PROPOSED_TOOLS_AUDIT_KINDS) and wright_role_upgraded / wright_role_upgrade_failed (ROLE_UPGRADE_AUDIT_KINDS)."
  - "UPGRADE_STEPS keys mirror ProposedToolsUpgradeStep (size, backup, write, rename, record); every RoleUpgradeStep (backup, write, rename, record) is a subset of them."
  - "stepFailed: a known step uses its UPGRADE_STEPS text (Object.hasOwn, never a prototype lookup), an unknown one reads 'the <step> step failed' as inert words, a missing one 'a step failed'."
  - "Payload strings are untrusted: markup stays literal, control characters are escaped, and a backup path is rendered only as its last segment via fileName()."
dependencies:
  - "kernel/src/agents/past-tool-lists.ts"
  - "kernel/src/brain/past-templates.ts"
  - "kernel/src/brain/memory.ts"
behavioral_specs:
  - "wright_tool_policy_upgraded {file, backup, added} reads as the kernel adding N proposed tools (listed) to Wright's tool list with a backup kept."
  - "wright_tool_policy_upgrade_failed {file, step, code} reads as the kernel could not update the list at that step (code in parentheses) and the file was left as it was."
  - "wright_role_upgraded {file, old_hash, backup} reads 'The kernel replaced <file|Wright's role file> with the current role template. The old file was a copy of a past template that nobody changed; a backup of it was kept (<backup name>).'"
  - "wright_role_upgrade_failed {file, step, code} reads 'The kernel could not update <file|Wright's role file>: <step text> (<code>). The file was left as it was.'"
  - "An unknown kind (including Object.prototype names) or unreadable payload reads '{kind} · no description yet'."
provenance:
  derived_from: "26ccecdd033593b6081fbe98502fe43efb838707 (git diff origin/main...HEAD)"
  written_at: "2026-11-28T12:36:00Z"
  source: "eeb88145-d90d-416c-b0f9-96deb1a07526"
