// Where the saved logins are on (D316). The store's own tests are `electron/wallet/logins.test.ts`.
import { expect, it, vi } from "vitest";
import type { WalletHelper } from "../wallet/helper";
import { setUpSavedLogins } from ".";

vi.mock("electron", () => ({ app: {} }));

it("are off in the installed app: nothing asks the helper for anything", async () => {
  const wallet = { state: vi.fn(async () => ({ ready: true as const, items: [] })), seal: vi.fn(), open: vi.fn(async () => ({ ok: false as const, why: "missing" as const })), lock: vi.fn(), remove: vi.fn(), wipe: vi.fn() } satisfies WalletHelper;
  const installed = setUpSavedLogins(true, wallet);
  expect([await installed.unlock(), await installed.look()]).toEqual([{ ok: false, why: "unavailable" }, { ready: false, saved: false }]);
  expect([wallet.state, wallet.open].map((call) => call.mock.calls.length)).toEqual([0, 0]);
  if (process.platform !== "win32") expect(await setUpSavedLogins(false, wallet).unlock()).toEqual({ ok: true, unlisted: 0 });
});
