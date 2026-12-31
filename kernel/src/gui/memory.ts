// The `gui` feature's `memory` part (phase 7, item 06): the routes behind the
// Memory screen, on the loopback API (bearer token, like every route):
//
//   GET /memory[?archived=1]         {agents, shared}: each agent's markdown files, then the shared ones.
//                                    An archived crew member's folder is left out unless archived=1 (hk-1).
//   GET /memory/file?path=<path>     {path, content, content_hash}: one file's text and the hash of its bytes
//   PUT /memory/file                 {path, content, base_hash}: the owner's edit, written only if the file
//                                    still has the hash the owner read (else 409 `changed_since_read`)
//   DELETE /memory/file              {path, base_hash}: the owner's delete of one skill file
//                                    (`<agent>/skills/<file>.md` only, D52), after a 0600 backup beside it
//   POST /memory/file/restore        {path, replace_hash?}: the owner's restore of such a backup (`path`) under the name it
//                                    had (D322). A file of that name now is 409 `newer_file`, unless `replace_hash` is
//                                    its hash: then it is backed up first. The backup stays.
//
// The routes live in one named array. Mechanism only (invariant 1). Every gui route is an
// owner route that needs the API token: none sets `unauthenticated`. A file's text and its
// names are untrusted data (invariant 3): returned as stored, never interpreted. Which file
// a path may name is `./memory-paths.ts`'s one guard, shared by both file routes.
//
// The PUT reads the file, compares its hash with `base_hash`, renames the new text over it
// and records one `memory_updated` event, with no `await` between the read and the rename,
// so no other kernel request runs between them. Another PROCESS (a session writing the file
// itself) still can: the check is not atomic against it (documented in
// `docs/architecture/brain.md`, "Honest limits"). An agent's own memory write records no event.
//
// `GET /memory` also lists each agent's `skills/` folder (D52), one level, after the agent's own
// files: only when `memory/<agent>/skills` is a real directory (`lstat`, never a link), and only its
// regular `.md` files (never a link or a deeper file), as `<agent>/skills/<file>.md`.
//
// The DELETE accepts only `<agent>/skills/<file>.md` (every other memory file stays non-deletable):
// the typed path and its two folders are checked with `lstat` (a link at any is `path_protected`,
// so a link in `skills/` never deletes the file it points to), the file is read and hashed through
// `O_NOFOLLOW` (a mismatch is 409 `changed_since_read`), its bytes are copied to
// `<stem>.bak-<UTC stamp>-<random hex>.md` beside it (exclusive create, mode 0600; a failed backup
// deletes nothing), then one `memory_updated {path, by: "owner", deleted: true, backup, size,
// content_hash}` is recorded and the typed path is unlinked last, in one savepoint, with no `await`
// between the read and the unlink. The rail denies every `studio memory …` from a session
// (`memory_delete_blocked`, `../sessions/policy.ts`), so only the owner reaches it.
//
// `GET /memory` marks Wright's `role.md` with `old_manual: true` (wa-b) when it is not the
// current `ROLE_TEMPLATE` but still carries a heading of the old manual (`carriesOldManual`,
// `../brain/past-templates.ts`): the file the kernel would not replace because the owner
// edited it. The mark's read is bounded and never through a link, and it writes nothing.
//
// The `studio` CLI loads this module, so it imports only types, the feature seam and helpers
// that load no SDK: never the Agent SDK, the session manager or `kernel.ts`
// (`kernel/test/feature-seams.test.ts` pins the registry's module graph).
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isValidAgentId } from "../agents/types.js";
import { SKILLS_DIR, lstatOrUndefined, memoryDir } from "../brain/memory.js";
import { MAX_ROLE_UPGRADE_BYTES, carriesOldManual } from "../brain/past-templates.js";
import { ROLE_TEMPLATE } from "../brain/templates.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { MAX_MEMORY_FILE_BYTES, MEMORY_UPDATED, isSkillShape, resolveMemoryPath } from "./memory-paths.js";
import type { GuiPart } from "./types.js";

export { MEMORY_UPDATED };

/** A crew member's own files come first, in this order; any other file follows by name. */
const AGENT_FILE_ORDER = ["role.md", "preferences.md", "people.md", "lessons.md"];

