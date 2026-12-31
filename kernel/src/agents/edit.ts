// D198: the Team page's Edit. `GET /agents/:id/edit` is what the form opens with, `POST /agents/:id/edit` its one
// save: every changed field of one agent, together or not at all.
//
// The rules are the kernel's, never only the form's:
//
// - Owner only. The API server refuses the save to a kernel-started session (`isAgentSettingsWrite`), as it does `set`:
//   an LLM never changes its own permissions, or another member's (invariant 3).
// - More access needs a second yes. A change that gives the member more (`gainsOf`) is refused `confirm_required` with
//   each gain in words and a `confirm` value. Only the same change, against the same state, sent with that value is
//   saved: a different change made meanwhile has a different value.
// - Nothing is overwritten unseen. `version` covers the settings file, the row, the stored charter and `role.md`; any of
//   them changed since the form opened is `409 changed`, and both files are compared again just before the renames.
// - A hand-edited `role.md` is kept: persona, duties and boundaries are then refused (`role_edited`), and a change to
//   any other field leaves the file as it is.
// - Studio's browser (D230) is saved here and nowhere else, for Wright too. It is no part of a charter, so a settings file
//   re-created from one has it Off.
// - In whose existing chats an agent may write (D273) is saved the same way: here and nowhere else.
// - Wright takes only its settable fields; a project's Manager keeps that project's workspace and what its runs need.
//
// A saved edit also becomes the member's stored charter, so a file re-created later (`ensureAgentFiles`) is the edited
// one, never the wider or older one from its creation.
import { numberOf, numberSaved, saveChoice, savedChoice } from "../budget/token-limits.js";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { z } from "zod";
import { MAX_SETTINGS_BYTES, defaultWrightSettingsJson } from "../brain/settings.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { settingsScopeGaps } from "../loomwright/project-crew.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { isInsidePath } from "../protected-paths.js";
import { EFFORT_LEVELS } from "../sessions/effort.js";
import { browserGains, browserSettingsSchema } from "../browser/settings.js";
import type { BrowserSettings } from "../browser/settings.js";
import { otherChatsGains, otherChatsSchema } from "./other-chats.js";
import type { OtherChats } from "./other-chats.js";
import type { Store } from "../store/store.js";
import { CHARTER_LIMIT_KEYS, CREW_MEMORY_FILES, agentFilePaths, isRenderedRoleMd, modelSchema, renderRoleMd } from "./charter-files.js";
import type { AgentAuditKind, Charter } from "./charter-files.js";
import { changesSchema, mergeUpdate } from "./charter-tools.js";
import { charterReach } from "./charter-reach.js";
import { getAgent } from "./registry.js";
import type { AgentRow } from "./registry.js";
import { agentSettingsPath, readAgentSettings } from "./settings.js";
import { ConcurrentEditError, replaceTogether } from "./settings-write.js";
import type { FileWrite } from "./settings-write.js";
import { isValidAgentId } from "./types.js";

const WRIGHT_ID = "wright";

/** The fields `role.md` holds; every other one is the row's or the settings file's. */
const PROSE_FIELDS = ["persona", "duties", "boundaries"] as const;

/**
 * The save's body: `changes` holds the settings an update takes, plus the prose, duties as lines of text. Built when a
 * save arrives, not at load: `./charter-tools.ts` reaches this module through the roster, so its schema may not exist yet.
 */
const editBodySchema = () =>
  z
    .object({
      version: z.string().max(64),
      changes: z.object({ ...changesSchema.shape, persona: z.string().optional(), duties: z.array(z.string()).optional(), boundaries: z.array(z.string()).optional(), browser: browserSettingsSchema.optional(), other_chats: otherChatsSchema.optional() }).strict(),
      /** D327: what happens when each token number is reached. Kept by the kernel, not in the settings file. */
      at_limit: atLimitSchema.optional(),
      confirm: z.string().max(64).optional(),
    })
    .strict()
    .refine((b) => [b.changes, b.at_limit ?? {}].some((part) => Object.values(part).some((v) => v !== undefined)), { message: "name at least one field to change", path: ["changes"] });
