import { stripCredentialEnv } from "./credential-env.js";
import { credentialFingerprint } from "./fingerprint.js";
import { host } from "../host/current.js";
import { readProviderMetadata } from "./metadata.js";
import { rejectionHealth } from "./rejection.js";
import { isPlausibleApiKey } from "./token-shape.js";
import { AuthProviderError } from "./types.js";
import type { AuthHealth, AuthProvider, AuthProviderDeps, BaseEnv, ChildEnv } from "./types.js";
import { words } from "../host/words.js";

export const API_KEY_PROVIDER_ID = "api-key";

/** The Keychain item (service name) holding the API key. */
export const API_KEY_KEYCHAIN_SERVICE = "loomwright-studio-api-key";

/** The child-environment variable the key is passed in. */
export const API_KEY_ENV_VAR = "ANTHROPIC_API_KEY";

/**
 * The api-key provider (D16): reads the key from the Keychain on every call
 * (never caches it) and passes it as `ANTHROPIC_API_KEY`, with every other
 * credential variable (including `CLAUDE_CODE_OAUTH_TOKEN`) removed. Stub-tested
 * only until a commercial launch (invariant 6). API keys have no tracked
 * expiry, so `health()` never reports `expiring` and ignores the clock.
 * In `buildEnv`, a Keychain failure other than "not found" propagates as
 * `KeychainError`; `health()` is total and reports the same failure as
 * `error` (`keychain_unreadable`), never a throw.
 */
export function createApiKeyProvider(deps: AuthProviderDeps = {}): AuthProvider {
  const keychain = deps.keychain ?? host().secrets;
  const store = deps.store;
  const id = API_KEY_PROVIDER_ID;

  return {
    id,
    get account(): string {
      return (store && readProviderMetadata(store, id)?.account) || id;
    },
    buildEnv(baseEnv: BaseEnv): ChildEnv {
      const key = keychain.read(API_KEY_KEYCHAIN_SERVICE);
      if (key === undefined) {
        throw new AuthProviderError(
          "missing",
          id,
          `auth provider "${id}": ${words().keyStore} item "${API_KEY_KEYCHAIN_SERVICE}" not found`,
        );
      }
      if (!isPlausibleApiKey(key)) {
        throw new AuthProviderError(
          "invalid_shape",
          id,
          `auth provider "${id}": ${words().keyStore} item "${API_KEY_KEYCHAIN_SERVICE}" does not hold a whole key`,
        );
      }
      // Strip first, then set: the key is the child's only credential.
      const env = stripCredentialEnv(baseEnv);
      env[API_KEY_ENV_VAR] = key;
      return env;
    },
    // No expiry, so the clock (`_at`) is accepted for the interface and ignored.
    credentialFingerprintOf(env: ChildEnv): string | undefined {
      const credential = env[API_KEY_ENV_VAR];
      return credential === undefined ? undefined : credentialFingerprint(credential);
    },
    health(_at?: Date): AuthHealth {
      let key: string | undefined;
      try {
        key = keychain.read(API_KEY_KEYCHAIN_SERVICE);
      } catch {
        // The error is dropped: it may carry Keychain output.
        return { status: "error", reason: "keychain_unreadable" };
      }
      if (key === undefined) return { status: "missing" };
      if (!isPlausibleApiKey(key)) return { status: "invalid_shape" };
      return rejectionHealth(store, id, key) ?? { status: "ok" };
    },
  };
}