/** One listed file (the contract's `MemoryFileEntry`). */
interface FileEntry {
  readonly path: string;
  readonly size: number;
  readonly modified: string;
  /** Only on `wright/role.md`, and only when true (`oldManualOf`): absent on every other entry, so their shape is unchanged. */
  readonly old_manual?: true;
}

interface AgentFiles {
  readonly agent: string;
  readonly files: FileEntry[];
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Whether Wright's `role.md` at `path` should carry `old_manual: true`: its text is not the
 * current `ROLE_TEMPLATE` and has a heading of the old manual as a line. Reads at most
 * `MAX_ROLE_UPGRADE_BYTES` (past that bound only the whole lines read are checked), opened
 * with `O_NOFOLLOW | O_NONBLOCK` and refused unless `fstat` says a regular file: never through
 * a link, never blocking on a FIFO, never a write. Any error is no mark.
 */
function oldManualOf(path: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return false;
  }
  try {
    if (!fstatSync(fd).isFile()) return false;
    const buf = Buffer.alloc(MAX_ROLE_UPGRADE_BYTES + 1);
    let size = 0;
    while (size < buf.length) {
      const n = readSync(fd, buf, size, buf.length - size, null);
      if (n === 0) break;
      size += n;
    }
    let text = buf.subarray(0, Math.min(size, MAX_ROLE_UPGRADE_BYTES)).toString("utf8");
    // Cut at the bound: the last line read may be a part of a longer line, so it is not checked.
    if (size > MAX_ROLE_UPGRADE_BYTES) text = text.slice(0, text.lastIndexOf("\n") + 1);
    else if (text === ROLE_TEMPLATE) return false;
    return carriesOldManual(text);
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
}

/** `memory/<folder>`'s regular `*.md` files directly in it (a link or a subfolder is never listed); a folder that cannot be read lists none. */
function listFiles(root: string, folder: string): FileEntry[] {
  let entries;
  try {
    entries = readdirSync(join(root, folder), { withFileTypes: true });
  } catch {
    return [];
  }
  const files: FileEntry[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(".md")) continue;
    try {
      const path = join(root, folder, entry.name);
      const stat = lstatSync(path);
      const listed: FileEntry = { path: `${folder}/${entry.name}`, size: stat.size, modified: stat.mtime.toISOString() };
      // wa-b: Wright's `role.md` only; a crew member's `role.md` is its approved charter and is never marked.
      const marked = folder === "wright" && entry.name === "role.md" && stat.isFile() && oldManualOf(path);
      files.push(marked ? { ...listed, old_manual: true } : listed);
    } catch {
      // Gone between the listing and the stat: not listed.
    }
  }
  return files;
}

/**
 * `memory/<agent>/skills`'s regular `*.md` files (D52), by name, when it is a real directory: checked
 * with `lstat`, so a linked `skills/` lists nothing; `listFiles` then skips every link and subfolder.
 */
function listSkillFiles(root: string, agent: string): FileEntry[] {
  try {
    if (lstatOrUndefined(join(root, agent, SKILLS_DIR))?.isDirectory() !== true) return [];
  } catch {
    return [];
  }
  return listFiles(root, `${agent}/${SKILLS_DIR}`).sort((a, b) => byText(a.path, b.path));
}

/** The position of a file name in `AGENT_FILE_ORDER`, or past the end. */
const fileRank = (path: string): number => {
  const at = AGENT_FILE_ORDER.indexOf(path.slice(path.indexOf("/") + 1));
  return at === -1 ? AGENT_FILE_ORDER.length : at;
};

// ---- GET /memory ------------------------------------------------------------------

/**
 * Crew members the owner has archived (hk-1). A folder with no `agents` row is not archived.
 * Wright's archive is refused, so `wright` is never in this set through the product.
 */
function archivedAgentIds(store: ContributedRouteRequest["store"]): ReadonlySet<string> {
  const ids = store.prepare<[], string>("SELECT id FROM agents WHERE archived_at IS NOT NULL").pluck().all();
  return new Set(ids);
}

/** `?archived=1` or `?archived=true`, the same spellings `GET /agents` accepts. */
const includeArchived = (query: ContributedRouteRequest["query"]): boolean => query.archived === "1" || query.archived === "true";

