// Which addresses in a reply are links (D226): the owner's own email accounts, each to its page in Integrations. Read from
// `GET /connectors` when a thread with an address in it opens and after each `connector_status` event. A component that draws nothing, so the live
// feed it follows never redraws the thread.
import { useEffect } from "react";
import type { ConnectorsResponse, StudioBridge } from "../../api/contract";
import { useLiveStore } from "../../store/react";
import { gmailAddressLinks } from "../integrations/gmail-link";

export function AccountLinks({ api, onLinks }: { readonly api: StudioBridge; readonly onLinks: (links: ReadonlyMap<string, string>) => void }) {
  const { eventLog } = useLiveStore(api);
  const newest = eventLog.reduce((id, event) => (event.kind === "connector_status" ? event.id : id), 0);
  useEffect(() => {
    let live = true;
    api
      .request<ConnectorsResponse>({ method: "GET", path: "/connectors" })
      .then((answer) => {
        if (live && answer.ok) onLinks(gmailAddressLinks(answer.body));
      })
      // Without an answer an address stays plain text, which is still right.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api, newest, onLinks]);
  return null;
}
