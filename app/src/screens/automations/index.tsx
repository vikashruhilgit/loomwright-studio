// Automations (D326): one page in place of Playbooks and Schedules & triggers. `./Home.tsx` is the page; what those two
// screens did is unchanged and one press away, in the same components: every detail in a table, what is coming up and
// what happened, and one playbook or trigger from its row. Their old addresses and ⌘8 still open them here.
import { useEffect, useState } from "react";
import type { StudioBridge } from "../../api/contract";
import { getBridge } from "../../api/bridge";
import { Crumb } from "../../shell/Crumb";
import { useKernelReach, withLastKnown } from "../../shell/last-known";
import { useResource } from "../../store/react";
import { navigate } from "../chat/model";
import type { Notice } from "../playbooks/parts";
import { PlaybooksScreen } from "../playbooks/PlaybooksScreen";
import { PlaybooksSubtitle } from "../playbooks/subtitle";
import { SchedulesScreen } from "../schedules/SchedulesScreen";
import { Subtitle as ScheduleSubtitle } from "../schedules/Subtitle";
import type { ScreenDefinition } from "../types";
import { Home } from "./Home";
import { HOME_HASH, SCHEDULE_HASH, SCHEDULE_NAME, TABLE_NAME, parseAutomationsHash } from "./route";
import { countWords } from "./rows";
import "./automations.css";

function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = (): void => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash;
}

const NAME = "Automations";

function Automations() {
  const api = getBridge() as StudioBridge | undefined;
  const hash = useHash();
  const route = parseAutomationsHash(hash);
  const [came, setCame] = useState<{ readonly row?: string; readonly said?: Notice }>({});
  if (api === undefined) {
    return (
      <div className="automations" data-testid="screen-automations">
        <p className="auto-none">This window has no connection to the kernel, so there is nothing to show.</p>
      </div>
    );
  }
  const up = (row?: string, said?: Notice): void => {
    setCame({ ...(row === undefined ? {} : { row }), ...(said === undefined ? {} : { said }) });
    navigate(HOME_HASH);
  };
  if (route.at === "playbook") {
    return <PlaybooksScreen key={hash} api={api} opened={{ id: route.id, onUp: (said) => up(`playbook-${route.id}`, said) }} />;
  }
  if (route.at === "table") {
    return (
      <>
        <Crumb className="auto-crumb" parent={NAME} current={TABLE_NAME} onBack={() => up()} />
        <PlaybooksScreen key={hash} api={api} />
      </>
    );
  }
  if (route.at === "schedule") {
    return (
      <div className="auto-fill">
        <Crumb className="auto-crumb" parent={NAME} current={SCHEDULE_NAME} onBack={() => up(route.trigger === undefined ? undefined : `trigger-${route.trigger}`)} />
        <SchedulesScreen key={hash} api={api} opened={route.trigger} />
      </div>
    );
  }
  return <Home api={api} said={came.said} focusRow={came.row} />;
}

function HomeCount({ api }: { readonly api: StudioBridge }) {
  const playbooks = useResource("playbooks", api)?.data?.playbooks;
  const triggers = useResource("triggers", api)?.data?.triggers;
  const { offline } = useKernelReach(api);
  if (playbooks === undefined || triggers === undefined) return null;
  return <span data-testid="automations-count">{withLastKnown(countWords(playbooks, triggers), offline)}</span>;
}

function Subtitle() {
  const { at } = parseAutomationsHash(useHash());
  const api = getBridge() as StudioBridge | undefined;
  if (at === "schedule") return <ScheduleSubtitle />;
  if (at !== "home") return <PlaybooksSubtitle />;
  return api === undefined ? null : <HomeCount api={api} />;
}

export const screen: ScreenDefinition = {
  id: "automations",
  title: NAME,
  nav: { label: NAME, order: 7, shortcut: "⌘7" },
  parts: [{ id: "schedule", title: SCHEDULE_NAME, hash: SCHEDULE_HASH, shortcut: "⌘8" }],
  formerly: ["playbooks", "schedules"],
  Component: Automations,
  Subtitle,
};