type EditChanges = z.infer<ReturnType<typeof editBodySchema>>["changes"];

const choiceSchema = z.enum(["tell", "wait"]);
const atLimitSchema = z.object({ tokens_per_day: choiceSchema.optional(), browser_tokens: choiceSchema.optional() }).strict();
type AtLimitChoices = z.infer<typeof atLimitSchema> | undefined;

const limitValue = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional();
const wrightChangesSchema = z
  .object({
    model: modelSchema.optional(),
    effort: z.enum(EFFORT_LEVELS).nullable().optional(),
    limits: z.object({ tokens_per_day: limitValue, sessions_at_once: limitValue, delegation_depth: limitValue }).strict().optional(),
    browser: browserSettingsSchema.optional(),
    other_chats: otherChatsSchema.optional(),
  })
  .strict();

/** One thing a change lets the member do that it can't today. */
export interface AccessGain {
  readonly field: "permission_mode" | "tools" | "bash" | "never" | "workspaces" | "browser" | "other_chats";
  readonly text: string;
}

type Body = Record<string, unknown>;
const isBody = (v: unknown): v is Body => typeof v === "object" && v !== null && !Array.isArray(v);
const refusal = (status: number, error: string, message: string, extra: Body = {}): ContributedRouteResponse => ({ status, body: { error, message, ...extra } });
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const added = (next: readonly string[], old: readonly string[]): string[] => next.filter((x) => !old.includes(x));

/** The owner's route for an agent's settings, which the API server refuses to a kernel-started session: the Edit form's save, and `set`. */
export function isAgentSettingsWrite(method: string | undefined, path: string): boolean {
  return method === "POST" && /^\/agents\/[^/]+\/(edit|set)\/?$/.test(path);
}

/** A file's bytes, or null when absent. Any other error is thrown. Only a settings file has a size limit. */
function bytesOf(file: string, limited = true): Buffer | null {
  try {
    if (limited && statSync(file).size > MAX_SETTINGS_BYTES) throw new Error(`${file} is over ${MAX_SETTINGS_BYTES} bytes`);
    return readFileSync(file);
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return null;
    throw err;
  }
}

function hashOf(...parts: readonly (Buffer | string | null)[]): string {
  const h = createHash("sha256");
  for (const p of parts) h.update(p === null ? "absent;" : `${Buffer.byteLength(p)};`).update(p ?? "");
  return h.digest("hex");
}

const versionOf = (settings: Buffer | null, role: Buffer | null, row: AgentRow | undefined): string =>
  hashOf(settings, role, row === undefined ? null : JSON.stringify([row.display_name, row.avatar_shape, row.avatar_hue, row.charter_json, row.updated_at]));

/** From asking most to asking least. A mode the kernel doesn't know ranks lowest, so leaving it is a gain. */
const MODE_RANK: Readonly<Record<string, number>> = { plan: 1, dontAsk: 2, default: 3, acceptEdits: 4, auto: 5 };
const MODE_GAIN: Readonly<Record<string, string>> = {
  dontAsk: "Works outside plan mode, on what it is already allowed",
  default: "Works in the default permission mode, a wider one than today",
  acceptEdits: "Edits files in its workspaces without asking",
  auto: "Decides more on its own, asking you less",
};

