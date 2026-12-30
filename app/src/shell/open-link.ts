// D312: a link to a page outside Studio, pressed by the owner. When the page can't open, one line says so, the same one everywhere.
// A step that waits on its page (a sign-in, an app's setup) asks `openExternalUrl` itself and answers in its own place.
import type { StudioBridge } from "../api/contract";
import { openExternalUrl } from "../screens/integrations/actions";
import { menubarActions } from "../screens/menubar/MenubarHost";

export const NOT_OPENED = "The page didn't open.";

/** The site as an address names it; an address that names none is only "the page". */
function siteOf(url: string): string {
  try {
    return new URL(url).hostname || "the page";
  } catch {
    return "the page";
  }
}

export async function openLink(api: StudioBridge, url: string): Promise<void> {
  if (await openExternalUrl(api, url)) return;
  // A second press says it again, not twice.
  for (const { id, title } of menubarActions.getSnapshot().toasts) if (title === NOT_OPENED) menubarActions.dismiss(id);
  menubarActions.toast({ status: { state: "failed", label: "not opened" }, title: NOT_OPENED, body: `Studio couldn't open ${siteOf(url)} in your browser.` });
}
