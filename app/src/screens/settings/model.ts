// Settings' view model (phase 7 item 08): the pure logic behind the screen built to
// `docs/design/mockups/gui-v2.html` (`settingsScreen`). Plain TypeScript: no React, no
// DOM, and no import that reaches a `.tsx` file, so the e2e project (`tsconfig.node.json`,
// no `jsx`) can import `SETTINGS_TEST_IDS` instead of copying it.
//
// `GET /settings` is read-only and never carries a secret (`SettingsResponse` in the
// contract), and the screen must not be the way one gets in: `parseSettings` builds the
// held view from the known fields only, field by field, so an extra field in a body (a
// token-shaped string, say) is never shown and never kept. Every string the kernel sent
// (the account, a path, a reason) is untrusted data (invariant 3): it passes through
// `printable` (the kernel's own escaping), nothing here builds markup, and the components
// render each value as a React text child.
//
// What lives here: the test ids, the held view and its parse, the health's words and
// tone, the token's life (365 days, as `TOKEN_LIFETIME_DAYS` in
// `kernel/src/auth/subscription-token.ts`), the band, the login item's honest note, the
// feed events that make the screen read again, and Threads' size-hint reader and words (`hintOf`, `hintWords`); wa-c's "Wright's tools" parse and words live in `./tool-policy.ts`.
import type { AppPreferences, SettingsResponse } from "../../api/contract";
import { printable } from "../approvals/printable";
import type { Reply } from "../schedules/model";
import { countText } from "../../components/format";
import { WRIGHT_TOOLS_TEST_IDS, type WrightToolsView, isRecord, wrightToolsOf } from "./tool-policy";
import { WORDS } from "../../platform/words";

/** The ids the unit tests and the e2e spec target. */
export const SETTINGS_TEST_IDS = {
  screen: "screen-settings",
  toolbar: "settings-toolbar",
  lastKnown: "settings-last-known",
  band: "settings-band",
  notice: "settings-notice",
  loading: "settings-loading",
  error: "settings-error",
  errorDetail: "settings-error-detail",
  retry: "settings-retry",
  unknown: "settings-unknown",
  auth: "settings-auth",
  provider: "settings-provider",
  account: "settings-account",
  health: "settings-health",
  healthNote: "settings-health-note",
  healthLastKnown: "settings-health-last-known",
  tokenCreated: "settings-token-created",
  tokenLife: "settings-token-life",
  renewSoon: "settings-renew-soon",
  token: "settings-token",
  commands: "settings-commands",
  step: "settings-step",
  command: "settings-command",
  copy: "settings-copy",
  copied: "settings-copied",
  kernel: "settings-kernel",
  dataDir: "settings-data-dir",
  reveal: "settings-reveal",
  revealNote: "settings-reveal-note",
  notifier: "settings-notifier",
  loomwright: "settings-loomwright",
  slackApp: "settings-slack-app",
  app: "settings-app",
  browser: "settings-browser",
  prefsUnavailable: "settings-prefs-unavailable",
  prefsError: "settings-prefs-error",
  login: "settings-login",
  loginNote: "settings-login-note",
  notSaved: "settings-not-saved",
  notifications: "settings-notifications",
  themeGroup: "settings-theme",
  themeSystem: "settings-theme-system",
  themeLight: "settings-theme-light",
  themeDark: "settings-theme-dark",
  talk: "settings-talk",
  talkNotYet: "settings-talk-not-yet",
  talkLoading: "settings-talk-loading",
  talkNote: "settings-talk-note",
  talkTone: "settings-talk-tone",
  talkFloating: "settings-talk-floating",
  talkLimits: "settings-talk-limits",
  talkPhrases: "settings-talk-phrases",
  talkPhraseEdit: "settings-talk-phrase-edit",
  voiceApproval: "settings-voice-approval",
  voiceApprovalLoading: "settings-voice-approval-loading",
  voiceApprovalToggle: "settings-voice-approval-toggle",
  phrase: "settings-phrase",
  microphone: "settings-microphone",
  microphoneNote: "settings-microphone-note",
  look: "settings-look",
  lookNote: "settings-look-note",
  row: "settings-row",
  threads: "settings-threads",
  threadsLoading: "settings-threads-loading",
  threadsEmpty: "settings-threads-empty",
  threadsError: "settings-threads-error",
  threadsRow: "settings-threads-row",
  threadsHint: "settings-threads-hint",
  threadsFile: "settings-threads-file",
  threadsNote: "settings-threads-note",
  threadsSample: "settings-threads-sample",
  choice: "settings-choice",
  choiceRow: "settings-choice-row",
  choiceUse: "settings-choice-use",
  choiceInUse: "settings-choice-in-use",
  choiceOverridden: "settings-choice-overridden",
  choiceNote: "settings-choice-note",
  choicePending: "settings-choice-pending",
  choiceKeep: "settings-choice-keep",
  apiKey: "settings-api-key",
  apiKeyInput: "settings-api-key-input",
  apiKeySave: "settings-api-key-save",
  apiKeyNote: "settings-api-key-note",
  ai: "settings-ai",
  aiChecked: "settings-ai-checked",
  aiCheck: "settings-ai-check",
  aiFailed: "settings-ai-failed",
  aiLooking: "settings-ai-looking",
  aiRow: "settings-ai-row",
  aiState: "settings-ai-state",
  aiPaidBy: "settings-ai-paid-by",
  aiAbsent: "settings-ai-absent",
  aiDetails: "settings-ai-details",
  aiPay: "settings-ai-pay",
  aiPayRow: "settings-ai-pay-row",
  aiPayChange: "settings-ai-pay-change",
  aiUseGrok: "settings-ai-use-grok",
  aiGrokPath: "settings-ai-grok-path",
  aiProjects: "settings-ai-projects",
  aiProject: "settings-ai-project",
  aiCommand: "settings-ai-command",
  ...WRIGHT_TOOLS_TEST_IDS,
} as const;

