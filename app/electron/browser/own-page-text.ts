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

const NEVER = "script, style, noscript, template, textarea, input, select, option, datalist, iframe, frame, object, embed, svg, canvas, audio, video, [contenteditable]:not([contenteditable=false i]), [role=textbox i], [role=searchbox i], [role=combobox i], [role=spinbutton i], .monaco-editor, .CodeMirror, .cm-editor, .ace_editor, .xterm, .mq-editable-field, math-field";
// By its name only where one can type: a button that is named so asks for none.
const PASSWORD = "input[type=password i], input:is([name*=passw i], [id*=passw i]):is(:not([type]), [type=text i]), input[autocomplete~=current-password i], input[autocomplete~=new-password i]";

/** What takes typing, or shows what Studio can't look into: covered in a picture of the page (D302). */
const COVER = `textarea, input:not([type=checkbox i], [type=radio i], [type=button i], [type=submit i], [type=reset i], [type=image i], [type=hidden i]), select, iframe, frame, object, embed, canvas, ${NEVER.slice(NEVER.indexOf("[contenteditable]"))}`;
const PART: readonly (readonly [string, string])[] = [
  ["button", "button, [role=button i], summary, input[type=submit i], input[type=button i], input[type=reset i]"],
  ["link", "a[href], [role=link i]"],
  ["heading", "h1, h2, h3, h4, h5, h6, [role=heading i]"],
  ["picture", "img, svg, video, picture, input[type=image i], [role=img i]"],
  ["list", "ul, ol, dl"],
  ["table", "table"],
  ["menu", "nav, [role=navigation i], [role=menu i], [role=menubar i]"],
  ["section", "section, header, footer, main, article, aside, form, fieldset, figure, dialog"],
];

