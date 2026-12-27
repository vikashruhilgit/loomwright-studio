// What Studio can tell from the words alone, without asking Wright (D236): whether they plainly ask Wright for something, so
// "Let me check." can come at once, and whether they ask nothing at all. Whether words were meant for Wright is Wright's own
// judgement. No React, no calls.

/** What Studio says itself while Wright looks something up. It never says that anything was done or found. */
export const CHECKING = ["Let me check.", "Okay, let me look.", "One moment, let me check."] as const;
export const STILL_CHECKING = ["I'm still looking.", "This is taking a little longer."] as const;

const wordsOf = (text: string): string[] => text.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const setOf = (words: string): ReadonlySet<string> => new Set(words.split(" "));

/** How a question or a request begins, also after "okay" or "can you". */
const ASKS = setOf("what whats which who whos when whens where wheres why how is are was were do does did has have any can could will would check find look search show tell read open list explain summarize summarise count compare remind give get see");
/** What Wright knows about, and hardly anybody else in the room is asked. */
const THINGS = setOf(
  "email emails mail mails inbox gmail unread calendar meeting meetings schedule schedules slack github jira ticket tickets approval approvals card cards lane lanes pull pr prs branch branches commit commits merge merged repo task tasks backlog requirement requirements playbook playbooks project projects run runs running session sessions agent agents crew budget token tokens usage memory studio loomwright build tests",
);

/** Whether the words plainly ask Wright for something: they name it, or ask about what it looks after. */
export function plainlyAsks(text: string): boolean {
  const words = wordsOf(text);
  return words.includes("wright") || (words.some((w) => THINGS.has(w)) && (text.includes("?") || words.slice(0, 5).some((w) => ASKS.has(w))));
}

/** "Yes", "no", "sure" and the like aren't here: they can be an answer. */
const NICETIES = setOf("ok okay thanks thank you very much wright great good nice cool alright bye goodbye wow oh well");

/** Words that ask and answer nothing, such as "okay, thank you". Sent after a question of Wright's, or not at all. */
export function isNicety(text: string): boolean {
  const words = wordsOf(text);
  return words.length > 0 && words.length < 7 && words.some((w) => w !== "wright") && words.every((w) => NICETIES.has(w));
}