/** The Keychain item the subscription token is kept in (`SUBSCRIPTION_KEYCHAIN_SERVICE` in the kernel). A name, never a value. */
export const KEYCHAIN_ITEM = "loomwright-studio-oauth";

/** The Keychain item the API key is kept in (`API_KEY_KEYCHAIN_SERVICE` in the kernel). A name, never a value. */
export const API_KEY_KEYCHAIN_ITEM = "loomwright-studio-api-key";

/** The kernel's API-key provider id (`API_KEY_PROVIDER_ID`). */
export const API_KEY_PROVIDER = "api-key";

/** How long a subscription token lives, in days (`TOKEN_LIFETIME_DAYS` in the kernel). */
export const TOKEN_LIFETIME_DAYS = 365;

const DAY_MS = 86_400_000;

// ---- The held view ------------------------------------------------------------------------------------

/** The provider's health as the screen holds it: the contract's six states, or a word this build does not know, kept as inert text. */
export type HealthState =
  | { readonly status: "ok" }
  | { readonly status: "missing" }
  | { readonly status: "invalid_shape" }
  | { readonly status: "expiring"; readonly days: number }
  /** The server refused this credential (a session on it ended `failed:auth`); `at` is when, `null` when not a readable time. */
  | { readonly status: "rejected"; readonly at: string | null }
  | { readonly status: "error"; readonly reason: string }
  | { readonly status: "unknown"; readonly word: string };

