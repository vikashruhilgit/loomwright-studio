# Integrations and AI providers: what goes where, and detection instead of text boxes

**Status:** approved by the owner on 2026-12-18 ("yes go ahead with all twelve") and being built: §7 item 1, kernel detection, is PR #529; item 2, the pickers, is PR #531; §9, Budget & audit, is PR #530 for its usage windows and in-use marking (§9.6 item 7's spend-limit card is not built yet); item 5's Loomwright part is loomwright#1241 (with the Grok usage report in loomwright#1242), and its Studio side is the AI routing tab: read it (D147) and save it, allow or remove a provider (D148), both in PR #534. Items 3, 4 and 6 are not built yet. Written 2026-12-18 from `origin/main` at `7852c9df`.
**Owner's ask (2026-12-18):** "On integrations, let's add more tools. Also add providers like Anthropic Claude, Grok, Codex/GPT, Gemini and more. We have that in settings; check what goes where. Also, Studio should be smart enough to know how many are available on our system and which models, instead of asking the user and making them fill a text box."
**Decision number:** D143 (the next free one; D135–D142 are claimed by open work). It is written into `docs/DECISIONS.md` only once the owner rules on §6.

Everything in §4 was run on this Mac on 2026-12-18. Detection was **presence only**: exit codes, file existence and variable names. No secret was read or printed, and `gh auth token` was not run.

---

## 1. What exists today

### Integrations (tools the crew uses)

| Integration | How it connects | Where it shows | Decision |
|---|---|---|---|
| GitHub | GitHub App (one click, manifest flow) **or** a pasted fine-grained token | Integrations › GitHub, plus a per-repo merge policy card | D36, D37, D39, D41 |
| Jira | Hosted MCP (Atlassian Rovo), OAuth 2.1 in the browser | Integrations › Jira (work account: stub only) | D38 |
| ClickUp | Hosted MCP, OAuth 2.1 | Integrations › ClickUp | D38 |
| Slack | Hosted MCP, one click through the owner's Wright app | Integrations › Slack | D75, D76, D134 |
| Telegram | The messaging gateway, for decisions only | Integrations › Telegram | D77, D85 |
| Crew grants | None, Read or Write for GitHub; per capability for MCP kinds | Team › Inspector › Connectors | D34, D38 |

The kernel's closed list is `CONNECTOR_KINDS = ["github", "jira", "clickup", "slack"]` (`kernel/src/integrations/types.ts:16`). There is **no generic "any MCP server" row**, though D12 names "any MCP" as a goal.

### AI providers (the brains that run sessions)