/** What `next` lets a member do that `old` doesn't (both settings files, parsed). Less access, wording, a model or a limit is never a gain. `whose`: the agent the files are, and names for the ids in them. */
export function gainsOf(old: Body, next: Body, whose: { readonly id: string; readonly nameOf: (id: string) => string }): AccessGain[] {
  const gains: AccessGain[] = [];
  const mode = String(next.permission_mode);
  if ((MODE_RANK[mode] ?? 9) > (MODE_RANK[String(old.permission_mode)] ?? 0)) gains.push({ field: "permission_mode", text: MODE_GAIN[mode] ?? `Works in permission mode ${mode}` });
  const policy = (s: Body): Body => (isBody(s.tool_policy) ? s.tool_policy : {});
  const tools = added(strings(policy(next).allowedTools), strings(policy(old).allowedTools));
  if (tools.length > 0) gains.push({ field: "tools", text: `Can use ${tools.join(", ")}` });
  const bash = added(strings(policy(next).allowedBashPrefixes), strings(policy(old).allowedBashPrefixes));
  if (bash.length > 0) gains.push({ field: "bash", text: `Can run ${bash.map((b) => `${b} …`).join(", ")}` });
  const never = added(strings(old.never), strings(next.never));
  if (never.length > 0) gains.push({ field: "never", text: `May now do what it never could: ${never.join(", ")}` });
  const folders = added(strings(next.workspaces), strings(old.workspaces));
  if (folders.length > 0) gains.push({ field: "workspaces", text: `Can work in ${folders.join(", ")}` });
  for (const text of browserGains(old.browser as BrowserSettings | undefined, next.browser as BrowserSettings | undefined)) gains.push({ field: "browser", text });
  for (const text of otherChatsGains(whose.id, old.other_chats as OtherChats | undefined, next.other_chats as OtherChats | undefined, whose.nameOf)) gains.push({ field: "other_chats", text });
  return gains;
}

const whoseOf = (store: Store, id: string): Parameters<typeof gainsOf>[2] => ({ id, nameOf: (other) => (other === WRIGHT_ID ? "Wright" : (getAgent(store, other)?.display_name ?? other)) });

/** A stored duty's text: an entry's, or the bare line. */
const dutyText = (d: unknown): unknown => (isBody(d) && typeof d.text === "string" ? d.text : d);

/**
 * The form's duty lines over the stored duties. A line kept keeps its entry (its jobs and ticket source); one reworded in
 * place, in a list of the same length, keeps them too; any other line is a bare one, which names no job.
 */
export function mergeDuties(stored: readonly unknown[], lines: readonly string[]): unknown[] {
  const left = [...stored];
  const kept = lines.map((line) => {
    const i = left.findIndex((d) => dutyText(d) === line);
    return i < 0 ? undefined : left.splice(i, 1)[0];
  });
  return lines.map((line, i) => {
    if (kept[i] !== undefined) return kept[i];
    const was = stored[i];
    return stored.length === lines.length && isBody(was) && left.includes(was) ? { ...was, text: line } : line;
  });
}

interface Opened {
  readonly row: AgentRow | undefined;
  readonly file: string;
  readonly bytes: Buffer | null;
  readonly settings: Body;
  readonly roleFile: string | null;
  readonly roleBytes: Buffer | null;
  readonly charter: Body;
  /** `written`: the text Studio wrote; `edited`: the owner's; `missing`: re-created before the next message. */
  readonly role: "written" | "edited" | "missing" | null;
  readonly version: string;
}

const isResponse = (v: Opened | ContributedRouteResponse): v is ContributedRouteResponse => "status" in v;