/** What the screen holds of `GET /settings`: the contract's known fields and nothing else, every string already inert. */
export interface SettingsView {
  readonly provider: {
    readonly id: string;
    readonly account: string | null;
    readonly health: HealthState;
    readonly tokenCreatedAt: string | null;
  };
  /** D42: every provider the build has, the in-use one first. Empty from an older kernel. */
  readonly providers: readonly { readonly id: string; readonly account: string | null; readonly health: HealthState; readonly inUse: boolean }[];
  /** D42: what picked the in-use provider; `flag` and `env` override the owner's choice. `null` when unknown. */
  readonly providerSource: "flag" | "env" | "choice" | "default" | null;
  /** 23u: a recorded choice that applies at the next kernel start (its restart was deferred); `null` when none. */
  readonly pendingProvider: string | null;
  /** lq8 (D60): the provider Loomwright's runs use (`null`: Studio's session provider) and the recorded choice; `null` from an older kernel. */
  readonly runsProvider?: { readonly inUse: string | null; readonly chosen: string | null } | null;
  readonly dataDir: string;
  /** `terminal-notifier`, `osascript` or `none`; a word this build does not know is kept as inert text. */
  readonly notifier: string;
  /** D313: whether Studio may show pop-ups; `null` from an older kernel. */
  readonly notificationsOn?: boolean | null;
  readonly loomwright: { readonly ok: true; readonly installPath: string } | { readonly ok: false; readonly reason: string };
  readonly wrightTools?: WrightToolsView | null; // wa-c: `parseSettings` sets it, `null` for absent, null or malformed
  /** D134: whether this build carries the Slack app; `null` from an older kernel (or a malformed `build`). */
  readonly slackApp?: boolean | null;
}

/** Kernel text as inert, single-line text. */
export function safe(text: string): string {
  return printable(text);
}

/** Whether `value` is a plain JSON object (not null, not an array); defined in `./tool-policy.ts`, which cannot import this module. */
export { isRecord } from "./tool-policy";

function healthOf(raw: unknown): HealthState | undefined {
  if (!isRecord(raw) || typeof raw.status !== "string") return undefined;
  switch (raw.status) {
    case "ok":
    case "missing":
    case "invalid_shape":
      return { status: raw.status };
    case "expiring":
      return typeof raw.days === "number" && Number.isFinite(raw.days) ? { status: "expiring", days: Math.trunc(raw.days) } : undefined;
    case "rejected":
      return { status: "rejected", at: typeof raw.at === "string" && Number.isFinite(Date.parse(raw.at)) ? raw.at : null };
    case "error":
      return { status: "error", reason: typeof raw.reason === "string" ? safe(raw.reason) : "unknown" };
    default:
      return { status: "unknown", word: safe(raw.status) };
  }
}

/** D42's provider list, field by field: an entry that is not the contract's shape is left out. */
function providersOf(raw: unknown): SettingsView["providers"] {
  if (!Array.isArray(raw)) return [];
  const out: SettingsView["providers"][number][] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.in_use !== "boolean") continue;
    const health = healthOf(entry.health);
    if (health === undefined) continue;
    const account = typeof entry.account === "string" ? safe(entry.account) : null;
    out.push({ id: safe(entry.id), account, health, inUse: entry.in_use });
  }
  return out;
}

function sourceOf(raw: unknown): SettingsView["providerSource"] {
  return raw === "flag" || raw === "env" || raw === "choice" || raw === "default" ? raw : null;
}

/** The words for a provider id in the choice list; an id this build does not know is shown as it is. */
export function providerName(id: string): string {
  if (id === API_KEY_PROVIDER) return "Anthropic API key";
  if (id === SUBSCRIPTION_PROVIDER) return "Claude subscription token";
  // Invariant 7: never "Claude Code" in Studio's own UI.
  if (id === CLI_LOGIN_PROVIDER) return `Claude login on this ${WORDS.computer}`;
  return id;
}

/** Whether a provider's credential is usable, so switching to it would not fail every session. */
export function providerReady(health: HealthState): boolean {
  return health.status === "ok" || health.status === "expiring";
}

/**
 * The view of a `GET /settings` body, built field by field; `undefined` when the body is not the shape the
 * contract declares (so the screen says it could not understand the answer, never throws on it).
 */
