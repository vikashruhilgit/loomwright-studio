// Settings, Talk: whether Wright floats above other apps during a talk (D323). The main process keeps the choices
// (`electron/floating-settings.ts`), and a change shows at once.
import { useCallback, useEffect, useRef, useState } from "react";
import type { FloatingSettings, StudioBridge } from "../../api/contract";
import { WORDS } from "../../platform/words";
import { SETTINGS_TEST_IDS as IDS } from "./model";
import { Switch } from "./parts";

export function FloatingSection({ api, active }: { readonly api: StudioBridge; readonly active: boolean }) {
  const bridge = api.floating;
  const [settings, setSettings] = useState<FloatingSettings | null | undefined>(undefined);
  const [failed, setFailed] = useState<"read" | "save" | undefined>(undefined);
  // Only the newest answer counts.
  const asked = useRef(0);

  const ask = useCallback(async (call: Promise<FloatingSettings | null>, what: "read" | "save") => {
    const mine = (asked.current += 1);
    try {
      const next = await call;
      if (mine !== asked.current) return;
      setSettings(next);
      setFailed(undefined);
    } catch {
      if (mine === asked.current) setFailed(what);
    }
  }, []);
  useEffect(() => {
    if (active && bridge !== undefined) void ask(bridge.get(), "read");
  }, [active, bridge, ask]);

  if (bridge === undefined) return null;
  return (
    <section className="settings-blk" aria-labelledby="settings-h-floating" data-testid={IDS.talkFloating}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-floating">
          Above other apps
        </h2>
      </div>
      {settings === null ? (
        <p className="settings-notice" data-tone="neutral">
          Wright can't float above other apps here: this copy of Studio, or this version of {WORDS.system}, can't keep such a window from taking your keyboard.
        </p>
      ) : (
        <p className="settings-notice" data-tone="neutral">
          Only during a talk. <b>When you share your whole screen, others see it too,</b> with what you and Wright say. It never shows what is on a card. Hide it and it stays away until your next talk, or until you show it again from Studio's icon at the top of the screen.
        </p>
      )}
      {failed === undefined ? null : (
        <p className="settings-notice" data-tone="danger" role="alert">
          {failed === "save" ? "That change wasn't saved. Try again." : "Studio couldn't read this setting. Open this page again."}
        </p>
      )}
      {settings === undefined || settings === null ? null : (
        <ul className="settings-box" aria-label="Above other apps">
          <li>
            <span className="settings-ttext">
              <b>Float above other apps</b>
              <span className="settings-cap">Wright shows while you talk and another app is in front.</span>
            </span>
            <Switch checked={settings.on} label="Float above other apps" busy={false} disabled={false} testId={`${IDS.talkFloating}-on`} onToggle={() => void ask(bridge.set({ on: !settings.on }), "save")} />
          </li>
          <li>
            <span className="settings-ttext">
              <b>Start small</b>
              <span className="settings-cap">Only Wright, until you click it. Counts from your next talk.</span>
            </span>
            <Switch checked={settings.small} label="Start small" busy={false} disabled={!settings.on} testId={`${IDS.talkFloating}-small`} onToggle={() => void ask(bridge.set({ small: !settings.small }), "save")} />
          </li>
        </ul>
      )}
    </section>
  );
}
