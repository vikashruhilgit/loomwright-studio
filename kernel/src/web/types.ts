// The words the copied files here share. `BrowserReason` is the part of the app's list that `addresses.ts` can answer.
//
// `addresses.ts`, `robots.ts`, `robots-read.ts`, `site-rules.ts` and `site-list.ts` are copies of the app's files of the
// same names (`app/electron/browser/`), because the kernel and the app share no code. They are the same rules Wright's
// own browsing keeps (D230, D249), so change both: `web-rules-mirror.test.ts` fails when a copy differs.
export type BrowserReason = "not-web" | "private-address" | "not-found" | "site-password";

/** Why the site rules said no, and what the owner can do instead. */
export interface SiteRefusal {
  /** `not-known`: the site's rules could not be read, so Studio stays out. */
  readonly verdict: "forbidden" | "not-known";
  /** Studio's own list of sites, or the site's rules file. */
  readonly by?: "list" | "robots.txt";
  readonly source?: string;
  readonly readOn?: string;
  readonly ways: readonly string[];
}
