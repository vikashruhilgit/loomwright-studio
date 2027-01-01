// One name, asked once: for a film or series before anything is made in it, for renaming one, and for a Library folder
// (D339). A refusal is said under the field, and what was typed stays.
import { useState } from "react";
import type { ReactNode } from "react";
import type { ApiRequest, StudioBridge } from "../../api/contract";
import { Dialog } from "../../components/Dialog/Dialog";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure, FailedStep } from "../../components/Failure/failure-model";
import { TextField } from "../../components/Input/Input";
import { send } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";

/** What the kernel refuses in a name, in the page's words. */
export const REFUSED: Readonly<Record<string, string>> = {
  invalid_name: "A name has 1 to 60 letters, on one line.",
};

export interface NameDialogProps {
  readonly api: StudioBridge;
  readonly title: string;
  readonly label: string;
  readonly start?: string;
  readonly example?: string;
  readonly press: string;
  /** Said when the name is in use. */
  readonly taken: string;
  readonly request: (name: string) => ApiRequest;
  readonly step: FailedStep;
  /** With what the kernel answered. */
  readonly onDone: (made: unknown) => void;
  readonly onCancel: () => void;
  readonly note?: ReactNode;
  readonly wide?: boolean;
  readonly children?: ReactNode;
}

export function NameDialog({ api, title, label, start = "", example, press, taken, request, step, onDone, onCancel, note, wide = false, children }: NameDialogProps) {
  const [name, setName] = useState(start);
  const [wrong, setWrong] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const save = async (): Promise<void> => {
    if (sending) return;
    if (name.trim() === "") return setWrong("Give it a name first.");
    setSending(true);
    setWrong(undefined);
    setProblem(null);
    const reply = await send(api, request(name));
    setSending(false);
    if (reply.kind === "ok") return onDone(reply.body);
    const code = reply.kind === "refused" ? reply.error : undefined;
    const known = code === "name_taken" ? taken : code === undefined ? undefined : REFUSED[code];
    if (known === undefined) setProblem(replyFailed(reply, step));
    else setWrong(known);
  };
  return (
    <Dialog kind="decision" title={title} description={note} wide={wide} action={{ label: press, onAction: () => void save() }} onCancel={onCancel}>
      <form
        className="frame-naming"
        data-testid="frame-naming"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <TextField label={label} labelHidden value={name} placeholder={example} error={wrong} autoComplete="off" onChange={(event) => setName(event.target.value)} />
      </form>
      <FailureText failure={problem} testId="frame-naming-problem" />
      {children}
    </Dialog>
  );
}
