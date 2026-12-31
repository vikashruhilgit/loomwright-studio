// Automations (D326): one page in place of Playbooks and Schedules & triggers, with four tabs. Overview (`./Home.tsx`) is
// the page the owner approved; the two screens are whole in their own tabs, ⌘7 and ⌘8 still open them, and so do their
// old addresses; History is everything that fired. One playbook, trigger or past fire has an address of its own.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StudioBridge } from "../../api/contract";
import { getBridge } from "../../api/bridge";
import { type Command, commandRegistry } from "../../commands/registry";
import { useKernelReach, withLastKnown } from "../../shell/last-known";
import { useResource } from "../../store/react";
import { navigate } from "../chat/model";
import { type CameFrom, PlaybooksScreen, useRowKeys } from "../playbooks/PlaybooksScreen";
import { PlaybooksSubtitle } from "../playbooks/subtitle";
import { SCHEDULES_GROUP } from "../schedules/commands";
import { SchedulesScreen } from "../schedules/SchedulesScreen";
import { Subtitle as ScheduleSubtitle } from "../schedules/Subtitle";
import type { ScreenDefinition } from "../types";
import { FireDetail } from "./FireDetail";
import { HistoryList } from "./HistoryList";
import { Home } from "./Home";
import { Tabs } from "./Tabs";
import { HISTORY_HASH, HISTORY_NAME, MISSED_HASH, PLAYBOOKS_HASH, PLAYBOOKS_NAME, SCHEDULES_HASH, SCHEDULES_NAME, parseAutomationsHash, triggerHash } from "./route";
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

/** "Show missed fires" is there wherever its fires are listed; Schedules & triggers has its own, beside Refresh. */
const MISSED: Command = {
  id: "automations.show-missed",
  title: "Show missed fires",
  group: SCHEDULES_GROUP,
  keywords: ["not fired", "history", "paused", "kill switch", "trigger", "schedule"],
  run: () => navigate(MISSED_HASH),
};

function History({ api, missed }: { readonly api: StudioBridge; readonly missed: boolean }) {
  const triggers = useResource("triggers", api)?.data?.triggers;
  const playbooks = useResource("playbooks", api)?.data?.playbooks;
  const { offline } = useKernelReach(api);
  useEffect(() => commandRegistry.register("automations", [MISSED]), []);
  const root = useRef<HTMLDivElement>(null);
  useRowKeys(root);
  return (
    <div ref={root} className="automations" data-testid="automations-history" data-offline={offline ? "true" : undefined}>
      <HistoryList api={api} triggers={triggers} playbooks={playbooks} offline={offline} missed={missed} />
    </div>
  );
}

function Automations() {
  const api = getBridge() as StudioBridge | undefined;
  const hash = useHash();
  const { tab, id, missed } = parseAutomationsHash(hash);
  const [came, setCame] = useState<CameFrom | undefined>(undefined);
  // Every page here is in the shell's one scroller: a new one starts at its top. Going back puts the old place back after this.
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scroller = root.current?.closest(".content");
    if (scroller != null) scroller.scrollTop = 0;
  }, [hash]);
  if (api === undefined) {
    return (
      <div className="automations" data-testid="screen-automations">
        <p className="auto-none">This window has no connection to the kernel, so there is nothing to show.</p>
      </div>
    );
  }
  let page;
  if (tab === "playbooks") {
    page =
      id === undefined ? (
        <PlaybooksScreen key="list" api={api} came={came} />
      ) : (
        <PlaybooksScreen
          key={id}
          api={api}
          opened={{
            id,
            onUp: (notice) => {
              setCame({ id, ...(notice === undefined ? {} : { notice }) });
              navigate(PLAYBOOKS_HASH);
            },
          }}
        />
      );
  } else if (tab === "schedules") {
    page = <SchedulesScreen api={api} address={{ id, open: (next) => navigate(next === undefined ? SCHEDULES_HASH : triggerHash(next)) }} />;
  } else if (tab === "history") {
    page = id === undefined ? <History key={missed === true ? "missed" : "all"} api={api} missed={missed === true} /> : <FireDetail key={id} api={api} id={id} onUp={() => navigate(HISTORY_HASH)} />;
  } else page = <Home api={api} />;
  return (
    <div ref={root} className="auto-page">
      <Tabs api={api} at={tab} />
      {page}
    </div>
  );
}

function HomeCount({ api }: { readonly api: StudioBridge }) {
  const playbooks = useResource("playbooks", api)?.data?.playbooks;
  const triggers = useResource("triggers", api)?.data?.triggers;
  const { offline } = useKernelReach(api);
  if (playbooks === undefined || triggers === undefined) return null;
  return <span data-testid="automations-count">{withLastKnown(countWords(playbooks, triggers), offline)}</span>;
}

function Subtitle() {
  const { tab } = parseAutomationsHash(useHash());
  const api = getBridge() as StudioBridge | undefined;
  if (tab === "schedules") return <ScheduleSubtitle />;
  if (tab === "playbooks") return <PlaybooksSubtitle />;
  return api === undefined || tab === "history" ? null : <HomeCount api={api} />;
}

export const screen: ScreenDefinition = {
  id: "automations",
  title: NAME,
  nav: { label: NAME, order: 7 },
  parts: [
    { id: "playbooks", title: PLAYBOOKS_NAME, hash: PLAYBOOKS_HASH, shortcut: "⌘7" },
    { id: "schedules", title: SCHEDULES_NAME, hash: SCHEDULES_HASH, shortcut: "⌘8" },
    { id: "history", title: HISTORY_NAME, hash: HISTORY_HASH },
  ],
  formerly: ["playbooks", "schedules"],
  Component: Automations,
  Subtitle,
};
