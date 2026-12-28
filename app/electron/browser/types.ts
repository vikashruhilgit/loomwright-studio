// Studio's browser (D230): the words the rest of the app shares with it. No Electron import, so the later steps' code
// and tests can load this file alone.
//
// Everything a page supplies (its title, text, links, field names and full address) is untrusted data (invariant 3). It is
// only ever a returned value. Reasons and messages are fixed sentences from this file, or the site check's own.

/** Why something was refused, failed or ended. The sentence for each is in `REASONS`. */
export const REASONS = Object.freeze({
  "not-web": "Studio's browser opens only http and https addresses.",
  "private-address": "That address is on this Mac or on a private network, so Studio's browser doesn't open it.",
  "not-found": "That site's name could not be found.",
  "site-not-allowed": "Studio has no permission to open this site.",
  "site-not-listed": "This site isn't on the list of sites it may open, so Studio hasn't opened it.",
  busy: "Studio's browser is still opening another page.",
  "no-page": "No page is open.",
  "no-search-box": "The page has no search box that Studio can use.",
  "link-gone": "That link is not on the page any more. Read the page again.",
  "page-changed": "The page changed while it was being read. Read it again.",
  "could-not-load": "The page could not be loaded.",
  "bad-certificate": "The site could not prove who it is, so the page was not opened.",
  "too-slow": "The page took too long to load, so it was closed.",
  "too-big": "The page used more data than Studio allows for one page, so it was closed.",
  "too-much-memory": "The page used more memory than Studio allows, so it was closed.",
  "not-answering": "The page stopped answering.",
  crashed: "The page crashed.",
  stopped: "Studio's browser was stopped.",
  download: "The page tried to download a file. Studio's browser doesn't download files.",
  "not-a-page": "That address is a PDF file, not a web page. Studio's browser doesn't open those.",
  permission: "The page asked for a permission. Studio's browser gives none.",
  "new-window": "The page tried to open another window. Studio's browser keeps to one page.",
  "client-certificate": "The site asked for a certificate from this Mac. Studio's browser sends none.",
  "site-password": "The site asked for a name and password before showing the page. Studio's browser sends none.",
  "outside-app": "The page tried to open something outside the browser.",
  "background-worker": "The page tried to leave code running in the background.",
} as const);
export type BrowserReason = keyof typeof REASONS;

export interface BrowserFailure {
  readonly ok: false;
  readonly reason: BrowserReason;
  /** A plain sentence for the owner. Never page content, and never an address. */
  readonly message: string;
  /** With `site-not-allowed`: what the site rules found, for the owner to see beside the message. */
  readonly site?: SiteRefusal;
}

/** Why the site rules (`site-rules.ts`) said no, and what the owner can do instead. */
export interface SiteRefusal {
  /** `not-known`: the site's rules could not be read, so Studio stays out. */
  readonly verdict: "forbidden" | "not-known";
  /** Studio's own list of sites, or the site's rules file. */
  readonly by?: "list" | "robots.txt";
  /** Where the rule was read. For `robots.txt` its host is whatever address was asked for, so untrusted like any address. */
  readonly source?: string;
  /** The day it was read, `YYYY-MM-DD`. */
  readonly readOn?: string;
  readonly ways: readonly string[];
}
export type BrowserResult<T> = { readonly ok: true; readonly value: T } | BrowserFailure;

export const failure = (reason: BrowserReason, message: string = REASONS[reason], site?: SiteRefusal): BrowserFailure => ({ ok: false, reason, message, ...(site === undefined ? {} : { site }) });

/**
 * Asked before a site is opened: for each address opened, each redirect, and each time the page moves itself. The
 * real one is `site-rules.ts`. `message` is shown to the owner, so it must be Studio's own words, never a page's.
 */
export type SiteCheck = (address: string) => Promise<{ readonly allowed: true } | { readonly allowed: false; readonly message: string; readonly site?: SiteRefusal }>;

/** Untrusted, all but `status`. */
export interface PageInfo {
  readonly address: string;
  readonly title: string;
  /** The site's HTTP answer: 200, 404. 0 when it is not known. */
  readonly status: number;
}

/** `id` is good for `follow` until the page changes or is read again. */
export interface PageLink {
  readonly id: string;
  readonly text: string;
  readonly address: string;
}

/** What a field is, never what is typed in it. */
export interface PageField {
  readonly kind: string;
  readonly name: string;
}

/** Untrusted text from the page. */
export interface PageReading extends PageInfo {
  readonly text: string;
  readonly links: readonly PageLink[];
  readonly fields: readonly PageField[];
  /** The page held more than a reading may carry. */
  readonly cut: boolean;
}

export type ScrollStep = "down" | "up" | "top" | "bottom";
export interface ScrollPlace {
  readonly top: number;
  readonly height: number;
  readonly atEnd: boolean;
}

/** Something that happened. `address` has no query and no fragment, and is still the page's own words. */
export interface BrowserEvent {
  readonly at: string;
  readonly kind: "opened" | "moved" | "read" | "scrolled" | "shown" | "hidden" | "refused" | "ended";
  readonly address?: string;
  readonly reason?: BrowserReason;
  /** With a refusal by the site rules. */
  readonly site?: SiteRefusal;
}

export interface BrowserLimits {
  /** From asking for a page to its text being there. */
  readonly loadMs: number;
  /** How long after its text is there a page may keep loading. Then the rest is stopped, and it counts as open. */
  readonly settleMs: number;
  /** How long a page may take to answer a read or a scroll. */
  readonly answerMs: number;
  /** What one page may bring over the network, as sent. */
  readonly pageBytes: number;
  /** What the page's own processes may hold. */
  readonly memoryBytes: number;
}

export const LIMITS: BrowserLimits = Object.freeze({
  loadMs: 30_000,
  settleMs: 5_000,
  answerMs: 10_000,
  pageBytes: 50 * 1024 * 1024,
  memoryBytes: 1024 * 1024 * 1024,
});
