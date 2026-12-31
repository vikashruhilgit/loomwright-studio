// What Wright can read for an idea, and whether it can today. Nothing is assumed: a service that isn't connected, or
// that Wright isn't allowed to use, can't be ticked, and says which of the two it is.
import type { ConnectionKind, ConnectorKind, ConnectorsResponse, RosterEntry } from "../../api/contract";
import { WRIGHT } from "../chat/model";
import type { SourceId } from "./ideas";

export type SourceState = "ready" | "not_connected" | "not_allowed" | "checking";

/** `kind`: the key Wright's ticks are under. `also`: another service with the same ticks (D320: a Yahoo mailbox's are under `gmail`). */
export const SOURCES: Readonly<Record<SourceId, { readonly name: string; readonly kind?: ConnectorKind; readonly also?: ConnectionKind }>> = {
  studio: { name: "Your chats, tasks and runs in Studio" },
  calendar: { name: "Calendar", kind: "google_calendar" },
  email: { name: "Email (Gmail or Yahoo)", kind: "gmail", also: "yahoo" },
  slack: { name: "Slack", kind: "slack" },
  github: { name: "GitHub", kind: "github" },
  jira: { name: "Jira", kind: "jira" },
  clickup: { name: "ClickUp", kind: "clickup" },
};

const WORKS: readonly string[] = ["connected", "expiring"];

/** Every source's state. `connectors` undefined: the kernel hasn't said yet, so nothing is claimed. */
export function sourceStates(connectors: ConnectorsResponse | undefined, roster: readonly RosterEntry[] | undefined): Readonly<Record<SourceId, SourceState>> {
  const grants = roster?.find((a) => a.id === WRIGHT)?.connector_grants;
  const stateOf = ({ kind, also }: { readonly kind?: ConnectorKind; readonly also?: ConnectionKind }): SourceState => {
    if (kind === undefined) return "ready";
    if (connectors === undefined || roster === undefined) return "checking";
    const rows = kind === "github" ? connectors.connectors.filter((c) => c.kind === kind) : (connectors.mcp_connections ?? []).filter((c) => c.kind === kind || c.kind === also);
    if (!rows.some((c) => WORKS.includes(c.status))) return "not_connected";
    const grant = grants?.[kind];
    return grant === undefined || grant.length === 0 ? "not_allowed" : "ready";
  };
  return Object.fromEntries((Object.keys(SOURCES) as SourceId[]).map((id) => [id, stateOf(SOURCES[id])])) as Record<SourceId, SourceState>;
}
