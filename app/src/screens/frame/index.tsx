// Frame (D338): pictures, moving pictures, reels, films and series. The screen is `./FrameScreen.tsx`; the shell
// discovers this module's `screen`.
import type { ScreenDefinition } from "../types";
import { FrameScreen } from "./FrameScreen";

export const screen: ScreenDefinition = {
  id: "frame",
  title: "Frame",
  nav: { label: "Frame", order: 6.7 },
  Component: FrameScreen,
};
