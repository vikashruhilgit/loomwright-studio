// Filling a saved login into the page in front (D333): the scripts for the page, and what is made of their answers. When and for whom is
// `signed-in.ts`'s, which tab is `owner-browser.ts`'s.
//
// - They run only in the page itself, never in a frame of it, and in a JavaScript world of their own: the page can neither change how
//   they work nor read them. A page can name a field "querySelector" and so hide the document's own member of that name, so what a
//   document or a form has is reached through its prototype.
// - The page is looked at first (`LOOK`), which answers whether it asks for one password. At the owner's press the fields are chosen and
//   marked (`markScript`), and after the finger the very same fields are filled, if everything about them still holds (`fillScript`).
//   Another page has no mark, so one that slips in between gets nothing.
// - Once a password is filled in, the page has it. Until then it gets no field, no event and no answer. It can notice being looked at, so
//   every page is looked at alike, whether a login is saved for it or not.
// - A page that is out to hide something can: a layer that lets clicks through, or a field in the page's own colour, looks in order here.
// - The text of `fillScript` holds the password. It can't be overwritten, only let go.
import { siteAt } from "../../src/api/whose-site";

/** Neither the page's own world nor one of Studio's others. */
export const FILL_WORLD = 2302;
/** A page that is stuck may run the script much later. Then it does nothing. */
export const FILL_WITHIN_MS = 5_000;
const MOST_TARGETS = 50;

/** Defines `choose()`: the fields a login would go into, and where their form would send it, or null. */
const CHOOSE = `
const own = (type, name) => Object.getOwnPropertyDescriptor(type.prototype, name);
const listIn = (root) => (root instanceof ShadowRoot ? DocumentFragment : Document).prototype.querySelectorAll.call(root, "*");
const pointIn = (root, x, y) => (root instanceof ShadowRoot ? ShadowRoot : Document).prototype.elementFromPoint.call(root, x, y);
const attr = (e, name) => Element.prototype.getAttribute.call(e, name);
const parentOf = own(Node, "parentNode").get;
const above = (e) => { const slot = own(Element, "assignedSlot").get.call(e); if (slot !== null) return slot; const up = parentOf.call(e); return up instanceof ShadowRoot ? up.host : up instanceof Element ? up : null; };
const says = (e, words) => words.some((word) => (attr(e, "autocomplete") || "").toLowerCase().split(/\\s+/).includes(word));
// Drawn at all, wherever it lies.
const drawn = (e) => { if (!e.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) return false; const { width, height } = e.getBoundingClientRect(); return width > 1 && height > 1; };
// The owner sees it: large enough, in sight, not see-through, and nothing over it.
const plain = (e) => {
  if (!drawn(e)) return false;
  const { left, top, width, height } = e.getBoundingClientRect();
  if (width < 20 || height < 8) return false;
  let shows = 1;
  for (let up = e; up !== null; up = above(up)) {
    const style = getComputedStyle(up);
    shows *= Number(style.opacity);
    // A shadow hides nothing. Every other filter can, and a mask.
    if (style.filter !== "none" && !/^(drop-shadow\\((?:[^()]|\\([^()]*\\))*\\) ?)+$/.test(style.filter)) return false;
    if (style.maskImage !== "none") return false;
  }
  if (!(shows >= 0.5)) return false;
  const root = Node.prototype.getRootNode.call(e);
  const hit = (across) => {
    const top0 = pointIn(root, left + width * across, top + height / 2);
    if (top0 === e) return true;
    // Its own name often lies in it.
    for (let up = top0; up !== null; up = above(up)) if (up instanceof HTMLLabelElement) return up.control === e;
    return false;
  };
  return [0.15, 0.4, 0.65].filter(hit).length >= 2;
};
const called = (e) => ["name", "id"].map((what) => attr(e, what) || "").join(" ");
// Its names as words: "userNewPassword" and "user[new_password]" are both user, new, password.
const wordsOf = (e) => called(e).slice(0, 500).replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
const CODES = ["otp", "totp", "2fa", "mfa", "tfa", "cvv", "cvc", "csc", "captcha"];
const FRESH = ["code", "passcode", "pin", "token", "verification", "verify", "security", "new", "confirm", "confirmation", "repeat", "reg", "register", "registration", "signup", "create", "card"];
const FRESH_IN = /^(new|reg)_?pass|pass(word)?new$|^(otp|cvv|cvc)|(otp|cvv|cvc|code)$/;
// A code, a card's number or a new password, all of which are often asked for in a password field.
const isCode = (e) => says(e, ["new-password", "one-time-code"]) || /(^|\\s)cc-/i.test(attr(e, "autocomplete") || "") || wordsOf(e).some((word) => CODES.includes(word));
const other = (e) => isCode(e) || wordsOf(e).some((word) => FRESH.includes(word) || FRESH_IN.test(word));
const usable = (e) => !e.readOnly && !e.matches(":disabled");
const choose = () => {
  if (window !== window.top || self.origin !== location.origin || !isSecureContext) return null;
  const all = [];
  const walk = (root) => { for (const e of listIn(root)) { if (e instanceof HTMLInputElement) all.push(e); const inner = own(Element, "shadowRoot").get.call(e); if (inner !== null) walk(inner); } };
  walk(document);
  // More than one is a sign-up or a change of password, and so is one that asks for a new password.
  const secrets = all.filter((e) => (e.type === "password" || says(e, ["current-password", "new-password"])) && drawn(e));
  const [word] = secrets;
  if (secrets.length !== 1 || word.type !== "password" || other(word) || !usable(word) || !plain(word)) return null;
  const { form } = word;
  const names = all.filter((e) => e.form === form && ["text", "email", "tel"].includes(e.type) && !isCode(e) && !/passw|search|display/i.test(called(e)) && usable(e) && plain(e) && (Node.prototype.compareDocumentPosition.call(e, word) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
  // Without a form nothing says that a field above belongs to it, unless the field does.
  const name = names.filter((e) => says(e, ["username", "email"])).pop() || names.filter((e) => e.type === "email" || /user|login|mail|account|ident/i.test(called(e))).pop() || (form === null ? null : names.pop()) || null;
  const goes = [];
  if (form !== null) {
    const to = attr(form, "action");
    if (to) goes.push(to);
    // A form doesn't count its picture buttons among its elements.
    for (const e of [...own(HTMLFormElement, "elements").get.call(form), ...all.filter((e) => e.type === "image" && e.form === form)]) { const there = attr(e, "formaction"); if (there) goes.push(there); }
  }
  return { word, name, targets: goes.map((to) => URL.parse(to, own(Node, "baseURI").get.call(document))?.href.slice(0, 2000) ?? "") };
};`;