const STILL_PART = `
// ---- A still: the parts in sight, and what to cover.
const parts = [];
const hex = (c) => c === undefined || c[3] < 0.1 ? null : "#" + c.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, "0")).join("");
const KINDS = ${JSON.stringify(PART)};
const own = (e) => [...kids(e)].some((k) => kind(k) === 3 && CharacterData.prototype.substringData.call(k, 0, 2000).trim() !== "");
const kindOf = (e) => KINDS.find(([, what]) => is(e, what))?.[0] ?? (own(e) ? "text" : undefined);
const rootOf = method(Node, "getRootNode");
const holdsIn = method(Node, "contains");
// Something else may lie over it, such as a dialog. Looked at where it would be clicked, and beside that.
const inFront = (e, at) => [[0.5, 0.5], [0.15, 0.3], [0.85, 0.7], [0.15, 0.7], [0.85, 0.3]].some(([x, y]) => {
  const root = rootOf(e);
  const hit = (kind(root) === 9 ? Document : ShadowRoot).prototype.elementFromPoint.call(root, at[0] + (at[2] - at[0]) * x, at[1] + (at[3] - at[1]) * y);
  return hit !== null && (hit === e || holdsIn(e, hit) || (getComputedStyle(e).pointerEvents === "none" && holdsIn(hit, e)));
});
// The owner may have pinched the page larger.
const lens = window.visualViewport;
const seenAt = (a) => [(a[0] - lens.offsetLeft) * lens.scale, (a[1] - lens.offsetTop) * lens.scale, (a[2] - lens.offsetLeft) * lens.scale, (a[3] - lens.offsetTop) * lens.scale];
const partOf = (e, name, outer, s, text) => {
  inTime();
  if (name === undefined || !s.seen) return undefined;
  const whole = place(box(e));
  const at = meet(meet(whole, view), outer.box);
  if (at[2] - at[0] < 4 || at[3] - at[1] < 4 || !inFront(e, at)) return undefined;
  const says = text.trim() !== "";
  return { kind: name, text: text.slice(0, 2000), at: seenAt(at), width: whole[2] - whole[0], height: whole[3] - whole[1], ink: says ? hex(s.ink) : null, ground: s.painted ? null : hex(s.ground), letters: says ? s.size : null };
};
// What holds no text for the reader, but is something to point at.
const alone = (e, s) => {
  if (s.whole === "all" || !is(e, "svg, video, input[type=submit i], input[type=button i], input[type=reset i], input[type=image i]")) return;
  const c = getComputedStyle(e);
  if (c.display === "none" || s.opacity * Number(c.opacity) < 0.1) return;
  const word = tag(e) === "input" && !is(e, "[type=image i]") ? getter(HTMLInputElement, "value")(e) : "";
  const ground = colour(c.backgroundColor);
  parts.push(partOf(e, kindOf(e), s, { seen: c.visibility === "visible", painted: false, ink: colour(c.webkitTextFillColor), ground: ground[3] === 0 ? s.ground : ground[3] < 0.99 ? undefined : ground, size: parseFloat(c.fontSize) }, word));
};
const covers = [];
let frames = 0;
const windowOf = getter(HTMLObjectElement, "contentWindow");
const slotOf = getter(Element, "assignedSlot");
const hostOf = getter(ShadowRoot, "host");
// What it is drawn in: the slot it was put in, or the element whose shadow tree it stands in.
const above = (e) => slotOf(e) ?? parent(e) ?? (kind(rootOf(e)) === 11 && rootOf(e) instanceof ShadowRoot ? hostOf(rootOf(e)) : null);
const join = (a, b) => b[2] > b[0] || b[3] > b[1] ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : a;
const around = (n) => { const all = new Range(); all.selectNodeContents(n); return all.getBoundingClientRect(); };
const cover = (within) => { for (const e of all(within, "*")) {
  inTime();
  const name = tag(e);
  const c = getComputedStyle(e);
  const inside = shadow(e);
  if (name === "object" ? (windowOf(e) ?? null) !== null : /^(?:i?frame|embed)$/.test(name)) frames += 1;
  // It would show what is typed a second time, elsewhere.
  if ((c.webkitBoxReflect || "none") !== "none") throw LATE;
  // A part of a page's own making that has a size and nothing in it to see draws in a way that Studio can't look into.
  const closed = name.includes("-") && inside === null && ![...kids(e)].some((k) => (kind(k) === 1 ? some(place(box(k))) : kind(k) === 3 && some(place(around(k)))));
  const typing = (e instanceof HTMLElement && (editable(e) === true || (editContext(e) ?? null) !== null)) || (c.webkitUserModify || "read-only") !== "read-only" || c.webkitTextSecurity !== "none";
  if (typing || closed || is(e, ${JSON.stringify(COVER)})) {
    let at = place(box(e));
    if (typing) {
      at = join(at, place(around(e)));
      // Tall letters and their shadows reach out of the lines.
      const more = parseFloat(c.fontSize) / 2 || 0;
      at = [at[0] - more, at[1] - more, at[2] + more, at[3] + more];
    }
    // The box of one within a line says nothing of how large it draws.
    if (closed && c.display === "inline" && some(at) && above(e) !== null) at = join(at, place(box(above(e))));
    // One that is turned or scaled and split over columns is drawn elsewhere than the browser says.
    for (let up = e; up !== null; up = above(up)) {
      const o = getComputedStyle(up);
      if ([o.transform, o.rotate, o.scale, o.perspective].some((v) => (v || "none") !== "none") && Element.prototype.getClientRects.call(up).length > 1) throw LATE;
    }
    // What scrolled out of its box isn't drawn. Only a box of a kind that surely cuts counts, and none beyond one that is placed freely.
    let on = c;
    for (let up = above(e); up !== null && !/absolute|fixed/.test(on.position); up = above(up)) {
      on = getComputedStyle(up);
      if (up !== root && up !== from("body") && /^(?:block|flow-root|list-item|flex|grid|inline-block|inline-flex|inline-grid)$/.test(on.display) && /hidden|auto|scroll/.test(on.overflow)) at = meet(at, place(box(up)));
    }
    at = meet(at, view);
    if (at[2] > at[0] && at[3] > at[1] && covers.push(at) > 2000) throw LATE;
  }
  if (inside) cover(inside);
} };
`;

