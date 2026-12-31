// The characters that nobody sees in a text. What goes to Wright is cleaned of them before the owner is shown it.

// eslint-disable-next-line no-control-regex
export const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
// These are as in the kernel's `cleanText`, which refuses a text that they would still change.
/**
 * Characters that a reader can't see, or that reorder the ones they can: every one Unicode calls ignorable or a format, and private ones.
 * Kept are the Arabic number signs, which are visible, the flags of England, Scotland and Wales, and for now what `LINKING` looks at.
 */
const HIDING =
  /(?<kept>(?<=\u{1f3f4})\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}|[\u200c\u200d\ufe0e\ufe0f\u180b-\u180d\u180f\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2])|[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cs}]/gu;
/** More marks on one letter than any language writes. They would lie over each other, so nobody could tell how many there are. */
const MARKS = /([\p{M}\u200c\u200d]{8})[\p{M}\u200c\u200d]+/gu;
/**
 * The few that change how a visible neighbour is drawn stay, and only there: the joiners in an emoji or a script that needs them, the
 * choice of an emoji's look, and a Mongolian letter's form. This comes last, when their neighbours are the ones that stay.
 */
const LINKING =
  /(?<kept>(?<=\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?)\u200d(?=\p{Extended_Pictographic})|(?<=[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}]\p{M}*)(?:\u200d|\u200c(?=[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}]))|(?<=\p{Extended_Pictographic})[\ufe0e\ufe0f]|(?<=[0-9#*])\ufe0f(?=\u20e3)|(?<=[\u1820-\u18aa])[\u180b-\u180d\u180f])|[\u200c\u200d\ufe0e\ufe0f\u180b-\u180d\u180f]/gu;
/** The empty braille cell is a space to its readers. Cleaning a text twice changes nothing more. */
export const withoutHidden = (text: string): string => text.replaceAll("\u2800", " ").replace(HIDING, "$<kept>").replace(MARKS, "$1").replace(LINKING, "$<kept>");

/** The owner's own words as the kernel would keep them, on one line. */
export const ownLine = (text: string): string => withoutHidden(text.replace(CONTROL, "")).replace(/\s+/g, " ").trim();