/** Agent `id` as it is now, or why it can't be edited. A fresh data dir's absent `wright.json` opens as no model set. */
function open(store: Store, id: string): Opened | ContributedRouteResponse {
  const dataDir = store.dataDir;
  const lead = id === WRIGHT_ID;
  const quoted = JSON.stringify(id.slice(0, 64));
  if (!lead && !isValidAgentId(id)) return refusal(400, "agent_id_invalid", `id ${quoted} is not a crew member's id`);
  const row = lead ? undefined : getAgent(store, id);
  if (!lead && row === undefined) return refusal(404, "not_found", `no crew member ${id}`);
  const file = agentSettingsPath(dataDir, id);
  const roleFile = lead ? null : (agentFilePaths(dataDir, id).memory[CREW_MEMORY_FILES.indexOf("role.md")] as string);
  try {
    // Wright's reader creates an absent file; opening a form must not, so an absent one is not read.
    let bytes = bytesOf(file);
    if (bytes === null && !lead) return refusal(409, "settings_missing", `${file}: no settings file for ${id}`, { file });
    if (bytes !== null) {
      const read = readAgentSettings(dataDir, id, { homeDir: homedir() });
      if (!read.ok && read.error !== "model_unset") return refusal(409, read.error, read.message, { ...("file" in read ? { file: read.file } : {}), ...("field" in read ? { field: read.field } : {}) });
      bytes = bytesOf(file);
    }
    const settings: unknown = bytes === null ? {} : JSON.parse(bytes.toString("utf8"));
    const charter: unknown = row === undefined ? {} : JSON.parse(row.charter_json);
    if (!isBody(settings) || !isBody(charter)) return refusal(409, "settings_invalid", `${file}: not a JSON object`, { file });
    const roleBytes = roleFile === null ? null : bytesOf(roleFile, false);
    const role = lead ? null : roleBytes === null ? "missing" : isRenderedRoleMd(roleBytes.toString("utf8"), charter as unknown as Charter) ? "written" : "edited";
    return { row, file, bytes, settings, roleFile, roleBytes, charter, role, version: versionOf(bytes, roleBytes, row) };
  } catch (err) {
    return refusal(409, "settings_invalid", `${id}'s files can't be read: ${err instanceof Error ? err.message : String(err)}`, { file });
  }
}

/** The projects whose Manager is `row`, as folder and name. */
function managedBy(store: Store, row: AgentRow, workspaces: readonly string[]): { path: string; repo: string | null }[] {
  return charterReach(store, row.id, row.display_name, workspaces, homedir()).serves.map((s) => ({ path: s.path, repo: s.repo }));
}

/** `GET /agents/:id/edit`: the form's values, the version a save must name, and what holds some of them in place. */
export async function editForm(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const o = open(req.store, req.params.id ?? "");
  if (isResponse(o)) return o;
  const { row, settings: s, charter } = o;
  const policy = isBody(s.tool_policy) ? s.tool_policy : {};
  const limits = isBody(s.limits) ? s.limits : {};
  const id = row?.id ?? WRIGHT_ID;
  const settable = { model: s.model ?? null, effort: s.effort ?? null, limits: Object.fromEntries(CHARTER_LIMIT_KEYS.map((k) => [k, limits[k] ?? null])), browser: s.browser ?? null, other_chats: s.other_chats ?? null };
  return {
    status: 200,
    body: {
      id,
      version: o.version,
      at_limit: { tokens_per_day: savedChoice(req.store, { scope: "agent", key: id }), browser_tokens: savedChoice(req.store, { scope: "browser", key: id }) },
      values:
        row === undefined
          ? settable
          : {
              ...settable,
              display_name: row.display_name,
              avatar: { shape: row.avatar_shape, hue: row.avatar_hue },
              persona: charter.persona ?? "",
              duties: (Array.isArray(charter.duties) ? charter.duties : []).map(dutyText),
              boundaries: strings(charter.boundaries),
              permission_mode: s.permission_mode ?? null,
              tool_policy: { allowedTools: strings(policy.allowedTools), allowedBashPrefixes: strings(policy.allowedBashPrefixes) },
              never: strings(s.never),
              workspaces: strings(s.workspaces),
            },
      role: row === undefined ? null : { state: o.role, file: o.roleFile },
      manages: row === undefined ? [] : managedBy(req.store, row, strings(s.workspaces)),
    },
  };
}

