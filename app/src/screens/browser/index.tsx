// Browser: Studio's own browser (D230). This file is the frame: the sidebar entry, the space around the parts, and nothing of
// what they show. The entry stays away until a part has something to show, so an owner never opens an empty page.
import { useEffect } from "react";
import type { ReactNode } from "react";
import { getBridge } from "../../api/bridge";
import type { StudioBridge } from "../../api/contract";
import { commandRegistry } from "../../commands/registry";
import type { ScreenDefinition } from "../types";
import { OwnPage, OwnRow } from "./OwnPage";
import { act, useOpenTab } from "./own-tabs";
import type { BrowserPart } from "./part";
import { signedInPart } from "./SignedInPart";
import { TabList } from "./TabList";
import { BrowserRow, taskPart } from "./TaskPart";
import "./browser.css";

const PARTS: readonly BrowserPart[] = [taskPart, signedInPart];

/** The parts this run of the app has. */
export function shownParts(api: StudioBridge | undefined, parts: readonly BrowserPart[] = PARTS): readonly BrowserPart[] {
  return api === undefined ? [] : parts.filter((part) => part.shows(api));
}

/** The sidebar entry: second, after Chat, and only with a part to show. */
export function browserNav(shown: readonly BrowserPart[]): Pick<ScreenDefinition, "nav"> {
  return shown.length === 0 ? {} : { nav: { label: "Browser", order: 1.5 } };
}

export function BrowserScreen({ api, shown }: { readonly api: StudioBridge | undefined; readonly shown: readonly BrowserPart[] }) {
  return api === undefined || shown.length === 0 ? <Frame><p className="browser-empty">There is nothing here yet.</p></Frame> : <Tab api={api} shown={shown} />;
}

function Frame({ children }: { readonly children: ReactNode }) {
  return (
    <section className="browser" data-testid="screen-browser" aria-label="Browser">
      {children}
    </section>
  );
}

/** The open tab: one of the owner's (D263), or Wright's with its parts. */
function Tab({ api, shown }: { readonly api: StudioBridge; readonly shown: readonly BrowserPart[] }) {
  const own = useOpenTab(api);
  useEffect(() => {
    if (api.ownTabs === undefined) return undefined;
    return commandRegistry.register("browser", [{ id: "browser.new-tab", title: "New tab", group: "Browser", shortcut: "⌘T", run: () => act(api, { do: "new" }) }]);
  }, [api]);
  return <Frame>{own === undefined ? shown.map(({ Component }, index) => <Component key={index} api={api} />) : <OwnPage api={api} tab={own} />}</Frame>;
}

/** The one row above the page, for the open tab. */
export function Row({ api, talk }: { readonly api: StudioBridge; readonly talk?: ReactNode }) {
  const own = useOpenTab(api);
  return own === undefined ? <BrowserRow api={api} talk={talk} /> : <OwnRow api={api} tab={own} talk={talk} />;
}

const bridge = getBridge() as StudioBridge | undefined;
const here = shownParts(bridge);

export const screen: ScreenDefinition = {
  id: "browser",
  title: "Browser",
  ...browserNav(here),
  ...(bridge === undefined ? {} : { Row: ({ talk }) => <Row api={bridge} talk={talk} />, NavList: () => <TabList api={bridge} /> }),
  Component: () => <BrowserScreen api={bridge} shown={here} />,
};
