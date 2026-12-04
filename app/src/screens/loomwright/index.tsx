// The Loomwright screen (lc-1, built by lc-3): the cockpit for running Loomwright across the owner's saved workspaces.
// Its sidebar entry sits after Tasks (order 6.5), with no shortcut; its glyph is `NAV_GLYPHS.loomwright` in
// `shell/Sidebar.tsx`. This module's one export is the screen the shell discovers
// (`import.meta.glob("./screens/*/index.tsx")` in App.tsx), which also routes every `#/loomwright…` hash here.
// Its commands register from `LoomwrightScreen` while it is mounted (`./commands.ts`), never here.
import type { StudioBridge } from "../../api/contract";
import { getBridge } from "../../api/bridge";
import type { ScreenDefinition } from "../types";
import { LoomwrightScreen } from "./LoomwrightScreen";
import "./loomwright.css";

/**
 * The screen the shell mounts. The bridge is the preload's `window.api`; a window with none (the shell rendered
 * without a preload) cannot reach a kernel, so it says so in one line. The shell draws the one `h1`.
 */
function LoomwrightRoute() {
  const api = getBridge() as StudioBridge | undefined;
  if (api === undefined) {
    return (
      <section className="loomwright" data-testid="screen-loomwright" data-route="no-bridge" aria-label="Loomwright">
        <div className="loomwright-pad">
          <p className="loomwright-note">This window has no connection to the kernel, so there is nothing to show.</p>
        </div>
      </section>
    );
  }
  return <LoomwrightScreen api={api} />;
}

export const screen: ScreenDefinition = {
  id: "loomwright",
  title: "Loomwright",
  nav: { label: "Loomwright", order: 6.5 },
  Component: LoomwrightRoute,
};
