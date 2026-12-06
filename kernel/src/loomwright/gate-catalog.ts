// lq3 (D57): Loomwright's lane-gate catalog, read from the active install (a declared read, D53 style: the kernel runs
// one Loomwright script by exact path, read-only, and parses what it prints). `automate/question-routing.ts` checks the
// Manager's answers against it; the automate directory itself starts no process.

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { resolveLoomwrightInstall } from "./active-install.js";

/**
 * `auto` codes Loomwright never lets a policy answer: `_LP_POLICY_EXEMPT` (`scripts/lane-policy.sh:229`, 18.10.0,
 * "an escalated LP-SAVE-NOTE ask can never be answered by a policy"). The list is a shell variable, not a catalog
 * column, so it is pinned here and re-read from the active install by the live test.
 */
export const POLICY_EXEMPT_CODES: readonly string[] = Object.freeze(["LP-SAVE-NOTE"]);

export interface CatalogRow {
  readonly code: string;
  readonly policy: string;
  /** As the catalog prints them: `!` marks an `auto` row's auto label, `?` an optional one. */
  readonly labels: readonly string[];
}

export type CatalogRead = { readonly ok: true; readonly version: string; readonly rows: readonly CatalogRow[] } | { readonly ok: false; readonly reason: string };

/** `lane-policy.sh catalog`'s TSV (`code, policy, labels, purpose`), rows with a code and a policy only. Pure. */
export function parseCatalog(tsv: string): CatalogRow[] {
  const rows: CatalogRow[] = [];
  for (const line of tsv.split("\n")) {
    const [code, policy, labels] = line.split("\t");
    if (code === undefined || policy === undefined || labels === undefined || !/^[A-Z][A-Z0-9-]{1,40}$/.test(code)) continue;
    rows.push({ code, policy, labels: labels.split("|").filter((l) => l !== "") });
  }
  return rows;
}

let cached: { readonly key: string; readonly at: number; readonly read: CatalogRead } | undefined;
const CATALOG_TTL_MS = 60_000;

/**
 * The active install's gate catalog: `bash <install>/scripts/lane-policy.sh catalog`, by exact path, cwd the install,
 * no stdin, read-only (it prints the catalog and writes nothing; run 2026-12-05 and 2026-12-06 from a checkout and
 * from the install). Cached for a minute per install path. Never throws.
 */
export function readGateCatalog(): CatalogRead {
  try {
    const install = resolveLoomwrightInstall();
    const script = join(install.installPath, "scripts", "lane-policy.sh");
    const key = `${install.installPath}\0${install.contract.plugin_version}`;
    if (cached !== undefined && cached.key === key && Date.now() - cached.at < CATALOG_TTL_MS) return cached.read;
    const out = execFileSync("/bin/bash", [script, "catalog"], { cwd: install.installPath, stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, maxBuffer: 1_048_576, encoding: "utf8" });
    const rows = parseCatalog(out);
    const read: CatalogRead = rows.length === 0 ? { ok: false, reason: "the catalog printed no rows" } : { ok: true, version: install.contract.plugin_version, rows };
    cached = { key, at: Date.now(), read };
    return read;
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message.split("\n")[0] ?? "unreadable" : "unreadable" };
  }
}

/** Whether a policy may answer `row` (Loomwright's `answerable($code; $row)`): `allowed`, or `auto` and not exempt. */
export function policyAnswerable(row: CatalogRow): boolean {
  return row.policy === "allowed" || (row.policy === "auto" && !POLICY_EXEMPT_CODES.includes(row.code));
}

/** A catalog label without its `!` / `?` marker. */
export const catalogLabel = (label: string): string => label.replace(/[!?]$/, "");
/** An offered label without the ask's `(Recommended)` marker. */
export const offeredLabel = (label: string): string => label.replace(/\s*\(Recommended\)\s*$/, "");

/**
 * Whether `offered` (a card's labels) are exactly `row`'s labels, or its non-`?` core, each without its marker
 * (Loomwright's `label` trigger, LANE_GATES.md: "the offered labels, `(Recommended)` stripped, are not exactly the
 * row's labels or its non-`?` core"). Order does not matter; a repeat does. Pure.
 */
export function labelsMatch(offered: readonly string[], row: CatalogRow): boolean {
  const got = offered.map(offeredLabel).sort();
  const same = (want: string[]): boolean => want.length === got.length && want.sort().every((w, i) => w === got[i]);
  return same(row.labels.map(catalogLabel)) || same(row.labels.filter((l) => !l.endsWith("?")).map(catalogLabel));
}
