// What Studio's window sees of the kept sign-ins, and what the owner can press there (D283). Only names, whether something is locked,
// and how many tabs wait: never a cookie or a whole address. It goes to that window and nowhere else.
import type { KeptTabsAction, KeptTabsAnswer, KeptTabsState } from "../../src/api/contract";
import type { SignedInSites } from "./signed-in";

export async function keptTabsState(sites: SignedInSites): Promise<KeptTabsState> {
  const { ready, saved } = await sites.look();
  const never = sites.neverHere();
  const locked = sites.locked();
  // Hidden only where the owner can unlock: with nothing saved there is no lock to open, and the line is the way to undo it (D325).
  return { ready, saved, locked, waiting: sites.waiting(), sites: sites.sites(), ...(never.length > 0 && !(saved && locked) ? { never } : {}) };
}

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 300;
const DOES: Readonly<Record<KeptTabsAction["do"], true>> = { keep: true, never: true, "ask-again": true, save: true, open: true, "sign-out": true, unlock: true, lock: true, "sign-out-of-everything": true };

/** The window's words are checked here. Undefined for anything that isn't an action. */
export function keptTabsAction(given: unknown): KeptTabsAction | undefined {
  if (typeof given !== "object" || given === null) return undefined;
  const { do: what, tab, host, name } = given as Readonly<Record<string, unknown>>;
  if (typeof what !== "string" || !Object.hasOwn(DOES, what)) return undefined;
  if (what === "keep" || what === "never" || what === "ask-again") return Number.isSafeInteger(tab) && text(host) ? { do: what, tab: tab as number, host } : undefined;
  if (what === "save" || what === "open" || what === "sign-out") return text(name) ? { do: what, name } : undefined;
  return { do: what as "unlock" | "lock" | "sign-out-of-everything" };
}

export async function keptTabsAct(sites: SignedInSites, action: KeptTabsAction): Promise<KeptTabsAnswer> {
  const ok = { ok: true } as const;
  switch (action.do) {
    case "keep": {
      const answer = await sites.keep(action.tab, action.host);
      return answer.kept ? { ok: true, ...(answer.left ? { left: true as const } : {}), ...(answer.saved ? {} : { unsaved: true as const }), ...(answer.also.length > 0 ? { also: answer.also } : {}) } : { ok: false, why: answer.why };
    }
    case "never":
    case "ask-again":
      return (await sites.ask(action.tab, action.host, action.do === "ask-again")) ? ok : { ok: false, why: "failed" };
    case "save": {
      const said = await sites.saveAgain(action.name);
      return said === "saved" ? ok : { ok: false, why: said === "locked" ? "locked" : "failed" };
    }
    case "open":
      if (sites.open(action.name)) return ok;
      return { ok: false, why: sites.locked() ? "locked" : sites.sites().some(({ name }) => name === action.name) ? "no-room" : "failed" };
    case "lock":
      await sites.lock();
      return ok;
    case "unlock":
    case "sign-out":
    case "sign-out-of-everything": {
      const answer = await (action.do === "unlock" ? sites.unlock() : action.do === "sign-out" ? sites.signOutOf(action.name) : sites.signOutOfEverything());
      if (answer.ok) return "left" in answer ? { ok: true, left: true } : ok;
      return { ok: false, why: answer.why === "cancelled" || answer.why === "refused" ? answer.why : "failed" };
    }
  }
}
