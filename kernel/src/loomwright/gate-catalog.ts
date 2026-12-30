// lq3 (D57): Loomwright's lane-gate catalog, read from the active install (a declared read, D53 style: the kernel runs
// one Loomwright script by exact path, read-only, and parses what it prints). `automate/question-routing.ts` checks the
// Manager's answers against it; the automate directory itself starts no process.

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { held } from "../loop/holds.js";
import { activeInstallMark, resolveLoomwrightInstall } from "./active-install.js";
import { isOptoutGate } from "./gate-optout-env.js";
import { looseLabel } from "./lane-mirror.js";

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
  /**
   * D92: the row's labels no automatic answer may pick, even in auto mode (markers stripped): the options that throw
   * away or overwrite a lane's work, or that decide how two lanes' work is combined. Read from the catalog's fifth
   * column (`|`-joined), which Loomwright adds; a catalog without it marks nothing (`[]`). Only labels the row offers.
   */
  readonly owner_only: readonly string[];
  /** D203: what the question is about, in Loomwright's own words (the catalog's fourth column); empty when it prints none. Shown, never matched on. */
  readonly purpose: string;
}

export type CatalogRead = { readonly ok: true; readonly version: string; readonly rows: readonly CatalogRow[] } | { readonly ok: false; readonly reason: string };

/**
 * `lane-policy.sh catalog`'s TSV (`code, policy, labels, purpose`, and D92's optional fifth column, the owner-only
 * labels), rows with a code and a policy only. The fifth column is a column, not a label suffix, so a build that
 * predates it still matches the row's labels. Pure.
 */
export function parseCatalog(tsv: string): CatalogRow[] {
  const rows: CatalogRow[] = [];
  for (const line of tsv.split("\n")) {
    const [code, policy, labels, purpose, ownerOnly] = line.split("\t");
    if (code === undefined || policy === undefined || labels === undefined || !/^[A-Z][A-Z0-9-]{1,40}$/.test(code)) continue;
    const all = labels.split("|").filter((l) => l !== "");
    const offered = new Set(all.map(catalogLabel));
    const marked = (ownerOnly ?? "").split("|").map((l) => catalogLabel(l.trim())).filter((l) => offered.has(l));
    rows.push({ code, policy, labels: all, owner_only: [...new Set(marked)], purpose: (purpose ?? "").trim() });
  }
  return rows;
}

/**
 * D92: whether `answer` (an offered label, `(Recommended)` allowed) is one `row` marks owner-only, matched as
 * `labelsMatch` matches it: equal, or a marked `<slot>` label (LP-APPROACH's `Keep <chosen>`) filled with the ask's text.
 * Pure.
 */
export function ownerOnlyOption(row: CatalogRow | undefined, answer: string): boolean {
  if (row === undefined) return false;
  const picked = offeredLabel(answer);
  return row.owner_only.some((label) => fits(picked, label));
}

/**
 * D158: whether the pick `answer` on a question of gate `kind` is the owner's alone: every option of AUT-OPTOUT (pinned,
 * so a catalog Studio can't read, or one that predates the row, still marks it), else `ownerOnlyOption`. Pure.
 */
export function ownerOnlyPick(kind: string | null | undefined, row: CatalogRow | undefined, answer: string): boolean {
  return isOptoutGate(kind) || ownerOnlyOption(row, answer);
}

let cached: { readonly key: string; readonly installPath: string; mark: string; readonly at: number; readonly read: CatalogRead } | undefined;
const CATALOG_TTL_MS = 60_000;

const reasonOf = (err: unknown): string => (err instanceof Error ? (err.message.split("\n")[0] ?? "unreadable") : "unreadable");

/**
 * The active install's gate catalog: `bash <install>/scripts/lane-policy.sh catalog`, by exact path, cwd the install,
 * no stdin, read-only (it prints the catalog and writes nothing; run 2026-12-05 and 2026-12-06 from a checkout and
 * from the install). Cached for a minute per install path, a failure too; the install itself is resolved again only when one of the
 * files that name it changed (`activeInstallMark`), as this is read on every tick. Never throws.
 */
