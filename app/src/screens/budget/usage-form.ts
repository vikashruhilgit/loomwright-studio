// D164: the owner's usage checks (D161) as a form on Budget & audit › Unusual use. Each rule is one row whose numbers
// the owner edits in place, in the units they read ("5.6M tokens", "3 ×"), so no step sends the owner to a file.
// Pure: the screen holds the draft as strings and saves what `checksFromDraft` builds (`PUT /budget/usage-checks`).
import type { UsageChecks, UsageRule } from "../../api/contract";

export const USAGE_RULE_ORDER: readonly UsageRule[] = ["heavy_session", "repeat_wake", "overhead_share", "idle_burn", "rate_spike"];

/** How a field is typed: whole tokens shown in millions, a multiple or percent, a count of wakes, minutes. */
type FieldKind = "mtokens" | "multiple" | "int";

export interface UsageField {
  readonly key: string;
  /** The word after the number: "×", "M tokens", "%", "wakes", "min". */
  readonly unit: string;
  /** The field's name for assistive tech (the row's title names the rule). */
  readonly label: string;
  readonly kind: FieldKind;
  readonly min: number;
  readonly max: number;
  /** A rule with an optional field (Heavy session) saves when at least one of its fields is filled. */
  readonly optional?: boolean;
}

const MAX_MTOKENS = 1_000_000;

/** Each rule's fields, in the order the sentence reads them; the bounds are the kernel's (`checkUsageChecks`). */
export const USAGE_FIELDS: Readonly<Record<UsageRule, readonly UsageField[]>> = {
  heavy_session: [
    { key: "p90_multiple", unit: "× usual", label: "Times its kind's 90th percentile", kind: "multiple", min: 1, max: 1000, optional: true },
    { key: "max_tokens", unit: "M tokens", label: "Most tokens for one session, in millions", kind: "mtokens", min: 0.000001, max: MAX_MTOKENS, optional: true },
  ],
  repeat_wake: [
    { key: "times", unit: "wakes", label: "Wakes of one key", kind: "int", min: 2, max: 1000 },
    { key: "within_minutes", unit: "min", label: "Within minutes", kind: "int", min: 1, max: 10_080 },
  ],
  overhead_share: [
    { key: "percent", unit: "%", label: "Overhead share of the day, percent", kind: "int", min: 1, max: 100 },
    { key: "min_tokens", unit: "M tokens", label: "Once the day has this many tokens, in millions", kind: "mtokens", min: 0, max: MAX_MTOKENS },
  ],
  idle_burn: [{ key: "tokens", unit: "M tokens", label: "Tokens while no lane builds, in millions", kind: "mtokens", min: 0.000001, max: MAX_MTOKENS }],
  rate_spike: [
    { key: "multiple", unit: "× normal", label: "Times a normal hour", kind: "multiple", min: 1, max: 1000 },
    { key: "min_tokens_per_hour", unit: "M tokens", label: "And at least this many tokens in the hour, in millions", kind: "mtokens", min: 0, max: MAX_MTOKENS },
  ],
};

/** "5.6M", "450k", "1.2B", "820": a token count short enough for a sentence. */
export function compactTokens(value: number): string {
  if (!Number.isFinite(value)) return "?";
  const abs = Math.abs(value);
  const fmt = (n: number, suffix: string): string => `${Number(n.toPrecision(3)).toString()}${suffix}`;
  if (abs >= 1e9) return fmt(value / 1e9, "B");
  if (abs >= 1e6) return fmt(value / 1e6, "M");
  if (abs >= 1e3) return fmt(value / 1e3, "k");
  return String(Math.round(value));
}

/** A stored value as the field shows it: tokens in millions with no trailing zeros, anything else as is. */
export function fieldText(field: UsageField, value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "";
  if (field.kind !== "mtokens") return String(value);
  return String(Number((value / 1e6).toFixed(6)));
}

/** The draft: per rule, per field, the text in the box. */
export type UsageDraft = Readonly<Record<UsageRule, Readonly<Record<string, string>>>>;

export function draftFromChecks(checks: UsageChecks | null | undefined): UsageDraft {
  const out = {} as Record<UsageRule, Record<string, string>>;
  for (const rule of USAGE_RULE_ORDER) {
    const stored = (checks?.[rule] ?? {}) as Record<string, number | undefined>;
    out[rule] = Object.fromEntries(USAGE_FIELDS[rule].map((f) => [f.key, fieldText(f, stored[f.key])]));
  }
  return out;
}