/** What a project's Manager must keep: its projects' folders, and no new setting its runs can't work with. */
function managerRefusal(store: Store, row: AgentRow, old: Body, next: Body): ContributedRouteResponse | undefined {
  const before = strings(old.workspaces);
  const after = strings(next.workspaces);
  const manages = managedBy(store, row, before);
  if (manages.length === 0) return undefined;
  const held = (path: string, list: readonly string[]): boolean => list.some((w) => w === path || isInsidePath(path, w));
  const lost = manages.find((m) => held(m.path, before) && !held(m.path, after));
  if (lost !== undefined) return refusal(409, "manager_needs", `${row.display_name} is the Manager of ${lost.repo ?? lost.path}, so it keeps that workspace; pick another Manager on the project first`, { field: "workspaces" });
  const gaps = added(settingsScopeGaps(next), settingsScopeGaps(old));
  if (gaps.length > 0) return refusal(409, "manager_needs", `${row.display_name} is the Manager of ${manages[0]?.repo ?? manages[0]?.path}, which rules this out: ${gaps.join("; ")}`, { field: "tool_policy" });
  return undefined;
}

function changedRefusal(name: string): ContributedRouteResponse {
  return refusal(409, "changed", `${name}'s settings changed since this form opened; nothing was saved`);
}

/** `POST /agents/:id/edit` `{version, changes, confirm?}`. `onSaved` runs after a save whose daily token limit changed. */
export async function saveEdit(req: ContributedRouteRequest, onTokenLimit: (store: Store, id: string, at: string) => void): Promise<ContributedRouteResponse> {
  const { store } = req;
  const id = req.params.id ?? "";
  const lead = id === WRIGHT_ID;
  const body = editBodySchema().safeParse(req.body);
  if (!body.success) {
    const issue = body.error.issues[0];
    const path = (issue?.path ?? []).map(String);
    const field = path[0] === "changes" ? path.slice(1).join(".") : path.join(".");
    return refusal(400, field === "" ? "invalid_body" : "invalid_input", `${field === "" ? "the body is {version, changes, confirm?}" : field}: ${issue?.message ?? "invalid"}`, field === "" ? {} : { field });
  }
  const { version, changes, confirm, at_limit } = body.data;
  const o = open(store, id);
  if (isResponse(o)) return o;
  const name = o.row?.display_name ?? "Wright";
  if (o.version !== version) return changedRefusal(name);
  const at = req.now().toISOString();
  const done = (changed: readonly string[]): ContributedRouteResponse => {
    const fields = [...changed, ...saveChoices(store, id, at_limit, at)];
    if (fields.includes("limits.tokens_per_day")) onTokenLimit(store, id, at);
    return { status: 200, body: { id, fields, changed: fields.length > 0 } };
  };
  try {
    if (lead) return saveWright(store, o, changes, confirm, at, at_limit, done);
    return saveMember(store, o as Opened & { row: AgentRow }, changes, confirm, at, at_limit, done);
  } catch (err) {
    if (err instanceof ConcurrentEditError) return changedRefusal(name);
    throw err;
  }
}

/** The choices that differ, once the numbers they belong to are saved. One without a number has nothing to choose. */
function saveChoices(store: Store, id: string, at: z.infer<typeof atLimitSchema> | undefined, now: string): string[] {
  const saved: string[] = [];
  for (const [field, scope] of [["tokens_per_day", "agent"], ["browser_tokens", "browser"]] as const) {
    const choice = at?.[field];
    const of = { scope, key: id };
    if (choice === undefined || (numberOf(store, of) ?? null) === null || choice === (savedChoice(store, of) ?? "wait")) continue;
    saveChoice(store, of, choice, now);
    saved.push(`at_limit.${field}`);
  }
  return saved;
}

