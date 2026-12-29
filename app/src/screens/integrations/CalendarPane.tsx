// Google Calendar's pane (D265): one connection, with the key and the setup of `./CalendarSetup.tsx`. Everything once it is
// connected is `./McpConnect.tsx`'s, as for every service.
import { useEffect, useRef } from "react";
import { navigation } from "../../shell/navigation";
import { useGmailSetup } from "./GmailSetup";
import { type McpConnectProps, ServicePane, useDisconnect } from "./McpConnect";
import { CALENDAR_HASH } from "./gmail-link";
import { mcpRowOf } from "./model";

/** `gmailKept` is the calendar's own unfinished setup. */
export function CalendarPane(props: Omit<McpConnectProps, "kind" | "row">) {
  const { rows, controller, gmailKept } = props;
  const row = mcpRowOf(rows, "google_calendar");
  const setup = useGmailSetup("integrations:calendar-steps", controller.attempt?.kind === "google_calendar" ? controller.attempt : undefined, gmailKept.setup, "google_calendar");
  const shared = { ...props, kind: "google_calendar" as const, setup };
  const disconnect = useDisconnect({ ...shared, accounts: row === undefined ? [] : [row] });
  return <ServicePane {...shared} row={row} disconnect={disconnect} others={[]} />;
}

/** `onLink` shows the calendar's pane when the address names it: a notice and a line in chat link there. */
export function useCalendarLink(onLink: () => void): void {
  const show = useRef(onLink);
  show.current = onLink;
  useEffect(() => {
    const follow = (event?: Event): void => {
      // D191: a return shows what was open there.
      if (event === undefined ? navigation.arrival === "return" : navigation.isReturn(event)) return;
      if (window.location.hash === CALENDAR_HASH) show.current();
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
}
