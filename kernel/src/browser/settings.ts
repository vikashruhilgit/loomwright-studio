// Who may use Studio's browser, on which sites, with which model and within which limits (D230, step 5): the `browser` key
// of an agent's settings file. Absent is Off. Only the owner's Edit form writes it (`../agents/edit.ts`): the tools a
// session may propose a change with don't know the key, and refuse it.
//
// The kernel picks nothing (invariant 1): an agent that may browse has all four limits saved, or its file is refused.
// A leaf: zod only, since the settings reader every module loads imports it.
import { z } from "zod";

/** The most each limit takes: what the looking session can keep to. */
export const BROWSER_LIMIT_MAX = Object.freeze({ pages: 1_000, tokens: 100_000_000, pause_seconds: 600, minutes: 1_440 });
export const BROWSER_SITES_MAX = 100;

const upTo = (max: number): z.ZodNumber => z.number().int().min(1).max(max);
/** A site's name as an address has it: lower case, at least two parts, and never a number address. */
const SITE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?!\d+$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const browserSettingsSchema = z
  .object({
    access: z.enum(["off", "public", "sites"]),
    sites: z.array(z.string().regex(SITE, "must be a site such as nodejs.org")).max(BROWSER_SITES_MAX).optional(),
    /** `same`: the model the member's session runs on. `ask`: a card before each task. `use`: the owner's choice. */
    model: z.union([z.enum(["same", "ask"]), z.object({ use: z.string().min(1).max(200).regex(/^[\x21-\x7e]+$/, "must be a model's name") }).strict()]).optional(),
    limits: z.object({ pages: upTo(BROWSER_LIMIT_MAX.pages), tokens: upTo(BROWSER_LIMIT_MAX.tokens), pause_seconds: upTo(BROWSER_LIMIT_MAX.pause_seconds), minutes: upTo(BROWSER_LIMIT_MAX.minutes) }).strict().optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.access === "off") return;
    const missing = (path: string, message: string): void => ctx.addIssue({ code: "custom", path: [path], message });
    if (b.limits === undefined) missing("limits", "all four limits must be saved before the browser is on");
    if (b.model === undefined) missing("model", "the model for web pages must be saved before the browser is on");
    if (b.access === "sites" && (b.sites ?? []).length === 0) missing("sites", "at least one site must be listed");
  });
export type BrowserSettings = z.infer<typeof browserSettingsSchema>;
export type BrowserAccess = BrowserSettings["access"];

/** What `next` lets a member do in the browser that `old` doesn't, in the owner's words. A model or a limit is never a gain, as anywhere on the form. */
export function browserGains(old: BrowserSettings | undefined, next: BrowserSettings | undefined): string[] {
  const from = old?.access ?? "off";
  if (next === undefined || next.access === "off" || from === "public") return [];
  const sites = (next.sites ?? []).filter((site) => from === "off" || !(old?.sites ?? []).includes(site));
  if (next.access === "sites" && sites.length === 0) return [];
  const { pages, tokens } = next.limits as NonNullable<BrowserSettings["limits"]>;
  const count = (n: number): string => n.toLocaleString("en-US");
  return [next.access === "public" ? "Read any public page that allows it" : `Read pages on ${sites.join(", ")}`, `Use up to ${count(pages)} ${pages === 1 ? "page" : "pages"} and ${count(tokens)} tokens for each task`];
}
