// The window's title bar: the Back control when there is somewhere to go back to (`NavBack.tsx`), then the screen's title (the shell draws the only h1) and, beside it, the count line the
// screen declares as `ScreenDefinition.Subtitle` (the mockup's `<h1>` then `<span class="cap">`). A screen that
// declares none gets the title alone, with no empty subtitle element. The talk's control, when given, ends the bar (`TalkView.tsx`).
import type { ReactNode } from "react";
import type { ScreenDefinition } from "../screens/types";
import { NavBack } from "./NavBack";
import { ScreenBoundary } from "./ScreenBoundary";

export function Titlebar({ screen, talk }: { readonly screen: ScreenDefinition; readonly talk?: ReactNode }) {
  const Subtitle = screen.Subtitle;
  return (
    <header className="titlebar">
      <NavBack />
      <h1 className="titlebar-title">{screen.title}</h1>
      {Subtitle === undefined ? null : (
        <span className="titlebar-subtitle" data-testid="titlebar-subtitle">
          <ScreenBoundary at={screen.id} instead={null}>
            <Subtitle />
          </ScreenBoundary>
        </span>
      )}
      {talk}
    </header>
  );
}
