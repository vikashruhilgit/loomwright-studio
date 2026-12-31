// The browser feature (D230): the link the app fetches its asks over, and the owner's view of the tasks. Its tools are in no
// contribution: the kernel offers the looks only to a session whose policy names them, as a card check's, and the tool that
// starts a task only to a turn that answers the owner, while the browser is on for that agent (`./task-tool.ts`).
import type { FeatureContribution } from "../features/contribution.js";
import { browserLinkRoutes } from "./link.js";
import { askWrightRoutes } from "./ask-wright.js";
import { modelQuestionRoutes } from "./model-question.js";
import { browserTaskRoutes } from "./task-routes.js";

export const browserContribution: FeatureContribution = Object.freeze({ name: "browser", routes: [...browserLinkRoutes, ...browserTaskRoutes, ...askWrightRoutes, ...modelQuestionRoutes] });
