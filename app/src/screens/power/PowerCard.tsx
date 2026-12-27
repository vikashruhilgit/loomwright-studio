// D222, part 4: the Power card in System health, in a row of its own under the dials.
import type { StudioBridge } from "../../api/contract";
import { cardText } from "./model";
import { usePower } from "./usePower";
import "./power.css";

export function PowerCard({ api }: { readonly api: StudioBridge }) {
  const body = usePower(api).read.lastOk;
  // Not read yet, or a kernel that can't say: no empty card.
  if (body?.power == null) return null;
  const { value, detail, quiet } = cardText(body.power);
  return (
    <div className="health-stat power-card" data-testid="health-power">
      <div>
        <p className="health-label">Power</p>
        <p className="health-value">{value}</p>
      </div>
      {detail === null && quiet === null ? null : (
        <div>
          {detail === null ? null : <p className="health-detail power-card-now">{detail}</p>}
          {quiet === null ? null : <p className="health-detail">{quiet}</p>}
        </div>
      )}
    </div>
  );
}