/** One field's text as its stored value, or what is wrong with it. An empty box is `undefined`. */
export function parseField(field: UsageField, text: string): { readonly value: number | undefined } | { readonly error: string } {
  const t = text.trim();
  if (t === "") return { value: undefined };
  const n = Number(t);
  if (!Number.isFinite(n)) return { error: "A number" };
  if (field.kind === "int") {
    if (!Number.isInteger(n) || n < field.min || n > field.max) return { error: `A whole number, ${field.min} to ${field.max}` };
    return { value: n };
  }
  if (field.kind === "multiple") {
    if (n < field.min || n > field.max) return { error: `${field.min} to ${field.max}` };
    return { value: n };
  }
  if (n < field.min || n > field.max) return { error: field.min === 0 ? "0 or more" : "More than 0" };
  return { value: Math.round(n * 1e6) };
}

export interface RuleRead {
  /** The rule's stored shape, or `undefined` when every box is empty (the rule is off). */
  readonly value: Readonly<Record<string, number>> | undefined;
  /** Field key → what is wrong with it. A pair rule with one box filled names the empty one. */
  readonly errors: Readonly<Record<string, string>>;
}

/** One rule's boxes read together. */
export function readRule(rule: UsageRule, texts: Readonly<Record<string, string>>): RuleRead {
  const fields = USAGE_FIELDS[rule];
  const errors: Record<string, string> = {};
  const value: Record<string, number> = {};
  for (const f of fields) {
    const read = parseField(f, texts[f.key] ?? "");
    if ("error" in read) errors[f.key] = read.error;
    else if (read.value !== undefined) value[f.key] = read.value;
  }
  const filled = Object.keys(value).length + Object.keys(errors).length;
  if (filled === 0) return { value: undefined, errors };
  for (const f of fields) {
    if (f.optional !== true && value[f.key] === undefined && errors[f.key] === undefined) errors[f.key] = "Needed with the other value";
  }
  return { value: Object.keys(errors).length > 0 ? undefined : value, errors };
}

/**
 * The checks to save from the draft, on `base`'s cadence and mutes; or `undefined` while a box is wrong. A rule whose
 * boxes are all empty is left out (off). A value the owner did not touch keeps its exact stored number, so saving
 * Wright's draft unchanged saves it byte for byte.
 */
export function checksFromDraft(draft: UsageDraft, base: UsageChecks): UsageChecks | undefined {
  const out: Record<string, unknown> = { every_minutes: base.every_minutes };
  for (const rule of USAGE_RULE_ORDER) {
    const read = readRule(rule, draft[rule]);
    if (Object.keys(read.errors).length > 0) return undefined;
    if (read.value === undefined) continue;
    const stored = (base[rule] ?? {}) as Record<string, number | undefined>;
    const kept: Record<string, number> = {};
    for (const f of USAGE_FIELDS[rule]) {
      const v = read.value[f.key];
      if (v === undefined) continue;
      const orig = stored[f.key];
      kept[f.key] = orig !== undefined && fieldText(f, orig) === (draft[rule][f.key] ?? "").trim() ? orig : v;
    }
    out[rule] = kept;
  }
  const muted = (base.muted ?? []).filter((r) => out[r] !== undefined);
  if (muted.length > 0) out.muted = muted;
  return out as unknown as UsageChecks;
}

/** Whether two drafts read the same (what Save compares against the stored checks). */
export function sameDraft(a: UsageDraft, b: UsageDraft): boolean {
  return USAGE_RULE_ORDER.every((rule) => USAGE_FIELDS[rule].every((f) => (a[rule][f.key] ?? "").trim() === (b[rule][f.key] ?? "").trim()));
}

/**
 * What each rule watches for, in plain words. D139: a row's status line never repeats its control's value, so the
 * numbers are only in the boxes, each with its unit.
 */
export const RULE_MEANING: Readonly<Record<UsageRule, string>> = {
  heavy_session: "One session goes past its kind's usual top by this many times, or past this many tokens.",
  repeat_wake: "One key wakes a run this many times within these minutes, with nothing changing.",
  overhead_share: "Wakes, checks and messages pass this share of the day, once the day has this many tokens.",
  idle_burn: "A run spends this many tokens while no lane builds.",
  rate_spike: "An hour runs this many times a normal hour, and past this many tokens.",
};

/** The kernel's basis line with its long counts shortened: "the 99th percentile used 5,560,971 tokens" → "… 5.56M tokens". */
export function compactNumbersIn(text: string): string {
  return text.replace(/\b\d{1,3}(?:,\d{3})+\b/g, (m) => compactTokens(Number(m.replace(/,/g, ""))));
}
