// The browser feature (D230): the link the app fetches its asks over. The looking session's tools are in no contribution:
// the kernel offers them only to a session whose policy names them (`../kernel.ts`), as a card check's.
import type { FeatureContribution } from "../features/contribution.js";
import { browserLinkRoutes } from "./link.js";

export const browserContribution: FeatureContribution = Object.freeze({ name: "browser", routes: browserLinkRoutes });