export function parseSettings(body: unknown): SettingsView | undefined {
  if (!isRecord(body) || !isRecord(body.provider) || !isRecord(body.loomwright)) return undefined;
  const { provider, loomwright } = body;
  const health = healthOf(provider.health);
  if (typeof provider.id !== "string" || health === undefined || typeof body.data_dir !== "string") return undefined;
  if (provider.account !== null && typeof provider.account !== "string") return undefined;
  const created = provider.token_created_at;
  return {
    provider: {
      id: safe(provider.id),
      account: provider.account === null ? null : safe(provider.account as string),
      health,
      tokenCreatedAt: typeof created === "string" ? created : null,
    },
    providers: providersOf(body.providers),
    providerSource: sourceOf(body.provider_source),
    pendingProvider: typeof body.pending_provider === "string" ? safe(body.pending_provider) : null,
    runsProvider: runsProviderOf(body.runs_provider),
    dataDir: safe(body.data_dir),
    notifier: typeof body.notifier === "string" ? safe(body.notifier) : "none",
    notificationsOn: typeof body.notifications_on === "boolean" ? body.notifications_on : null,
    loomwright:
      loomwright.status === "ok" && typeof loomwright.install_path === "string"
        ? { ok: true, installPath: safe(loomwright.install_path) }
        : { ok: false, reason: typeof loomwright.reason === "string" ? safe(loomwright.reason) : "unknown" },
    wrightTools: wrightToolsOf(body.wright_tools),
    slackApp: isRecord(body.build) && typeof body.build.slack_app === "boolean" ? body.build.slack_app : null,
  };
}

/** A `GET /settings` reply with its body turned into the view; a body that is not the contract's shape is a `failed` reply. */
export function viewReply(reply: Reply<SettingsResponse>): Reply<SettingsView> {
  if (reply.kind !== "ok") return reply;
  const view = parseSettings(reply.body);
  return view === undefined ? { kind: "refused", status: reply.status, error: "invalid_response", message: undefined, body: { error: "invalid_response" } } : { kind: "ok", status: reply.status, body: view };
}

// ---- The account ------------------------------------------------------------------------------------

/** The provider the mockup's "personal subscription" wording belongs to (`subscription-token` in the kernel). */
const SUBSCRIPTION_PROVIDER = "subscription-token";
/** lq8 (D60): the personal-build run provider: the Mac's own CLI login, used by Loomwright's runs and lanes. */
export const CLI_LOGIN_PROVIDER = "cli-login";

/** lq8 (D60): `runs_provider` as read: what Loomwright's runs use now and the recorded choice; `null` when absent or malformed. */
export function runsProviderOf(raw: unknown): SettingsView["runsProvider"] {
  if (!isRecord(raw)) return null;
  const one = (v: unknown): string | null | undefined => (v === null ? null : typeof v === "string" ? safe(v) : undefined);
  const inUse = one(raw.in_use);
  const chosen = one(raw.chosen);
  return inUse === undefined || chosen === undefined ? null : { inUse, chosen };
}

/**
 * The Account row's words. The kernel answers `account` as the provider's id when no label is recorded
 * (`kernel/src/auth/subscription-token.ts`), so an account that is null, empty or equal to the id is no label:
 * the subscription provider reads "personal subscription" (the mockup's wording), any other "none recorded".
 * A recorded label is returned unchanged.
 */
export function accountLabel(provider: Pick<SettingsView["provider"], "id" | "account">): string {
  const { id, account } = provider;
  if (account !== null && account !== "" && account !== id) return account;
  return id === SUBSCRIPTION_PROVIDER ? "personal subscription" : "none recorded";
}

// ---- Health -----------------------------------------------------------------------------------------

export type Tone = "ok" | "attention" | "danger" | "neutral";

export interface HealthView {
  /** The word beside the dot (`ok`, `missing`, `expiring`, `invalid_shape`, `error`). */
  readonly label: string;
  readonly tone: Tone;
  /** What the mockup says in caption beside it, or `undefined`. */
  readonly note: string | undefined;
}

export function daysLeftText(days: number): string {
  if (days < 0) return "expired";
  return days === 1 ? "1 day left" : `${days} days left`;
}

