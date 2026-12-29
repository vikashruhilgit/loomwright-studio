// Browser: Studio's own browser (D230). This file is the frame: the sidebar entry, the space around the parts, and nothing of
// what they show. The entry stays away until a part has something to show, so an owner never opens an empty page.
import { getBridge } from "../../api/bridge";
import type { StudioBridge } from "../../api/contract";
import type { ScreenDefinition } from "../types";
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
  return (
    <section className="browser" data-testid="screen-browser" aria-label="Browser">
      {api === undefined || shown.length === 0 ? <p className="browser-empty">There is nothing here yet.</p> : shown.map(({ Component }, index) => <Component key={index} api={api} />)}
    </section>
  );
}

const bridge = getBridge() as StudioBridge | undefined;
const here = shownParts(bridge);

export const screen: ScreenDefinition = {
  id: "browser",
  title: "Browser",
  ...browserNav(here),
  ...(bridge === undefined ? {} : { Row: ({ talk }) => <BrowserRow api={bridge} talk={talk} />, NavList: () => <TabList api={bridge} /> }),
  Component: () => <BrowserScreen api={bridge} shown={here} />,
};
