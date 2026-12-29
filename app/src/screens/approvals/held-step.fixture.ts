// Test only: a held Loomwright step as the kernel records it. `loomwright-step.test.ts` asks the kernel's own rail
// (`classifyToolCall`, whose action and payload `requestApproval` stores) for the same step and compares, so this shape
// can't drift from the real one.
import type { Approval } from "../../api/contract";

export const STEP_WHY = "it sends data off this Mac; it writes to the project's memory branch";
export const SCRIPTS = "/opt/plugins/loomwright/19.3.0/scripts";
export const STEP_CWD = "/work/notes";

export interface HeldStepOptions {
  readonly script?: string;
  /** The folder the call ran in; null when the kernel was not told. */
  readonly cwd?: string | null;
}

/** `bash <install>/scripts/<script> <args>`, held. */
export function heldStep(args: string, { script = "automate-helpers.sh", cwd = STEP_CWD }: HeldStepOptions = {}): Pick<Approval, "action" | "payload"> {
  const subcommand = args.split(" ")[0] ?? "";
  return {
    action: `loomwright_step ${script}${subcommand === "" ? "" : ` ${subcommand}`}: ${STEP_WHY}`,
    payload: { tool: "Bash", command: `bash ${SCRIPTS}/${script}${args === "" ? "" : ` ${args}`}`, cwd: cwd ?? "/" },
  };
}
