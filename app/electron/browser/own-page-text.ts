// The text of a page of the owner's, read once because they opened "Ask Wright" beside it (D299). It goes to Studio's window, which
// shows it, and nowhere else before the owner's press.
//
// - The script runs in a JavaScript world of its own, so the page can't change the functions it uses. A page can still name a field
//   "childNodes" and so hide a form's own member of that name: every member is therefore reached through its prototype.
// - Left out: whatever can be typed in, pictures, frames, and text that the page doesn't show. A page can always find another way to
//   hide text. That is why the owner can read all of it first, and why the session that gets it has no tools (`ask-wright.ts` in the kernel).
// - The answer still comes from the page's process: only known fields count, of the right type and within the limits.
import type { OwnPageText } from "../../src/api/contract";
import { forbiddenSite } from "./site-list";

/** Neither the page's own world, Electron's, nor that of Wright's reader. */
export const TEXT_WORLD = 2301;
/** As the kernel takes it (`PAGE_TEXT_MAX`). */
export const PAGE_TEXT_MAX = 60_000;

const NEVER = "script, style, noscript, template, textarea, input, select, option, datalist, iframe, frame, object, embed, svg, canvas, audio, video, [contenteditable]:not([contenteditable=false i]), [role=textbox i], [role=searchbox i], [role=combobox i], [role=spinbutton i], .monaco-editor, .CodeMirror, .cm-editor, .ace_editor";
const PASSWORD = "input[type=password i], input[name*=passw i]:not([type=hidden i]), input[id*=passw i]:not([type=hidden i]), input[autocomplete~=current-password i], input[autocomplete~=new-password i]";

