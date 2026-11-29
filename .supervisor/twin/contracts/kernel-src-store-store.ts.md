SYSTEM_CONTRACT:
schema_version: 1
subsystem: "kernel/src/store/store.ts"
invariants:
  - "SCOPE NOTE: derived from the wa-c diff only (the inTransaction getter)."
  - "Store.inTransaction reflects the underlying better-sqlite3 connection's inTransaction; a transaction() call nested inside an open transaction is a savepoint, not a top-level transaction."
  - "transaction(fn) commits when fn returns and rolls back if fn throws."
dependencies: []
behavioral_specs:
  - "inTransaction is a read-only getter with no side effects; callers (the wa-c proposed-tools sink) use it to refuse non-top-level work whose side effects (a file rename) cannot roll back."
incident_history:
  - {date: "2026-11-28T10:56:00Z", kind: self_heal_fix, summary: "self-heal fixed 4 issue(s) in kernel/src/store/store.ts", source: "1d40aedd-2410-4d25-8d84-4158718a8402"}
provenance:
  derived_from: "72fd31020d633a95c46495b0b7e59749f4ee6e1a (git diff origin/main...72fd3102)"
  written_at: "2026-11-28T10:56:00Z"
  source: "1d40aedd-2410-4d25-8d84-4158718a8402"
