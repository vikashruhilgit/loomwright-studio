// Made-up sign-in pages for filling in a saved login (D333): ordinary ones, and ones that Studio leaves alone. `fills`: what stands in the
// fields afterwards, as [username, password], or null where nothing may be filled. `late`: what the page does between the owner's press and their finger.
export const USERNAME = "ada.lind";
export const PASSWORD = 'made-up "pässword" ${7} </script>';
export interface FillPage {
  readonly name: string;
  readonly html: string;
  readonly fills: readonly [string, string] | null;
  readonly late?: string;
}
const BOTH = [USERNAME, PASSWORD] as const;
const NAME = `<input class="n" name="who" autocomplete="username">`;
const WORD = `<input class="p" name="word" type="password">`;
const form = (inside: string, more = ""): string => `<form action="/in" method="post" ${more}>${inside}<button>Sign in</button></form>`;

export const FILL_PAGES: readonly FillPage[] = [
  { name: "an ordinary form", html: form(NAME + WORD), fills: BOTH },
  { name: "no form at all", html: `${NAME}${WORD}<button>Sign in</button>`, fills: BOTH },
  { name: "names that lie in the fields", html: form(`<label style="position:relative;display:block">Name ${NAME}</label><div style="position:relative">${WORD.replace("<input", '<input id="w"')}<label for="w" style="position:absolute;inset:0">Password</label></div>`), fills: BOTH },
  { name: "only a password", html: form(WORD), fills: ["", PASSWORD] },
  { name: "a username that can't be changed", html: form(NAME.replace("<input", '<input readonly value="bea"') + WORD), fills: ["bea", PASSWORD] },
  { name: "a script instead of an address", html: form(NAME + WORD).replace("/in", "javascript:void(0)"), fills: BOTH },
  { name: "a form within an open part of the page's own making", html: `<div id="host"></div><script>host.attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(form(NAME + WORD))}</script>`, fills: BOTH },
  { name: "fields and pictures that take over the document's own names", html: `<img name="querySelectorAll"><img name="elementFromPoint"><img name="body"><form action="/in" method="post">${NAME}${WORD}<input type="hidden" name="elements"><input type="hidden" name="getAttribute"><input type="hidden" name="parentNode"><button>Go</button></form>`, fills: BOTH },
  { name: "a page that replaced what scripts use", html: `${form(NAME + WORD)}<script>Element.prototype.checkVisibility = () => { throw 1 }; JSON.stringify = () => "x"; Array.prototype.filter = () => []; Object.getOwnPropertyDescriptor = () => null;</script>`, fills: BOTH },
  { name: "a field that a framework watches", html: `${form(NAME + WORD)}<p id="heard"></p><script>const p = document.querySelector(".p"); let was = ""; const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value"); Object.defineProperty(p, "value", { get() { return d.get.call(this) }, set(v) { was = v; d.set.call(this, v) } }); p.addEventListener("input", () => { if (p.value !== was) heard.textContent = "heard" })</script>`, fills: BOTH },

  { name: "a second password that isn't drawn", html: form(NAME + WORD + WORD.replace('class="p"', 'class="x" style="display:none"') + WORD.replace('class="p"', 'class="x" style="visibility:hidden"')), fills: BOTH },
  { name: "a card with a shadow", html: `<div style="filter:drop-shadow(0 1px 2px rgba(0, 0, 0, 0.4)) drop-shadow(0 0 1px #000)">${form(NAME + WORD)}</div>`, fills: BOTH },
  { name: "a search above, and no form", html: `<input class="n" name="q" type="text">${WORD}`, fills: ["", PASSWORD] },
  { name: "a name that others see", html: form(`${NAME.replace(' autocomplete="username"', "")}<input name="display_name">${WORD}`), fills: BOTH },
  { name: "a picture for a button", html: form(`${NAME}${WORD}<input type="image" formaction="/in">`), fills: BOTH },

  { name: "a hidden password", html: form(NAME + WORD.replace("<input", '<input style="display:none"')), fills: null },
  { name: "an invisible one", html: form(NAME + WORD.replace("<input", '<input style="visibility:hidden"')), fills: null },
  { name: "a see-through one", html: form(NAME + WORD.replace("<input", '<input style="opacity:0.05"')), fills: null },
  { name: "a see-through part around it", html: `<div style="opacity:0.3"><div style="opacity:0.5">${form(NAME + WORD)}</div></div>`, fills: null },
  { name: "one that a filter hides", html: `<div style="filter:opacity(0.01)">${form(NAME + WORD)}</div>`, fills: null },
  { name: "a tiny one", html: form(NAME + WORD.replace("<input", '<input style="width:3px;height:3px;padding:0;border:0"')), fills: null },
  { name: "one beside the page", html: form(NAME + WORD.replace("<input", '<input style="position:absolute;left:-5000px"')), fills: null },
  { name: "one that is cut away", html: form(NAME + WORD.replace("<input", '<input style="clip-path:inset(50%)"')), fills: null },
  { name: "a covered one", html: `${form(NAME + WORD)}<div style="position:fixed;inset:0;background:#fff"></div>`, fills: null },
  { name: "one that can't be typed in", html: form(NAME + WORD.replace("<input", "<input readonly")), fills: null },
  { name: "one that is switched off", html: form(`<fieldset disabled>${NAME}${WORD}</fieldset>`), fills: null },
  { name: "a new password", html: form(NAME + WORD.replace("<input", '<input autocomplete="new-password"')), fills: null },
  { name: "two passwords", html: form(NAME + WORD + WORD), fills: null },
  { name: "a password shown as text", html: form(NAME + WORD.replace('type="password"', 'type="text" autocomplete="current-password"')), fills: null },
  { name: "a form that sends elsewhere", html: form(NAME + WORD).replace("/in", "https://other.test/in"), fills: null },
  { name: "a button that sends elsewhere", html: form(NAME + WORD).replace("<button>", '<button formaction="https://other.test/in">'), fills: null },
  { name: "a picture that sends elsewhere", html: form(`${NAME}${WORD}<input type="image" formaction="https://other.test/in">`), fills: null },
  { name: "a picture outside the form that sends elsewhere", html: `${form(NAME + WORD, 'id="f"')}<input type="image" form="f" formaction="https://other.test/in">`, fills: null },
  { name: "a blurred one", html: `<div style="filter:blur(30px)">${form(NAME + WORD)}</div>`, fills: null },
  { name: "one behind a mask", html: `<div style="mask-image:linear-gradient(transparent,transparent)">${form(NAME + WORD)}</div>`, fills: null },
  { name: "a card's check number", html: form(NAME + WORD.replace("<input", '<input autocomplete="cc-csc"')), fills: null },
  { name: "a code by its name", html: form(NAME + WORD.replace('name="word"', 'name="otp_code"')), fills: null },
  { name: "a new password by its name", html: form(NAME + WORD.replace('name="word"', 'name="userNewPassword"')), fills: null },
  ...["code", "pin", "verificationCode", "token", "securityCode", "user[new_password]", "passwordnew", "reg_password", "smscode"].map((name): FillPage => ({ name: `a field called ${name}`, html: form(NAME + WORD.replace('name="word"', `name="${name}"`)), fills: null })),
  ...["hotpass", "user[password]", "loginPassword", "newsPassword"].map((name): FillPage => ({ name: `a password called ${name}`, html: form(NAME + WORD.replace('name="word"', `name="${name}"`)), fills: BOTH })),
  { name: "a form that sends without encryption", html: form(NAME + WORD).replace("/in", "http://shop.test/in"), fills: null },
  { name: "every address leads elsewhere", html: `<base href="https://other.test/">${form(NAME + WORD).replace("/in", "in")}`, fills: null },
  { name: "a frame of the same site", html: `<iframe width="400" height="200" srcdoc="${form(NAME + WORD).replaceAll('"', "&quot;")}"></iframe>`, fills: null },
  { name: "a closed part of the page's own making", html: `<div id="host"></div><script>host.attachShadow({ mode: "closed" }).innerHTML = ${JSON.stringify(form(NAME + WORD))}</script>`, fills: null },
  { name: "no password", html: form(NAME), fills: null },

  { name: "another field in its place", html: form(NAME + WORD), late: `const p = document.querySelector(".p"); p.replaceWith(p.cloneNode())`, fills: null },
  { name: "shown as text meanwhile", html: form(NAME + WORD), late: `document.querySelector(".p").type = "text"`, fills: null },
  { name: "sent elsewhere meanwhile", html: form(NAME + WORD), late: `document.forms[0].action = "https://other.test/"`, fills: null },
  { name: "covered meanwhile", html: form(NAME + WORD), late: `document.body.insertAdjacentHTML("beforeend", '<div style="position:fixed;inset:0;background:#fff"></div>')`, fills: null },
  { name: "another address meanwhile", html: form(NAME + WORD), late: `history.pushState(null, "", "/elsewhere")`, fills: null },
  { name: "changed when the username comes", html: `${form(NAME + WORD)}<script>document.querySelector(".n").addEventListener("input", () => (document.querySelector(".p").type = "text"))</script>`, fills: [USERNAME, ""] },
];
/** What stands in the fields now, wherever they are. */
export const IN_FIELDS = `(() => { const all = []; const walk = (root) => { for (const e of Document.prototype.querySelectorAll.call(document, "*").length ? DocumentFragment.prototype.isPrototypeOf(root) ? root.querySelectorAll("*") : Document.prototype.querySelectorAll.call(root, "*") : []) { if (e instanceof HTMLInputElement) all.push(e); if (e.shadowRoot) walk(e.shadowRoot); if (e instanceof HTMLIFrameElement) walk(e.contentDocument); } }; walk(document); const of = (what) => all.reduce((text, e) => text + (e.className === what ? e.value : ""), ""); return [of("n"), of("p")]; })()`;