export const PAGE_TEXT_SCRIPT = `(() => {
const MAX = ${PAGE_TEXT_MAX};
const getter = (type, name) => { const get = Object.getOwnPropertyDescriptor(type.prototype, name)?.get; return (it) => get?.call(it); };
const method = (type, name) => (it, ...more) => type.prototype[name].apply(it, more);
const from = (name) => Reflect.get(Document.prototype, name, document);
const [kids, kind] = [getter(Node, "childNodes"), getter(Node, "nodeType")];
const [shadow, tag] = [getter(Element, "shadowRoot"), getter(Element, "localName")];
const [editable, editContext] = [getter(HTMLElement, "isContentEditable"), getter(HTMLElement, "editContext")];
const [is, box, has] = [method(Element, "matches"), method(Element, "getBoundingClientRect"), method(Element, "hasAttribute")];
const all = (root, what) => [...(kind(root) === 9 ? Document : DocumentFragment).prototype.querySelectorAll.call(root, what)];
const root = from("documentElement");
if (root === null || from("body") === null || from("designMode") === "on") return { address: from("URL"), text: "", cut: false, password: false };

// Also one that is drawn as dots without being of that type, and in a frame of the same site. Another site's frame can't be looked into.
const inner = getter(HTMLIFrameElement, "contentDocument");
const password = (within) => all(within, ${JSON.stringify(PASSWORD)}).length > 0 || all(within, "*").some((e) => {
  if (tag(e) === "input") return getComputedStyle(e).webkitTextSecurity !== "none";
  const more = shadow(e) ?? (tag(e) === "iframe" ? inner(e) : null);
  return more !== null && more !== undefined && password(more);
});

const pen = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
const colours = new Map();
const colour = (name) => {
  let rgba = colours.get(name);
  if (rgba === undefined) {
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = "transparent";
    pen.fillStyle = name;
    pen.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
    colours.set(name, (rgba = [r, g, b, a / 255]));
  }
  return rgba;
};
const alike = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 60;

const ALL = [-Infinity, -Infinity, Infinity, Infinity];
const meet = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const some = (a) => a[2] - a[0] >= 2 && a[3] - a[1] >= 2;
const place = (r) => [r.left, r.top, r.right, r.bottom];
const [left, top] = [-window.scrollX, -window.scrollY];
const page = [left, top, left + Math.max(root.scrollWidth, window.innerWidth), top + Math.max(root.scrollHeight, window.innerHeight)];

// What may lie behind a text beside its own ancestors, such as the picture under a headline. Looked up only when it matters.
let grounds;
const behind = (at, ink) => {
  grounds ??= all(document, "*").slice(0, 20000).flatMap((e) => {
    if (is(e, "img, video, canvas, svg")) return [[place(box(e))]];
    const s = getComputedStyle(e);
    if (s.backgroundImage !== "none") return [[place(box(e))]];
    const c = colour(s.backgroundColor);
    return c[3] > 0.5 ? [[place(box(e)), c]] : [];
  }).slice(0, 3000);
  return grounds.some(([where, c]) => (c === undefined || !alike(c, ink)) && some(meet(at, where)));
};

// Some editors draw what is typed as ordinary text, under a field that can't be seen itself. What lies under such a field was typed.
const fields = [];
const find = (within) => { for (const e of all(within, "*")) {
  if (is(e, "textarea, input:not([type=checkbox i], [type=radio i], [type=file i], [type=button i], [type=submit i], [type=reset i], [type=image i], [type=range i], [type=color i], [type=hidden i])")) {
    const s = getComputedStyle(e);
    if (Number(s.opacity) < 0.1 || colour(s.webkitTextFillColor)[3] < 0.1) fields.push(place(box(e)));
  } else if (shadow(e)) find(shadow(e));
} };
find(document);
const typed = (at) => { const [x, y] = [(at[0] + at[2]) / 2, (at[1] + at[3]) / 2]; return fields.some((f) => some(f) && x >= f[0] && x <= f[2] && y >= f[1] && y <= f[3]); };
const view = [0, 0, window.innerWidth, window.innerHeight];

let out = "";
let last;
const range = new Range();
const say = (t, s) => {
  const raw = CharacterData.prototype.substringData.call(t, 0, MAX * 2);
  const words = s.keeps ? raw.replace(/[^\\S\\n]+/g, " ") : raw.replace(/\\s+/g, " ");
  if (words.trim() === "") { if (last === s.block && words !== "") out += " "; return; }
  if (!s.seen || s.size < 5) return;
  range.selectNodeContents(t);
  const lines = range.getClientRects();
  if (lines.length === 0 || lines[0].height < 5) return;
  const at = meet(meet(place(range.getBoundingClientRect()), page), s.box);
  if (!some(at) || typed(at)) return;
  if (!s.painted && (s.ink[3] < 0.1 || (s.ground !== undefined && alike(s.ink, s.ground) && !behind(at, s.ink)))) return;
  out += last === s.block ? words : "\\n" + words;
  last = s.block;
};
const into = (e, s) => {
  if (is(e, ${JSON.stringify(NEVER)}) || editable(e) === true || (e instanceof HTMLElement && (editContext(e) ?? null) !== null)) return undefined;
  const c = getComputedStyle(e);
  if (c.display === "none" || c.contentVisibility === "hidden" || (c.webkitUserModify || "read-only") !== "read-only" || c.webkitTextSecurity !== "none") return undefined;
  const opacity = s.opacity * Number(c.opacity) * Number(/opacity\\(([\\d.]+)\\)/.exec(c.filter)?.[1] ?? 1);
  if (opacity < 0.1) return undefined;
  const loose = c.position === "absolute" || c.position === "fixed";
  if ((loose && c.clip !== "auto") || /^(?:inset\\((?:[5-9]\\d|100)(?:\\.\\d+)?%|(?:circle|ellipse)\\(0|polygon\\((?:0(?:px|%)? 0(?:px|%)?(?:, )?)+\\))/.test(c.clipPath)) return undefined;
  if (c.backfaceVisibility === "hidden" && c.transform !== "none" && new DOMMatrix(c.transform).m33 < 0) return undefined;
  // Scrolling doesn't bring what is fixed outside of the window into it.
  let mine = c.position === "fixed" ? (s.above === ALL ? view : ALL) : c.position === "absolute" ? s.above : s.box;
  // What the outermost two clip is the window itself, and the owner scrolls that.
  if (e !== root && e !== from("body") && c.display !== "contents" && c.overflow !== "visible" && !c.display.startsWith("inline ") && c.display !== "inline") {
    const edge = meet(mine, place(box(e)));
    // What can be scrolled into sight counts as shown.
    mine = /auto|scroll/.test(c.overflow) && some(edge) ? ALL : edge;
  }
  const own = colour(c.backgroundColor);
  const painted = c.webkitBackgroundClip === "text" && c.backgroundImage !== "none";
  return {
    opacity, box: mine, above: c.position === "static" && c.transform === "none" ? s.above : mine,
    ground: painted ? s.ground : c.backgroundImage !== "none" || (own[3] > 0 && own[3] < 0.99) ? undefined : own[3] === 0 ? s.ground : own,
    painted: painted || (s.painted && own[3] === 0), ink: colour(c.webkitTextFillColor), seen: c.visibility === "visible", size: parseFloat(c.fontSize),
    block: /^(?:inline|contents|ruby)/.test(c.display) ? s.block : e, keeps: c.whiteSpaceCollapse !== "collapse",
  };
};
const walk = (e, s) => {
  if (out.length > MAX) return;
  if (tag(e) === "br") { last = undefined; return; }
  const mine = into(e, s);
  if (mine === undefined) return;
  const given = tag(e) === "slot" ? HTMLSlotElement.prototype.assignedNodes.call(e) : [];
  let inner = given.length > 0 ? given : [...kids(shadow(e) ?? e)];
  if (tag(e) === "details" && !has(e, "open")) inner = inner.filter((k) => kind(k) === 1 && tag(k) === "summary").slice(0, 1);
  for (const k of inner) {
    if (kind(k) === 3) say(k, mine);
    else if (kind(k) === 1) walk(k, mine);
    if (out.length > MAX) return;
  }
};
walk(root, { opacity: 1, box: ALL, above: ALL, ground: [255, 255, 255, 1], painted: false, block: root });
return { address: from("URL"), text: out.slice(0, MAX + 1), cut: out.length > MAX, password: password(document) };
})()`;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
// These two are as in the kernel's `cleanText`, which refuses a text that they would still change.
/**
 * Characters that a reader can't see, or that reorder the ones they can: every one Unicode calls ignorable or a format, private ones and
 * the empty braille cell. Kept are the few that change how a visible neighbour is drawn, and only there: the joiners within an emoji or
 * a script that needs them, the choice of an emoji's look, and the Arabic number signs, which are visible.
 */
