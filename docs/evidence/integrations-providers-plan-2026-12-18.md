# Integrations and AI providers: what goes where, and detection instead of text boxes

**Status:** plan for the owner, not built. Written 2026-12-18 from `origin/main` at `7852c9df`.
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
| Models | Claude: the SDK's `Query.supportedModels()`, which returns `value`, `displayName`, `description` and `supportedEffortLevels`. Routed CLIs: their own list command (`grok models`, `cursor-agent models`). Ollama: `ollama list`. | model and effort pickers |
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

---

## 7. How it would be built (after the go-ahead)

Split by layer, each its own PR:

1. **Kernel detection** (`kernel/src/detect/`, `GET /detect`): CLIs, versions, logins (exit codes), credential presence, local MCP names, Claude models through `supportedModels()`. Unit tests with stubbed probes; one probe recorded in `docs/evidence/`.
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
