// One touch for the two lists that open together: the kept sign-ins and the saved logins' list (D328).
import { LIST } from "./logins";
import type { OpenedList } from "./logins";
import type { WalletHelper, WalletItem } from "./helper";

export interface Opened {
  readonly signIns: OpenedList;
  readonly logins: OpenedList;
}
const missing: OpenedList = Object.freeze({ ok: false, why: "missing" });

/** Asks the owner once for whatever of the two is there. The caller overwrites what it gets. `WalletHelper.lock` takes the question back. */
export async function openTogether(wallet: Pick<WalletHelper, "state" | "open">, signIns: WalletItem, over: () => boolean): Promise<Opened> {
  const { items, ...state } = await wallet.state();
  // Where the folder can't be read, nothing seems to be there.
  if (!state.ready && state.why === "failed" && items.length === 0) {
    const no: OpenedList = { ok: false, why: state.why };
    return { signIns: no, logins: no };
  }
  if (over()) return { signIns: { ok: false, why: "cancelled" }, logins: { ok: false, why: "cancelled" } };
  const [one, other] = [items.includes(signIns.item), items.includes(LIST.item)];
  if (!one || !other) return { signIns: one ? await wallet.open([signIns]) : missing, logins: other ? await wallet.open([LIST]) : missing };
  const both = await wallet.open([signIns, LIST]);
  if (both.ok) return { signIns: { ok: true, secrets: both.secrets.slice(0, 1) }, logins: { ok: true, secrets: both.secrets.slice(1) } };
  if (both.why !== "refused" || over()) return { signIns: both, logins: both };
  // The helper opens all or none, and doesn't say which it was. A spoilt list of logins must not cost the owner their sign-ins, so
  // those are asked for alone. If they don't open either, the logins haven't been tried, and nothing is said of them.
  const alone = await wallet.open([signIns]);
  return { signIns: alone, logins: alone.ok ? both : { ok: false, why: "failed" } };
}