/** `still`: not the page's whole text, but what is in sight, part by part, and what a picture of it has to cover (`own-page-still.ts`). */
function script(still: boolean): string {
  const began = !still ? "" : `const [from0, name] = [out.length, kindOf(e)];
  // Within a button nothing is a part of its own, and within a link or a heading no mere words are.
  const slot = s.whole === "all" || (s.whole === "words" && name === "text") ? undefined : parts.push(undefined) - 1;
  mine.whole = s.whole === "all" || name === "button" ? "all" : name === "link" || name === "heading" ? "words" : s.whole;`;
  const ended = !still ? "" : "if (slot !== undefined) parts[slot] = partOf(e, name, s, mine, out.slice(from0));";
  const answer = !still
    ? `{ address: from("URL"), text: out.slice(0, MAX + 1), cut: out.length > MAX, password: password(document) }`
    : `{ address: from("URL"), password: password(document), width: window.innerWidth, height: window.innerHeight, scale: lens.scale, frames, covers: covers.map(seenAt), parts: parts.filter((p) => p !== undefined).slice(0, 3000) }`;
  return `(() => {
const MAX = ${PAGE_TEXT_MAX};
const getter = (type, name) => { const get = Object.getOwnPropertyDescriptor(type.prototype, name)?.get; return (it) => get?.call(it); };
const method = (type, name) => (it, ...more) => type.prototype[name].apply(it, more);
const from = (name) => Reflect.get(Document.prototype, name, document);
const [kids, kind] = [getter(Node, "childNodes"), getter(Node, "nodeType")];
const [shadow, tag] = [getter(Element, "shadowRoot"), getter(Element, "localName")];
const [editable, editContext] = [getter(HTMLElement, "isContentEditable"), getter(HTMLElement, "editContext")];
const [wideOf, highOf, seenWide, seenHigh, acrossOf, downOf] = ["scrollWidth", "scrollHeight", "clientWidth", "clientHeight", "scrollLeft", "scrollTop"].map((name) => getter(Element, name));
const [is, box, has] = [method(Element, "matches"), method(Element, "getBoundingClientRect"), method(Element, "hasAttribute")];
const all = (root, what) => [...(kind(root) === 9 ? Document : DocumentFragment).prototype.querySelectorAll.call(root, what)];
const root = from("documentElement");
if (root === null || from("body") === null || from("designMode") === "on") return { address: from("URL"), text: "", cut: false, password: false };

// The page stands still while this runs, so it gives up in time. The answer is then none.
const LATE = {};
const end = performance.now() + 3000;
const inTime = () => { if (performance.now() > end) throw LATE; };

// Also one that is drawn as dots without being of that type, and in a frame of the same site. Another site's frame can't be looked into.
const inner = getter(HTMLIFrameElement, "contentDocument");
const password = (within) => all(within, ${JSON.stringify(PASSWORD)}).length > 0 || all(within, "*").some((e) => {
  inTime();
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

const meet = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const some = (a) => a[2] - a[0] >= 2 && a[3] - a[1] >= 2;
const place = (r) => [r.left, r.top, r.right, r.bottom];
const [left, top] = [-window.scrollX, -window.scrollY];
const page = [left, top, left + Math.max(root.scrollWidth, window.innerWidth), top + Math.max(root.scrollHeight, window.innerHeight)];

${still ? STILL_PART : ""}
// What may lie behind a text beside its own ancestors, such as the picture under a headline. Looked up only when it matters.
let grounds;
const behind = (at, ink) => {
  grounds ??= all(document, "*").slice(0, 20000).flatMap((e) => {
    inTime();
    if (is(e, "img, video, canvas, svg")) return [[place(box(e))]];
    const s = getComputedStyle(e);
    if (s.backgroundImage !== "none") return [[place(box(e))]];
    const c = colour(s.backgroundColor);
    return c[3] > 0.5 ? [[place(box(e)), c]] : [];
  }).slice(0, 3000);
  return grounds.some(([where, c]) => (c === undefined || !alike(c, ink)) && some(meet(at, where)));
};

// Some editors draw what is typed as ordinary text, under a field that can't be seen itself. What lies under such a field was typed,
// and so is all that scrolls under it. A field that takes no typing, or only a date, draws nothing there.
const parent = getter(Node, "parentElement");
const faint = (e) => { let shown = 1; for (let on = e; on && shown >= 0.1; on = parent(on)) shown *= Number(getComputedStyle(on).opacity); return shown < 0.1; };
const fields = [];
const find = (within) => { for (const e of all(within, "*")) {
  inTime();
  if (is(e, "textarea:read-write, input:read-write:not([type=date i], [type=time i], [type=month i], [type=week i], [type=datetime-local i], [type=checkbox i], [type=radio i], [type=file i], [type=button i], [type=submit i], [type=reset i], [type=image i], [type=range i], [type=color i], [type=hidden i])")) {
    const at = place(box(e));
    const s = getComputedStyle(e);
    // One behind the page is there to catch programs.
    if (some(at) && !(Number(s.zIndex) < 0) && (colour(s.webkitTextFillColor)[3] < 0.5 || faint(e)) && fields.push(at) > 2000) throw LATE;
  } else if (shadow(e)) find(shadow(e));
} };
const typed = (at) => { const [x, y] = [(at[0] + at[2]) / 2, (at[1] + at[3]) / 2]; return fields.some((f) => x >= f[0] && x <= f[2] && y >= f[1] && y <= f[3]); };
const size = (a) => Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
const covered = (pane) => fields.some((f) => size(meet(f, pane)) > 0.8 * size(pane));
const view = [0, 0, window.innerWidth, window.innerHeight];

let out = "";
let last;
const range = new Range();
const say = (t, s) => {
  const raw = CharacterData.prototype.substringData.call(t, 0, MAX * 2);
  const words = s.keeps ? raw.replace(/[^\\S\\n]+/g, " ") : raw.replace(/\\s+/g, " ");
  if (words.trim() === "") { if (last === s.block && words !== "") out += " "; return; }
  if (!s.seen || s.typed || s.size < 5) return;
  range.selectNodeContents(t);
  const lines = range.getClientRects();
  if (lines.length === 0 || lines[0].height < 5) return;
  const at = meet(place(range.getBoundingClientRect()), s.box);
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
  let mine = c.position === "fixed" ? s.still : c.position === "absolute" ? s.above : s.box;
  let under = s.typed;
  // What the outermost one clips is the window itself, and the owner scrolls that. The body clips by itself only if that one does too.
  if (e !== root && (e !== from("body") || getComputedStyle(root).overflow !== "visible") && c.display !== "contents" && c.overflow !== "visible" && !c.display.startsWith("inline ") && c.display !== "inline") {
    const edge = meet(mine, place(box(e)));
    under ||= covered(edge);
    // What can be scrolled into sight counts as shown, and nothing beyond. In a still nothing scrolls.
    const [r, wide, high] = [place(box(e)), Math.max(0, wideOf(e) - seenWide(e)), Math.max(0, highOf(e) - seenHigh(e))];
    const [across, down] = [acrossOf(e), downOf(e)];
    const back = [c.direction === "rtl" || across < 0 || /reverse|rl/.test(c.flexDirection + c.writingMode), down < 0 || /column-reverse/.test(c.flexDirection)];
    const reach = [r[0] - (back[0] ? wide : 0) - across, r[1] - (back[1] ? high : 0) - down, r[2] + (back[0] ? 0 : wide) - across, r[3] + (back[1] ? 0 : high) - down];
    const along = (how, i) => how === "visible" ? [mine[i], mine[i + 2]] : ${still ? "false" : "/auto|scroll/.test(how) && some(edge)"} ? [reach[i], reach[i + 2]] : [edge[i], edge[i + 2]];
    const [x, y] = [along(c.overflowX, 0), along(c.overflowY, 1)];
    mine = [x[0], y[0], x[1], y[1]];
  }
  // These hold what is fixed in them, as the window does otherwise.
  const holds = [c.transform, c.translate, c.rotate, c.scale, c.filter, c.backdropFilter, c.perspective].some((how) => (how ?? "none") !== "none") || /paint|layout|strict|content/.test(c.contain) || /transform|filter|perspective|translate|rotate|scale/.test(c.willChange);
  const own = colour(c.backgroundColor);
  const painted = c.webkitBackgroundClip === "text" && c.backgroundImage !== "none";
  return {
    opacity, box: mine, above: c.position === "static" && !holds ? s.above : mine, still: holds ? mine : s.still, typed: under,
    ground: painted ? s.ground : c.backgroundImage !== "none" || (own[3] > 0 && own[3] < 0.99) ? undefined : own[3] === 0 ? s.ground : own,
    painted: painted || (s.painted && own[3] === 0), ink: colour(c.webkitTextFillColor), seen: c.visibility === "visible", size: parseFloat(c.fontSize),
    block: /^(?:inline|contents|ruby)/.test(c.display) ? s.block : e, keeps: c.whiteSpaceCollapse !== "collapse",
  };
};
const walk = (e, s) => {
  inTime();
  if (out.length > MAX) return;
  if (tag(e) === "br") { last = undefined; return; }
  const mine = into(e, s);
  if (mine === undefined) ${still ? "return alone(e, s)" : "return"};
  ${began}
  const given = tag(e) === "slot" ? HTMLSlotElement.prototype.assignedNodes.call(e) : [];
  let inner = given.length > 0 ? given : [...kids(shadow(e) ?? e)];
  if (tag(e) === "details" && !has(e, "open")) inner = inner.filter((k) => kind(k) === 1 && tag(k) === "summary").slice(0, 1);
  for (const k of inner) {
    if (kind(k) === 3) say(k, mine);
    else if (kind(k) === 1) walk(k, mine);
    if (out.length > MAX) ${still ? "break" : "return"};
  }
  ${ended}
};
try {
  find(document);
  ${still ? "cover(document);\n  // While a page changes with a transition, what is drawn isn't where it says.\n  if ((from(\"activeViewTransition\") ?? null) !== null) return null;" : ""}
  walk(root, { opacity: 1, box: ${still ? "view" : "page"}, above: ${still ? "view" : "page"}, still: view, typed: false, ground: [255, 255, 255, 1], painted: false, block: root });
  return ${answer};
} catch (error) {
  if (error !== LATE) throw error;
  return null;
}
})()`;
}
export const PAGE_TEXT_SCRIPT = script(false);
export const PAGE_STILL_SCRIPT = script(true);
/** Answers true once the page has drawn what it says by now, after a transition that runs. */
export const PAGE_DRAWN_SCRIPT = `new Promise((done) => {
  const two = () => requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
  Promise.resolve(Object.getOwnPropertyDescriptor(Document.prototype, "activeViewTransition")?.get?.call(document)?.finished).then(two, two);
})`;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
// These are as in the kernel's `cleanText`, which refuses a text that they would still change.
/**
 * Characters that a reader can't see, or that reorder the ones they can: every one Unicode calls ignorable or a format, and private ones.
 * Kept are the Arabic number signs, which are visible, the flags of England, Scotland and Wales, and for now what `LINKING` looks at.
 */
