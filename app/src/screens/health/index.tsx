// System health (D70): the machine and what is using it, opened from the Dock's first icon. No sidebar entry: the
// Dock's health glyph is its entry point (the owner's choice, 2026-12-10). The screen is `./HealthScreen.tsx`; its
// Disk free block opens the disk detail page, `#/health/disk` (`./DiskScreen.tsx`, D133).
import { getBridge } from "../../api/bridge";
import type { StudioBridge } from "../../api/contract";
import type { ScreenDefinition } from "../types";
import { useEffect, useState } from "react";
import { DiskScreen } from "./DiskScreen";
import { isDiskHash } from "./disk-model";
import { HealthScreen } from "./HealthScreen";
import { HEALTH_TEST_IDS } from "./model";
import "./health.css";
import "./disk.css";

function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = (): void => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

function HealthRoute() {
  const api = getBridge() as StudioBridge | undefined;
  const hash = useHash();
  if (api === undefined) {
    return (
      <div className="health" data-testid={HEALTH_TEST_IDS.screen}>
        <p className="health-detail">This window has no connection to the kernel.</p>
      </div>
    );
  }
  return isDiskHash(hash) ? <DiskScreen api={api} /> : <HealthScreen api={api} />;
}

export const screen: ScreenDefinition = {
  id: "health",
  title: "System health",
  Component: HealthRoute,
};
