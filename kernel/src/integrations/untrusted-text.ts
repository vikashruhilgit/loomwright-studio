// Text written by strangers (an email, a calendar event), made fit to read: nothing in it can hide or reorder what is
// shown. The caller still wraps it as data (invariant 3).

/** The most characters of a one-line field. */
const LINE_MAX = 1_000;
// eslint-disable-next-line no-control-regex
const CONTROL_BUT_LINES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
/** Characters that reorder or hide text: bidi controls, zero-width space, word joiner, byte-order mark, Unicode tags. Joiners stay: emoji and several scripts need them. */
export const HIDING = /[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu;

export const cleanBody = (text: string): string => text.replace(/\r\n?/g, "\n").replace(CONTROL_BUT_LINES, "").replace(HIDING, "");
export const cleanLine = (text: string): string => cleanBody(text).replace(/\s+/g, " ").trim().slice(0, LINE_MAX);

/** The UTF-8 bytes of `value` as JSON. */
export const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");
