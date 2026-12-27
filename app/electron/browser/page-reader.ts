// What Studio's browser asks of a page (D230): its text, links and fields, and where it is scrolled to. The scripts run
// in a JavaScript world of their own, so the page can't change the functions they use, and they reach `document`'s
// members through `Document.prototype`, because a page can hide `document.body` behind an element named "body". The answer
// still comes from the page's process, so `cleanReading` keeps only known fields, of the right type and within the caps.
import type { PageField, PageLink, ScrollPlace, ScrollStep } from "./types";

/** Any number but 0 (the page's own world) and 999 (Electron's). */
export const READER_WORLD = 2300;

export const CAPS = Object.freeze({ text: 100_000, links: 500, fields: 200, label: 200, address: 2_000 });

const DOC = `const from = (name) => Reflect.get(Document.prototype, name, document);
const all = (what) => [...Document.prototype.querySelectorAll.call(document, what)];
const seen = (el) => Element.prototype.checkVisibility.call(el, { visibilityProperty: true });`;

export const READ_SCRIPT = `(() => { ${DOC}
const caps = ${JSON.stringify(CAPS)};
const line = (value) => String(value ?? "").replace(/\\s+/g, " ").trim().slice(0, caps.label);
const text = from("body")?.innerText ?? "";
const links = all("a[href]").filter((a) => /^https?:$/.test(a.protocol) && seen(a));
const fields = all("input:not([type=hidden]), textarea, select").filter(seen);
const named = (el) => line(el.getAttribute("aria-label") || [...(el.labels ?? [])].map((l) => l.innerText).join(" ") || el.getAttribute("placeholder") || el.getAttribute("name"));
return {
  address: from("URL"),
  title: line(from("title")),
  text: text.slice(0, caps.text),
  links: links.slice(0, caps.links).map((a) => ({ text: line(a.innerText || a.getAttribute("aria-label") || a.title), address: a.href })),
  fields: fields.slice(0, caps.fields).map((el) => ({ kind: el.localName === "input" ? el.type : el.localName, name: named(el) })),
  cut: text.length > caps.text || links.length > caps.links || fields.length > caps.fields,
}; })()`;

const SCROLL_TO: Readonly<Record<ScrollStep, string>> = {
  down: "root.scrollTop + root.clientHeight * 0.9",
  up: "root.scrollTop - root.clientHeight * 0.9",
  top: "0",
  bottom: "root.scrollHeight",
};
export const scrollScript = (step: ScrollStep): string => `(() => { ${DOC}
const root = from("scrollingElement") ?? from("documentElement");
root.scrollTo({ top: ${SCROLL_TO[step]}, behavior: "instant" });
return { top: root.scrollTop, height: root.scrollHeight, atEnd: root.scrollTop + root.clientHeight >= root.scrollHeight - 1 }; })()`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, cap: number): string => (typeof value === "string" ? value.slice(0, cap) : "");
const records = (value: unknown, cap: number): Record<string, unknown>[] => (Array.isArray(value) ? value.slice(0, cap).filter(isRecord) : []);

export interface CleanReading {
  /** Where the text came from, by the page's own word: only to compare with what the browser says. */
  readonly address: string;
  readonly title: string;
  readonly text: string;
  readonly links: readonly PageLink[];
  readonly fields: readonly PageField[];
  readonly cut: boolean;
}

export function cleanReading(raw: unknown): CleanReading | undefined {
  if (!isRecord(raw)) return undefined;
  const links = records(raw.links, CAPS.links)
    .filter((link) => typeof link.address === "string" && link.address.length <= CAPS.address && /^https?:\/\//.test(link.address))
    .map((link, index) => ({ id: `link-${index + 1}`, text: text(link.text, CAPS.label), address: text(link.address, CAPS.address) }));
  return {
    address: typeof raw.address === "string" ? raw.address : "",
    title: text(raw.title, CAPS.label),
    text: text(raw.text, CAPS.text),
    links,
    fields: records(raw.fields, CAPS.fields).map((field) => ({ kind: text(field.kind, CAPS.label), name: text(field.name, CAPS.label) })),
    cut: raw.cut === true,
  };
}

export function cleanPlace(raw: unknown): ScrollPlace | undefined {
  if (!isRecord(raw) || typeof raw.top !== "number" || typeof raw.height !== "number") return undefined;
  return { top: Math.round(raw.top), height: Math.round(raw.height), atEnd: raw.atEnd === true };
}
