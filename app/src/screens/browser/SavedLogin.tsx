// A saved password in the box under the key, and changing it (D328). The password itself is never here: what stands for it are dots,
// always as many. The only one that passes this window is a new one the owner types to replace it. It stays in its field, and in nothing
// else of the window, until it is handed on.
import { Fragment, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { KeptLogin } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { KEY } from "./kept-tabs";
import type { Words } from "./kept-tabs";

/** What draws nothing, draws over the lines beside it, or changes how the rest reads: a username can come from a page. */
const ODD = /([\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}|(?<=\p{M}\p{M})\p{M})/u;
const partsOf = (text: string): readonly { readonly text: string; readonly odd: boolean }[] =>
  text.split(ODD).flatMap((part, at) => (part === "" ? [] : [at % 2 === 0 ? { text: part, odd: false } : { text: `U+${(part.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`, odd: true }]));
/** In words, with every odd character by its number. */
export const plainly = (username: string): string => (username === "" ? "No username" : partsOf(username).map(({ text, odd }) => (odd ? `[${text}]` : text)).join(""));
export const isOdd = (username: string): boolean => ODD.test(username);

export function Username({ of }: { readonly of: string }): ReactNode {
  return (
    <bdi className={of === "" ? "login-name login-none" : "login-name"} title={plainly(of)}>
      {of === "" ? "No username" : partsOf(of).map(({ text, odd }, at) => (odd ? <span key={at} className="login-odd">{text}</span> : <Fragment key={at}>{text}</Fragment>))}
    </bdi>
  );
}
export function Dots(): ReactNode {
  return (
    <span className="login-dots" aria-hidden="true">
      ••••••••••
    </span>
  );
}

/** The exact address without `https://`: a login is for that one alone. */
export const placeOf = (site: string): string => site.replace(/^https:\/\//, "");
const shortOf = (site: string): string => placeOf(site).replace(/^www\./, "");

interface LineProps {
  readonly login: KeptLogin;
  /** The name of the row it stands in. */
  readonly under: string;
  /** The row has passwords for more than one address. */
  readonly several: boolean;
  readonly off: boolean;
  readonly asking: boolean;
  readonly goes: boolean;
  /** The owner stays signed in there. */
  readonly stays: boolean;
  readonly onChange: () => void;
  readonly onAsk: (asks: boolean) => void;
  readonly onDelete: () => void;
}
export function LoginLine({ login, under, several, off, asking, goes, stays, onChange, onAsk, onDelete }: LineProps): ReactNode {
  const { site, username } = login;
  const whose = `${plainly(username)} at ${placeOf(site)}`;
  const keep = useRef<HTMLButtonElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const was = useRef(asking);
  // The pressed button is gone, and the keyboard with it.
  useEffect(() => {
    if (was.current !== asking) (asking ? keep : change).current?.focus();
    was.current = asking;
  }, [asking]);
  if (asking)
    return (
      <div className="login-ask" role="group" aria-label={`Delete the password of ${whose}?`}>
        <div>
          <b>Delete this password?</b>
          <span className="login-whose">
            <Username of={username} />
            {!several && shortOf(site) === under ? null : (
              <>
                {" "}
                at <bdi>{placeOf(site)}</bdi>
              </>
            )}
          </span>
          <span>No undo.{stays ? " You stay signed in." : ""}</span>
        </div>
        <Button size="row" variant="danger" aria-label={`Delete the password of ${whose}`} loading={goes} disabled={off && !goes} onClick={onDelete}>
          Delete
        </Button>
        <Button ref={keep} size="row" disabled={goes} onClick={() => onAsk(false)}>
          Keep
        </Button>
      </div>
    );
  return (
    <div className="login-line">
      <Glyph className="login-key">{KEY}</Glyph>
      <span className="login-who">
        <span>
          <Username of={username} /> <Dots />
        </span>
        {!several && shortOf(site) === under ? null : (
          <span className="login-place" title={placeOf(site)}>
            {placeOf(site)}
          </span>
        )}
      </span>
      <button ref={change} type="button" className="sign-ins-link login-change" aria-label={`Change ${whose}`} disabled={off} onClick={onChange}>
        Change
      </button>
      <button type="button" className="sign-ins-link login-delete" aria-label={`Delete the password of ${whose}`} disabled={off} onClick={() => onAsk(true)}>
        Delete
      </button>
    </div>
  );
}

interface ChangeProps {
  readonly login: KeptLogin;
  readonly busy: boolean;
  readonly off: boolean;
  readonly said: Words | undefined;
  readonly onSave: (username: string, password: string | undefined) => void;
  readonly onCancel: () => void;
}
export function ChangeLogin({ login, busy, off, said, onSave, onCancel }: ChangeProps): ReactNode {
  const [username, setUsername] = useState(login.username);
  /** Whether something is typed, and never what. */
  const [typed, setTyped] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const field = password.current;
    field?.focus();
    return () => {
      if (field !== null) field.value = "";
    };
  }, []);
  const renamed = username !== login.username;
  return (
    <form
      className="login-form"
      aria-label={`Change ${placeOf(login.site)}`}
      onSubmit={(event) => {
        event.preventDefault();
        const secret = password.current?.value ?? "";
        if (!busy && !off && (renamed || secret !== "")) onSave(username, secret === "" ? undefined : secret);
      }}
    >
      <h2>
        Change <bdi>{placeOf(login.site)}</bdi>
      </h2>
      <label>
        <span>Username</span>
        <input className="login-input" type="text" value={username} maxLength={320} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} readOnly={busy} onChange={(event) => setUsername(event.currentTarget.value)} />
      </label>
      {isOdd(username) ? (
        <p className="login-hidden">
          It has hidden characters: <Username of={username} />
        </p>
      ) : null}
      <label>
        <span>Password</span>
        <input ref={password} className="login-input" type="password" maxLength={1_024} placeholder="New password" autoComplete="off" readOnly={busy} onChange={(event) => setTyped(event.currentTarget.value !== "")} />
      </label>
      {said === undefined ? null : (
        <p className="eye-failed" role="alert">
          <b>{said.title}.</b> {said.body}
        </p>
      )}
      <div className="login-acts">
        <Button type="submit" size="row" variant="primary" loading={busy} disabled={!busy && (off || (!renamed && !typed))}>
          Save
        </Button>
        <Button size="row" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <span className="eye-quiet">{renamed && !typed ? "Your finger is asked first" : "Change it on the site too"}</span>
      </div>
    </form>
  );
}
