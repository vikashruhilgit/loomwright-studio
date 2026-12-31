// What Studio's window sees of the kept sign-ins and the saved logins, and what the owner can press there (D283, D328). Only names, whether
// something is locked, and how many tabs wait: never a cookie, a password or a whole address. It goes to that window and nowhere else.
// One password can come from the window: a new one that the owner types to replace a saved one.
import type { KeptTabsAction, KeptTabsAnswer, KeptTabsState, KeptTabsWhy } from "../../src/api/contract";
import { LOST } from "../wallet/logins";
import type { LoginAnswer, LoginRefusal } from "../wallet/logins";
import type { KeepAnswer, SignedInSites } from "./signed-in";

const LOGIN_WHY: Partial<Record<LoginRefusal, KeptTabsWhy>> = { cancelled: "cancelled", locked: "locked", already: "already", full: "full", "bad-login": "bad-login", refused: "refused" };
const whyOf = (why: LoginRefusal): KeptTabsWhy => LOGIN_WHY[why] ?? "failed";

export async function keptTabsState(sites: SignedInSites): Promise<KeptTabsState> {
  const { ready, saved } = await sites.look();
  const never = sites.neverHere();
  const locked = sites.locked();
  const { list, trouble, unlisted } = sites.logins();
  const wrong = trouble === undefined ? (unlisted > 0 ? "older" : undefined) : LOST.has(trouble) ? "lost" : "later";
  // Hidden only where the owner can unlock: with nothing saved there is no lock to open, and the line is the way to undo it (D325).
  return { ready, saved, locked, waiting: sites.waiting(), sites: sites.sites(), ...(never.length > 0 && !(saved && locked) ? { never } : {}), ...(locked ? {} : { logins: list.map(({ id, site, username }) => ({ id, site, username })), ...(wrong === undefined ? {} : { loginsTrouble: wrong }) }) };
}

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 300;
const ID = /^[0-9a-f]{32}$/;
const DOES: Readonly<Record<KeptTabsAction["do"], true>> = { remember: true, "change-login": true, "delete-login": true, "open-login": true, "fill-login": true, "delete-all-logins": true, keep: true, never: true, "ask-again": true, save: true, open: true, "sign-out": true, unlock: true, lock: true, "sign-out-of-everything": true };

/** The window's words are checked here. Undefined for anything that isn't an action. */
export function keptTabsAction(given: unknown): KeptTabsAction | undefined {
  if (typeof given !== "object" || given === null) return undefined;
  const { do: what, tab, host, name, stay, login, id, site, username, password } = given as Readonly<Record<string, unknown>>;
  if (typeof what !== "string" || !Object.hasOwn(DOES, what)) return undefined;
  if (what === "keep" || what === "never" || what === "ask-again") return Number.isSafeInteger(tab) && text(host) ? { do: what, tab: tab as number, host } : undefined;
  if (what === "remember") return Number.isSafeInteger(tab) && text(host) && typeof stay === "boolean" && typeof login === "boolean" && (stay || login) ? { do: what, tab: tab as number, host, stay, login } : undefined;
  if (what === "change-login") {
    const typed = password === undefined || (typeof password === "string" && password.length > 0 && password.length <= 1_024);
    return ID.test(String(id)) && typeof username === "string" && username.length <= 320 && typed ? { do: what, id: String(id), username, ...(password === undefined ? {} : { password: password as string }) } : undefined;
  }
  if (what === "fill-login") return Number.isSafeInteger(tab) && ID.test(String(id)) && text(site) ? { do: what, tab: tab as number, id: String(id), site } : undefined;
  if (what === "delete-login" || what === "open-login") return ID.test(String(id)) ? { do: what, id: String(id) } : undefined;
  if (what === "save" || what === "open" || what === "sign-out") return text(name) ? { do: what, name } : undefined;
  return { do: what as "unlock" | "lock" | "sign-out-of-everything" | "delete-all-logins" };
}

const kept = (answer: KeepAnswer): KeptTabsAnswer =>
  answer.kept ? { ok: true, ...(answer.left ? { left: true as const } : {}), ...(answer.saved ? {} : { unsaved: true as const }), ...(answer.also.length > 0 ? { also: answer.also } : {}) } : { ok: false, why: answer.why };
/** `left`: the old file is still there, and goes at the next unlock. */
const loginAnswer = (answer: LoginAnswer<{ readonly left?: true }>): KeptTabsAnswer => (answer.ok ? { ok: true, ...(answer.left === true ? { left: true as const } : {}) } : { ok: false, why: whyOf(answer.why) });

/** Why a site didn't come forward. `came`: true when it did. */
const shown = (came: boolean | "no-room", sites: SignedInSites): KeptTabsAnswer => (came === true ? { ok: true } : { ok: false, why: sites.locked() ? "locked" : came === "no-room" ? "no-room" : "failed" });

export async function keptTabsAct(sites: SignedInSites, action: KeptTabsAction): Promise<KeptTabsAnswer> {
  const ok = { ok: true } as const;
  switch (action.do) {
    case "keep": {
      return kept(await sites.keep(action.tab, action.host));
    }
    case "remember": {
      const { stay, login } = await sites.remember(action.tab, action.host, { stay: action.stay, login: action.login });
      const said = login === undefined ? undefined : login.ok ? "saved" : whyOf(login.why);
      const rest: KeptTabsAnswer = stay !== undefined ? kept(stay) : said === undefined || said === "saved" ? ok : { ok: false, why: said };
      return { ...rest, ...(said === undefined ? {} : { login: said }) };
    }
    case "change-login": {
      const password = action.password === undefined ? undefined : Buffer.alloc(Buffer.byteLength(action.password));
      password?.write(action.password ?? "");
      return loginAnswer(await sites.changeLogin(action.id, { username: action.username, ...(password === undefined ? {} : { password }) }));
    }
    case "delete-login":
      return loginAnswer(await sites.removeLogin(action.id));
    case "delete-all-logins":
      return loginAnswer(await sites.removeLogins());
    case "fill-login": {
      const done = await sites.fillLogin(action.tab, action.id, action.site);
      return done.ok ? ok : { ok: false, why: done.why === "moved" || done.why === "unsure" ? done.why : whyOf(done.why) };
    }
    case "open-login":
      return shown(sites.openLogin(action.id), sites);
    case "never":
    case "ask-again":
      return (await sites.ask(action.tab, action.host, action.do === "ask-again")) ? ok : { ok: false, why: "failed" };
    case "save": {
      const said = await sites.saveAgain(action.name);
      return said === "saved" ? ok : { ok: false, why: said === "locked" ? "locked" : "failed" };
    }
    case "open":
      return shown(sites.open(action.name), sites);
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
