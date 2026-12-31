// Reading the username and password that the owner has just typed in a page of their own (D328), so that Studio can offer to save them.
//
// - Asked only of the page itself in an ordinary tab, never of a frame in it, a kept tab or Wright's tab. `sign-in-hint.ts` says when.
// - It runs in a JavaScript world of its own, so a page can't change how it works. What the fields hold is still the page's to say: a
//   page can put anything there, and it is then offered for that page's own address and nothing else.
// - The password comes as numbers, one for each byte. A text couldn't be overwritten afterwards; these can.
import { okPassword, okUsername, siteFor } from "../wallet/logins";

export interface TypedLogin {
  /** The exact site of the page it was typed in. */
  readonly site: string;
  /** Empty where none was found. */
  readonly username: string;
  readonly password: Buffer;
}

/** `fields`: what counts as a password field, `codes`: as one for a code. `space`: the key was a space, which is part of a text while the keyboard is in one. */
export const readScript = (fields: string, codes: string, space: boolean): string => `(() => {
  const all = [];
  const walk = (root) => { for (const e of root.querySelectorAll("*")) { if (e instanceof HTMLInputElement) all.push(e); if (e.shadowRoot !== null) walk(e.shadowRoot); } };
  walk(document);
  let active = document.activeElement;
  while (active instanceof Element && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
  if (${String(space)} && (active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && !["button", "submit", "image", "checkbox", "radio"].includes(active.type)))) return null;
  const seen = (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && e.getBoundingClientRect().width > 1;
  const secret = (e) => e.matches(${JSON.stringify(fields)});
  const filled = all.filter((e) => secret(e) && e.value !== "" && seen(e));
  if (filled.length === 0) return null;
  const one = filled.includes(active) ? active : filled[filled.length - 1];
  const group = filled.filter((e) => e.form === one.form);
  // Where a password is changed, the new one comes last.
  const last = group[group.length - 1];
  const names = all.filter((e) => e.form === one.form && e.value.trim() !== "" && ["text", "email", "tel"].includes(e.type) && !secret(e) && !e.matches(${JSON.stringify(codes)}));
  const called = (e) => [e.name, e.id, e.placeholder, e.getAttribute("aria-label") || "", ...Array.from(e.labels || [], (l) => l.textContent)].join(" ").replace(/([a-z])([A-Z])/g, "$1 $2");
  // A password that the page shows is in a text field too, and so is the answer to a secret question. Neither may pass for a username.
  const same = (e) => group.some((p) => p.value === e.value);
  const hides = (e) => /pass|pwd|pw([^a-z]|$)|secret|answer|senha|contrase|clave|kennwort|parol|wachtwoord|haslo|пароль|密码|密碼|パスワード|비밀번호|(^|[^a-z])(pin|current|old|new|repeat|confirm)([^a-z]|$)/i.test(called(e));
  const says = (e) => /(^|\\s)(username|email)(\\s|$)/i.test(e.autocomplete || e.getAttribute("autocomplete") || "") || e.type === "email";
  const before = names.filter((e) => seen(e) && !same(e) && (says(e) || !hides(e)) && (e.compareDocumentPosition(group[0]) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
  const name = before.filter(says).pop() || before.pop() || names.find((e) => says(e) && !same(e));
  const bytes = new TextEncoder().encode(last.value);
  if (bytes.length > 1024) return null;
  return [location.origin, name === undefined ? "" : name.value.trim(), Array.from(bytes)];
})()`;

/** What the page answered, checked. `origin`: where the tab was when it was asked. The numbers are overwritten. */
export function readTyped(answer: unknown, origin: string): TypedLogin | undefined {
  if (!Array.isArray(answer)) return undefined;
  const [from, username, bytes] = answer as readonly unknown[];
  if (!Array.isArray(bytes)) return undefined;
  try {
    if (from !== origin || siteFor(origin) !== origin || typeof username !== "string" || !okUsername(username)) return undefined;
    if (bytes.length === 0 || bytes.length > 1_024 || !bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) return undefined;
    // Memory of its own, which nothing else shares.
    const password = Buffer.alloc(bytes.length);
    for (let at = 0; at < bytes.length; at += 1) password[at] = bytes[at] as number;
    if (okPassword(password)) return { site: origin, username, password };
    password.fill(0);
    return undefined;
  } finally {
    bytes.fill(0);
  }
}
