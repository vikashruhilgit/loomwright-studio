// "What can start one": the four kinds, what each does, one example and how to set it up. A kind says what works TODAY:
// `starts` is what the kernel answers it can start on, so a new start is offered as soon as there is one, never before.
import type { SourceId } from "./ideas";
import type { SourceState } from "./sources";

export type KindId = "time" | "message" | "change" | "studio";

export interface KindCard {
  readonly id: KindId;
  readonly name: string;
  readonly what: string;
  /** What doesn't work yet, said before anything else; absent when all of it does. */
  readonly notYet?: string;
  /** Nothing of this kind works yet: the page says so beside its name. */
  readonly none?: boolean;
  readonly example: string;
  readonly steps: readonly string[];
  /** A service has to be connected for it. */
  readonly integrations: boolean;
}

const LAST_STEPS = ["Press Ask Wright. Wright writes it down and tests it.", "Look at the test, then say yes to the card. It is on."];

export function kindCards(starts: readonly string[] | undefined, sources: Readonly<Record<SourceId, SourceState>>): readonly KindCard[] {
  const can = (start: string): boolean => starts?.includes(start) === true;
  const connected = (id: SourceId): boolean => sources[id] === "ready" || sources[id] === "not_allowed";
  const page = can("web.page");
  const runs = can("loomwright.runs");
  const work = (["github", "jira", "clickup"] as const).some(connected);
  const mail = connected("email") || connected("slack");
  return [
    {
      id: "time",
      name: "A time comes",
      what: "Studio starts the work at the time you say: once, every day, or on the days you choose. Waiting uses no AI.",
      example: "Every workday at 18:00, tell me what got done today and what is left.",
      steps: ["Write what should happen, and when, in the box on top.", ...LAST_STEPS],
      integrations: false,
    },
    {
      id: "message",
      name: "A message or email arrives",
      what: "What works today: Wright looks for new messages at times you set. Each look uses tokens.",
      notYet: "A message or an email can't start anything by itself yet.",
      none: true,
      example: "Every two hours on workdays, look for new email from my landlord and tell me what they want.",
      steps: [mail ? "Write who or what to look for, and how often, in the box on top." : "Connect your email (Gmail or Yahoo) or Slack in Integrations, and let Wright read it.", ...LAST_STEPS],
      integrations: !mail,
    },
    {
      id: "change",
      name: "Something changes",
      what: `Studio looks for changes on GitHub, in Jira or in ClickUp${page ? ", or on a public web page" : ""}, and starts the work when it finds one. Looking uses no AI.${page ? " A page that asks for a sign-in can't be watched." : ""}`,
      ...(page ? {} : { notYet: "A web page can't be watched yet." }),
      example: page ? "When the price on a page I give you changes, tell me the new one." : "When a new issue is opened in my project, tell me what it is about.",
      steps: [page || work ? "Write what to watch, and what should happen then, in the box on top." : "Connect GitHub, Jira or ClickUp in Integrations.", ...LAST_STEPS],
      integrations: !page && !work,
    },
    {
      id: "studio",
      name: "Something in Studio",
      what: runs ? "Studio starts the work when a Loomwright run in a project you choose is finished, stops, or asks something. Waiting uses no AI." : "What works today: Wright looks at your runs at times you set. Each look uses tokens.",
      ...(runs ? {} : { notYet: "Something in Studio, such as a run that ends, can't start anything by itself yet.", none: true }),
      example: runs ? "When a run ends, tell me what was built and what needs me." : "Every workday at 17:00, tell me which runs ended today and what needs me.",
      steps: ["Write what should happen, and when, in the box on top.", ...LAST_STEPS],
      integrations: false,
    },
  ];
}
