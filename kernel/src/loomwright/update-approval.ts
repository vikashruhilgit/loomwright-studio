// D317: the owner's press on Update Loomwright is also their yes to what that update changed, and to nothing else (D225).
//
// It counts only when all of this is so, and otherwise the changed setup asks as any other does:
// - something was approved before, so the check is on;
// - the update went to a newer release, and the owner pressed for it (`plugin-update.ts` never asks for an unattended one);
// - the setup shared by every project differs from what was approved in Loomwright's own files and nowhere else;
// - those files are, byte for byte, the ones published on GitHub (`./published-release.ts`).
//
// The fingerprint that is approved is of the very read those were checked in, so a file that moves in between is refused.
// It never fails an update: whatever goes wrong here, the update stands and the owner is asked.
import { recordSetupApproval } from "../approvals/setup-state.js";
import { readRunText } from "../fence/read-plain.js";
import type { Store } from "../store/store.js";
import { LOOMWRIGHT_URL, publishedHash } from "./published-release.js";
import type { PublishedHash } from "./published-release.js";
import { rereadSetupCards } from "./setup-card.js";
import type { SetupReview, SetupReviewRead } from "./setup-review-parse.js";
import { setupReviewsOf } from "./setup-review.js";
import { isNewerRelease } from "./update-state.js";

export const PLUGIN = "loomwright@atelier";
const MARKETPLACE = "atelier";

/**
 * `recorded`: the press was the yes. `asks`: the update's files still need one, and why: something `other` differs too, the
 * files are not proven to be the published ones (`unproven`), or Loomwright didn't record it (`not_recorded`).
 */
export type UpdateYes = { readonly outcome: "recorded" } | { readonly outcome: "asks"; readonly why: "other" | "unproven" | "not_recorded" };

/** Where to read which Loomwright is installed, and from where. */
export interface PublishedDeps {
  readonly store: Store;
  readonly installedPluginsPath: string;
  readonly knownMarketplacesPath: string;
  readonly published?: PublishedHash;
}

export interface UpdateYesDeps extends PublishedDeps {
  readonly now: () => Date;
}

export interface UpdatedLoomwright {
  readonly started_at: string;
  readonly before: string | null;
  readonly after: string;
}

const read = (file: string): Record<string, unknown> => JSON.parse(readRunText(file)) as Record<string, unknown>;

/** The commit Claude Code says it installed, when Loomwright comes from its own repository; else undefined. */
function installedCommit({ installedPluginsPath, knownMarketplacesPath }: PublishedDeps, version: string): string | undefined {
  const market = read(knownMarketplacesPath)[MARKETPLACE] as { source?: { url?: unknown; repo?: unknown } } | undefined;
  // Claude Code keeps either the address or, for one added by its GitHub name, `repo`.
  if (market?.source?.url !== LOOMWRIGHT_URL && `https://github.com/${String(market?.source?.repo)}.git` !== LOOMWRIGHT_URL) return undefined;
  const entries = (read(installedPluginsPath).plugins as Record<string, readonly { scope?: unknown; version?: unknown; gitCommitSha?: unknown }[]>)[PLUGIN] ?? [];
  const user = entries.find((e) => e.scope === "user");
  return user?.version === version && typeof user.gitCommitSha === "string" ? user.gitCommitSha : undefined;
}

/** The hash of the installed Loomwright `version` as it was published; undefined when that can't be told. Never rejects. */
export async function publishedInstall(deps: PublishedDeps, version: string): Promise<string | undefined> {
  try {
    const commit = installedCommit(deps, version);
    return commit === undefined ? undefined : await (deps.published ?? publishedHash)({ dataDir: deps.store.dataDir, commit, version });
  } catch {
    return undefined;
  }
}

/** A plugin's own hash and version, as a review's lines name them. */
export const pluginLine = (lines: SetupReviewRead["lines"][number] | undefined, name: "content_hash" | "version"): readonly string[] =>
  (lines?.added ?? []).flatMap((l) => (l.cut || !l.text.startsWith(`${name}: `) ? [] : [l.text.slice(name.length + 2)]));

/** The hash of Loomwright's installed files, when a read differs in Loomwright's own files alone; else undefined. */
export function ownFilesHash({ review, lines }: SetupReviewRead<SetupReview>): string | undefined {
  const plugins = review.changes.flatMap((c, i) => (c.kind === "plugin" ? [{ c, hashes: pluginLine(lines[i], "content_hash") }] : []));
  const [own] = plugins;
  if (own === undefined || plugins.length !== 1 || own.c.scope !== "global" || own.c.name !== PLUGIN || own.c.change !== "changed") return undefined;
  if (!review.changes.every((c) => c === own.c || (c.kind === "instruction" && c.scope === `plugin:${PLUGIN}`))) return undefined;
  return own.hashes.length === 1 && /^[0-9a-f]{64}$/.test(own.hashes[0] as string) ? own.hashes[0] : undefined;
}

/** Null when nothing was asked: the check is off, or nothing differs. Never rejects. */
export async function approveUpdate(deps: UpdateYesDeps, update: UpdatedLoomwright): Promise<UpdateYes | null> {
  const { store } = deps;
  const reviews = setupReviewsOf(store);
  if (reviews === undefined || !reviews.takesApprovals || !reviews.anythingApproved()) return null;
  try {
    const shared = reviews.targets().find((t) => t.workspace_id === null);
    if (shared === undefined) return null;
    const now = await reviews.readLines(shared);
    // The check may have been turned off while this was read (D334).
    if (now.review.state === "none" || now.review.approved_file === "absent") return null;
    if (now.review.state !== "changes" || now.review.approved_file !== "present" || now.review.review_id === null) return { outcome: "asks", why: "not_recorded" };
    const hash = ownFilesHash(now);
    if (hash === undefined || !now.review.can_approve || now.review.counts.cannot_approve > 0) return { outcome: "asks", why: "other" };
    if (update.before === null || !isNewerRelease(update.before, update.after) || (await publishedInstall(deps, update.after)) !== hash) return { outcome: "asks", why: "unproven" };
    const id = now.review.review_id;
    const answer = await reviews.approve(shared, id);
    if (!store.isOpen || (answer.outcome === "refused" && answer.why === "turned_off")) return null;
    let ok = answer.outcome === "recorded" && answer.left === 0;
    if (answer.outcome === "unknown") {
      const { review } = await reviews.readLines(shared);
      ok = review.state === "none" && review.review_id === id;
    }
    if (!ok || !store.isOpen) return { outcome: "asks", why: "not_recorded" };
    recordSetupApproval(store, { press: `update:${update.started_at}`, how: "update", workspace_id: null, project: null, lane: null, changes: now.review.changes.length, version: update.after }, deps.now());
    rereadSetupCards(store, deps.now());
    return { outcome: "recorded" };
  } catch {
    return { outcome: "asks", why: "not_recorded" };
  }
}