/** The dot's tone, the word and the caption beside it. Colour is never the only signal: the word is always there. */
export function healthView(health: HealthState): HealthView {
  switch (health.status) {
    case "ok":
      return { label: "ok", tone: "ok", note: undefined };
    case "missing":
      return { label: "missing", tone: "danger", note: `no token in the ${WORDS.keyStore} item` };
    case "expiring":
      return { label: "expiring", tone: "attention", note: daysLeftText(health.days) };
    case "invalid_shape":
      return { label: "invalid_shape", tone: "danger", note: `the ${WORDS.keyStore} item does not hold a whole token` };
    case "rejected":
      return { label: "rejected", tone: "danger", note: "the server refused this credential" };
    case "error":
      return { label: "error", tone: "danger", note: health.reason };
    default:
      return { label: health.word, tone: "neutral", note: undefined };
  }
}

/**
 * The Health row while the kernel is unreachable and the screen holds a last view: the last word and its caption stay,
 * but the tone is neutral for every state, because a held "ok" (or "expiring", or "missing") is only what was true when
 * the kernel last answered. Live (`offline` false) it is `healthView` unchanged.
 */
export function healthViewOf(health: HealthState, offline: boolean): HealthView {
  const view = healthView(health);
  return offline ? { ...view, tone: "neutral" } : view;
}

// ---- The token's life -------------------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** `4 May 2026`, in the owner's local day; `undefined` for an instant that is not a date. */
export function dateLabel(instant: string | Date): string | undefined {
  const at = typeof instant === "string" ? new Date(instant) : instant;
  if (!Number.isFinite(at.getTime())) return undefined;
  return `${at.getDate()} ${MONTHS[at.getMonth()]} ${at.getFullYear()}`;
}

/** `19 Nov 2026, 08:54`, in the owner's local time; `undefined` for an instant that is not a date. */
export function dateTimeLabel(instant: string): string | undefined {
  const at = new Date(instant);
  const day = dateLabel(at);
  if (day === undefined) return undefined;
  return `${day}, ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

export interface TokenLife {
  /** The creation day, `4 May 2026`. */
  readonly created: string;
  /** The day the token ends, `created` plus 365 days. */
  readonly ends: string;
  /** Whole days left, floored as the kernel does; negative once the token is past its end. */
  readonly daysLeft: number;
  /** `365 days · 186 days left · ends 4 May 2027`. */
  readonly text: string;
}

/** The token's life from its creation instant, or `undefined` when the instant is not a date. */
export function tokenLife(createdAt: string, now: Date): TokenLife | undefined {
  const created = new Date(createdAt);
  const made = dateLabel(created);
  if (made === undefined || !Number.isFinite(now.getTime())) return undefined;
  const end = new Date(created.getTime() + TOKEN_LIFETIME_DAYS * DAY_MS);
  const ends = dateLabel(end) as string;
  const daysLeft = Math.floor((end.getTime() - now.getTime()) / DAY_MS);
  return { created: made, ends, daysLeft, text: `${TOKEN_LIFETIME_DAYS} days · ${daysLeftText(daysLeft)} · ${daysLeft < 0 ? "ended" : "ends"} ${ends}` };
}

// ---- The band, and the terminal commands' heading -------------------------------------------------------

export interface BandView {
  readonly tone: "attention" | "danger";
  /** `status` for a band that asks for attention, `alert` for one that says something is broken now. */
  readonly role: "status" | "alert";
  readonly text: string;
}

/** The band above the sections: the mockup's attention band for `expiring` and danger band for `missing`; also the same for a token that is not whole. */
export function bandOf(view: SettingsView, now: Date): BandView | undefined {
  const { health, tokenCreatedAt } = view.provider;
  if (health.status === "expiring") {
    const ends = tokenCreatedAt === null ? undefined : tokenLife(tokenCreatedAt, now)?.ends;
    const when = health.days < 0 ? "has expired" : `expires in ${health.days} ${health.days === 1 ? "day" : "days"}${ends === undefined ? "" : `, on ${ends}`}`;
    return { tone: "attention", role: "status", text: `The subscription token ${when}. Create a new one with the commands below, or sessions stop with failed:auth.` };
  }
  if (health.status === "missing") return { tone: "danger", role: "alert", text: `There is no token in the ${WORDS.keyStore}. Without one the crew can't start sessions.` };
  if (health.status === "rejected") {
    const what = view.provider.id === API_KEY_PROVIDER ? "API key" : "subscription token";
    const when = health.at === null ? undefined : dateTimeLabel(health.at);
    const how = view.provider.id === API_KEY_PROVIDER ? "Save a new key below." : "Create a new one with the commands below.";
    return { tone: "danger", role: "alert", text: `Anthropic refused the ${what}${when === undefined ? "" : ` on ${when}`}, so sessions on it end with failed:auth. ${how}` };
  }
  if (health.status === "invalid_shape") return { tone: "danger", role: "alert", text: `The ${WORDS.keyStore} item does not hold a whole token. Without one the crew can't start sessions. Replace it with the commands below.` };
  return undefined;
}