| Setting | Values today | Where | Decision |
|---|---|---|---|
| Studio's sessions (Wright, crew, Manager answers) | `api-key` (Keychain `loomwright-studio-api-key`), `subscription-token` (personal build only) | Settings › Auth provider, "Use for all sessions" + API key field | D42, D27, D29 |
| Loomwright runs and their lanes | `cli-login` (the Mac's own `claude` login, personal build only), or "Same as Studio's sessions" | Settings › Auth provider › Loomwright runs | D60 |
| Model per crew member | **free text** | Team › New crew member › Model; Inspector › Set › Value | D22, D34 |
| Effort per crew member | **free text** | the same two places | D34 |
| Model per playbook | set by asking Wright in chat (prefilled composer) | Playbooks › card | D4 |
| Bedrock, Vertex | not built ("later", D16) | — | D16 |
| Grok, Codex/GPT, Gemini, Cursor, Copilot, Ollama | **nothing in Studio** | — | — |

### Every place the owner types a value by hand (the complaint)

1. **Team › New crew member › Model** (`app/src/screens/team/NewCrewMember.tsx:221`): a model id, typed.
2. **Team › New crew member › Effort** (`:222`): `low`/`medium`/…, typed.
3. **Team › Inspector › Set › Value** (`app/src/screens/team/Inspector.tsx:388`): typed for `model`, `effort` and the limits (only `permission_mode` is a select).
4. **Team › New crew member › Workspaces** (`NewCrewMember.tsx:251`): absolute folders, one per line, typed, although Settings › Workspaces already holds the saved ones.
5. **Playbook run errors** say `model_unset: set "model" in <file>` (`kernel/src/playbooks/runs.ts:723`): this tells the owner to edit a kernel file.
6. **Settings › Auth provider › API key**: a paste. This one stays (a secret cannot be detected), but Studio can tell whether a key already exists elsewhere.
7. **Integrations › GitHub › Paste a token**: stays as the escape hatch; the GitHub App is already one click.
8. **Repo policy › "GitHub reviews needed"** (`RepoPolicyCard.tsx:440`): a number. This is policy, so it stays a field; it could be a stepper.

Limits (tokens per day, sessions at once, delegation depth) are numbers the owner sets as policy (D24, invariant 1). They stay fields; nothing can detect them.

---

## 2. What goes where

**Integrations = tools the crew uses.** **AI providers = brains that run sessions.** Two screens, one rule each:

- **Integrations** (sidebar, as today): GitHub, Slack, Jira, ClickUp, Telegram, then new tools (§5), then MCP servers found on this Mac.
- **AI providers** (Settings, replacing today's "Auth provider" block): every brain Studio can run on or detect, its status, its models, and the two choices that exist today: "Studio's sessions run on" and "Loomwright runs on".

A crew member's Model field and a playbook's model then become **pickers fed by AI providers**, so a model id is never typed.

### What can actually run where (checked on 2026-12-18, SDK 0.3.284, CLI 2.1.333, Loomwright 18.28.0)

| Brain | Studio's own sessions (Agent SDK) | Loomwright runs | Evidence |
|---|---|---|---|
| Anthropic API key | **Yes, built** (D42) | Yes ("Same as Studio's sessions") | live since D42 |
| Mac's `claude` login | personal build only | **Yes, built** (D60, `cli-login`) | `claude auth status` exit 0 |
| Anthropic on AWS Bedrock | **Supported by the SDK, not built** | Same as Studio's sessions | bundled CLI carries `CLAUDE_CODE_USE_BEDROCK`, `ANTHROPIC_BEDROCK_BASE_URL` |
| Anthropic on Google Vertex | **Supported by the SDK, not built** | Same | `CLAUDE_CODE_USE_VERTEX`, `ANTHROPIC_VERTEX_PROJECT_ID` |
| Anthropic on Microsoft Foundry | **Supported by the SDK, not built** | Same | `CLAUDE_CODE_USE_FOUNDRY`, `ANTHROPIC_FOUNDRY_*` |
| xAI Grok | **No.** The Agent SDK drives only Claude models. | **Yes, as a routed seat** (below) | Loomwright `provider-grok.sh`; `grok 1.0.97` on this Mac |
| OpenAI Codex / GPT | No | Yes, as a routed seat | `provider-codex.sh` |
| Google Gemini | No | Yes, as a routed seat | `provider-gemini.sh` |
| Cursor agent | No | Yes, as a routed seat | `provider-cursor.sh`; `cursor-agent 2026.11.22` on this Mac |
| GitHub Copilot | No | Yes, as a routed seat | `provider-copilot.sh` |
| Ollama / local models | No | No (Loomwright has no provider file) | not installed here |

**Loomwright already does the hard part.** Loomwright 18.28.0 ships provider routing (`docs/PROVIDER_ROUTING.md`): a **read seat** (a reviewer, the grader, the red team, the product owner…) or a **write seat** (the worker's, heal's and drain's edit step) can run on another vendor's CLI, under a per-repo grant the owner gives in user scope (`~/.claude/loomwright/egress.json`), with a sandbox, a git-tamper check and a fall-back to Claude. Its read-only `setup-providers.sh check` reports for each provider whether it is installed, logged in, usable headless and usable for write seats. So "Grok / Codex / Gemini in Studio" means: **Studio becomes the UI for Loomwright's provider routing**, consistent with the owner's "Studio is a UI for Loomwright" (2026-12-06). Studio does not run those CLIs itself.

The bundled CLI also carries `CLAUDE_CODE_USE_GATEWAY`, `CLAUDE_CODE_USE_MANTLE` and `CLAUDE_CODE_USE_ANTHROPIC_AWS` / `_GOOGLE_CLOUD`. **NEEDS VERIFICATION:** what each means; none is documented in what I read, so none is proposed.

---

## 3. Auto-detection design

One kernel module, `kernel/src/detect/`, answers `GET /detect` with what this Mac has. The app draws pickers and toggles from it. Detection **proposes; the owner picks** (invariant 1). Nothing is turned on because it was found.

### What it detects, and how

| Probe | Method (presence only) | Feeds |
|---|---|---|
| CLIs and versions | `command -v` then `<cli> --version`, for a fixed list: `claude`, `codex`, `gemini`, `grok`, `cursor-agent`, `copilot`, `ollama`, `gh`, `docker`, `aws`, `gcloud`, `az`, `git`, `node` | AI providers, Integrations |
| CLI logged in | The CLI's own status command, **exit code only**, output pattern-matched and never kept: `claude auth status`, `gh auth status`, and for routed providers Loomwright's own `setup-providers.sh check` | status dot |
| Credential exists | Keychain item **exists** (`security find-generic-password -s <item>` without `-w`); env var **name** set; file exists (`~/.aws/config`, `~/.config/gcloud/application_default_credentials.json`) | "ready" vs "needs a key" |
| Models | Claude: the SDK's `Query.supportedModels()` as planned; as built (probe 23), `initializationResult().models` from an idle session, which returns `value`, `displayName`, `description` and `supportedEffortLevels`. Routed CLIs: their own list command (`grok models`, `cursor-agent models`). Ollama: `ollama list`. | model and effort pickers |
| MCP servers configured elsewhere | **Names only** from `mcpServers` in `~/.claude.json` (and its per-project entries), Claude desktop's `claude_desktop_config.json`, `~/.cursor/mcp.json`, `~/.gemini/settings.json` | "Found on this Mac" in Integrations |
| Desktop apps | `/Applications/<App>.app` exists (Linear, Notion, Slack, Docker, Ollama, LM Studio) | a hint that a connector may be wanted |

### Rules

- **Never a value.** A probe returns `present`/`absent`/`logged_in`/`not_logged_in`/`unknown` and a version string. It never reads a key, token, env value or file body except the version line and the model list. Probes run with a stripped environment, like `cli-login`'s health check does today.
- **File presence is not a login.** On this Mac `~/.grok/auth.json` exists, yet `grok models` says "You are not authenticated." So "logged in" comes only from the CLI's own status, or Loomwright's probe, never from a file.
- **The kernel's PATH is not the owner's.** Under launchd the kernel's PATH holds only the folders of `gh`, `git`, `npm`, `node` and `claude` (`kernel/src/service/launchd.ts:11`). `grok` lives in `~/.grok/bin` and would not be found. Detection therefore resolves CLIs through the owner's login shell (`$SHELL -lc 'command -v <cli>'`) once per refresh. **Turning a routed provider on must also add its folder to the service PATH**, or a kernel-launched Loomwright run falls back to Claude with `provider_unavailable`. This is a real gap today, not only a detection detail.
- **Env vars from the shell.** The same applies to `XAI_API_KEY` and its kind: a variable set in `~/.zshrc` is not in the kernel's env. Detection reads only the names, through the login shell.
- **Cached, refreshed on demand.** Results are cached for 10 minutes and refreshed by a "Check again" button or when Settings opens. Each probe has a 20-second limit; a slow probe reads `unknown` and never blocks the page.
- **Loomwright owns its providers' verdicts.** Studio does not re-implement Loomwright's provider table. It runs `setup-providers.sh check` (which grades each provider) on the owner's click, because that check runs a short headless prompt on each logged-in provider and so spends a little usage. That needs Loomwright to declare the check as a report and the grant as a guarded action in `capabilities.json` (D32, D53). Today it does not: the contract names `resolve-routing.sh` and `lens-run.sh` only as scripts of other commands. This is a **Loomwright change first** ("LW: no third-party dependency"; "Studio is a UI for LW").

### "Other…" stays

Every picker ends with **Other…**, which opens the field that exists today, so a model the detector cannot list (a new release, a Bedrock inference profile) can still be set.

---

## 4. What this Mac has (probed 2026-12-18)

| Found | Version | Logged in / credential |
|---|---|---|
| `claude` | 2.1.333 | `claude auth status` exit 0 |
| `gh` | 2.102.0 | `gh auth status` exit 0 |
| `grok` | 1.0.97 | **not authenticated** (its own words), although `~/.grok/auth.json` exists |
| `cursor-agent` | 2026.11.22 | lists models (Codex 5.3, GPT-5.2, …), so its login works |
| `docker` | 29.4.2 | daemon not running |
| `aws` | 2.27.50 | `AWS_PROFILE` is set (name only) |
| `codex`, `gemini`, `ollama`, `gcloud`, `az`, `copilot` | not on PATH | `~/.codex/` and `~/.gemini/` folders exist (an old or app install) |
| Apps | ChatGPT, Claude, Cursor, Docker, Linear, Slack | — |
| MCP servers in local configs | none in `~/.claude.json`, Claude desktop, Cursor or Gemini | the owner's connectors are hosted, and Studio cannot read them |
| Env names set | `ANTHROPIC_BASE_URL`, `AWS_PROFILE` | `ANTHROPIC_BASE_URL` is likely set by the host app for this session. **NEEDS VERIFICATION** before any probe treats it as the owner's |

`aws` with `AWS_PROFILE` may be the owner's **work** AWS account. Bedrock must not be tested against an employer account (CLAUDE.md). Bedrock and Vertex are listed as "detected" until the owner names a personal account to test on.

---

## 5. Wireframes

Statuses are this Mac's (§4). Model names, counts and repo names are illustrative: the real ones come from detection.

### Settings › AI providers (replaces "Auth provider")

```
AI PROVIDERS                                                            [Check again]  checked 2 min ago
Studio's sessions run on   [ Anthropic API key ▾ ]   ● ready                         (restarts the kernel, D42)
Loomwright runs run on     [ This Mac's Claude login ▾ ]   ● logged in              (D60)

ANTHROPIC                                                                 runs Studio's sessions
 ● API key            Keychain item present         models: Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2   [Replace key]
 ● Claude login       claude 2.1.333 · logged in    personal build only
 ○ AWS Bedrock        aws 2.27.50 · profile set     not set up                                           [Set up…]
 ○ Google Vertex      gcloud not found              —
 ○ Microsoft Foundry  no credential found           —

OTHER AI CLIS                                                       Loomwright can route review and edit steps to these
 ◐ Grok               grok 1.0.97 · not logged in   "Run `grok login` in your terminal"            [Check with Loomwright]
 ● Cursor agent       2026.11.22 · logged in        12 models                                        [Check with Loomwright]
 ○ Codex              not installed                 —
 ○ Gemini             not installed                 —
 ○ Copilot            not installed                 —
 ○ Ollama (local)     not installed                 Loomwright can't route to it yet
```

### Project › Run settings › Routing (per repo, Loomwright's grants)

```
ROUTING · loomwright-studio                       every step runs on Claude unless you route it here
 Reviewers (drain, fallback, evaluate)   [ Claude ▾ ]   Grok · Cursor · Claude
 Red team                                [ Claude ▾ ]
 Edit steps (worker, heal fix)           [ Claude ▾ ]   needs a write grant: asks you once, naming what is sent
 If the provider is unavailable          (•) fall back to Claude   ( ) stop
```

### Team › New crew member › Model

```
Model    [ Sonnet 5.5 — fast, everyday work ▾ ]     Effort  [ high ▾ ]  (levels this model supports)
         … Opus 5.5 · Haiku 5.5 · Fable 5.2 · Other…
Workspaces  [x] ~/studio-work/loomwright-studio  [ ] ~/studio-work/sandbox  [Add folder…]
```

### Integrations

```
TOOLS                                    status                         
 GitHub        ● App · 3 repos           gh 2.102.0 logged in (not used: Studio connects its own App)
 Slack         ● connected
 Jira          ○ stub only (work)
 ClickUp       ○ not connected
 Linear        ○ not connected           Linear.app found                [Connect]      ← new, hosted MCP + OAuth (D38 pattern)
 Notion        ○ not connected                                           [Connect]      ← new
 Telegram      ● decisions
FOUND ON THIS MAC
 (no MCP servers in Claude, Cursor or Gemini configs)                   [Add an MCP server… ]
```

---

## 6. Decisions for the owner

Each has my recommendation first.

1. **Where providers live.** *Recommended:* Settings › AI providers replaces the "Auth provider" block, and Integrations keeps tools only. *Alternative:* one Integrations screen with two groups, Tools and AI providers.
2. **Anthropic on Bedrock, Vertex and Foundry.** *Recommended:* build them as auth providers, since the SDK supports them and D16 already planned them. Each would be live-tested only on a personal cloud account that the owner names. Until then they are "detected" only. *Alternative:* list only.
3. **Grok, Codex/GPT, Gemini, Cursor and Copilot.** *Recommended:* Studio becomes the UI for **Loomwright's own provider routing**, per repo, with Loomwright's grants and its fall-back to Claude. This needs a Loomwright PR first, which declares `setup-providers check` as a report and the routing and grant writes as guarded actions. *Not recommended now:* running those CLIs as **Studio crew** or as Wright. The safety kernel (per-role permission policy, the approval gate, budgets: invariant 3) is enforced through the Agent SDK's tool callbacks, and another vendor's CLI would bypass all of it. That would need its own decision and design.
4. **Ollama and local models.** *Recommended:* detect and list them, with "Loomwright can't route to it yet". Adding a `provider-ollama.sh` is a Loomwright item, if wanted. **NEEDS VERIFICATION:** whether Ollama's Anthropic-compatible endpoint (if this version has one) could serve the Agent SDK through `ANTHROPIC_BASE_URL`. I did not test it, and it is not supported by Anthropic.
5. **Model list source.** *Recommended:* the SDK's `supportedModels()` (which includes display names and effort levels), cached per auth provider. **NEEDS VERIFICATION:** whether it answers from an idle session without sending a prompt (no usage). Fallback: Anthropic's `GET /v1/models` with the stored key, read by the kernel only.
6. **New integrations, and in what order.** *Recommended:* Linear and Notion first (hosted MCP + OAuth, the D38 pattern; Linear.app is on this Mac), then a generic **Add an MCP server** (pick from servers found in local configs, or Other… for a URL), then Google (Calendar, Gmail, Drive). Each stays optional (invariant 5) and grants per tool (D38).
7. **The service PATH.** *Recommended:* turning a routed provider on adds that CLI's folder to the kernel's service PATH (at the next install, or rewriting the plist with the owner's yes), so kernel-launched runs can actually reach it.
8. **Old accounts on Budget & audit.** *Recommended:* fold the rows of an account not in use into one closed line (§9.1). *Alternative:* delete them from `cap_state` when the provider is switched away. That is a data deletion, so D71's check applies.
9. **API-key spend and its cap.** *Recommended:* show Studio's own count only, and say plainly that the organisation's spend needs an Admin key. *Alternative:* a field for an Admin key (`sk-ant-admin01-…`). It is an organisation-wide admin credential (the Admin API), far stronger than a session key. It would also need an organisation, which an individual Console account doesn't have.
10. **Pace forecast.** *Recommended:* show "at this pace" only from two real readings an hour or more apart, with both named, and nothing otherwise. That needs one new readings table. *Alternative:* no forecast, only "day N of 7".
11. **Grok usage.** *Recommended:* after the owner runs `grok login`, verify `grok usage --json` and show its plan figures. Until then the Grok panel shows only installed / logged in.
12. **Dock budget icons.** *Recommended:* three section anchors on one page, and merge the two dollar icons into one (§9.5). *Alternative:* keep four icons, each to its own anchor.

---

## 7. How it would be built (after the go-ahead)

Split by layer, each its own PR:

1. **Kernel detection** (`kernel/src/detect/`, `GET /detect`): CLIs, versions, logins (exit codes), credential presence, local MCP names, Claude models through `initializationResult().models` (planned as `supportedModels()`; see probe 23). Unit tests with stubbed probes; one probe recorded in `docs/evidence/`.
2. **Pickers instead of fields:** crew Model and Effort, Inspector Set, crew Workspaces from saved workspaces, and the playbook `model_unset` error becomes a picker card. Each keeps Other….
3. **Settings › AI providers** (decision 1), on D139's row pattern (#525).
4. **Bedrock / Vertex / Foundry auth providers** (decision 2): stub-tested; live-tested only on a personal account.
5. **Loomwright PR** (decision 3): `setup-providers check` as a declared report, `setup-routing apply` as guarded actions. Then **Studio Routing** in Run settings.
6. **New connectors** (decision 6), one PR each.

Steps 1 and 2 answer the "no text boxes" part on their own and need no new provider decision, so they can start first.

## 8. Open items (NEEDS VERIFICATION)

- `supportedModels()` without a prompt, and whether it differs per auth provider.
- What `CLAUDE_CODE_USE_GATEWAY`, `_MANTLE`, `_ANTHROPIC_AWS` and `_ANTHROPIC_GOOGLE_CLOUD` select.
- Whether `ANTHROPIC_BASE_URL` in this shell is the owner's or the host app's.
- `setup-providers.sh check` was **not run** here, because it sends a short prompt to each logged-in provider. Run it on the owner's click.
- Whether `grok login` / `cursor-agent` logins survive the isolated HOME that Loomwright's probe uses (it reports `not_logged_in_isolated (ok in your shell)` when they don't).

---

## 9. Budget & audit: a usage panel per provider (added 2026-12-18, owner request)

**The owner's words:** the Dock's icons all land on Budget & audit, "but that page isn't very informative. It should also give AI-provider-specific details", as Claude desktop's Settings › Usage does (used this week, the reset day, the pace, a per-model cap, credits), and the same for Grok.

**The rule this section keeps:** every figure is "available, from X", or the panel shows nothing for it. Studio never estimates a quota it can't read. It uses no claude.ai web endpoint and scrapes no app's private endpoint (invariant 6).

### 9.1 What is wrong on the page today (checked against the live `studio.db`, read-only)

`cap_state` on this Mac holds three rows:

| account | window | status | `utilization` column | `unified_windows_json` | resets | last read |
|---|---|---|---|---|---|---|
| `cli-login` | seven_day | allowed | **null** | `{"seven_day":{"utilization":0.54,…}}` | 21 Dec | 17 Dec |
| `subscription-token` | five_hour | allowed | null | `{"five_hour":{"utilization":0.02},"seven_day":{"utilization":0.38}}` | 29 Oct | 29 Oct |
| `subscription-token` | seven_day | allowed_warning | 0.89 | `{"seven_day":{"utilization":0.89}}` | 16 Nov | 16 Nov |

1. **"usage not reported" is a bug, not a missing figure.** The SDK's `rate_limit_event` puts a top-level `utilization` only once a warning threshold is passed. On every event it also sends `unifiedWindows`, with `utilization` per window, even when the status is "allowed". In 845 events across this Mac's Loomwright lane logs, all 845 carried it: 761 "allowed" and 84 "allowed_warning". The kernel already stores that field (`cap_state.unified_windows_json`, migration 006), but nothing reads it back, so the card shows "usage not reported" while the kernel holds **54% used**. The fix is to read the per-window figure from `unifiedWindows`. "Not reported" stays only when no event has arrived yet, and the panel then says so: "No reading yet: Studio learns this when one of its sessions runs."
2. **The duplicate `seven_day` and the stale rows are a dead account.** Both stale rows belong to `subscription-token`, the Keychain subscription token that was revoked on 18 Nov (D42). Only `cli-login` is in use. The page shows every account that ever had a row. The fix is to show only the accounts in use (Studio's provider and the runs' provider). An unused account's rows fold into one line, "Older readings: 2, from the subscription token (not in use)", which opens on a click and is never mixed into the live meters.
3. **Raw ids.** `seven_day` reads as "This week", `five_hour` as "5-hour session", `seven_day_opus` as "This week, Opus", `seven_day_sonnet` as "This week, Sonnet", `seven_day_overage_included` as "This week, extra usage included", and `overage` as "Extra usage". `cli-login` reads as "This Mac's Claude login", `api-key` as "Anthropic API key" and `subscription-token` as "Subscription token". A window id the app does not know is shown by its id with "(new kind)", never hidden.
4. **The Dock's "Weekly limit" tooltip** says "in use" or "at cap" from **every** account's rows, dead ones included, so a stale `rejected` row would read "at cap". It should read the in-use account's live window only: "Weekly limit · 54% · resets Mon 22:30".

### 9.2 Where each figure comes from (verified 2026-12-18)

**Claude on this Mac's login (`cli-login`)**

| Figure | Source | |
|---|---|---|
| % used, per window, and its reset | SDK `rate_limit_event` › `rate_limit_info.unifiedWindows.<window>.{utilization, resetsAt, status}` | **available** (845 of 845 events) |
| Windows: 5-hour, this week, and "extra usage included" | The keys of `unifiedWindows`. This Mac's events carried `seven_day` and `seven_day_overage_included`. | **available**, whichever appear |
| Per-model cap (Opus, Sonnet) | `rateLimitType` has `seven_day_opus` and `seven_day_sonnet` (SDK 0.3.284 types). None appeared in this Mac's events. | **show when sent**; otherwise nothing |
| Fable's own cap ("44%, at most 50% of the week") | Not in the SDK's types and not seen in any event | **not available**: show nothing |
| Warning threshold passed | `surpassedThreshold` | **available** |
| Extra usage (overage) | `overageStatus`, `overageDisabledReason` (here: `org_level_disabled`), `isUsingOverage` | **available**, as "Extra usage: off, set by your organisation" |
| Plan name | `claude auth status` › `subscriptionType` / `planTier` (keys checked, values not read here) | **available** |
| Login expiry | `claude auth status` › `loginExpiresAt` | **available** |
| Promotional credits in dollars, the 24-hour credit limit, "limit resets available" | in no SDK event and no CLI output | **not available**: show nothing |
| Freshness | A reading arrives only with a session's event. The kernel reads events from **its own sessions only**: `kernel/src/budget/cap.ts` is the only kernel file that handles `rate_limit_event`, fed by `CapTracker.observe` on each SDK message. Lane stream logs carry the same events but are not read for this. The owner's own Claude Code or desktop use moves the figure, and Studio sees the change at its next event. | every figure shows "read <time>" |

**Anthropic API key (`api-key`)**

| Figure | Source | |
|---|---|---|
| Tokens Studio used, per model, per day | Studio's own ledger (D26) | **available** (today's table) |
| ≈ dollars at API rates | Studio's ledger × the price table | **available, labelled an estimate** (D24); on the API key it is real spend (D42) |
| Per-minute rate limits | `anthropic-ratelimit-*` response headers: per-minute token buckets, not a quota. The SDK does not pass HTTP headers to Studio (NEEDS VERIFICATION on a debug stream). | **not shown**: not a quota, and not reachable |
| The organisation's monthly spend and its spend cap | Only through the Admin API (`/v1/organizations/cost_report`, `usage_report`), which needs an **Admin key** (`sk-ant-admin01-…`) for an organisation. "An individual Claude Console account can't create an Admin API key" (Anthropic's Usage and Cost API page, read 2026-12-18). | **not available** with the key Studio holds; see decision 9 |
| Spend cap reached | a 429 with `error.details.error_code: "enforced_spend_limit_reached"`, or a 400 "You have reached your specified API usage limits" | **available as an event**: a card naming it, with the month's reset (00:00 UTC on the 1st) |

**Grok (xAI)**

| Figure | Source | |
|---|---|---|
| Plan usage limit | `grok usage --json` ("Print your plan's usage limit"). Here it answered "can't show your plan's usage here yet. Run /usage inside grok instead": `grok` is not logged in, and the command "needs Grok's background service". | **NEEDS VERIFICATION** once the owner logs in; until then nothing |
| Tokens and cost of one session | `grok usage <session_id>` | **available** for Loomwright's routed Grok steps, once routing is on |
| xAI API usage on an `XAI_API_KEY` | not checked: no key is set here | **NEEDS VERIFICATION**; nothing until then |

**Cursor, Codex, Gemini, Copilot:** not checked for usage. Each gets a row only once its CLI's own usage or status command is verified to report one. Until then the row shows "installed · logged in", with no meter.

### 9.3 Pace and forecast

- **"Day N of 7"** is arithmetic on a figure Studio read: the window's `resetsAt` minus its length (7 days or 5 hours), against now. Shown only for windows whose length is known from their id.
- **"At this pace you'll run out <when>"** is a projection, not a quota. It comes from two readings of the same window at least an hour apart, and needs a small new readings history (one row per reading; `cap_state` keeps only the latest). It is shown only when it falls before the reset, worded "At the pace since <first reading>, this week runs out about <time>, before the <reset> reset", with both readings named on hover. With fewer than two readings the panel says "Not enough readings for a pace yet". This is decision 10.

### 9.4 Wireframe: Budget & audit

```
BUDGET & AUDIT                                                                         [7 days ▾]
┌ CLAUDE · this Mac's login · Ultra plan ─────────────────────────────── read 17 Dec 15:32 ┐
│ This week        ███████████░░░░░░░░░  54%   resets Mon 21 Dec 22:30 · day 4 of 7       │
│                  At this pace: lasts to the reset            (from 2 readings, 3 h apart) │
│ This week, extra usage included   ██████░░  31%                                            │
│ Extra usage      off · set by your organisation                                           │
│ Older readings (2) · subscription token, not in use ▸                                      │
└───────────────────────────────────────────────────────────────────────────────────────────┘
┌ ANTHROPIC API KEY · Studio's sessions ─────────────────────────────────────────────────────┐
│ Today 972,438 tokens · ≈ $2.63   This month ≈ $41.10   (Studio's own count, at API rates)  │
│ Organisation spend and cap: not available with this key  (About ▸ why)                     │
└───────────────────────────────────────────────────────────────────────────────────────────┘
┌ GROK · grok 1.0.97 ─ not logged in ─────────────────────────────────────────────────────────┐
│ Log in with `grok login` in your terminal to show its plan usage here.                     │
└───────────────────────────────────────────────────────────────────────────────────────────┘
TOKENS PER DAY  (today's table, unchanged)            BY AGENT  (unchanged)
```

The figures are illustrative; the statuses are this Mac's.

### 9.5 The Dock's four budget icons

| Icon | Tooltip today | What it is for | Proposed target |
|---|---|---|---|
| Layers | "Tokens today · N" | Studio's own token count today | `#/budget/tokens`: the tokens-per-day table |
| Calendar | "Weekly limit · in use / at cap" | the plan's weekly window | `#/budget/limits`: the in-use provider's panel; tooltip "Weekly limit · 54% · resets Mon" |
| Database | "API rates today · $" | ≈ dollars today at API rates | `#/budget/spend` |
| Bar chart | "API rates this month · $" | ≈ dollars this month at API rates | `#/budget/spend`, the same section |

*Recommended:* three anchors on the one page rather than three pages. Each icon scrolls to and focuses its own section. The two dollar icons merge into one, "≈ $ today · $ month", which frees a Dock slot. On `cli-login` the dollar figure is only an "at API rates" comparison, not spend (D24), so its tooltip says so.

### 9.6 How it would be built

7. **Kernel (no new decision needed):** read `unifiedWindows` per window into `GET /budget/usage`; mark each account `in_use`; add the `enforced_spend_limit_reached` card. Plain labels live in the app.
8. **App:** the provider panels, folding old accounts' rows, the Dock anchors and tooltip. Light and dark screenshots.
9. **Pace** (decision 10): a readings history table (one migration) and the forecast line.
10. **Grok usage** (decision 11): after the owner logs in to `grok` and `grok usage --json` is verified.

Items 7 and 8 fix the bugs in §9.1 and need no decision, so they can start with the go-ahead for §7's items 1 and 2.
