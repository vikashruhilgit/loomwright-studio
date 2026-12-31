// The playbooks feature's per-item runs (phase 6 item 05): what `./runs.ts`
// does with a playbook message that carries a polled `item`. Each such
// message is its own run: the run row records `item_ref` / `item_revision`,
// the owner's dedupe key may name `item.id` / `item.revision` (the kernel
// never adds them: invariant 1), a skip appends one `poll_item_skipped`
// event, the item reaches the prompt only wrapped as untrusted data
// (invariant 3), and a GitHub item whose agent lacks the grant or a usable
// connector parks the run `needs_github` with one notification per outage.
//
// The payload contract (item 04 queues it): `item` is `{ref, revision,
// title?, url?, updated_at?, text?, author?, kind?, pr?, status?}` (`SourceItem`
// with the display fields optional; `text`, `author`, `kind` and `pr` are the
// issue and comment sources', `text` and `status` the ticket sources'). `ref`
// matches one of `ITEM_REFS` (at most 512
// characters): it becomes the wrapper's source, which the frame prints raw
// outside the wrapper, so a ref that could carry words is refused, never
// wrapped. Every author-controlled field (`title`, `text`, `author`, `status`)
// is shown inside that one wrapper, and nowhere else. A Jira or ClickUp item is
// not a GitHub item (`isGithubItem`), so it never parks `needs_github`. A crew
// member's ticket item parks `needs_tracker` instead when the member lacks
// that tracker's read grant (phase 8 item 22e: the dry run's rule,
// `pollGrantGaps` in `./fit.ts`), with one notification per outage.
//
// Called only from `./runs.ts`, inside its work steps, so a redelivery
// replays the stored decision and writes no second row, event or
// notification. The `studio` CLI loads `./runs.ts`, so this module imports at
// runtime only `../agents/registry.js`, `../agents/settings.js`,
// `../brain/context.js`, `../brain/memory.js` (`cutChars`),
// `../features/catalogue.js` (`CONNECTOR_LABELS`), `../loop/internal.js`,
// `../notifications/record.js` and `./fit.js` (CLI-safe: the CLI already
// loads it through `./enable.ts`); never the Agent SDK, the session manager
// or `kernel.ts`.
import { getAgent } from "../agents/registry.js";
import { agentSettingsPath, readAgentSettings } from "../agents/settings.js";
import { wrapUntrusted } from "../brain/context.js";
import { cutChars } from "../brain/memory.js";
import { CONNECTOR_LABELS } from "../features/catalogue.js";
import type { HeldConnectors } from "../features/catalogue.js";
import type { SourceItem } from "../integrations/types.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { pollGrantGaps } from "./fit.js";
import type { PlaybookRow } from "./store.js";

// ---- The payload's item ----------------------------------------------------------

/** The item an item-carrying playbook message is about: `SourceItem` with the display fields optional. */
export type RunItem = Pick<SourceItem, "ref" | "revision"> & Partial<Pick<SourceItem, "title" | "url" | "updated_at" | "text" | "old_text" | "author" | "kind" | "pr" | "status">>;

/**
 * A GitHub item's ref: `github:<owner>/<repo>#<n>` (a pull request or an
 * issue), or `github:<owner>/<repo>#<pr>:<kind>:<comment id>` for a PR comment,
 * where `<kind>` is `issue_comment`, `review_comment` or `review` (three GitHub
 * id spaces, so the kind is part of the ref). The only shapes a ref may have.
 */
