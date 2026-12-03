// The Loomwright screen (lc-1 skeleton): the overview at `#/loomwright`, and one saved workspace's project tabs at
// `#/loomwright/<workspace id>[/<tab>][?action=<name>]` (`./route.ts`). It reads the hash itself, so a deep link
// (`actionLink`) opens the right tab; the cockpit's data and actions come with lc-2 and lc-3.
import { useEffect, useState } from "react";
import { NotBuiltYet } from "./NotBuiltYet";
import { ProjectTabs } from "./ProjectTabs";
import { parseLoomwrightHash } from "./route";

/** `window.location.hash`, kept current. */
function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = (): void => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash;
}

export function LoomwrightScreen() {
  const route = parseLoomwrightHash(useHash());
  return (
    <section className="loomwright" data-testid="screen-loomwright" data-route={route.kind} aria-label="Loomwright">
      <div className="loomwright-pad">
        {route.kind === "overview" ? (
          <NotBuiltYet id="overview" name="The Loomwright overview" />
        ) : (
          <ProjectTabs workspace={route.workspace} tab={route.tab} />
        )}
      </div>
    </section>
  );
}