const inPage = (body: string): string => `(() => { try {${CHOOSE}\n${body}\n} catch { return null; } })()`;

/** Answers where the page's sign-in form would send a login, or null if there is none that Studio fills. */
export const LOOK_SCRIPT = inPage("return choose()?.targets ?? null;");
/** The same, and remembers the fields under `mark`. An older mark is gone then. */
export const markScript = (mark: string): string =>
  inPage(`globalThis.studioFill = undefined; const found = choose(); if (found === null) return null; globalThis.studioFill = { mark: ${JSON.stringify(mark)}, address: location.href, ...found }; return found.targets;`);
/**
 * Fills the fields under `mark`, once, and answers "filled". Everything is looked at again before each of the two, because the page hears
 * of the first. `until`: by the computer's clock.
 */
export const fillScript = (mark: string, origin: string, until: number, username: string, password: Buffer): string =>
  inPage(`
  const was = globalThis.studioFill;
  globalThis.studioFill = undefined;
  const holds = () => {
    if (was === undefined || was.mark !== ${JSON.stringify(mark)} || Date.now() > ${until} || location.origin !== ${JSON.stringify(origin)} || location.href !== was.address) return false;
    const now = choose();
    return now !== null && now.word === was.word && now.name === was.name && now.targets.join("\\n") === was.targets.join("\\n");
  };
  const put = (e, text) => {
    // As a page's own script does it: a page built with a framework notices no other way.
    own(HTMLInputElement, "value").set.call(e, text);
    for (const type of ["input", "change"]) EventTarget.prototype.dispatchEvent.call(e, new Event(type, { bubbles: true, composed: true }));
  };
  if (!holds()) return null;
  const name = ${JSON.stringify(username)};
  if (was.name !== null && name !== "") { put(was.name, name); if (!holds()) return null; }
  put(was.word, ${JSON.stringify(password.toString("utf8"))});
  return "filled";`);

/** Whether a page at `origin` answered that it has a form for a login, and that it goes to the same site over `https`. */
export function mayFill(answer: unknown, origin: string): boolean {
  if (!Array.isArray(answer) || answer.length > MOST_TARGETS) return false;
  return answer.every((to: unknown) => {
    const url = typeof to === "string" ? URL.parse(to) : null;
    // One that only names a script sends nothing by itself.
    return url !== null && (url.protocol === "javascript:" || (url.protocol === "https:" && siteAt(url.href) !== undefined && siteAt(url.href) === siteAt(origin)));
  });
}