export const GITHUB_ITEM_REF = /^github:[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+#[1-9][0-9]{0,9}(?::(?:issue_comment|review_comment|review):[1-9][0-9]{0,18})?$/;

/**
 * A Jira item's ref (phase 8 item 07): `jira:<site>/<KEY>`, for example
 * `jira:acme.atlassian.net/PROJ-12`. The site is an Atlassian cloud site as a
 * `jira.issues` poll names it (lower-case), the key a Jira issue key. A key
 * with no site (`jira:ABC-1`) is not a ref.
 */
export const JIRA_ITEM_REF = /^jira:[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net\/[A-Z][A-Z0-9_]{0,99}-[1-9][0-9]{0,9}$/;

/** A ClickUp item's ref (phase 8 item 07): `clickup:<task id>`, the id in ClickUp's own characters. */
export const CLICKUP_ITEM_REF = /^clickup:[A-Za-z0-9_-]{1,100}$/;

/** A web page's ref (D324): `page:<host>/<hash of its address>`. The host is the owner's own choice; nothing of the page is in it. */
export const PAGE_ITEM_REF = /^page:[a-z0-9.-]{1,253}\/[0-9a-f]{16}$/;

/** A Loomwright run's ref (D324): `run:<saved project's id>/<run id>`, the run id in the characters `isRunId` allows. */
export const RUN_ITEM_REF = /^run:[1-9][0-9]{0,15}\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

const ITEM_REFS: readonly RegExp[] = [GITHUB_ITEM_REF, JIRA_ITEM_REF, CLICKUP_ITEM_REF, PAGE_ITEM_REF, RUN_ITEM_REF];

/** The kinds a PR comment item has (`SourceItem.kind`), as `GITHUB_ITEM_REF` names them. */
const ITEM_KINDS: readonly string[] = ["issue_comment", "review_comment", "review"];

export const MAX_ITEM_REF_CHARS = 512;
export const MAX_ITEM_REVISION_CHARS = 200;
export const MAX_ITEM_URL_CHARS = 2_000;
export const MAX_ITEM_UPDATED_AT_CHARS = 64;
/** A ticket's status name is at most this long, in the payload and in the prompt. */
export const MAX_ITEM_STATUS_CHARS = 200;
/** The title has no bound in the payload; the prompt shows at most this many characters of it. */
export const MAX_ITEM_TITLE_PROMPT_CHARS = 1_000;
/** The text (an issue's or a comment's body) has no bound in the payload; the prompt shows at most this many characters of it. */
export const MAX_ITEM_TEXT_PROMPT_CHARS = 8_000;
/** The author (a login) has no bound in the payload; the prompt shows at most this many characters of it. */
export const MAX_ITEM_AUTHOR_PROMPT_CHARS = 200;

/** C0 and C1 control characters (DEL included). */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Step a's `item`: `undefined` (absent) is `null`, a per-instant message as
 * before; anything else must be the contract's object, or this throws a
 * `TypeError` naming what is wrong (the loop fails the event, one notify).
 */
export function runItemOf(eventId: number, value: unknown): RunItem | null {
  if (value === undefined) return null;
  const bad = (what: string): TypeError => new TypeError(`event ${eventId}: a playbook message needs ${what}`);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw bad("item, absent or an object");
  const { ref, revision, title, url, updated_at: updatedAt, text, old_text: oldText, author, kind, pr, status } = value as Record<string, unknown>;
  if (typeof ref !== "string" || ref.length > MAX_ITEM_REF_CHARS || !ITEM_REFS.some((shape) => shape.test(ref))) {
    throw bad(
      `item.ref, github:<owner>/<repo>#<n> (or …#<n>:<kind>:<id> for a PR comment), jira:<site>.atlassian.net/<KEY>, clickup:<task id>, page:<host>/<hash> or run:<project>/<run id> of at most ${MAX_ITEM_REF_CHARS} characters`,
    );
  }
  if (typeof revision !== "string" || revision === "" || revision.length > MAX_ITEM_REVISION_CHARS || CONTROL.test(revision)) {
    throw bad(`item.revision, a non-empty string of at most ${MAX_ITEM_REVISION_CHARS} characters with no control characters`);
  }
  if (title !== undefined && typeof title !== "string") throw bad("item.title, absent or a string");
  if (url !== undefined && (typeof url !== "string" || url.length > MAX_ITEM_URL_CHARS || CONTROL.test(url))) {
    throw bad(`item.url, absent or a string of at most ${MAX_ITEM_URL_CHARS} characters with no control characters`);
  }
  if (updatedAt !== undefined && (typeof updatedAt !== "string" || updatedAt.length > MAX_ITEM_UPDATED_AT_CHARS)) {
    throw bad(`item.updated_at, absent or a string of at most ${MAX_ITEM_UPDATED_AT_CHARS} characters`);
  }
  if (text !== undefined && typeof text !== "string") throw bad("item.text, absent or a string");
  if (oldText !== undefined && typeof oldText !== "string") throw bad("item.old_text, absent or a string");
  if (author !== undefined && typeof author !== "string") throw bad("item.author, absent or a string");
  if (kind !== undefined && (typeof kind !== "string" || !ITEM_KINDS.includes(kind))) throw bad(`item.kind, absent or one of ${ITEM_KINDS.join(", ")}`);
  if (pr !== undefined && (typeof pr !== "number" || !Number.isSafeInteger(pr) || pr < 1)) throw bad("item.pr, absent or a positive whole number");
  if (status !== undefined && (typeof status !== "string" || status.length > MAX_ITEM_STATUS_CHARS || CONTROL.test(status))) {
    throw bad(`item.status, absent or a string of at most ${MAX_ITEM_STATUS_CHARS} characters with no control characters`);
  }
  return {
    ref,
    revision,
    ...(title !== undefined ? { title } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(oldText !== undefined ? { old_text: oldText } : {}),
    ...(author !== undefined ? { author } : {}),
    ...(kind !== undefined ? { kind: kind as RunItem["kind"] } : {}),
    ...(pr !== undefined ? { pr } : {}),
    ...(status !== undefined ? { status } : {}),
  };
}

/** Whether `item` is a GitHub item (`github:<owner>/<repo>#<n>`): only those need the grant and the connector (a Jira or ClickUp item never parks `needs_github`). */
export function isGithubItem(item: RunItem): boolean {
  return item.ref.startsWith("github:");
}

// ---- The GitHub grant and connector ------------------------------------------------

/** The notification source of a playbook parked for want of GitHub. */
export const NEEDS_GITHUB_SOURCE = "kernel:needs_github";

/** Why a GitHub item's run parks: the park row's `result_json`. */
export interface NeedsGithub {
  readonly reason: "needs_github";
  /** `grant`: the agent's settings do not grant `github`; `connector`: no usable `github` connector. */
  readonly missing: "grant" | "connector";
  /** The newest `github` connector row's status, or `null` when there is none. */
  readonly connector_status: string | null;
  /** Set when the agent's settings were refused (the refusal's code) or the read threw (settings_unreadable, then the error's first line). */
  readonly settings_error?: string;
}

/** A connector that counts: `connected`, `expiring` (its token expires soon) or `needs_permissions` (the App is installed; it holds less than Studio needs). */
function connectorUsable(status: string | null): boolean {
  return status === "connected" || status === "expiring" || status === "needs_permissions";
}

/**
 * The agent's grants as a run reads them, or why they can't be read: the
 * refusal's code (`settings_invalid`, …), or `settings_unreadable: <first
 * line>` when the read threw (Wright's file is created when absent). Never
 * throws. Both parks read through it, so a refused file grants nothing to
 * either (fail closed).
 */
function readGrantSettings(store: Store, agent: string): { readonly settings: HeldConnectors } | { readonly settings_error: string } {
  try {
    const r = readAgentSettings(store.dataDir, agent);
    return r.ok ? { settings: r.settings } : { settings_error: r.error };
  } catch (err) {
    // One printable line: it is shown in the park row and the notification (which refuses a NUL).
    const line = ((err instanceof Error ? err.message : String(err)).split("\n", 1)[0] ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
    return { settings_error: `settings_unreadable: ${cutChars(line, 500)}` };
  }
}

/**
 * Whether a `parked` row of `playbook` with this `reason` exists after its
 * newest item run that started a session (the outage already notified): the
 * outage rule both park notices share. A skip or failed row never ends an outage, nor does a time-based
 * fire (no item); a run that starts a session ends every reason's outage, and
 * a park of one reason never ends or merges another's.
 */
function parkedSinceLastSession(store: Store, playbook: number, reason: string): boolean {
  return (
    store
      .prepare<[number, string, number], number>(
        "SELECT 1 FROM playbook_runs WHERE playbook = ? AND status = 'parked' " +
          "AND json_extract(result_json, '$.reason') = ? " +
          "AND id > (SELECT COALESCE(MAX(id), 0) FROM playbook_runs WHERE playbook = ? AND session_id IS NOT NULL AND item_ref IS NOT NULL) LIMIT 1",
      )
      .pluck()
      .get(playbook, reason, playbook) !== undefined
  );
}

/**
 * Whether a GitHub item's run of `agent` must park, and why: `undefined`
 * when the agent's settings grant `github` and the newest `github`
 * connector row is usable. The grant is read with the rule `connectorsFor`
 * (`../kernel.ts`) applies, so any refusal grants none (fail closed); a read
 * that throws (Wright's file is created when absent) grants none too, and
 * never throws out of the step. The connector is read with direct SQL.
 */
export function needsGithub(store: Store, agent: string): NeedsGithub | undefined {
  const r = readGrantSettings(store, agent);
  const granted = "settings" in r ? (r.settings.connectors ?? []).includes("github") : false;
  const settingsError = "settings_error" in r ? r.settings_error : undefined;
  const status = store.prepare<[], string>("SELECT status FROM connectors WHERE kind = 'github' ORDER BY id DESC LIMIT 1").pluck().get() ?? null;
  const park = (missing: NeedsGithub["missing"]): NeedsGithub => ({
    reason: "needs_github",
    missing,
    connector_status: status,
    ...(settingsError !== undefined ? { settings_error: settingsError } : {}),
  });
  if (!granted) return park("grant");
  if (!connectorUsable(status)) return park("connector");
  return undefined;
}

/** What `notifyNeedsGithub` names: the playbook, its agent, the item and why it parked. */
export interface NeedsGithubNotice {
  readonly playbook: number;
  readonly slug: string;
  readonly agent: string;
  readonly item: RunItem;
  readonly park: NeedsGithub;
}

/**
 * Tell the owner a playbook's GitHub item parked: one notification per
 * outage. A missing grant with an unusable connector names both fixes. It
 * records one only when no `needs_github` `parked` row of the playbook exists after its newest item run that started a session
 * (`parkedSinceLastSession`: a skip or failed row never ends an outage, nor does a time-based fire, which has no item, nor a
 * `needs_tracker` park).
 * Called inside the `playbook-run` step, BEFORE the park row is written, so a
 * redelivery records none more.
 */
export function notifyNeedsGithub(store: Store, n: NeedsGithubNotice, now: Date): void {
  if (!parkedSinceLastSession(store, n.playbook, "needs_github")) {
    const { park } = n;
    // A missing grant hides the connector check, and a later park in this outage
    // (`missing: "connector"`) notifies nothing: so name both fixes now.
    const noGrant = park.missing === "grant";
    const noConnector = !noGrant || !connectorUsable(park.connector_status);
    const notConnected = "GitHub is not connected";
    const what = noGrant ? `${n.agent} has no GitHub grant${noConnector ? ` and ${notConnected}` : ""}` : notConnected;
    const grantFix = noGrant ? `Add "github" to "connectors" in ${agentSettingsPath(store.dataDir, n.agent)}.` : "";
    const connectorFix = noConnector ? `Connect GitHub (the github connector is ${park.connector_status ?? "absent"}).` : "";
    const fix = [grantFix, connectorFix].filter((s) => s !== "").join(" ");
    const settings = park.settings_error !== undefined ? ` The settings file was refused (${park.settings_error}): fix it first.` : "";
    recordNotification(
      store,
      {
        source: NEEDS_GITHUB_SOURCE,
        title: cutChars(`Playbook ${n.slug} parked: ${what}`, MAX_NOTIFICATION_TITLE),
        body: `Playbook ${n.slug} (#${n.playbook}) did not run for ${n.item.ref}: ${what}. ${fix}${settings} Its items run at the first poll after the grant and connector are both in place.`,
      },
      now,
    );
  }
}

// ---- The tracker grant (phase 8 item 22e) ------------------------------------------------

/** The notification source of a crew playbook parked for want of a tracker's read grant. */
export const NEEDS_TRACKER_SOURCE = "kernel:needs_tracker";

/** The tracker a ticket item is from, by its ref's prefix: `undefined` for a GitHub item. */
export function trackerOfItem(item: RunItem): "jira" | "clickup" | undefined {
  if (item.ref.startsWith("jira:")) return "jira";
  if (item.ref.startsWith("clickup:")) return "clickup";
  return undefined;
}

/** Why a crew member's ticket item's run parks: the park row's `result_json`. */
export interface NeedsTracker {
  readonly reason: "needs_tracker";
  /** The item's tracker. */
  readonly tracker: "jira" | "clickup";
  /** `grant`: the member does not hold that tracker's read grant (or its settings were refused: nothing is held). */
  readonly missing: "grant";
  /** Set when the member's settings were refused (the refusal's code) or the read threw (settings_unreadable, then the error's first line). */
  readonly settings_error?: string;
}

/**
 * Whether a ticket item's run of playbook `row` must park, and why:
 * `undefined` for a GitHub item, and for a member that holds the item's
 * tracker read grant. "Holds" is the dry run's rule (`pollGrantGaps`,
 * `./fit.ts`: the linked poll's need, checked by `holdsConnector`), so a dry
 * run and a real run of the same member never disagree while its settings
 * file reads; Wright's own playbook has no gap there. A refused or unreadable
 * settings file holds nothing (fail closed) and its `settings_error` is
 * carried. Never throws for a settings read.
 */
export function needsTracker(store: Store, row: PlaybookRow, item: RunItem): NeedsTracker | undefined {
  const tracker = trackerOfItem(item);
  if (tracker === undefined) return undefined;
  const read = readGrantSettings(store, row.owning_agent);
  const held: HeldConnectors = "settings" in read ? read.settings : {};
  if (!pollGrantGaps(store, row, held).some((gap) => gap.kind === tracker)) return undefined;
  return { reason: "needs_tracker", tracker, missing: "grant", ...("settings_error" in read ? { settings_error: read.settings_error } : {}) };
}

/** What `notifyNeedsTracker` names: the playbook, its row (the member and the linked poll), the item and why it parked. */
export interface NeedsTrackerNotice {
  readonly playbook: number;
  readonly slug: string;
  readonly row: PlaybookRow;
  readonly item: RunItem;
  readonly park: NeedsTracker;
}

/**
 * Tell the owner a crew playbook's ticket item parked for want of the
 * tracker's read grant: one notification per outage, the `needs_github`
 * rule (`parkedSinceLastSession`) for `needs_tracker` parks only. The body
 * names the owner's step in the dry run's words (`ownerStep`, through
 * `pollGrantGaps`), never a settings-file path or a command: only the owner
 * grants it, on Team. When the member's settings file was refused, the title
 * names the refused file instead of a missing grant (the file may hold the
 * grant and be refused for another field), and the body names the refusal's
 * code. Called inside the `playbook-run` step, BEFORE the park
 * row is written, so a redelivery records none more.
 */
export function notifyNeedsTracker(store: Store, n: NeedsTrackerNotice, now: Date): void {
  if (parkedSinceLastSession(store, n.playbook, "needs_tracker")) return;
  const { park } = n;
  // The step's words do not depend on what is held: over no grant, the park's own gap is always there.
  const step = pollGrantGaps(store, n.row, {}).find((gap) => gap.kind === park.tracker)?.step;
  // `needsTracker` found this gap in the same step: none here means the linked trigger changed under the step (a store fault).
  if (step === undefined) throw new Error(`playbook ${n.playbook}: its ${park.tracker} park has no owner step to name`);
  const name = getAgent(store, n.row.owning_agent)?.display_name ?? n.row.owning_agent;
  // The refusal's code only (`settings_unreadable: <first line>` names a path): the row keeps the whole error.
  const code = park.settings_error?.split(":", 1)[0];
  const settings = code !== undefined ? ` ${name}'s settings file was refused (${code}), so it holds no grant until that is fixed.` : "";
  // A refused file may already carry the grant (refused for another field), so its notice blames the file, never the grant alone.
  const cause = code !== undefined ? `${name}'s settings file was refused` : `${name} has no ${CONNECTOR_LABELS[park.tracker]} access`;
  const until = code !== undefined ? "the settings file reads and the grant is in place" : "the grant is in place";
  recordNotification(
    store,
    {
      source: NEEDS_TRACKER_SOURCE,
      title: cutChars(`Playbook ${n.slug} parked: ${cause}`, MAX_NOTIFICATION_TITLE),
      body: `Playbook ${n.slug} (#${n.playbook}) did not run for ${n.item.ref}: ${step}${settings} Its items run at the first poll after ${until}.`,
    },
    now,
  );
}

// ---- The skip event ---------------------------------------------------------------------

/**
 * Append one `poll_item_skipped` event for an item whose run was skipped as a
 * duplicate. Called inside a work step only (`playbook-run`, or
 * `start-session`'s late re-check), so a redelivery appends none more.
 */
export function appendItemSkipped(store: Store, playbook: number, item: RunItem, dedupeKey: string, now: Date): void {
  appendEvent(store, "poll_item_skipped", NO_REF, { playbook_id: playbook, item_ref: item.ref, item_revision: item.revision, dedupe_key: dedupeKey }, now.toISOString());
}

// ---- The prompt's item block ------------------------------------------------------------

/** The block: a heading and the item's fields, wrapped as data from the item's ref. */
function renderItemBlock(ref: string, fields: string): string {
  return `## The item\n\n${wrapUntrusted(ref, fields)}\n\n`;
}

/** The optional fields of an item block, each already cut: the issue and comment sources' author, kind, pull request and text, and a ticket's status. */
interface ItemExtras {
  readonly author?: string;
  readonly kind?: string;
  readonly pr?: string;
  readonly status?: string;
  readonly old_text?: string;
  readonly text?: string;
}

/**
 * The fields inside the wrapper: the four every item has, then the optional
 * `author`, `kind`, `pr`, `status` and `text` when the item carries them (an item
 * without them renders as before). `text` comes last: it is the longest and
 * may span lines. A changed page has its `old_text` just before it (D324).
 */
function itemFields(ref: string, revision: string, title: string, url: string, extras: ItemExtras = {}): string {
  const lines = [`ref: ${ref}`, `revision: ${revision}`, `title: ${title}`, `url: ${url}`];
  if (extras.author !== undefined) lines.push(`author: ${extras.author}`);
  if (extras.kind !== undefined) lines.push(`kind: ${extras.kind}`);
  if (extras.pr !== undefined) lines.push(`pr: ${extras.pr}`);
  if (extras.status !== undefined) lines.push(`status: ${extras.status}`);
  if (extras.old_text !== undefined) lines.push(`old_text: ${extras.old_text}`);
  if (extras.text !== undefined) lines.push(`text: ${extras.text}`);
  return lines.join("\n");
}

/** The longest kind (`review_comment`) and pull request number (ten digits) an item can show. */
const MAX_ITEM_KIND_CHARS = 14;
const MAX_ITEM_PR_CHARS = 10;

/**
 * The longest item block: the frame and labels around a ref at its bound,
 * plus every field at its bound grown by `defuseWrapperTags` (each 15-character
 * `<untrusted-data` becomes 18: at most 1.2 times).
 */
export const MAX_ITEM_BLOCK_CHARS =
  renderItemBlock("x".repeat(MAX_ITEM_REF_CHARS), itemFields("", "", "", "", { author: "", kind: "", pr: "", status: "", old_text: "", text: "" })).length +
  Math.ceil(
    (MAX_ITEM_REF_CHARS +
      MAX_ITEM_REVISION_CHARS +
      MAX_ITEM_TITLE_PROMPT_CHARS +
      MAX_ITEM_URL_CHARS +
      MAX_ITEM_AUTHOR_PROMPT_CHARS +
      MAX_ITEM_KIND_CHARS +
      MAX_ITEM_PR_CHARS +
      MAX_ITEM_STATUS_CHARS +
      2 * MAX_ITEM_TEXT_PROMPT_CHARS) *
      1.2,
  );

/**
 * The prompt's item block (both playbook prompts, after the instruction):
 * `## The item`, then the item's ref, revision, title (cut at
 * `MAX_ITEM_TITLE_PROMPT_CHARS`) and URL, an absent one shown as `(none)`,
 * then, only when the item has them, its author (cut at
 * `MAX_ITEM_AUTHOR_PROMPT_CHARS`), kind, pull request, status (a ticket's) and text (cut at
 * `MAX_ITEM_TEXT_PROMPT_CHARS`, as is a changed page's `old_text`), all wrapped as untrusted data from the ref:
 * nothing author-controlled goes outside the wrapper. At most `MAX_ITEM_BLOCK_CHARS`.
 */
export function itemPromptBlock(item: RunItem): string {
  const title = item.title === undefined ? "(none)" : cutChars(item.title, MAX_ITEM_TITLE_PROMPT_CHARS);
  const extras: ItemExtras = {
    ...(item.author === undefined ? {} : { author: cutChars(item.author, MAX_ITEM_AUTHOR_PROMPT_CHARS) }),
    ...(item.kind === undefined ? {} : { kind: item.kind }),
    ...(item.pr === undefined ? {} : { pr: String(item.pr) }),
    ...(item.status === undefined ? {} : { status: cutChars(item.status, MAX_ITEM_STATUS_CHARS) }),
    ...(item.old_text === undefined ? {} : { old_text: cutChars(item.old_text, MAX_ITEM_TEXT_PROMPT_CHARS) }),
    ...(item.text === undefined ? {} : { text: cutChars(item.text, MAX_ITEM_TEXT_PROMPT_CHARS) }),
  };
  return renderItemBlock(item.ref, itemFields(item.ref, item.revision, title, item.url ?? "(none)", extras));
}
