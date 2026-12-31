// One touch for the two lists that open together: the kept sign-ins and the saved logins' list (D328).
import { LIST } from "./logins";
import type { OpenedList } from "./logins";
import type { WalletHelper, WalletItem } from "./helper";

export interface Opened {
  readonly signIns: OpenedList;
  readonly logins: OpenedList;
}
const missing: OpenedList = Object.freeze({ ok: false, why: "missing" });
/** What says something about one file, and not about the owner's answer, the computer or a lock. */
const OF_THE_FILE: ReadonlySet<string> = new Set(["refused", "failed", "missing"]);

/**
 * Asks the owner once for whatever of the two is there. The caller overwrites what it gets. `WalletHelper.lock` takes the question back.
 * `missing` means that the file wasn't there when it was looked for, and nothing else: whoever hears it begins an empty list, which is
 * saved over the old one.
 */
export async function openTogether(wallet: Pick<WalletHelper, "state" | "open">, signIns: WalletItem, over: () => boolean): Promise<Opened> {
  const { items, ...state } = await wallet.state();
  // Where nobody can look, nothing seems to be there: the helper is just being replaced, or the folder can't be read.
  if (!state.ready && items.length === 0) {
    const no: OpenedList = { ok: false, why: state.why };
    return { signIns: no, logins: no };
  }
  if (over()) return { signIns: { ok: false, why: "cancelled" }, logins: { ok: false, why: "cancelled" } };
  const [one, other] = [items.includes(signIns.item), items.includes(LIST.item)];
  const alone = async (item: WalletItem): Promise<OpenedList> => {
    if (over()) return { ok: false, why: "cancelled" };
    const answer = await wallet.open([item]);
    return !answer.ok && answer.why === "missing" ? { ok: false, why: "failed" } : answer;
  };
  if (!one && !other) return { signIns: missing, logins: missing };
  if (!other) return { signIns: await alone(signIns), logins: missing };
  if (!one) {
    const logins = await alone(LIST);
    // Without the owner's finger nothing is open, also not a list of sign-ins that is empty.
    return { signIns: logins.ok || OF_THE_FILE.has(logins.why) ? missing : logins, logins };
  }
  const both = await wallet.open([signIns, LIST]);
  if (both.ok) return { signIns: { ok: true, secrets: both.secrets.slice(0, 1) }, logins: { ok: true, secrets: both.secrets.slice(1) } };
  if (!OF_THE_FILE.has(both.why) || over()) return { signIns: both, logins: both };
  // The helper opens all or none, and doesn't say which it was. A spoilt list of logins must not cost the owner their sign-ins, so each
  // is asked for alone. Only its own answer can say that the logins are lost, because the owner may delete them then.
  const first = await alone(signIns);
  return { signIns: first, logins: first.ok ? await alone(LIST) : { ok: false, why: "failed" } };
}