/** In the transaction that saves the settings: what a new, changed or removed number does to its choice (D327). */
function noteNumbers(store: Store, id: string, old: Body, next: Body, at: string, choices: AtLimitChoices): void {
  const day = (s: Body): number | null => (isBody(s.limits) ? ((s.limits.tokens_per_day ?? null) as number | null) : null);
  const task = (s: Body): number | null => (isBody(s.browser) && isBody(s.browser.limits) ? ((s.browser.limits.tokens ?? null) as number | null) : null);
  numberSaved(store, { scope: "agent", key: id }, day(old), day(next), at);
  numberSaved(store, { scope: "browser", key: id }, task(old), task(next), at);
  // Together with the number: ended in between, a first number would go on where the owner chose to wait.
  if (choices?.tokens_per_day !== undefined && day(next) !== null) saveChoice(store, { scope: "agent", key: id }, choices.tokens_per_day, at);
  if (choices?.browser_tokens !== undefined && task(next) !== null) saveChoice(store, { scope: "browser", key: id }, choices.browser_tokens, at);
}

type Done = (fields: readonly string[]) => ContributedRouteResponse;

/** The second question about `gains`, unless `confirm` is the yes to exactly this change (`token`). */
function unconfirmed(name: string, gains: readonly AccessGain[], token: string, confirm: string | undefined): ContributedRouteResponse | undefined {
  if (gains.length === 0 || confirm === token) return undefined;
  return refusal(409, "confirm_required", `this gives ${name} more than it has today; confirm it first`, { gains, confirm: token });
}
const confirmedOf = (gains: readonly AccessGain[]): Body => (gains.length > 0 ? { confirmed: gains.map((g) => g.text) } : {});

function saveWright(store: Store, o: Opened, raw: EditChanges, confirm: string | undefined, at: string, choices: AtLimitChoices, done: Done): ContributedRouteResponse {
  const parsed = wrightChangesSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.code === "unrecognized_keys") return refusal(409, "reserved", `only Wright's model, effort, limits, browser and other chats change here; edit ${issue.keys.join(", ")} in ${o.file}`, { field: issue.keys[0] ?? "" });
    const field = (issue?.path ?? []).join(".");
    return refusal(400, "invalid_input", `${field}: ${issue?.message ?? "invalid"}`, { field });
  }
  const changes = parsed.data;
  let { bytes, settings } = o;
  if ((settings.model ?? null) === null && changes.model === undefined) return refusal(409, "model_unset", "pick a model for Wright first", { field: "model" });
  if (bytes === null) {
    // A fresh data dir: the change goes on top of Wright's default file, which is written once nothing is left to ask.
    settings = JSON.parse(defaultWrightSettingsJson()) as Body;
  }
  const next = structuredClone(settings);
  const fields: string[] = [];
  for (const key of ["model", "effort"] as const) {
    const value = changes[key];
    if (value === undefined || value === (settings[key] ?? null)) continue;
    if (value === null) delete next[key];
    else next[key] = value;
    fields.push(key);
  }
  const limits: Body = isBody(next.limits) ? next.limits : {};
  for (const key of CHARTER_LIMIT_KEYS) {
    const value = changes.limits?.[key];
    if (value === undefined || value === (limits[key] ?? null)) continue;
    if (value === null) delete limits[key];
    else limits[key] = value;
    next.limits = limits;
    fields.push(`limits.${key}`);
  }
  for (const key of ["browser", "other_chats"] as const) {
    if (changes[key] === undefined || JSON.stringify(changes[key]) === JSON.stringify(settings[key])) continue;
    next[key] = changes[key];
    fields.push(key);
  }
  if (fields.length === 0) return done(fields);
  const text = `${JSON.stringify(next, null, 2)}\n`;
  const gains = gainsOf(settings, next, whoseOf(store, WRIGHT_ID));
  const question = unconfirmed("Wright", gains, hashOf(o.version, text, JSON.stringify(gains)), confirm);
  if (question !== undefined) return question;
  if (bytes === null) {
    readAgentSettings(store.dataDir, WRIGHT_ID);
    bytes = bytesOf(o.file);
  }
  replaceTogether(store, [{ file: o.file, was: bytes }], [{ file: o.file, was: bytes, text }], () => {
    noteNumbers(store, WRIGHT_ID, settings, next, at, choices);
    appendEvent(store, "agent_updated" satisfies AgentAuditKind, NO_REF, { id: WRIGHT_ID, fields, by: "owner", ...confirmedOf(gains) }, at);
  });
  return done(fields);
}

