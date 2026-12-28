// A Windows notification of Studio's: the kernel's title and words, and a press that opens the card it is about.
//
// The press is a `loomwright-studio://` link that Windows itself opens, not an event of this process: it works after
// Studio was quit, and whichever of Studio's processes posted it. The name on it is the app's (`APP_USER_MODEL_ID`).
// Nothing posts one yet: on Windows that is the keeper's work (job 11).
import type { Notification } from "electron";
import { DEEP_LINK_PREFIX } from "../src/screens/menubar/state";

/** `build.appId` in `package.json`: the installed shortcut carries it, and Windows takes the app's name from there. */
export const APP_USER_MODEL_ID = "dev.loomwright.studio";

export interface Notice {
  readonly id: number;
  readonly title: string;
  readonly body: string;
}

/** Windows refuses a whole notification over 5 KB, and shows four lines of its words. */
const BODY_LIMIT = 300;
const SHOWN_WITHIN_MS = 10_000;

/** Untrusted words as XML text. A sign XML can't hold is dropped, or Windows would refuse all of it. */
function xmlText(text: string): string {
  return Array.from(text)
    .filter((c) => /[\t\n\r\u0020-\ud7ff\ue000-\ufffd]/.test(c) || (c.codePointAt(0) ?? 0) > 0xffff)
    .join("")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function noticeXml({ id, title, body }: Notice): string {
  if (!Number.isSafeInteger(id) || id < 1) throw new TypeError("a notice needs its id");
  const words = Array.from(body);
  const short = words.length > BODY_LIMIT ? `${words.slice(0, BODY_LIMIT - 1).join("")}…` : body;
  return `<toast activationType="protocol" launch="${DEEP_LINK_PREFIX}${id}"><visual><binding template="ToastGeneric"><text>${xmlText(title)}</text><text>${xmlText(short)}</text></binding></visual></toast>`;
}

/** Whether Windows took it. Never throws. `create` is Electron's `Notification`, given by the caller. */
export function postNotice(notice: Notice, create: new (options: { toastXml: string }) => Notification): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const posted = new create({ toastXml: noticeXml(notice) });
      const timer = setTimeout(resolve, SHOWN_WITHIN_MS, false);
      const settle = (ok: boolean): void => {
        clearTimeout(timer);
        resolve(ok);
      };
      posted.once("show", () => settle(true));
      posted.once("failed", () => settle(false));
      posted.show();
    } catch {
      resolve(false);
    }
  });
}
