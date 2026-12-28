// GitHub, connected (D205, `docs/design/mockups/integrations-redesign.html`): who can use it and at what level, then its
// repos and who approves a merge in each. One pane for both ways of connecting, a GitHub App and a read-only token; what
// differs between them (the account, the App, the token, what GitHub allows) is under Details.
//
// The one thing that needs the owner is a band under the head: a token ending or ended (Renew), an App GitHub no longer
// accepts (Set up again), or an App waiting for new permissions (the `upgrade` slot, `./AppUpgrade.tsx`).
//
// GitHub never reports what a fine-grained token can do, so its permissions are the owner's word (`declared`), never said to
// be checked. An App's are as GitHub reported them; one holding more than Studio needs (D185) gets one line saying so.
// Every value from the kernel or GitHub is untrusted: a React text child, never markup.
import { type ReactNode, type Ref, useId } from "react";
import type { Connector, RepoPolicy, RosterEntry, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { orderRoster } from "../team/model";
import { appInstallUrl, appPageUrl, installationUrl } from "./app-setup";
import { GithubLevels, type Levels, levelSavedWords, useLevels } from "./GithubLevels";
import {
  APP_PERMISSIONS_TEXT,
  INTEGRATIONS_TEST_IDS as IDS,
  type IntegrationsView as View,
  type PolicyRead,
  daysLeft,
  expiryOf,
  holdsMoreThanNeeded,
  isAppConnection,
  isOffline,
  peopleText,
  permissionLines,
  whenText,
} from "./model";
import { CheckGlyph, ChevronGlyph, ExternalLink, ServiceTile, WarnGlyph } from "./parts";
import { RepoRules, UnreachedRepos } from "./RepoPolicyCard";
import { SaveFailed, SavedToast } from "./saves";
import "./integrations.css";
import { WORDS } from "../../platform/words";
import { FailureLine } from "../../components/Failure/Failure";

export interface RepoList {
  readonly repos: readonly string[];
  /** When GitHub was last read for them. */
  readonly verifiedAt: string | null;
}

export interface GithubPaneProps {
  readonly api: StudioBridge;
  readonly view: View;
  readonly row: Connector;
  readonly repos: RepoList;
  readonly roster: readonly RosterEntry[] | undefined;
  readonly rosterError: boolean;
  readonly refreshing: boolean;
  readonly now: Date;
  /** Who approves a merge, per repo (`GET /repos/policy`). */
  readonly policies: PolicyRead;
  readonly onPolicy: (policy: RepoPolicy) => void;
  /** The repos' heading: the palette's "Choose who approves a merge" puts the keyboard there. */
  readonly rulesRef?: Ref<HTMLHeadingElement>;
  readonly onReplace: () => void;
  readonly onSwitch: () => void;
  /** Revoked on GitHub: starts the setup again. */
  readonly onSetUpAgain: () => void;
  readonly onDisconnect: () => void;
  readonly onRefresh: () => void;
  /** A link to change the App on GitHub (its installation, its permissions) was opened: the screen reads GitHub again once the owner is back in the window. */
  readonly onInstallOpened: () => void;
  /** The "needs new permissions" view; absent for a plain connected App. */
  readonly upgrade?: ReactNode;
}

interface SayProps {
  readonly crew: readonly RosterEntry[] | undefined;
  readonly rosterError: boolean;
  readonly levels: Levels;
  readonly offline: boolean;
  readonly broken: boolean;
}

/** The pane's one sentence: who can use GitHub now. */
function Say({ crew, rosterError, levels, offline, broken }: SayProps) {
  const users = (crew ?? []).filter((agent) => ["read", "write"].includes(levels.valueOf(agent) ?? ""));
  const unsure = (crew ?? []).some((agent) => levels.valueOf(agent) === undefined);
  const names = peopleText(users, crew?.length ?? 0);
  let mark: { readonly tone: "ok" | "waiting" | "danger" | "none"; readonly title: string; readonly text: string };
  if (offline) mark = { tone: "none", title: "Studio can't check GitHub right now", text: "These are the last levels Studio read. You can change them once the kernel answers." };
  else if (broken) mark = { tone: "danger", title: "Not working until you reconnect", text: users.length === 0 ? "" : `${names} can't use GitHub until then. The levels below are kept and work again as soon as you reconnect.` };
  else if (crew === undefined) mark = { tone: "ok", title: "Connected", text: rosterError ? "Couldn't read the team, so the levels can't be shown." : "Reading the team…" };
  else if (users.length > 0) mark = { tone: "ok", title: `Connected. ${names} can use it`, text: "A change is saved straight away and counts from the next time they start work." };
  else if (unsure) mark = { tone: "ok", title: "Connected", text: "Some of the levels couldn't be read." };
  else mark = { tone: "waiting", title: "Connected, but nobody can use it yet", text: "Choose a level for each of them below. Nobody gets one until you choose it." };
  return (
    <div className="integrations-say" data-testid={IDS.say} data-tone={mark.tone}>
      <h3>
        {mark.tone === "ok" ? <CheckGlyph /> : <WarnGlyph />}
        {mark.title}
      </h3>
      {mark.text === "" ? null : <p>{mark.text}</p>}
    </div>
  );
}

export function GithubPane({ api, view, row, repos, roster, rosterError, refreshing, now, policies, onPolicy, rulesRef, onReplace, onSwitch, onSetUpAgain, onDisconnect, onRefresh, onInstallOpened, upgrade }: GithubPaneProps) {
  const ids = useId();
  const levels = useLevels(api);
  const { failure, saved } = levels;
  const app = isAppConnection(view);
  const offline = isOffline(view);
  const { state } = view;
  const revoked = state === "revoked";
  const broken = revoked || state === "expired";
  const urgent = !app && (state === "expiring" || state === "expired");
  const crew = roster === undefined ? undefined : orderRoster(roster);
  const dis = offline ? { disabled: true, title: "Needs the kernel" } : {};
  const expiry = expiryOf(row.expires_at, now);
  const days = daysLeft(row.expires_at, now);
  // The installation's own page changes this account's repos; the install page adds the App on another account, which
  // GitHub allows only for a public App (D177), so that link is drawn only when the kernel says it is public.
  const manageUrl = app && !revoked ? installationUrl(row.installation_id) : undefined;
  const otherUrl = app && !revoked && row.app_public === true ? appInstallUrl(row.app_slug) : undefined;
  const replace = (words: string) => (
    <Button size="row" variant={urgent ? "primary" : "secondary"} onClick={onReplace} data-testid={IDS.replace} {...dis}>
      {words}
    </Button>
  );

  return (
    <div className="integrations-detail" aria-label="GitHub" data-testid={IDS.detail} data-state={state} data-method={app ? "app" : "token"}>
      <div className="integrations-dhead" data-testid={IDS.detailHeader}>
        <ServiceTile service="github" size="big" />
        <h2>GitHub</h2>
        <span className="integrations-spacer" />
        <Button size="row" variant="secondary" onClick={onDisconnect} data-testid={IDS.disconnect} {...dis}>
          Disconnect
        </Button>
      </div>

      {urgent && state === "expiring" ? (
        <div className="integrations-inband" data-tone="attention" role="status" data-testid={IDS.inBand}>
          <WarnGlyph />
          <span>
            <b>{days === undefined ? "This sign-in ends soon." : `This sign-in ends ${days <= 0 ? "today" : `in ${days} ${days === 1 ? "day" : "days"}`}, on ${expiry.date}.`}</b> After that nobody can use GitHub, and playbooks that need it wait.
          </span>
          {replace("Renew")}
        </div>
      ) : null}
      {urgent && state === "expired" ? (
        <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.inBand}>
          <WarnGlyph />
          <span>
            <b>{row.expires_at === null ? "This sign-in has ended." : `This sign-in ended on ${expiry.date}.`}</b> Nobody can use GitHub, and playbooks that need it wait, until you renew it.
          </span>
          {replace("Renew")}
        </div>
      ) : null}
      {revoked ? (
        <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.inBand}>
          <WarnGlyph />
          <span>
            <b>GitHub no longer accepts this App.</b> It may have been uninstalled or deleted on GitHub, or its key revoked. Playbooks that need GitHub wait until you set it up again.
          </span>
          <Button size="row" variant="primary" onClick={onSetUpAgain} data-testid={IDS.appSetUpAgain} {...dis}>
            Set up again
          </Button>
        </div>
      ) : null}
      {upgrade}

      <Say crew={crew} rosterError={rosterError} levels={levels} offline={offline} broken={broken} />

      {failure === undefined ? null : (
        <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.levelFailed}>
          <WarnGlyph />
          <FailureLine report={failure.report}>
            <SaveFailed failure={failure} choice={`${failure.agent.display_name}'s level`} />
          </FailureLine>
          <Button size="row" variant="secondary" disabled={offline || broken} onClick={() => levels.change(failure.agent, failure.value, failure.what)} data-testid={IDS.levelRetry}>
            Try again
          </Button>
        </div>
      )}

      {crew === undefined ? null : <GithubLevels crew={crew} levels={levels} locked={offline || broken} readOnly={!app} />}

      <section className="integrations-sec integrations-plain" aria-labelledby={`${ids}-repos`}>
        <div className="integrations-sech">
          <h3 id={`${ids}-repos`} ref={rulesRef} tabIndex={-1} data-testid={IDS.reposHeading}>
            Repos, and who approves a merge
          </h3>
          <span className="integrations-spacer" />
          <Button size="row" variant="secondary" loading={refreshing} onClick={onRefresh} data-testid={IDS.refresh} {...dis}>
            Refresh
          </Button>
        </div>
        {repos.repos.length === 0 ? <p>GitHub lets Studio reach no repos yet.</p> : null}
        <RepoRules api={api} repos={repos.repos} read={policies} offline={offline} now={now} onUpdated={onPolicy} />
        <p className="integrations-cap">
          {`${app ? "These are the repos you chose on GitHub. Add or remove repos there; Studio reads the list again when you come back." : "These are the repos your token can read. To change them, change the token on GitHub; Studio reads the list again when you come back."} Last read ${whenText(repos.verifiedAt, now)}.`}
        </p>
        {manageUrl === undefined && otherUrl === undefined ? null : (
          <div className="integrations-links" data-layout="row">
            {manageUrl === undefined ? null : (
              <ExternalLink api={api} url={manageUrl} testId={IDS.appManage} onOpen={onInstallOpened}>
                Add or remove repos on GitHub
              </ExternalLink>
            )}
            {otherUrl === undefined ? null : (
              <ExternalLink api={api} url={otherUrl} testId={IDS.appInstallOther} onOpen={onInstallOpened}>
                Install on another account
              </ExternalLink>
            )}
          </div>
        )}
        <UnreachedRepos api={api} unreached={policies.unreached ?? []} github={row} onOpen={onInstallOpened} />
      </section>

      <Details api={api} view={view} row={row} app={app} revoked={revoked} offline={offline} now={now} onInstallOpened={onInstallOpened}>
        {app ? null : (
          <div className="integrations-links" data-layout="row">
            {urgent ? null : replace("Replace token")}
            <Button size="row" variant="secondary" onClick={onSwitch} data-testid={IDS.switchToApp} {...dis}>
              Switch to GitHub App
            </Button>
          </div>
        )}
      </Details>

      <SavedToast saved={saved} words={saved === undefined ? "" : levelSavedWords(saved.agent.display_name, saved.what)} />
    </div>
  );
}