function saveMember(store: Store, o: Opened & { row: AgentRow }, raw: EditChanges, confirm: string | undefined, at: string, choices: AtLimitChoices, done: Done): ContributedRouteResponse {
  const { row, charter } = o;
  const { persona, duties, boundaries, browser, other_chats, ...settingsChanges } = raw;
  const prose = {
    persona: persona ?? charter.persona,
    duties: duties === undefined ? charter.duties : mergeDuties(Array.isArray(charter.duties) ? charter.duties : [], duties),
    boundaries: boundaries ?? charter.boundaries,
  };
  const proseFields = PROSE_FIELDS.filter((k) => JSON.stringify(prose[k] ?? null) !== JSON.stringify(charter[k] ?? null));
  if (proseFields.length > 0 && o.role === "edited") {
    return refusal(409, "role_edited", `${row.display_name}'s role.md is not the text Studio wrote, so ${proseFields.join(", ")} can only change in that file; it was left as it is`, { field: proseFields[0], file: o.roleFile });
  }
  const bytes = o.bytes as Buffer;
  const merged = mergeUpdate(store, row, o.file, bytes, settingsChanges, { ...prose, browser, other_chats });
  if ("refused" in merged) {
    const field = /not be a valid charter: ([\w.]+):/.exec(merged.message)?.[1];
    return refusal(400, "invalid_input", merged.message, field === undefined ? {} : { field });
  }
  const fields = [...merged.changes.map((c) => c.field), ...proseFields];
  if (fields.length === 0) return done(fields);
  const next = JSON.parse(merged.text) as Body;
  const held = managerRefusal(store, row, o.settings, next);
  if (held !== undefined) return held;

  const gains = gainsOf(o.settings, next, whoseOf(store, row.id));
  // Bound to this state and this result: a yes to one change is never a yes to another.
  const token = hashOf(o.version, merged.text, JSON.stringify([merged.displayName, merged.avatar, prose, gains]));
  const question = unconfirmed(row.display_name, gains, token, confirm);
  if (question !== undefined) return question;

  // The connectors a create proposed stay in the stored charter; the grant itself is the settings file's, which an edit never touches.
  const stored = { ...merged.charter, ...(charter.connectors === undefined ? {} : { connectors: charter.connectors }) } as Charter;
  const roleFile = o.roleFile as string;
  const writes: FileWrite[] = [];
  // role.md first: the settings file is what the kernel enforces, so it is the last thing to change.
  const read = readAgentSettings(store.dataDir, row.id, { homeDir: homedir() });
  // Against the stored charter's name, not the row's: a rename changed only the row, and the file must match the charter
  // this save stores, or it would read as the owner's own text from now on.
  if (o.role === "written" && (proseFields.length > 0 || merged.displayName !== charter.display_name)) {
    writes.push({ file: roleFile, was: o.roleBytes, text: renderRoleMd(stored, read.ok ? read.settings.connectors : undefined) });
  }
  if (merged.fileChanged) writes.push({ file: o.file, was: bytes, text: merged.text });
  replaceTogether(store, [{ file: o.file, was: bytes }, { file: roleFile, was: o.roleBytes }], writes, () => {
    store
      .prepare("UPDATE agents SET display_name = ?, avatar_shape = ?, avatar_hue = ?, charter_json = ?, updated_at = ? WHERE id = ?")
      .run(merged.displayName, merged.avatar.shape, merged.avatar.hue, JSON.stringify(stored), at, row.id);
    noteNumbers(store, row.id, o.settings, next, at, choices);
    appendEvent(store, "agent_updated" satisfies AgentAuditKind, NO_REF, { id: row.id, fields, by: "owner", ...confirmedOf(gains) }, at);
  });
  return done(fields);
}
