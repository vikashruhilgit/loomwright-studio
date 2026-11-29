SYSTEM_CONTRACT:
schema_version: 1
subsystem: "kernel/src/brain/past-templates.ts"
invariants:
  - "SCOPE NOTE: derived from the wa-b diff (new module)."
  - "Imports only node:* (memory.ts imports it and the studio CLI loads memory.ts)."
  - "PAST_ROLE_TEMPLATE_HASHES holds the sha256 (hex, UTF-8 bytes) of every ROLE_TEMPLATE shipped BEFORE the current one, oldest first, and never the current template's hash (070b81c079cd..., pinned by a test), so an upgraded file is never upgraded again."
  - "When ROLE_TEMPLATE changes, the hash of the text it replaced must be appended here; otherwise installs holding it are only marked old_manual, never replaced."
  - "OLD_MANUAL_HEADINGS = ['## Untrusted text', '## Memory', '## Who decides', '## How you act']: every past template carries all four, the current one none."
  - "MAX_ROLE_UPGRADE_BYTES = 64 KiB; every past template is under 10 KiB."
  - "No registered sink => no upgrade: an upgrade is never unaudited. A sink whose inTransaction() is true or throws => no upgrade (fail closed)."
  - "One registration per resolved dataDir; unregister removes it only while it is still the registered one, and drops its remembered failures with it."
  - "ROLE_UPGRADE_AUDIT_KINDS is declared on one line (the app's audit sentence scan reads that form)."
dependencies:
  - "kernel/src/brain/templates.ts"
behavioral_specs:
  - "carriesOldManual(text) is true iff some line (trailing whitespace and CR trimmed) equals one of OLD_MANUAL_HEADINGS; pure, text only compared."
  - "registerRoleUpgradeAudit(dataDir, sink) installs a fresh registration with an empty failed set and returns the unregister function."
  - "roleUpgradeRegistration(dataDir) returns the registration, or undefined when none is registered or the store already has a transaction open; never throws."
provenance:
  derived_from: "26ccecdd033593b6081fbe98502fe43efb838707 (git diff origin/main...HEAD)"
  written_at: "2026-11-28T12:36:00Z"
  source: "eeb88145-d90d-416c-b0f9-96deb1a07526"
