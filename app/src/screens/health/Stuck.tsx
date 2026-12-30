// D227 part 4, D303: a process that looks stuck, above the list of what is using the computer. It only shows: nothing
// here stops anything. Names and folders come from other programs, so each is a React text child.
import { useState } from "react";
import type { HealthGroupsResponse } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { HEALTH_TEST_IDS as IDS } from "./model";
import { cannotTell, stuckFacts, stuckTitle } from "./stuck-model";

/** The cards shown before "Show more". */
const SHOWN = 3;

export function Stuck({ reading, home }: { readonly reading: HealthGroupsResponse["groups"]["stuck"]; readonly home: string | undefined }) {
  const [all, setAll] = useState(false);
  if (reading === undefined) return null;
  if (!reading.can_tell) {
    return (
      <p className="health-detail" data-testid={IDS.stuckUnknown}>
        {cannotTell()}
      </p>
    );
  }
  const shown = all ? reading.processes : reading.processes.slice(0, SHOWN);
  const more = reading.processes.length - shown.length;
  const unlisted = reading.count - reading.processes.length;
  return (
    <>
      {shown.map((p) => (
        <div key={`${p.pid}@${p.started_at}`} className="health-stuck" data-testid={IDS.stuck} data-pid={p.pid}>
          <p>
            <Badge tone="attention">Looks stuck</Badge>
            <strong>{stuckTitle(p)}</strong>
          </p>
          <dl className="health-facts health-facts-compact">
            {stuckFacts(p, home).map(([label, text]) => (
              <div key={label} className="health-fact">
                <dt>{label}</dt>
                <dd className="health-text">{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      {more === 0 ? null : (
        <button type="button" className="health-more" onClick={() => setAll(true)}>
          {`Show ${more} more that ${more === 1 ? "looks" : "look"} stuck`}
        </button>
      )}
      {more === 0 && unlisted > 0 ? <p className="health-detail">{`And ${unlisted} more that ${unlisted === 1 ? "looks" : "look"} stuck.`}</p> : null}
    </>
  );
}
