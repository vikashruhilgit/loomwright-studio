import type { ElectronApplication } from "@playwright/test";

/**
 * Has the open web page ask Chromium to fetch another page of its site ahead, and answers with what came of it, in Chromium's words.
 * It throws if Chromium never tried, so a test can't pass on that. `blocked: false` takes Studio's own check of requests off that page first.
 */
export const fetchAhead = (app: ElectronApplication, path: string, { blocked }: { readonly blocked: boolean }): Promise<string> =>
  app.evaluate(
    async ({ webContents }, { path: next, off }) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith("http"));
      if (contents === undefined) throw new Error("no page");
      if (off) contents.session.webRequest.onBeforeSendHeaders(null);
      const said: string[] = [];
      const listen = (_event: unknown, method: string, params: { key?: { url?: string }; status?: string; prefetchStatus?: string }): void => {
        if (method === "Preload.prefetchStatusUpdated" && params.key?.url?.endsWith(next) === true && params.status !== "Running") said.push(params.prefetchStatus ?? "");
      };
      // Studio has one of its own on a page it shows, and takes the page away when that ends.
      const ours = !contents.debugger.isAttached();
      if (ours) contents.debugger.attach("1.3");
      contents.debugger.on("message", listen);
      try {
        await contents.debugger.sendCommand("Preload.enable");
        const rule = JSON.stringify(JSON.stringify({ prefetch: [{ source: "list", urls: [next], eagerness: "immediate" }] }));
        // Chromium drops a rule for good when the page has only just come into sight, so the page asks until it is heard.
        for (let turn = 0; turn < 30 && said.length === 0; turn++) {
          await contents.executeJavaScript(`{ const s = document.createElement("script"); s.type = "speculationrules"; s.textContent = ${rule}; document.head.append(s); } 1`);
          await new Promise((done) => setTimeout(done, 500));
        }
      } finally {
        contents.debugger.off("message", listen);
        if (ours) contents.debugger.detach();
      }
      if (said[0] === undefined) throw new Error("Chromium never tried to fetch ahead");
      return said[0];
    },
    { path, off: !blocked },
  );