/**
 * `GET /memory`: every agent's files (Wright first, then by id; each agent's skill files after its own), then the
 * shared files. An archived crew member's folder is left out unless `?archived=1`: the files stay on disk, and
 * `GET /memory/file` still reads one. No `memory/` answers an empty tree.
 */
function treeHandler(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const root = memoryDir(req.store.dataDir);
  let folders;
  try {
    folders = readdirSync(root, { withFileTypes: true });
  } catch {
    return Promise.resolve({ status: 200, body: { agents: [], shared: [] } });
  }
  const hidden = includeArchived(req.query) ? undefined : archivedAgentIds(req.store);
  const agents: AgentFiles[] = [];
  for (const entry of folders) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    if (name !== "wright" && !isValidAgentId(name)) continue;
    if (hidden?.has(name) === true) continue;
    const files = listFiles(root, name).sort((a, b) => fileRank(a.path) - fileRank(b.path) || byText(a.path, b.path));
    agents.push({ agent: name, files: [...files, ...listSkillFiles(root, name)] });
  }
  agents.sort((a, b) => (a.agent === "wright" ? -1 : b.agent === "wright" ? 1 : byText(a.agent, b.agent)));
  const shared = listFiles(root, "shared").sort((a, b) => byText(a.path, b.path));
  return Promise.resolve({ status: 200, body: { agents, shared } });
}

// ---- GET /memory/file -------------------------------------------------------------

/** The refusal a guard answered, as the route's response. */
const refusal = (status: number, error: string): ContributedRouteResponse => ({ status, body: { error } });

/** `GET /memory/file?path=…`: the file's text and the hash of its bytes, past the same guard as the write. */
function readHandler(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const resolved = resolveMemoryPath(req.store.dataDir, req.query["path"] ?? "");
  if (!resolved.ok) return Promise.resolve(refusal(resolved.status, resolved.error));
  try {
    if (statSync(resolved.target).size > MAX_MEMORY_FILE_BYTES) return Promise.resolve(refusal(400, "too_large"));
    const bytes = readFileSync(resolved.target);
    if (bytes.length > MAX_MEMORY_FILE_BYTES) return Promise.resolve(refusal(400, "too_large"));
    return Promise.resolve({ status: 200, body: { path: resolved.relative, content: bytes.toString("utf8"), content_hash: sha256(bytes) } });
  } catch {
    return Promise.resolve(refusal(404, "not_found"));
  }
}

// ---- PUT /memory/file -------------------------------------------------------------

interface WriteBody {
  readonly path: string;
  readonly content: string;
  readonly base_hash: string;
}

/** The body `{path, content, base_hash}` (three strings), or undefined. */
function writeBodyOf(body: unknown): WriteBody | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const { path, content, base_hash: baseHash } = body as Record<string, unknown>;
  if (typeof path !== "string" || typeof content !== "string" || typeof baseHash !== "string") return undefined;
  return { path, content, base_hash: baseHash };
}

/**
 * `PUT /memory/file`: the owner's edit of an existing file. Every refusal leaves
 * the file as it was and records no event. The read, the hash check and the
 * rename are synchronous (no `await`), and the event follows the rename. It does
 * not queue on `req.serialized`: that queue is the kill switch's, never for file IO.
 */
function writeHandler(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const body = writeBodyOf(req.body);
  if (body === undefined) return Promise.resolve(refusal(400, "invalid_body"));
  const resolved = resolveMemoryPath(req.store.dataDir, body.path);
  if (!resolved.ok) return Promise.resolve(refusal(resolved.status, resolved.error));
  if (Buffer.byteLength(body.content, "utf8") > MAX_MEMORY_FILE_BYTES) return Promise.resolve(refusal(400, "too_large"));

  let current: Buffer;
  try {
    // A file already over the cap could not have been opened by the owner: refuse before reading it whole.
    if (statSync(resolved.target).size > MAX_MEMORY_FILE_BYTES) return Promise.resolve(refusal(400, "too_large"));
    current = readFileSync(resolved.target);
  } catch {
    return Promise.resolve(refusal(404, "not_found"));
  }
  const currentHash = sha256(current);
  if (currentHash !== body.base_hash) {
    return Promise.resolve({
      status: 409,
      body: {
        error: "changed_since_read",
        message: "the file changed after you opened it; nothing was written",
        current_content: current.toString("utf8"),
        current_hash: currentHash,
      },
    });
  }

  // The write goes to the real target: a link inside `memory/` stays a link.
  writeFileAtomic(resolved.target, body.content);
  const written = Buffer.from(body.content, "utf8");
  const hash = sha256(written);
  const size = written.length;
  const at = req.now().toISOString();
  appendEvent(req.store, MEMORY_UPDATED, NO_REF, { path: resolved.relative, by: "owner", size, content_hash: hash }, at);
  return Promise.resolve({
    status: 200,
    body: { path: resolved.relative, content_hash: hash, size, modified: statSync(resolved.target).mtime.toISOString() },
  });
}

