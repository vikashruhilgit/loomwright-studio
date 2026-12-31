// D327: the words of Budget & audit's two cards about token limits. Plain TypeScript. Every figure is the kernel's.
import type { TokenLimitNotice, TokenLimitSuggestion } from "../../api/contract";
import { countText, dateText } from "../../components/format";

export interface CardWords {
  readonly title: string;
  readonly lines: readonly string[];
}

export function noticeWords(n: TokenLimitNotice): CardWords {
  const where = n.scope === "browser" ? "for one task" : n.today ? "today" : `on ${dateText(new Date(n.at), { month: "short", day: "numeric" })}`;
  const used = `Used ${countText(n.used)} ${where}.`;
  if (n.waiting) return { title: `${n.name} reached its number`, lines: [n.working ? "It finishes what it is doing, and nothing is lost." : "It finished, and nothing was lost.", `${used} The next one starts when you say so, or the next day.`] };
  if (n.scope === "browser") return { title: `${n.name} used more than usual`, lines: [n.working ? "It is still working." : "It ended, and what it read is kept.", used] };
  const again = n.scope === "playbook" ? "It will run again as always." : "It goes on as always.";
  return { title: `${n.name} used more than usual`, lines: [n.working ? "It is still working, and nothing was lost." : n.scope === "playbook" ? "It finished, and nothing was lost." : "Nothing was stopped or lost.", `${used} ${again}`] };
}

export function suggestionWords(s: TokenLimitSuggestion): CardWords {
  const times = (n: number): string => `${n} ${n === 1 ? "time" : "times"}`;
  const went = s.well === null ? `Studio looked at ${s.count} days.` : `It went well ${times(s.well)} out of ${s.count}`;
  const about = `used about ${countText(s.usual)} ${s.per === "day" ? "a day" : "each time"}.`;
  const title = s.number === null ? `A number for ${s.name}` : s.kind === "lower" ? `${countText(s.number)} is far more than ${s.name} needs` : `${countText(s.number)} is too low for ${s.name}`;
  return {
    title,
    lines: [`${s.well === null ? `${went} It ${about}` : `${went}, and ${about}`} The most was ${countText(s.most)}.`, `With ${countText(s.suggested)} you would hear only when something is unusual.`],
  };
}

/** What goes into Wright's message box for the owner to send, with the figures. */
export function noticeQuestion(n: TokenLimitNotice): string {
  return `Why did ${n.name} use ${countText(n.used)} tokens${n.scope === "browser" ? " for one web task" : n.today ? " today" : ` on ${dateText(new Date(n.at), { month: "short", day: "numeric" })}`}? Its number is ${countText(n.limit)}.`;
}

export function suggestionQuestion(s: TokenLimitSuggestion): string {
  const now = s.number === null ? "It has no number yet" : `Its number is ${countText(s.number)}`;
  return `Is ${countText(s.suggested)} tokens a good number for ${s.name}? ${now}. ${suggestionWords(s).lines[0]}`;
}
