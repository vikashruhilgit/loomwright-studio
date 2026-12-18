// D152: the drafts an AUT-DISMISS question lists, so its "Fix selected on this PR" answer can name which to fix.
//
// Loomwright reads the drafts to fix from the answer's note, as their numbers alone (18.28.0 `ns_decide_selection`), and
// a lane asks again when none came (live: run automate-2026-12-17-202218, card #243 then #244). So the card lists the
// drafts as checkboxes under that option, sends them as `findings`, and the kernel makes the note those numbers. The
// list is read from the question text the way the kernel reads it (`dismissedFindings` in
// `kernel/src/loomwright/dismiss-introduced.ts`; `kernel-mirror.test.ts` fails if the two drift). Every text is
// untrusted (a run wrote it): shown through `printable`, never markup.

/** The gate code of Loomwright's dismissed-findings question. */
export const DISMISS_HEADER = "AUT-DISMISS";

/** Whether `label` is AUT-DISMISS's Fix selected (case, spacing and a trailing "(Recommended)" aside), as the kernel's `isFixSelected`. */
export function isFixSelected(label: string): boolean {
  return label.replace(/\s*\(Recommended\)\s*$/i, "").replace(/\s+/g, " ").trim().toLowerCase().startsWith("fix selected");
}

/** One listed draft: its number in the question and its quoted title. */
export interface DismissDraft {
  readonly n: number;
  readonly title: string;
}

/** The drafts question text `question` lists (`1. "<title>" — draft <file>.md; 2. "…"`), numbered 1, 2, 3…; `[]` for none. */
export function dismissDrafts(question: string): DismissDraft[] {
  const marks: { n: number; start: number; body: number }[] = [];
  const re = /(?:^|[\s;:])(\d{1,3})\.\s+"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(question)) !== null) {
    const n = Number(m[1]);
    if (n !== marks.length + 1) continue;
    marks.push({ n, start: m.index, body: m.index + m[0].length });
  }
  return marks.map((mk, i) => {
    const end = i + 1 < marks.length ? (marks[i + 1] as { start: number }).start : question.length;
    const seg = question.slice(mk.body, end);
    const draft = seg.search(/"\s+[—–-]+\s+draft\s/);
    const close = draft >= 0 ? draft : seg.lastIndexOf('"');
    return { n: mk.n, title: (close >= 0 ? seg.slice(0, close) : seg).replace(/^Dismissed finding:\s*/i, "") };
  });
}
