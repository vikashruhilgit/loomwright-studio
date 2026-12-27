// One key map for both computers. A shortcut is written once, in the Mac's signs (`⌘K`, `⌘⇧K`, `⇧A`), and never by hand
// for Windows: there Ctrl stands for ⌘, both when a key is pressed (`commands/keyboard.ts`) and when a key is shown.
// `keys.test.ts` fails a screen that shows one of the signs without going through here.
import { platform } from "./platform";

/** The parts of a key event read here (a DOM or a React keyboard event). */
interface Modifiers {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}

const WINDOWS_NAMES: Readonly<Record<string, string>> = { "⌘": "Ctrl", "⌃": "Ctrl", "⇧": "Shift", "⌥": "Alt" };

/** A shortcut as this computer shows it: `⌘⇧K` on the Mac, `Ctrl+Shift+K` on Windows. A key with no sign stays as it is. */
export function showKeys(shortcut: string): string {
  if (platform() === "mac") return shortcut;
  const chars = Array.from(shortcut);
  const first = chars.findIndex((c) => WINDOWS_NAMES[c] === undefined);
  const signs = first === -1 ? chars : chars.slice(0, first);
  if (signs.length === 0) return shortcut;
  const key = chars.slice(signs.length).join("");
  return [...signs.map((c) => WINDOWS_NAMES[c]), key === "⏎" ? "Enter" : key].filter((part) => part !== "").join("+");
}

/** An `aria-keyshortcuts` value for this computer: `Meta+J` on the Mac, `Control+J` on Windows. */
export function ariaKeys(keys: string): string {
  return platform() === "mac" ? keys : keys.replace(/\bMeta\+/g, "Control+");
}

/** Whether the command key is held: ⌘ on the Mac, Ctrl on Windows. */
export function commandHeld(event: Modifiers): boolean {
  return platform() === "mac" ? event.metaKey : event.ctrlKey;
}

/** Ctrl with one of these is the text field's own on Windows: select all, copy, paste, cut, undo, redo. */
const FIELD_KEYS: ReadonlySet<string> = new Set(["a", "c", "v", "x", "y", "z"]);

/**
 * Whether a key pressed in a text field is the field's own, so no command may take it, whatever registers it. On the Mac
 * nothing is held back here: ⌘C and the others reach the field through the Edit menu, and no command uses them.
 */
export function belongsToField(event: Modifiers & { readonly key: string; readonly altKey: boolean }): boolean {
  return platform() === "windows" && event.ctrlKey && !event.metaKey && !event.altKey && FIELD_KEYS.has(event.key.toLowerCase());
}
