// The Loomwright screen (lc-1): the cockpit for running Loomwright across the owner's saved workspaces. Its sidebar
// entry sits after Tasks (order 6.5), with no shortcut; its glyph is `NAV_GLYPHS.loomwright` in
// `shell/Sidebar.tsx`. This module's one export is the screen the shell discovers
// (`import.meta.glob("./screens/*/index.tsx")` in App.tsx), which also routes every `#/loomwright…` hash here.
import type { ScreenDefinition } from "../types";
import { LoomwrightScreen } from "./LoomwrightScreen";
import "./loomwright.css";

export const screen: ScreenDefinition = {
  id: "loomwright",
  title: "Loomwright",
  nav: { label: "Loomwright", order: 6.5 },
  Component: LoomwrightScreen,
};
