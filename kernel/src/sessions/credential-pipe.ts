// D235: a session's sign-in key goes to its CLI on a pipe, not in the environment. Any program of the same user can
// read another program's environment, and no macOS rule stops that (tried), so a key there is readable by every
// session that can run commands, the session's own commands included.
import type { ChildEnv } from "../auth/types.js";

export const CREDENTIAL_FD = 3;

/** Each key variable a provider sets, and the CLI's own name for "read it from this file descriptor instead". */
const BY_DESCRIPTOR: Readonly<Record<string, string>> = Object.freeze({
  ANTHROPIC_API_KEY: "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  CLAUDE_CODE_OAUTH_TOKEN: "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
});

/** `env` with its key taken out and the descriptor named instead; unchanged when it holds none (the CLI's own login). */
export function credentialByPipe<E extends Readonly<Record<string, string | undefined>>>(env: E): { readonly env: ChildEnv; readonly credential: string | undefined } {
  const out: ChildEnv = {};
  let credential: string | undefined;
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const descriptor = BY_DESCRIPTOR[name];
    if (descriptor === undefined) out[name] = value;
    else if (credential === undefined) {
      credential = value;
      out[descriptor] = String(CREDENTIAL_FD);
    }
  }
  return { env: out, credential };
}
