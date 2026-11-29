SYSTEM_CONTRACT:
schema_version: 1
subsystem: "kernel/src/gui/memory.ts"
invariants:
  - "SCOPE NOTE: derived from the wa-b diff (the old_manual mark on GET /memory)."
  - "Loaded by the studio CLI: imports only types, the feature seam and SDK-free helpers; never the Agent SDK, session manager or kernel.ts (pinned by feature-seams.test.ts)."
  - "old_manual: true appears only on the wright/role.md entry and only when true; every other entry's shape is unchanged; a crew member's role.md is never marked."
  - "The mark's read writes nothing, is bounded to MAX_ROLE_UPGRADE_BYTES, opens with O_NOFOLLOW|O_NONBLOCK, requires fstat regular file, and any error means no mark."
  - "Text equal to the current ROLE_TEMPLATE is never marked; past the read bound only whole lines read are checked."
dependencies:
  - "kernel/src/brain/memory.ts"
  - "kernel/src/brain/past-templates.ts"
  - "kernel/src/brain/templates.ts"
  - "kernel/src/agents/types.ts"
  - "kernel/src/features/contribution.ts"
  - "kernel/src/loop/internal.ts"
  - "kernel/src/tools/handoff.ts"
behavioral_specs:
  - "GET /memory lists regular *.md files per agent folder (never links or subfolders); wright/role.md carries old_manual: true when it is not the current template but has an OLD_MANUAL_HEADINGS line (an owner-edited copy the kernel will not replace)."
  - "Role backups (role.bak-*.md) are listed like any other .md file so the owner can open them."
provenance:
  derived_from: "26ccecdd033593b6081fbe98502fe43efb838707 (git diff origin/main...HEAD)"
  written_at: "2026-11-28T12:36:00Z"
  source: "eeb88145-d90d-416c-b0f9-96deb1a07526"
