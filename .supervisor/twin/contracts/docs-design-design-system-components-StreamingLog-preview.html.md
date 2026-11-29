SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: docs/design/design-system/components/StreamingLog/preview.html
  invariants:
    - "The preview card reads only tokens defined in docs/design/tokens.json (e.g. --ground, --surface, --surface-sunken, --hairline, --ink, --ink-tertiary, --working, --radius-md, --font-sans); it must not reference a removed token such as --duration-pulse."
    - "The header `.dot` is a still stand-in for the StatusDot slot (`background:var(--working)`, no animation); the animated two-ring working mark is owned by the StatusDot component card, not by StreamingLog."
    - "The file starts with the `@dsCard group=\"Code\" ...` header comment that registers it as a design-system card."
  dependencies:
    - design-tokens
    - docs/design/tokens.json
    - docs/design/design-system/components/StatusDot/README.md
    - docs/design/design-system/components/StreamingLog/README.md
  behavioral_specs:
    - "Renders a running session's output with tool calls, pinned to the bottom, in a 268px-high log panel with a header bar (dot, bold label, tabular-numeric meta, right-aligned controls)."
    - "The header dot does not animate, so no prefers-reduced-motion override or @keyframes rule is needed in this card."
  provenance:
    derived_from: "7135078c (git diff origin/main...HEAD)"
    written_at: "2026-11-29T02:10:00Z"
    source: "96d468ae-db09-4941-a02e-6e4e32bbf7b3"