const HIDING =
  /(?<kept>(?<=\u{1f3f4})\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}|[\u200c\u200d\ufe0e\ufe0f\u180b-\u180d\u180f\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2])|[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cs}]/gu;
/** More marks on one letter than any language writes. They would lie over each other, so nobody could tell how many there are. */
const MARKS = /([\p{M}\u200c\u200d]{8})[\p{M}\u200c\u200d]+/gu;
/**
 * The few that change how a visible neighbour is drawn stay, and only there: the joiners in an emoji or a script that needs them, the
 * choice of an emoji's look, and a Mongolian letter's form. This comes last, when their neighbours are the ones that stay.
 */
const LINKING =
  /(?<kept>(?<=\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?)\u200d(?=\p{Extended_Pictographic})|(?<=[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}]\p{M}*)(?:\u200d|\u200c(?=[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}]))|(?<=\p{Extended_Pictographic})[\ufe0e\ufe0f]|(?<=[0-9#*])\ufe0f(?=\u20e3)|(?<=[\u1820-\u18aa])[\u180b-\u180d\u180f])|[\u200c\u200d\ufe0e\ufe0f\u180b-\u180d\u180f]/gu;
/** The empty braille cell is a space to its readers. Cleaning a text twice changes nothing more. */
export const withoutHidden = (text: string): string => text.replaceAll("\u2800", " ").replace(HIDING, "$<kept>").replace(MARKS, "$1").replace(LINKING, "$<kept>");

const segments = new Intl.Segmenter("en", { granularity: "word" });
/** As the kernel's. */
const countWords = (text: string): number => Math.max([...segments.segment(text)].filter((part) => part.isWordLike === true).length, Math.ceil(text.length / 12));
const urlOf = (raw: unknown): URL | null => (typeof raw === "string" ? URL.parse(raw) : null);
const no = (why: Extract<OwnPageText, { ok: false }>["why"]): OwnPageText => ({ ok: false, why });

/** Whether the page at `address` may be read at all: undefined when it may. */
export function mayNotRead(address: string): { readonly ok: false; readonly why: "forbidden" | "unread" } | undefined {
  const url = urlOf(address);
  if (url === null || !/^https?:$/.test(url.protocol)) return { ok: false, why: "unread" };
  return forbiddenSite(url.hostname) === undefined ? undefined : { ok: false, why: "forbidden" };
}

/** Whether `address` is the page the owner was shown, without what follows `?` or `#`. */
export function isPage(address: string, shown: unknown): boolean {
  const url = urlOf(address);
  return url !== null && url.origin + url.pathname === shown;
}

/** A page's words on one line without what nobody sees, as the kernel takes them. */
export function onOneLine(text: string, most: number): string {
  let line = text.replace(CONTROL, " ");
  // A cut can leave a joiner without what it joined.
  for (let before; before !== line; ) {
    before = line;
    line = withoutHidden(line).replace(/\s+/g, " ").trim().slice(0, most).replace(/[\ud800-\udbff]$/, "");
  }
  return line;
}

/** What the script answered of the page at `address`, cleaned. */
export function cleanPageText(raw: unknown, address: string): OwnPageText {
  if (typeof raw !== "object" || raw === null) return no("unread");
  const { address: said, text, cut, password } = raw as Record<string, unknown>;
  const [url, own] = [urlOf(address), urlOf(said)];
  // The page moved on while it was read.
  if (url === null || own === null || !isPage(own.href, url.origin + url.pathname) || typeof text !== "string") return no("unread");
  if (password !== false) return no("password");
  const whole = text.slice(0, PAGE_TEXT_MAX).replace(/[\ud800-\udbff]$/, "").replace(/\r\n?/g, "\n").replace(CONTROL, "");
  const clean = withoutHidden(whole)
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\n ]*/g, "\n")
    .trim();
  return clean === "" ? no("empty") : { ok: true, site: url.hostname, text: clean, words: countWords(clean), cut: cut === true };
}
