// D222, part 4: `GET /power`, read while a page that shows it is open, and at once when keep
// awake changes. An older kernel has no such route: nothing shows.
import { useEffect } from "react";
import type { PowerAlertsBody, PowerAlertsResponse, PowerResponse, StudioBridge } from "../../api/contract";
import type { Reply } from "../schedules/model";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import type { PolledRead } from "../loomwright/cockpit-api";
import { onPowerChanged } from "./power-changed";

const POLL_MS = 5_000;

export const setPowerAlerts = (api: StudioBridge, body: PowerAlertsBody): Promise<Reply<PowerAlertsResponse>> => send(api, { method: "PUT", path: "/power/alerts", body });

export function usePower(api: StudioBridge, active = true): PolledRead<PowerResponse> {
  // Read often only while there is something to watch: keep awake can end by itself.
  const polled = usePolledRead(active ? "power" : "", () => send<PowerResponse>(api, { method: "GET", path: "/power" }), (body) => body.power?.power?.plugged_in === false || (body.power?.warnings?.length ?? 0) > 0 || (body.keep_awake?.choice ?? "off") !== "off", POLL_MS);
  const { reload } = polled;
  useEffect(() => (active ? onPowerChanged(reload) : undefined), [active, reload]);
  return polled;
}
