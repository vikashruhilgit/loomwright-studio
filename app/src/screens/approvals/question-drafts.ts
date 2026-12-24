// The owner's half-written answers to question cards, by approval (D191). One place for all three surfaces that draw a
// card (its lane, Approvals, Chat), so an answer begun on the lane is still there on the card, and after going back.
import { useCallback } from "react";
import { useDraft } from "../../shell/navigation";
import { EMPTY_DRAFT } from "./QuestionCard";
import type { QuestionDraft } from "./QuestionCard";

const NONE: ReadonlyMap<number, QuestionDraft> = new Map();

export function useQuestionDrafts(): readonly [ReadonlyMap<number, QuestionDraft>, (id: number, draft: QuestionDraft) => void] {
  const [drafts, setDrafts] = useDraft("question-answers", NONE);
  const write = useCallback(
    (id: number, draft: QuestionDraft): void =>
      setDrafts((current) => {
        const next = new Map(current);
        if (draft === EMPTY_DRAFT) next.delete(id);
        else next.set(id, draft);
        return next.size === 0 ? NONE : next;
      }),
    [setDrafts],
  );
  return [drafts, write];
}

/** One card's answer; setting `EMPTY_DRAFT` forgets it. */
export function useQuestionDraft(id: number): readonly [QuestionDraft, (draft: QuestionDraft) => void] {
  const [drafts, write] = useQuestionDrafts();
  return [drafts.get(id) ?? EMPTY_DRAFT, useCallback((draft: QuestionDraft) => write(id, draft), [write, id])];
}