/** The terminal commands' section heading: set up when there is no token, change otherwise. */
export function commandsHeading(health: HealthState): string {
  return health.status === "missing" ? "Set it up in your terminal" : "Change it in your terminal";
}

/** Whether a token exists in the Keychain, so the creation date and life rows apply. */
export function hasToken(health: HealthState): boolean {
  return health.status !== "missing" && health.status !== "invalid_shape";
}

// ---- The app's own preferences ----------------------------------------------------------------------------

/**
 * What to say under "Launch at login" when the OS did not simply do what was asked: the OS's own `status`
 * (macOS 13+) when it needs the owner's approval or cannot find the item, or a refusal (`refused`: the toggle
 * was asked to change and the OS read-back says it did not). `undefined` when there is nothing to add.
 */
export function loginNote(launchAtLogin: AppPreferences["launchAtLogin"], refused: boolean): string | undefined {
  if (launchAtLogin.status === "requires-approval") return `Needs your approval: allow Loomwright Studio in ${WORDS.settingsApp}, ${WORDS.loginItems}.`;
  if (launchAtLogin.status === "not-found") return `${WORDS.system} can't find this app's login item. An app that moved or was not installed can cause this.`;
  if (refused) return `${WORDS.system} did not change it. Check ${WORDS.settingsApp}, ${WORDS.loginItems}.`;
  return undefined;
}

export const LOGIN_DESCRIPTION = `Open Studio when you log in to this ${WORDS.computer}.`;
/** Under the switch, on or off (D313). */
export const NOTIFICATIONS_DESCRIPTION = "Off: Studio shows no pop-ups. What needs you still waits here, with its marks.";

/** What the Theme row says under its title for the theme in force. */
const THEME_DESCRIPTIONS: Readonly<Record<AppPreferences["theme"], string>> = {
  system: `System follows your ${WORDS.computer}.`,
  light: `Always light, whatever your ${WORDS.computer} uses.`,
  dark: `Always dark, whatever your ${WORDS.computer} uses.`,
};

/** The Theme row's help text for the pressed theme; the System text while the preferences have not answered. */
export function themeDescription(theme: AppPreferences["theme"] | undefined): string {
  return THEME_DESCRIPTIONS[theme ?? "system"];
}

export const NOTIFIER_CAPTION = "terminal-notifier if installed, else osascript, else none";

// ---- Threads: each agent's size hint (phase 8 item 17c) -----------------------------------------------------

/**
 * The size hint in a record that carries `thread_summarize_hint_tokens`: an agent's `settings.content` from
 * `GET /agents/:id` (its `config/agents/<id>.json` as read), or Wright's `GET /threads/wright` body, which carries the
 * kernel's own reading under the same name (Wright has no detail route: `GET /agents/wright` is `409 reserved`).
 * Only a positive safe integer is a hint, as the kernel's schema has it (`limit` in `kernel/src/agents/settings.ts`);
 * anything else (absent, null, 0, negative, fractional, a string, a non-record) is "not set". Pure; never throws.
 */
export function hintOf(content: unknown): number | undefined {
  if (!isRecord(content)) return undefined;
  let value: unknown;
  try {
    value = content.thread_summarize_hint_tokens;
  } catch {
    // A getter or proxy that throws (never in a JSON body, but the reader promises not to throw): not set.
    return undefined;
  }
  return hintValue(value);
}