// ---- DELETE /memory/file ----------------------------------------------------------

interface DeleteBody {
  readonly path: string;
  readonly base_hash: string;
}

/** The body `{path, base_hash}` (two strings), or undefined. */
function deleteBodyOf(body: unknown): DeleteBody | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const { path, base_hash: baseHash } = body as Record<string, unknown>;
  if (typeof path !== "string" || typeof baseHash !== "string") return undefined;
  return { path, base_hash: baseHash };
}

/** Why the typed skill path cannot be deleted (a link at it or a folder above it, or not a regular file), or undefined. */
function typedPathRefusal(root: string, segments: readonly string[]): ContributedRouteResponse | undefined {
  let at = root;
  for (const [i, segment] of segments.entries()) {
    at = join(at, segment);
    const st = lstatOrUndefined(at);
    if (st === undefined) return refusal(404, "not_found");
    if (st.isSymbolicLink()) return refusal(400, "path_protected");
    if (i < segments.length - 1 ? !st.isDirectory() : !st.isFile()) return refusal(404, "not_found");
  }
  return undefined;
}

/** The typed file's bytes through `O_NOFOLLOW | O_NONBLOCK` (a link planted since the check fails the open), or a refusal. */
function readTyped(path: string): Buffer | ContributedRouteResponse {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    return (err as { code?: unknown }).code === "ELOOP" ? refusal(400, "path_protected") : refusal(404, "not_found");
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return refusal(404, "not_found");
    if (st.size > MAX_MEMORY_FILE_BYTES) return refusal(400, "too_large");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** A copy of `file`'s bytes beside it, by the `role.bak-…` idiom of `ensureMemoryFiles`: exclusive create, mode 0600. A throw is the 500, with nothing changed. */
function keepCopy(dir: string, agent: string, file: string, bytes: Buffer, at: Date): string {
  const name = `${file.slice(0, -".md".length)}.bak-${at.toISOString().replace(/[-:.]/g, "")}-${randomBytes(4).toString("hex")}.md`;
  writeFileSync(join(dir, name), bytes, { flag: "wx", mode: 0o600 });
  return `${agent}/${SKILLS_DIR}/${name}`;
}

/** A backup's name as `keepCopy` writes it; the group is the file's name without `.md`. */
const COPY_NAME = /^(.+)\.bak-\d{8}T\d{9}Z-[0-9a-f]{8}\.md$/;

/**
 * `DELETE /memory/file`: the owner's delete of one skill file (D52). Only
 * `<agent>/skills/<file>.md` (`isSkillShape`, after the shared guard); every
 * refusal deletes nothing and records no event. The typed path is the one
 * unlinked, never the guard's real target. Synchronous from the read to the
 * unlink (no `await`). A failed backup throws (the server's 500) before
 * anything is deleted.
 */
function deleteHandler(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const body = deleteBodyOf(req.body);
  if (body === undefined) return Promise.resolve(refusal(400, "invalid_body"));
  const resolved = resolveMemoryPath(req.store.dataDir, body.path);
  if (!resolved.ok) return Promise.resolve(refusal(resolved.status, resolved.error));
  const segments = resolved.relative.split("/");
  if (!isSkillShape(segments)) return Promise.resolve(refusal(400, "invalid_path"));
  const root = memoryDir(req.store.dataDir);
  const linked = typedPathRefusal(root, segments);
  if (linked !== undefined) return Promise.resolve(linked);
  const [agent, , file] = segments as [string, string, string];
  const dir = join(root, agent, SKILLS_DIR);
  const typed = join(dir, file);
  const current = readTyped(typed);
  if (!Buffer.isBuffer(current)) return Promise.resolve(current);
  const currentHash = sha256(current);
  if (currentHash !== body.base_hash) {
    return Promise.resolve({
      status: 409,
      body: {
        error: "changed_since_read",
        message: "the file changed after you opened it; nothing was deleted",
        current_content: current.toString("utf8"),
        current_hash: currentHash,
      },
    });
  }
  const backup = keepCopy(dir, agent, file, current, req.now());
  const at = req.now().toISOString();
  // The event and the unlink in one savepoint, the unlink last: an unlink that throws rolls the event back (the backup stays).
  req.store.transaction(() => {
    appendEvent(req.store, MEMORY_UPDATED, NO_REF, { path: resolved.relative, by: "owner", deleted: true, backup, size: current.length, content_hash: currentHash }, at);
    unlinkSync(typed);
  });
  return Promise.resolve({ status: 200, body: { path: resolved.relative, deleted: true, backup } });
}

/**
 * `POST /memory/file/restore`: a deleted skill back from its backup (D322), past the delete's guards. Synchronous, like the
 * delete, and never over a file the owner was not asked about.
 */
function restoreHandler(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { path, replace_hash: replace } = (typeof req.body === "object" && req.body !== null ? req.body : {}) as { path?: unknown; replace_hash?: unknown };
  if (typeof path !== "string" || (replace !== undefined && typeof replace !== "string")) return Promise.resolve(refusal(400, "invalid_body"));
  if (req.caller?.client === "session") return Promise.resolve(refusal(403, "session_refused"));
  const resolved = resolveMemoryPath(req.store.dataDir, path);
  if (!resolved.ok) return Promise.resolve(refusal(resolved.status, resolved.error));
  const segments = resolved.relative.split("/");
  const stem = COPY_NAME.exec(segments[2] ?? "")?.[1];
  if (!isSkillShape(segments) || stem === undefined) return Promise.resolve(refusal(400, "not_a_copy"));
  const root = memoryDir(req.store.dataDir);
  const linked = typedPathRefusal(root, segments);
  if (linked !== undefined) return Promise.resolve(linked);
  const [agent, , copy] = segments as [string, string, string];
  const dir = join(root, agent, SKILLS_DIR);
  const kept = readTyped(join(dir, copy));
  if (!Buffer.isBuffer(kept)) return Promise.resolve(kept);
  const file = `${stem}.md`;
  const target = join(dir, file);
  const relative = `${agent}/${SKILLS_DIR}/${file}`;
  let backup: string | undefined;
  if (lstatOrUndefined(target) !== undefined) {
    const current = readTyped(target);
    if (!Buffer.isBuffer(current)) return Promise.resolve(current);
    const currentHash = sha256(current);
    if (currentHash !== replace) return Promise.resolve({ status: 409, body: { error: "newer_file", message: `memory/${relative} exists; nothing was restored`, path: relative, current_hash: currentHash } });
    backup = keepCopy(dir, agent, file, current, req.now());
    writeFileAtomic(target, kept.toString("utf8"));
  } else writeFileSync(target, kept, { flag: "wx", mode: 0o600 });
  const at = req.now().toISOString();
  appendEvent(req.store, MEMORY_UPDATED, NO_REF, { path: relative, by: "owner", restored: true, from: resolved.relative, ...(backup === undefined ? {} : { backup }), size: kept.length, content_hash: sha256(kept) }, at);
  return Promise.resolve({ status: 200, body: { path: relative, restored: true, ...(backup === undefined ? {} : { backup }) } });
}

export const memoryRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/memory", handler: treeHandler },
  { method: "GET", path: "/memory/file", handler: readHandler },
  { method: "PUT", path: "/memory/file", handler: writeHandler },
  { method: "DELETE", path: "/memory/file", handler: deleteHandler },
  { method: "POST", path: "/memory/file/restore", handler: restoreHandler },
] satisfies ContributedRoute[]);

export const memoryPart: GuiPart = Object.freeze({
  name: "memory",
  tools: Object.freeze([]),
  routes: memoryRoutes,
  subcommands: Object.freeze([]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([]),
});
