// What Studio can tell from the words alone, without asking Wright (D236): whether they plainly ask Wright for something, so
// "Let me check." can come at once, and whether they ask nothing at all. Whether words were meant for Wright is Wright's own
// judgement. No React, no calls.

/** What Studio says itself while Wright looks something up. It never says that anything was done or found. */
export const CHECKING = ["Let me check.", "Okay, let me look.", "One moment, let me check."] as const;
export const STILL_CHECKING = ["I'm still looking.", "This is taking a little longer."] as const;

/** What Studio says in a requirement chat, where an answer can take a minute or more (D281). */
export const TAKING_IN = ["Okay, one moment.", "One moment."] as const;
export const STILL_AT_IT = ["Still working on it.", "This takes a little longer."] as const;
export const CARD_PRESS = "A card waits for your press.";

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

/** Sounds of somebody who thinks, and what stands beside them. */
const HESITATES = setOf("um umm uh uhh uhm erm er hm hmm hmmm mm mmm ah ahh");
const BESIDE_THEM = setOf("so and but well like ok okay oh anyway");

/** Only a hesitation: "um", "uh, so". Not "so?" or "and", which can ask Wright to go on. */
export function isFiller(text: string): boolean {
  const said = wordsOf(text).join(" ").replace(/\b(?:you know|i mean)\b/g, "um").split(" ");
  return !text.includes("?") && said.length < 7 && said.some((w) => HESITATES.has(w)) && said.every((w) => HESITATES.has(w) || BESIDE_THEM.has(w));
}

const REQUESTS = setOf("you can could would will please check find look search show tell read open list explain compare remind give send write make stop start add delete remove change");
const BEGINS = setOf("and but so because well i we he she they the a um uh");
const HANGS = setOf("the a an my your his her our their and but or because if of");
const HANGS_ON_TO = setOf("want wanted need needed going trying like supposed have");

/**
 * A few words that break off and ask nothing yet: "and then the", "I was going to". Whoever says more within a moment is heard with
 * them, so a "don't" at the start is never lost. Anything that names what Wright looks after, or begins like a request, isn't one.
 */
export function isHalf(text: string): boolean {
  const words = wordsOf(text);
  const [last = "", before = ""] = [words.at(-1), words.at(-2)];
  if (text.includes("?") || words.length < 2 || words.length > 6 || !BEGINS.has(words[0] ?? "")) return false;
  if (words.includes("wright") || words.some((w) => THINGS.has(w)) || words.slice(1).some((w) => REQUESTS.has(w))) return false;
  return HANGS.has(last) || (last === "to" && HANGS_ON_TO.has(before));
}

// ---- words added to a request (D280) ----------------------------------------------------------------

const REPLIES = setOf("yes yeah yep yup no nope not now dont do it go ahead please that thats right correct sure ok okay thanks thank you wright");
/** Only a yes, a no or a thank you, in whatever words: it answers something, and adds nothing to a request. */
export const isReply = (text: string): boolean => wordsOf(text).every((w) => REPLIES.has(w));

/** What people say first when they correct themselves or think of one more thing. */
const BEFORE_IT = "(?:(?:no|sorry|wait|oh|oops|um|uh|well|okay|ok|and|but|wright) )*";
const CORRECTS = new RegExp(`^${BEFORE_IT}(?:i (?:meant|said)|(?:no|sorry|oops|wait) i mean|make (?:that|it)|or rather|rather)\\b`);
const ADDS = new RegExp(`^${BEFORE_IT}(?:also|actually|(?:and|but) only|and also|plus)\\b`);
const DONE = /\b(?:thats (?:all|it|everything)|write it|im done)\b/;
const NOT_DONE = /\b(?:dont|not|never)\b.*(?:thats (?:all|it|everything)|write it|im done)\b/;
/** Whether the owner told the product owner that it may write (D281), in any part of a sentence. It is a go-ahead, so it starts a turn of its own. */
export const saysDone = (text: string): boolean =>
  text.split(/[.,;:!?]+/).some((part) => {
    const said = wordsOf(part).join(" ");
    return DONE.test(said) && !NOT_DONE.test(said);
  });

const DROPS = /\b(?:never mind|forget it|forget that)\b/;

/**
 * Whether the words plainly correct or add to what was asked just before: "no, I meant Friday", "also the ones from Ana". A question
 * counts only as a correction, since "also, what's running?" is a new one. When in doubt it is not.
 */
export function addsTo(text: string): boolean {
  const said = wordsOf(text).join(" ");
  return !DROPS.test(said) && (CORRECTS.test(said) || (ADDS.test(said) && !text.includes("?")));
}
