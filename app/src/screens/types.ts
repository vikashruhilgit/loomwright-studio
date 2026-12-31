// What a screen module exports. The shell discovers every
// `src/screens/<id>/index.tsx` on its own (`import.meta.glob` in App.tsx), so
// a screen item edits only its own directory, never a shared list.
import type { ComponentType, ReactNode } from "react";

export interface ScreenDefinition {
  /** The route: `#/<id>`. Matches the directory name. */
  readonly id: string;
  /** The title bar's text. */
  readonly title: string;
  /** A sidebar entry, in `order`; a screen without one is reached only by route (a deep link, the palette). */
  readonly nav?: { readonly label: string; readonly order: number; readonly shortcut?: string };
  /** Parts of this screen with a command of their own, in the palette and on the keyboard map. */
  readonly parts?: readonly { readonly id: string; readonly title: string; readonly hash: string; readonly shortcut?: string }[];
  /** Screens this one replaced: an old link to one opens this. */
  readonly formerly?: readonly string[];
  readonly Component: ComponentType;
  /** A sidebar group the screen owns, shown after the entries (Chat's Crew group). */
  readonly SidebarSection?: ComponentType;
  /** What the sidebar entry says beside its label (Chat's unread mark); it draws nothing while there is nothing to say. */
  readonly NavMark?: ComponentType;
  /** A count line the title bar shows beside the title ("12 tasks"); a screen without one shows the title alone. */
  readonly Subtitle?: ComponentType;
  /** One low row of its own instead of the title bar (Browser). It holds the screen's `<h1>`, and `talk` must be drawn in it. */
  readonly Row?: ComponentType<{ readonly talk?: ReactNode }>;
  /** A list right under the screen's sidebar entry, while the screen is open. */
  readonly NavList?: ComponentType;
}

/** A screen module: `export const screen: ScreenDefinition`. */
export interface ScreenModule {
  readonly screen: ScreenDefinition;
}
