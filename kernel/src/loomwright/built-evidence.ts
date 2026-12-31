// D193: "looks already built". A requirement whose pull request merged outside a run keeps its `pending` stamp, so the
// board reads it open and a bulk start would build it again. The evidence already exists: Loomwright's pull requests
// name the requirement they build on a "Requirement:" line of their body. This module reads the repo's merged pull
// requests that say "requirement" (one GitHub search page, through the owner's GitHub connection; invariant 5: with no
// connection nothing is read and nothing is claimed) and keeps, per pull request, only the names that line gives.
//
// It is evidence for a warning and never a state: an item stays what Loomwright calls it (invariant 4), and only
// Loomwright's own command stamps it: through `/backlog --verify`, or when the owner marks it done (D322, `./mark-done.ts`). A pull request body is untrusted data: a fixed pattern takes requirement
// names out of it, and nothing else of it is stored or shown.
//
// The read follows the board: the due work reads again only after the board was read again, so it costs one request per
// board read. A failed read keeps the last good answer and is not repeated until the next board read.
import { readRunText } from "../fence/read-plain.js";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { GitHubMergedPull, GitHubMergedPullReads } from "../integrations/types.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { LOOMWRIGHT_REPORTS_DIR } from "./reports.js";

/** The kept reads, beside the workspace's reports. The leading `_` keeps it apart from every report's file name. */
const FILE = "_merged-requirements.json";
/** The most names kept from one pull request. */
const MAX_NAMES = 20;

/** One merged pull request and the requirements its body says it builds. */
export interface BuiltPull {
  readonly number: number;
  readonly title: string;
  readonly merged_at: string | null;
  /** Requirement names as written, without the folder prefix and `.md`: `parallel-automate/26`, `lane-answer-other/2026-…`. */
  readonly names: readonly string[];
}

/** What a workspace's last read kept. */
export interface BuiltRead {
  readonly repo: string;
  /** The board read (`started_at`) this read followed. */
  readonly board: string;
  readonly read_at: string | null;
  readonly failed_at: string | null;
  readonly pulls: readonly BuiltPull[];
}

/** A line that names a requirement for later is not one that says what the pull request builds. */
const LATER = /follow[- ]?ups?|\bnext\b|\bnew\b|\blater\b|\bfiled?\b|\bblock/i;

/** The requirements `body` says its pull request builds: `Requirement: \`<name>\``, at most `MAX_NAMES`. */
export function requirementNames(body: string): readonly string[] {
  const names = new Set<string>();
  for (const line of body.split("\n")) {
    const m = /\brequirements?\b[^`]{0,40}`([^`]{3,300})`/i.exec(line);
    if (m === null || LATER.test(line.slice(0, (m.index as number) + m[0].indexOf("`")))) continue;
    const name = (m[1] as string).trim().replace(/^\.supervisor\/requirements\//, "").replace(/\.md$/, "");
    if (/^[A-Za-z0-9._/@+-]+$/.test(name) && names.size < MAX_NAMES) names.add(name);
  }
  return [...names];
}

/** The short id an item name starts with (`26` of `26-a-live-run`), or null. */
const shortId = (slug: string): string | null => /^(\d{1,3}[a-z]?)-/.exec(slug)?.[1] ?? null;

/**
 * The newest merged pull request that names each of `items` (board keys, `<folder>/<slug>`): the whole key, or the
 * folder with the item's short id, or the bare slug. A name two items share says nothing, so it matches neither.
 */
export function builtBy(items: readonly string[], pulls: readonly BuiltPull[]): ReadonlyMap<string, BuiltPull> {
  const owners = new Map<string, string | null>();
  const own = (name: string, item: string): void => void owners.set(name, owners.has(name) && owners.get(name) !== item ? null : item);
  for (const item of items) {
    own(item, item);
    const at = item.lastIndexOf("/");
    if (at < 0) continue;
    const slug = item.slice(at + 1);
    own(slug, item);
    const id = shortId(slug);
    if (id !== null) own(`${item.slice(0, at)}/${id}`, item);
  }
  const out = new Map<string, BuiltPull>();
  for (const pull of [...pulls].sort((a, b) => b.number - a.number)) {
    for (const name of pull.names) {
      const item = owners.get(name) ?? null;
      if (item !== null && !out.has(item)) out.set(item, pull);
    }
  }
  return out;
}

const fileOf = (dataDir: string, workspaceId: number): string => join(dataDir, LOOMWRIGHT_REPORTS_DIR, String(workspaceId), FILE);

/** The workspace's kept read for `repo` (its saved repo now), or undefined: no repo, none kept, unreadable, or another repo's. */
export function readBuilt(dataDir: string, workspaceId: number, repo: string | null): BuiltRead | undefined {
  if (repo === null) return undefined;
  try {
    const raw = JSON.parse(readRunText(fileOf(dataDir, workspaceId))) as Partial<BuiltRead>;
    if (typeof raw.repo !== "string" || typeof raw.board !== "string" || !Array.isArray(raw.pulls)) return undefined;
    if (raw.repo !== repo) return undefined;
    const pulls = (raw.pulls as Partial<BuiltPull>[]).filter((p): p is BuiltPull => typeof p?.number === "number" && Array.isArray(p.names) && p.names.every((n) => typeof n === "string"));
    return { repo: raw.repo, board: raw.board, read_at: raw.read_at ?? null, failed_at: raw.failed_at ?? null, pulls };
  } catch {
    return undefined;
  }
}

/** The pull requests of `found` that name a requirement. */
function kept(found: readonly GitHubMergedPull[]): BuiltPull[] {
  return found.flatMap((p) => {
    const names = requirementNames(p.body);
    return names.length === 0 ? [] : [{ number: p.number, title: p.title.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 200), merged_at: p.merged_at, names }];
  });
}

const FLIGHTS = new Set<string>();

/**
 * Read `repo`'s merged pull requests after the board read `board` (its `started_at`), once per board read. New ones
 * are added to those kept before, so an older one stays known once it leaves the page. Resolves whether a read ran.
 * Never throws.
 */
export async function readBuiltAfterBoard(dataDir: string, workspaceId: number, repo: string, board: string, client: () => GitHubMergedPullReads | undefined, now: () => Date): Promise<boolean> {
  const key = `${dataDir}\0${workspaceId}`;
  const before = readBuilt(dataDir, workspaceId, repo);
  if (before?.board === board || FLIGHTS.has(key)) return false;
  FLIGHTS.add(key);
  try {
    const github = client();
    if (github === undefined) return false;
    const answer = await github.searchMergedPulls(repo, "requirement");
    const at = now().toISOString();
    const pulls = new Map((before?.pulls ?? []).map((p) => [p.number, p]));
    if (answer.ok) for (const p of kept(answer.data)) pulls.set(p.number, p);
    const next: BuiltRead = { repo, board, read_at: answer.ok ? at : (before?.read_at ?? null), failed_at: answer.ok ? null : at, pulls: [...pulls.values()].sort((a, b) => b.number - a.number) };
    const file = fileOf(dataDir, workspaceId);
    mkdirSync(dirname(file), { recursive: true });
    writeFileAtomic(file, `${JSON.stringify(next)}\n`);
    return true;
  } catch {
    return false;
  } finally {
    FLIGHTS.delete(key);
  }
}
