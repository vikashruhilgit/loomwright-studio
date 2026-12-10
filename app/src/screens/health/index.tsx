// System health (D70): the machine and what is using it, opened from the Dock's first icon. No sidebar entry: the
// Dock's health glyph is its entry point (the owner's choice, 2026-12-10). The screen is `./HealthScreen.tsx`.
import { getBridge } from "../../api/bridge";
import type { StudioBridge } from "../../api/contract";
import type { ScreenDefinition } from "../types";
import { HealthScreen } from "./HealthScreen";
import { HEALTH_TEST_IDS } from "./model";
import "./health.css";

function HealthRoute() {
  const api = getBridge() as StudioBridge | undefined;
  if (api === undefined) {
    return (
      <div className="health" data-testid={HEALTH_TEST_IDS.screen}>
        <p className="health-detail">This window has no connection to the kernel.</p>
      </div>
    );
  }
  return <HealthScreen api={api} />;
}

export const screen: ScreenDefinition = {
  id: "health",
  title: "System health",
  Component: HealthRoute,
};