interface DetailsProps {
  readonly api: StudioBridge;
  readonly view: View;
  readonly row: Connector;
  readonly app: boolean;
  readonly revoked: boolean;
  readonly offline: boolean;
  readonly now: Date;
  readonly onInstallOpened: () => void;
  /** The token's own buttons. */
  readonly children: ReactNode;
}

/** The names behind the pane: the account, how it is connected, and what GitHub allows it. */
function Details({ api, view, row, app, revoked, offline, now, onInstallOpened, children }: DetailsProps) {
  const id = useId();
  const { state } = view;
  const verified = whenText(row.verified_at, now);
  const expiry = expiryOf(row.expires_at, now);
  const lines = permissionLines(row.permissions);
  const stale = offline || revoked || state === "expired";
  // The owner's word, not GitHub's: a fine-grained token's permissions are never reported, so Studio keeps what the owner declared.
  const declared = !app && row.permissions_source === "declared";
  const declaredAt = row.permissions_declared_at === null ? "" : ` ${whenText(row.permissions_declared_at, now)}`;
  const appPage = app ? appPageUrl(row.app_slug) : undefined;
  const status = offline
    ? `Unknown while the kernel is unreachable · last checked ${verified}`
    : revoked
      ? `GitHub refused the App's key ${whenText(row.updated_at, now)}`
      : row.status === "needs_permissions"
        ? `Needs new permissions · checked ${verified}`
        : `${state === "expired" ? "Ended" : state === "expiring" ? "Working, ending soon" : "Working"} · ${declared ? "account and repos checked" : "checked"} ${verified}`;

  return (
    <details className="integrations-more-fold" data-testid={IDS.details}>
      <summary>
        <ChevronGlyph />
        Details
      </summary>
      <dl className="integrations-kv">
        <dt>Account</dt>
        <dd className="integrations-mono" data-testid={IDS.account}>
          {row.account_login ?? "unknown"}
        </dd>
        <dt>Connected with</dt>
        <dd>
          {app ? (
            <>
              Your own GitHub App, <span className="integrations-mono" data-testid={IDS.appName}>{row.app_slug ?? "unknown"}</span>
              {appPage === undefined ? null : (
                <>
                  <ExternalLink api={api} url={appPage} testId={IDS.appRename}>
                    Rename on GitHub
                  </ExternalLink>
                  <span className="integrations-cap integrations-block">The name shows on its pull request comments and checks. Studio picks up a new name on the next Refresh.</span>
                </>
              )}
            </>
          ) : (
            "A token you made on GitHub, which can only read"
          )}
        </dd>
        <dt>Status</dt>
        <dd data-testid={IDS.status}>{status}</dd>
        {app ? (
          <>
            <dt>Installation</dt>
            <dd className="integrations-mono" data-testid={IDS.appInstallation}>
              {row.installation_id === null || row.installation_id === undefined ? "unknown" : String(row.installation_id)}
            </dd>
          </>
        ) : null}
        <dt>Sign-in</dt>
        <dd data-testid={app ? IDS.appKey : undefined}>
          Kept in this {WORDS.computer}&apos;s {WORDS.keyStore}{app ? "" : " as "}
          {app ? null : <span className="integrations-mono">loomwright-studio-github</span>} and never shown.
          {/* No date for an App: the kernel mints a token when it needs one, so any date shown here would soon be past. */}
          {app && !revoked ? <span data-testid={IDS.appAccess}> Renews by itself.</span> : null}
        </dd>
        {app ? null : (
          <>
            <dt>Ends</dt>
            <dd data-testid={IDS.expires}>{expiry.left === undefined ? expiry.date : `${expiry.date} · ${expiry.left}`}</dd>
          </>
        )}
      </dl>
      <section className="integrations-names" aria-labelledby={id}>
        <b id={id}>GitHub allows it to</b>
        {declared ? (
          <>
            <p>{`Only read, declared by you${declaredAt}.`}</p>
            <p>GitHub doesn&apos;t report what a token like this can do, so Studio keeps this as your word, not as something it checked. If you gave the token more than Read, change it on GitHub and replace it here.</p>
          </>
        ) : lines.length === 0 ? (
          <p>GitHub reported no permissions.</p>
        ) : (
          <>
            <ul data-testid={IDS.permissions}>
              {lines.map((p) => (
                <li key={p.label}>
                  {p.label}: {p.level}
                </li>
              ))}
            </ul>
            <p>{`${stale ? "As GitHub last reported it" : "As GitHub reports it"}, read ${verified}.`}</p>
          </>
        )}
        {!app || stale || !holdsMoreThanNeeded(row.permissions) ? null : (
          <>
            <p data-testid={IDS.appExtra}>
              This App holds more than Studio needs. {`Studio needs only ${APP_PERMISSIONS_TEXT}.`} You can cut it down to that on GitHub, under Permissions &amp; events; Studio never changes the App.
            </p>
            {appPage === undefined ? null : (
              <ExternalLink api={api} url={appPage} testId={IDS.appExtraLink} onOpen={onInstallOpened}>
                Open the App on GitHub
              </ExternalLink>
            )}
          </>
        )}
        {app ? (
          <p data-testid={IDS.appSessionScope}>
            Nobody on the team gets all of this. Work that writes gets a one-hour pass for Pull requests, Contents, Issues and Checks only, and merging stays with Loomwright.
          </p>
        ) : null}
        {children}
      </section>
    </details>
  );
}