export function readGateCatalog(): CatalogRead {
  try {
    const fresh = cached !== undefined && Date.now() - cached.at < CATALOG_TTL_MS;
    if (cached !== undefined && fresh && cached.mark === activeInstallMark(cached.installPath)) return cached.read;
    const install = resolveLoomwrightInstall();
    const script = join(install.installPath, "scripts", "lane-policy.sh");
    const key = `${install.installPath}\0${install.contract.plugin_version}`;
    if (cached !== undefined && fresh && cached.key === key) {
      cached.mark = activeInstallMark(install.installPath);
      return cached.read;
    }
    let read: CatalogRead;
    try {
      const out = held("gate catalog", () => execFileSync("/bin/bash", [script, "catalog"], { cwd: install.installPath, stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, maxBuffer: 1_048_576, encoding: "utf8" }));
      const rows = parseCatalog(out);
      read = rows.length === 0 ? { ok: false, reason: "the catalog printed no rows" } : { ok: true, version: install.contract.plugin_version, rows };
    } catch (err) {
      // Kept as an answer is: a script that hangs would otherwise hold the loop for its 10 s on every tick.
      read = { ok: false, reason: reasonOf(err) };
    }
    cached = { key, installPath: install.installPath, mark: activeInstallMark(install.installPath), at: Date.now(), read };
    return read;
  } catch (err) {
    return { ok: false, reason: reasonOf(err) };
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
 * D132: which of a question's `options` an answer `pick` names. Exactly one option's label, or that label without its
 * trailing "(Recommended)", is taken as before; otherwise the pick is compared loosely (`looseLabel`: case, whitespace and
 * a trailing "(Recommended)" ignored). A loose pick that fits two options (labels differing only in case, say) is refused
 * as ambiguous, never guessed. Live, session 737 (2026-12-17): its first answer was the label followed by its reasons,
 * which no rule here takes: the reasons go in `note`. Pure.
 */
export function pickOption(options: readonly string[], pick: string): { readonly label: string } | { readonly error: "not_an_option" | "ambiguous_option" } {
  const exact = options.filter((o) => o === pick || offeredLabel(o) === pick);
  if (exact.length === 1) return { label: exact[0] as string };
  const want = looseLabel(pick);
  const loose = want === "" ? [] : options.filter((o) => looseLabel(o) === want);
  if (loose.length === 1) return { label: loose[0] as string };
  return { error: exact.length + loose.length > 1 ? "ambiguous_option" : "not_an_option" };
}

/** D132: the refusal text for a pick `pickOption` refused: the exact labels to copy, and where the reasons go. Pure. */
export function pickRefusal(error: "not_an_option" | "ambiguous_option", which: string, options: readonly string[]): string {
  const labels = options.map((o) => JSON.stringify(o)).join(", ");
  return error === "ambiguous_option"
    ? `the answer fits more than one of ${which} options; give one of them exactly as written: ${labels}`
    : `the answer must be one of ${which} options, exactly as written (case, spacing and a trailing "(Recommended)" are ignored): ${labels}. The answer is the label alone: put your reasons in note`;
}

/**
 * The catalog's mark for a gate whose answer is free-form (`lane-policy.sh`: "`(free text)` marks a gate whose answer is
 * free-form"): LP-CLARIFY, AUT-SOURCE, LP-MEMORY, SUP-INIT, AN-ESCALATED and JAN-ACT in 18.18.0. Such a row names no
 * labels, so each ask offers its own.
 */
export const FREE_TEXT_LABEL = "(free text)";

/** A `<name>` slot in a catalog label (LP-APPROACH's `Keep <chosen>`), which each ask fills in. */
const SLOT = /<[^<>]+>/;

/** Whether one offered label (marker stripped) fits one catalog label (marker stripped): equal, or its `<slot>`s filled with text. Pure. */
function fits(offered: string, label: string): boolean {
  if (!SLOT.test(label)) return offered === label;
  const pattern = label.split(SLOT).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".+");
  return new RegExp(`^${pattern}$`, "s").test(offered);
}

/** Whether each offered label fits a different one of `want` (a perfect matching; the lists are a handful long). Pure. */
function fitsAll(got: readonly string[], want: readonly string[]): boolean {
  if (got.length !== want.length) return false;
  const used = new Array<boolean>(want.length).fill(false);
  const place = (i: number): boolean => {
    if (i === got.length) return true;
    for (let j = 0; j < want.length; j++) {
      if (used[j] === true || !fits(got[i] as string, want[j] as string)) continue;
      used[j] = true;
      if (place(i + 1)) return true;
      used[j] = false;
    }
    return false;
  };
  return place(0);
}

/**
 * Whether `offered` (a card's labels) are exactly `row`'s labels, or its non-`?` core, each without its marker
 * (Loomwright's `label` trigger, LANE_GATES.md: "the offered labels, `(Recommended)` stripped, are not exactly the
 * row's labels or its non-`?` core"). Order does not matter; a repeat does. A `<slot>` in a row label (LP-APPROACH's
 * `Keep <chosen>`) matches the text the ask put there. A `(free text)` row names no labels, so any labels the ask offers
 * match it (live, automate-2026-12-09-005520 L10: LP-CLARIFY offered "Store now, wire later (Recommended)" and two
 * more, and the literal compare against "(free text)" refused every answer `labels_mismatch`). The answer itself is
 * still checked against the question's own options by the caller. Pure.
 */
export function labelsMatch(offered: readonly string[], row: CatalogRow): boolean {
  const all = row.labels.map(catalogLabel);
  if (all.length === 1 && all[0] === FREE_TEXT_LABEL) return offered.length > 0;
  const got = offered.map(offeredLabel);
  return fitsAll(got, all) || fitsAll(got, row.labels.filter((l) => !l.endsWith("?")).map(catalogLabel));
}
