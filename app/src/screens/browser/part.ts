// What a part of the Browser screen exports. Each part is one file of its own, so the public browser and the signed-in sites are
// built apart; `index.tsx` only lists them.
import type { ComponentType } from "react";
import type { StudioBridge } from "../../api/contract";

export interface BrowserPart {
  /** Whether this run of the app has anything for this part. Read once, when the window loads. The sidebar entry exists only if one says yes. */
  readonly shows: (api: StudioBridge) => boolean;
  readonly Component: ComponentType<{ readonly api: StudioBridge }>;
}
