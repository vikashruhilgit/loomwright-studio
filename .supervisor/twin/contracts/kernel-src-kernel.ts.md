SYSTEM_CONTRACT:
schema_version: 1
subsystem: "kernel/src/kernel.ts"
invariants:
  - "SCOPE NOTE: derived from the item-09 diff (handlers option, provider-env extraction), the wa-c diff (proposed-tools audit sink registration) and the wa-b diff (role upgrade audit sink registration)."
  - "Invariant 1 (mechanism only): the shipped daemon (daemon.ts) never passes KernelOptions.handlers, so the EventLoop runs with {} and every queued event ends event_unhandled; handlers exist only for non-daemon compositions such as the crash-test harness."
  - "Auth provider precedence: options.authProviderId (non-empty), else authProviderFromEnv(env), else the build default from availableProviderIds."
  - "AUTH_PROVIDER_ENV is re-exported from auth/provider-env.ts, not redefined, so kernel and plist writer share one definition."
  - "The EventLoop is started only while the kill switch is NOT engaged."
  - "wa-c: registerProposedToolsAudit(dataDir, sink) is called immediately after the store opens and before any Wright settings read, with inTransaction -> store.inTransaction, transaction -> store.transaction, record -> appendEvent(store, kind, NO_REF, payload, now().toISOString())."
  - "wa-b: registerRoleUpgradeAudit(dataDir, sink) is registered right after the proposed-tools sink with the same inTransaction/transaction/record wiring over the open store."
  - "On stop the audit sinks are unregistered (proposed-tools, then role-upgrade) after the API info file is removed and before store.close(), so no sink outlives its store."
dependencies:
  - "kernel/src/agents/past-tool-lists.ts"
  - "kernel/src/agents/settings.ts"
  - "kernel/src/auth/provider-env.ts"
  - "kernel/src/brain/past-templates.ts"
  - "kernel/src/loop/internal.ts"
  - "kernel/src/loop/loop.ts"
  - "kernel/src/loop/types.ts"
  - "kernel/src/sessions/manager.ts"
  - "kernel/src/store/store.ts"
  - "kernel/src/api/server.ts"
behavioral_specs:
  - "startKernel(options, deps) composes store, auth, budget, sessions (reapOrphans), EventLoop with options.handlers ?? {}, API token, API server, then <dataDir>/api.json (mode 0600, no token); stop is in reverse."
  - "Wright settings reads inside an open store transaction (admission, meter) never upgrade the tool list; the next top-level read does."
  - "While the kernel runs, ensureMemoryFiles at a top-level call may replace an unedited past Wright role.md, audited as an event in this store."
incident_history:
  - {date: "2026-10-03T03:01:18Z", kind: self_heal_fix, summary: "self-heal fixed 2 issue(s) in kernel/src/kernel.ts", source: "2a862f5f-b84e-4eea-9b81-4865d87034c0"}
  - {date: "2026-11-28T10:56:00Z", kind: self_heal_fix, summary: "self-heal fixed 4 issue(s) in kernel/src/kernel.ts", source: "1d40aedd-2410-4d25-8d84-4158718a8402"}
provenance:
  derived_from: "26ccecdd033593b6081fbe98502fe43efb838707 (git diff origin/main...HEAD)"
  written_at: "2026-11-28T12:36:00Z"
  source: "eeb88145-d90d-416c-b0f9-96deb1a07526"