const HIDING =
  /(?<joiner>(?<=\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?)\u200d(?=\p{Extended_Pictographic})|(?<=[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}])[\u200c\u200d](?=[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}])|(?<=\p{Extended_Pictographic})[\ufe0e\ufe0f]|(?<=[0-9#*])\ufe0f(?=\u20e3)|[\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2])|[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cs}\u2800]/gu;
/** More marks on one letter than any language writes. They would lie over each other, so nobody could tell how many there are. */
const MARKS = /(\p{M}{8})\p{M}+/gu;

const segments = new Intl.Segmenter("en", { granularity: "word" });
/** As the kernel's. */
const countWords = (text: string): number => Math.max([...segments.segment(text)].filter((part) => part.isWordLike === true).length, Math.ceil(text.length / 12));
const urlOf = (raw: unknown): URL | null => (typeof raw === "string" ? URL.parse(raw) : null);
const no = (why: Extract<OwnPageText, { ok: false }>["why"]): OwnPageText => ({ ok: false, why });

/** Whether the page at `address` may be read at all: undefined when it may. */
export function mayNotRead(address: string): OwnPageText | undefined {
  const url = urlOf(address);
  if (url === null || !/^https?:$/.test(url.protocol)) return no("unread");
  return forbiddenSite(url.hostname) === undefined ? undefined : no("forbidden");
}

/** Whether `address` is the page the owner was shown, without what follows `?` or `#`. */
export function isPage(address: string, shown: unknown): boolean {
  const url = urlOf(address);
  return url !== null && url.origin + url.pathname === shown;
}

/** What the script answered of the page at `address`, cleaned. */
export function cleanPageText(raw: unknown, address: string): OwnPageText {
  if (typeof raw !== "object" || raw === null) return no("unread");
  const { address: said, text, cut, password } = raw as Record<string, unknown>;
  const [url, own] = [urlOf(address), urlOf(said)];
  // The page moved on while it was read.
  if (url === null || own === null || !isPage(own.href, url.origin + url.pathname) || typeof text !== "string") return no("unread");
  if (password !== false) return no("password");
  const clean = text
    .slice(0, PAGE_TEXT_MAX)
    .replace(/[\ud800-\udbff]$/, "")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL, "")
    .replace(HIDING, "$<joiner>")
    .replace(MARKS, "$1")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\n ]*/g, "\n")
    .trim();
  return clean === "" ? no("empty") : { ok: true, site: url.hostname, text: clean, words: countWords(clean), cut: cut === true };
}