/**
 * The one rule for a size hint's value, shared by Settings → Threads (`hintOf`) and Chat (`hintFromThreads` in
 * `../chat/continuity.ts`) so the two never disagree about whether a hint is set: only a positive safe integer, as the
 * kernel's schema has it (`limit` in `kernel/src/agents/settings.ts`); anything else is "not set". Pure; never throws.
 */
export function hintValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** The file the owner edits to set an agent's size hint, relative to the kernel's data folder. The id is kernel text, made inert. */
export function hintFile(agentId: string): string {
  return `config/agents/${safe(agentId)}.json`;
}

/** What one agent's row says about its size hint. */
export interface HintWords {
  /** `40,000 tokens · set by you`, or `Not set: Summarize is never highlighted.` */
  readonly value: string;
  /** `40,000 tokens` when set (the row draws "set by you" beside it as the mockup's badge); else `undefined`. */
  readonly tokens: string | undefined;
  /** Whether a value is set (the row then names the file it is set in). */
  readonly set: boolean;
  /** An attention note, when the value the file holds does not apply; else `undefined`. */
  readonly note: string | undefined;
}

export const HINT_NOT_SET = "Not set: Summarize is never highlighted.";
/** Who set a hint: always the owner, by editing the file (D34). */
export const HINT_SET_BY = "set by you";

/**
 * The row's words for a hint read from an agent's file. `refused` is the kernel's refusal of that file
 * (`settings.error` of `GET /agents/:id`), or `undefined`: a refused file applies nothing (`threadSummarizeHintTokens`
 * in the kernel), except `model_unset`, whose hint the kernel still reads, so a set hint in a refused file is said not
 * to apply. Tokens only, never dollars (D24).
 */
export function hintWords(hint: number | undefined, refused?: { readonly error: string; readonly message: string }): HintWords {
  if (hint === undefined) return { value: HINT_NOT_SET, tokens: undefined, set: false, note: undefined };
  const tokens = `${countText(hint)} tokens`;
  const value = `${tokens} · ${HINT_SET_BY}`;
  if (refused === undefined || refused.error === "model_unset") return { value, tokens, set: true, note: undefined };
  return { value, tokens, set: true, note: `Not applied: the kernel refuses this file (${safe(refused.message)}), so Summarize is never highlighted.` };
}

// ---- Live: the feed's events that make the screen read again ----------------------------------------------

/**
 * The kinds that change what the screen shows: a provider's or the Loomwright adapter's state moved. A grep of
 * `kernel/src` on 2026-10-30 finds no event the kernel appends whose kind starts `auth_` or `loomwright_`; the
 * auth signals on the feed are `notify` events whose payload `reason` starts `auth_` (`auth_token_expiring` from
 * `kernel/src/auth/notify.ts`, `auth_failed` from `kernel/src/sessions/manager.ts`). Both are followed, so a
 * kernel that later names its own `auth_*` or `loomwright_*` kind needs no change here.
 */
export const SETTINGS_KIND_PREFIXES: readonly string[] = ["auth_", "loomwright_"];

/** Whether `event` is one the screen reads again for. */
export function isSettingsEvent(event: { readonly kind: string; readonly payload?: unknown }): boolean {
  if (SETTINGS_KIND_PREFIXES.some((prefix) => event.kind.startsWith(prefix))) return true;
  if (event.kind === "notifications_set") return true;
  if (event.kind !== "notify" || !isRecord(event.payload)) return false;
  const reason = event.payload.reason;
  return typeof reason === "string" && SETTINGS_KIND_PREFIXES.some((prefix) => reason.startsWith(prefix));
}

/** The id of the newest event in the feed that makes the screen read again, 0 when none. */
export function newestSettingsEventId(eventLog: readonly { readonly id: number; readonly kind: string; readonly payload?: unknown }[]): number {
  for (let i = eventLog.length - 1; i >= 0; i -= 1) {
    const e = eventLog[i];
    if (e !== undefined && isSettingsEvent(e)) return e.id;
  }
  return 0;
}
