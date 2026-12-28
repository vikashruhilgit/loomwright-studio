// D135: a requirement file's rendered preview, read from the kernel when it opens (the Requirements list and a
// conversation's files). The text is untrusted: `Markdown` builds elements only.
import { useEffect, useState } from "react";
import type { RequirementFile, StudioBridge } from "../../api/contract";
import { Markdown } from "./Markdown";
import { Note } from "./parts";
import { readRequirementFile } from "./requirements-api";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import type { FailedReply } from "../../components/Failure/ReadFailure";
import { Unreadable } from "./reads";

/** The longest message the kernel takes (`MAX_TURN_TEXT`). */
export const MAX_REQUIREMENT_TEXT = 8000;

/** A file's preview, read when it opens. */
export function RequirementPreview({ api, workspace, file }: { readonly api: StudioBridge; readonly workspace: number; readonly file: Pick<RequirementFile, "path" | "place"> }) {
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<FailedReply | null>(null);
  useEffect(() => {
    let live = true;
    setText(null);
    setProblem(null);
    void readRequirementFile(api, workspace, file.path, file.place).then((r) => {
      if (!live) return;
      if (r.kind === "ok") setText(r.body.text);
      else setProblem(r);
    });
    return () => {
      live = false;
    };
  }, [api, workspace, file.path, file.place]);
  if (problem !== null) return <Unreadable latest={problem} route="GET /loomwright/workspaces/:id/requirements/file" of={`${file.place}:${file.path}`}>{(why) => <p className="loomwright-problem" data-testid="lw-req-preview-unread">{`This file can't be read: ${why}.`}</p>}</Unreadable>;
  if (text === null) return (
      <Loading text="Reading the file…">
        <SkeletonLines shape="text" />
      </Loading>
    );
  return <Markdown text={text} testId="lw-req-preview" />;
}
