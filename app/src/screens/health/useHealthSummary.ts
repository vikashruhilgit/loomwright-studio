// The Dock's read of `GET /health/summary` (D70): the machine's numbers for the health glyph's tooltip, read every
// `DOCK_POLL_MS` while the kernel is live. A failed read keeps the last numbers; a kernel without the route (404)
// leaves the tooltip as the kernel word alone.
import { useEffect, useState } from "react";
import type { HealthSummary, HealthSummaryResponse, StudioBridge } from "../../api/contract";
import { DOCK_POLL_MS } from "./model";

export function useHealthSummary(api: StudioBridge, live: boolean, pollMs: number = DOCK_POLL_MS): HealthSummary | undefined {
  const [summary, setSummary] = useState<HealthSummary | undefined>(undefined);
  useEffect(() => {
    if (!live) return undefined;
    let alive = true;
    // One read at a time, like the page: a slow kernel answer is waited for, never overlapped by the next poll.
    let inFlight = false;
    const read = async (): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await api.request<HealthSummaryResponse>({ method: "GET", path: "/health/summary" });
        if (alive && result.ok && typeof result.body?.summary === "object" && result.body.summary !== null) setSummary(result.body.summary);
      } catch {
        // A failed IPC call keeps the last numbers.
      } finally {
        inFlight = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), pollMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [api, live, pollMs]);
  return summary;
}
