// The kernel's words to a session whose held step the owner decided (D135, D150). The action and the command are the
// same session's own earlier call, shown whole to the owner on the card before the decision, and the command is the
// exact payload the owner's one-shot grant admits: the session gets nothing it did not already have, and a changed
// command is held or refused again by the same rail. Pure.

/** The bounded command a rail approval's payload (`{tool, input: {command}}`) holds, or null. */
export function heldCommandOf(payloadJson: string | null): string | null {
  if (payloadJson === null) return null;
  try {
    const p = JSON.parse(payloadJson) as { input?: { command?: unknown } };
    return typeof p.input?.command === "string" ? p.input.command.slice(0, 4000) : null;
  } catch {
    return null;
  }
}

/** The note for an approved held step: run that exact command once more, then `then` when given. */
export function approvedStepNote(action: string, command: string | null, then?: string): string {
  return `The owner approved this held step in Studio: ${action}.${command === null ? "" : ` Run exactly this command again now, unchanged; it is allowed once:\n${command}`}${then === undefined ? "" : `\n${then}`}`;
}

/** The note for a declined held step. */
export function declinedStepNote(action: string): string {
  return `The owner declined this held step in Studio: ${action}. Don't run it; say what that leaves undone.`;
}
