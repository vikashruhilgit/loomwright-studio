// Studio's browser on the Edit form (D230): what the form holds, what of it can't be saved yet, and the save's value. Plain
// TypeScript. The rules are the kernel's (`kernel/src/browser/settings.ts`).
import type { BrowserSettings, DetectedModel } from "../../api/contract";
import { countText } from "../../components/format";
import { limitOf, linesOf } from "./model";

export interface BrowserForm {
  readonly browserAccess: BrowserSettings["access"];
  /** One site per line. */
  readonly browserSites: string;
  /** `same`, `ask`, `use:<model>`, or blank until it is first saved. */
  readonly browserModel: string;
  readonly browserPages: string;
  readonly browserTokens: string;
  readonly browserPause: string;
  readonly browserMinutes: string;
}

export const BROWSER_ACCESS: readonly { readonly value: BrowserSettings["access"]; readonly label: string }[] = [
  { value: "off", label: "Off" },
  { value: "public", label: "Public pages" },
  { value: "sites", label: "Only these sites" },
];

type LimitKey = "browserPages" | "browserTokens" | "browserPause" | "browserMinutes";
/** `suggested` is only typed into the form when the browser is first picked: nothing holds until the owner saves it (D230). `max` is the kernel's. */
export const BROWSER_LIMITS: readonly { readonly key: LimitKey; readonly wire: keyof NonNullable<BrowserSettings["limits"]>; readonly label: string; readonly hint: string; readonly suggested: number; readonly max: number }[] = [
  { key: "browserPages", wire: "pages", label: "Pages", hint: "For one task", suggested: 25, max: 1_000 },
  { key: "browserTokens", wire: "tokens", label: "Tokens", hint: "For one task", suggested: 150_000, max: 100_000_000 },
  { key: "browserPause", wire: "pause_seconds", label: "Seconds between pages", hint: "On one site", suggested: 5, max: 600 },
  { key: "browserMinutes", wire: "minutes", label: "Minutes", hint: "Then the task ends", suggested: 30, max: 1_440 },
];

const USE = "use:";
export const useModel = (model: string): string => USE + model;
/** The model the owner chose, or undefined for the other settings. */
export const chosenModel = (setting: string): string | undefined => (setting.startsWith(USE) ? setting.slice(USE.length) : undefined);

export function browserFormOf(b: BrowserSettings | null): BrowserForm {
  const limit = (key: keyof NonNullable<BrowserSettings["limits"]>): string => (b?.limits === undefined ? "" : String(b.limits[key]));
  return {
    browserAccess: b?.access ?? "off",
    browserSites: (b?.sites ?? []).join("\n"),
    browserModel: b?.model === undefined ? "" : typeof b.model === "string" ? b.model : useModel(b.model.use),
    browserPages: limit("pages"),
    browserTokens: limit("tokens"),
    browserPause: limit("pause_seconds"),
    browserMinutes: limit("minutes"),
  };
}

/** Picking who may browse: what was never set starts with a suggestion, to see and change before saving. */
export function pickAccess(form: BrowserForm, browserAccess: BrowserForm["browserAccess"]): Partial<BrowserForm> {
  if (browserAccess === "off") return { browserAccess };
  const blank = BROWSER_LIMITS.filter((l) => form[l.key].trim() === "").map((l) => [l.key, String(l.suggested)]);
  return { browserAccess, ...(form.browserModel === "" ? { browserModel: "same" } : {}), ...(Object.fromEntries(blank) as Partial<BrowserForm>) };
}

export function browserLimitProblem(text: string, max: number): string | undefined {
  const n = limitOf(text);
  if (typeof n !== "number" || n < 1) return "A whole number, 1 or more";
  return n > max ? `At most ${countText(max)}` : undefined;
}

/** Why the browser part can't be saved yet, in one sentence. */
export function browserProblem(form: BrowserForm): string | undefined {
  if (form.browserAccess === "off") return undefined;
  if (form.browserAccess === "sites" && linesOf(form.browserSites).length === 0) return "Add at least one site first.";
  if (chosenModel(form.browserModel)?.trim() === "") return "Pick a model for web pages first.";
  const bad = BROWSER_LIMITS.map((l) => browserLimitProblem(form[l.key], l.max)).filter((p) => p !== undefined);
  if (bad.length === 0) return undefined;
  return bad.some((p) => !p.startsWith("At most")) ? "Each limit needs a whole number above zero." : "One of the limits is too high.";
}

/** The save's value. Off keeps what was saved before, so turning it on again starts from there. */
export function browserBody(was: BrowserForm, now: BrowserForm): BrowserSettings {
  const from = now.browserAccess === "off" ? was : now;
  const sites = linesOf((now.browserAccess === "sites" ? now : was).browserSites);
  const model = chosenModel(from.browserModel);
  const limits = BROWSER_LIMITS.map((l) => [l.wire, limitOf(from[l.key])] as const);
  return {
    access: now.browserAccess,
    ...(sites.length === 0 ? {} : { sites }),
    ...(from.browserModel === "" ? {} : { model: model === undefined ? (from.browserModel as "same" | "ask") : { use: model.trim() } }),
    ...(limits.some(([, n]) => n === undefined) ? {} : { limits: Object.fromEntries(limits) as unknown as NonNullable<BrowserSettings["limits"]> }),
  };
}

/** `https://www.NodeJS.org/en` as the site it is on, or undefined when it names none. */
export function siteOf(typed: string): string | undefined {
  const text = typed.trim();
  try {
    const { hostname } = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const site = hostname.replace(/\.$/, "").replace(/^www\.(?=.*\.)/, "");
    return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?!\d+$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(site) ? site : undefined;
  } catch {
    return undefined;
  }
}

export interface NamedModel {
  readonly name: string;
  /** `opus`, `sonnet`, `haiku`, or undefined when Studio can't tell. */
  readonly family: string | undefined;
}

/** A model as the owner knows it: "Opus 5.6" for `claude-opus-5-6` and for an alias that leads to it. */
export function namedModel(models: readonly DetectedModel[], model: string): NamedModel {
  const row = models.find((m) => m.value === model || m.resolved === model);
  const [, family, major, minor] = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/.exec(row?.resolved ?? model) ?? [];
  if (family !== undefined) return { name: `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor === undefined ? "" : `.${minor}`}`, family };
  const name = row === undefined || row.display_name === "" ? model : row.display_name;
  return { name, family: /opus|sonnet|haiku/i.exec(`${model} ${name}`)?.[0].toLowerCase() };
}
