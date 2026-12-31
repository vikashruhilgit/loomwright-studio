// The four tabs of Automations (D326), each an address: the page's own links, so the keyboard, Back and a screen reader
// treat them as such.
import type { StudioBridge } from "../../api/contract";
import { navigation } from "../../shell/navigation";
import { useResource } from "../../store/react";
import { type AutomationsTab, HISTORY_HASH, HISTORY_NAME, HOME_HASH, HOME_NAME, PLAYBOOKS_HASH, PLAYBOOKS_NAME, SCHEDULES_HASH, SCHEDULES_NAME } from "./route";

export function Tabs({ api, at }: { readonly api: StudioBridge; readonly at: AutomationsTab }) {
  const playbooks = useResource("playbooks", api)?.data?.playbooks.length;
  const triggers = useResource("triggers", api)?.data?.triggers.length;
  const tabs: readonly { readonly id: AutomationsTab; readonly name: string; readonly hash: string; readonly count?: number }[] = [
    { id: "home", name: HOME_NAME, hash: HOME_HASH },
    { id: "playbooks", name: PLAYBOOKS_NAME, hash: PLAYBOOKS_HASH, count: playbooks },
    { id: "schedules", name: SCHEDULES_NAME, hash: SCHEDULES_HASH, count: triggers },
    { id: "history", name: HISTORY_NAME, hash: HISTORY_HASH },
  ];
  return (
    <nav className="auto-tabs" aria-label="Automations" data-testid="automations-tabs">
      {tabs.map((t) => (
        <a
          key={t.id}
          href={t.hash}
          aria-current={t.id === at ? "page" : undefined}
          data-testid={`automations-tab-${t.id}`}
          onClick={(event) => {
            // A playbook opened in its table keeps the table's address: the tab goes up to it.
            if (window.location.hash === t.hash && navigation.up("")) event.preventDefault();
          }}
        >
          {t.name}
          {t.count === undefined ? null : <span className="auto-count">{t.count}</span>}
        </a>
      ))}
    </nav>
  );
}
