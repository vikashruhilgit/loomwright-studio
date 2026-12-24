// The connected GitHub App's detail pane (GitHub App 4): the mockup's
// `appDetailHTML()`, which is the token's pane with these differences. A
// `GitHub App` badge and no `read-only` one (the App can write, D39; only
// a token is read-only); rows for the App, the installation
// and the key (kept in the Keychain, never shown); the access token's expiry with a
// "renews automatically" badge and no expiry band (the owner does nothing);
// permissions "checked by GitHub" with the list and the levels GitHub reported (the
// phase 8 mockup's "Read and write" / "Read-only"), never "declared by you", and the
// down-scoped session token (`phase-8.html` `appPane`); "Repos chosen at install".
// An App holding more than Studio needs (D185: one made when Studio asked for
// everything) gets one line saying so, with a link to the App on GitHub; Studio never changes it.
// There is no Replace token. Revoked on GitHub
// (`rejected`), the pane keeps the last-read data and Set up again is the primary.
//
// Needs new permissions (`needs_permissions`, phase 8): the pane keeps its connected look and the `upgrade` slot (the
// screen mounts `AppUpgrade` there) sits above it, under the header; the status reads "needs new permissions".
//
// `Connector` carries no App name, so the App row shows the slug in the name's place
// (the mockup shows both). Every value from the kernel or GitHub is untrusted text.
import { type ReactNode, useId } from "react";
import type { Connector, RosterEntry, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { APP_PERMISSIONS_TEXT, INTEGRATIONS_TEST_IDS as IDS, type IntegrationsView as View, holdsMoreThanNeeded, isOffline, permissionLines, whenText } from "./model";
import { appInstallUrl, appPageUrl, installationUrl } from "./app-setup";
import { CheckGlyph, ExternalLink, GitHubMark, GrantSection, RepoGlyph, WarnGlyph } from "./parts";
import "./integrations.css";

export interface AppDetailProps {
  /** D176: for the "Rename on GitHub" link; without it the link is not drawn. */
  readonly api?: StudioBridge;
  readonly view: View;
  readonly row: Connector;
  readonly repos: { readonly repos: readonly string[]; readonly verifiedAt: string | null };
  readonly roster: readonly RosterEntry[] | undefined;
  readonly rosterError: boolean;
  readonly refreshing: boolean;
  readonly now: Date;
  /** Revoked on GitHub: starts the setup again. */
  readonly onSetUpAgain: () => void;
  readonly onDisconnect: () => void;
  readonly onRefresh: () => void;
  /** A link to change the App on GitHub (its installation, its permissions) was opened: the screen reads GitHub again once the owner is back in the window. */
  readonly onInstallOpened?: () => void;
  /** The "needs new permissions" view, mounted above the pane's rows; absent for a plain connected App. */
  readonly upgrade?: ReactNode;
}

export function AppDetail({ api, view, row, repos, roster, rosterError, refreshing, now, onSetUpAgain, onDisconnect, onRefresh, onInstallOpened, upgrade }: AppDetailProps) {
  const ids = useId();
  const offline = isOffline(view);
  const revoked = view.state === "revoked";
  const dis = offline ? { disabled: true, title: "Needs the kernel" } : {};
  const verified = whenText(row.verified_at, now);
  const lines = permissionLines(row.permissions);
  const stale = revoked || offline;
  const read = stale ? `last read ${verified}` : `read from GitHub ${verified}`;
  const slug = row.app_slug ?? "unknown";
  const installation = row.installation_id === null || row.installation_id === undefined ? "unknown" : String(row.installation_id);
  // The installation's own page changes this account's repos; the install page adds the App on another account, which
  // GitHub allows only for a public App (D177), so that link is drawn only when the kernel says it is public.
  const manageUrl = installationUrl(row.installation_id);
  const otherUrl = row.app_public === true ? appInstallUrl(row.app_slug) : undefined;

  return (
    <div className="integrations-detail" aria-label="GitHub" data-testid={IDS.detail} data-state={view.state} data-method="app">
      <div className="integrations-dhead" data-testid={IDS.detailHeader}>
        <GitHubMark />
        <h2>GitHub</h2>
        <span className="integrations-badge" data-tone="neutral">
          GitHub App
        </span>
        <span className="integrations-spacer" />
        {revoked ? (
          <Button size="row" variant="primary" onClick={onSetUpAgain} data-testid={IDS.appSetUpAgain} {...dis}>
            Set up again
          </Button>
        ) : null}
        <Button size="row" variant="danger" onClick={onDisconnect} data-testid={IDS.disconnect} {...dis}>
          Disconnect
        </Button>
      </div>

      {revoked ? (
        <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.inBand}>
          <WarnGlyph />
          <span>GitHub no longer accepts this App. It may have been uninstalled, its key revoked, or the App deleted on GitHub. Playbooks that need GitHub are parked. Set the App up again to resume them.</span>
        </div>
      ) : null}

      {upgrade}

      <dl className="integrations-kv">
        <dt>Status</dt>
        <dd data-testid={IDS.status}>
          {offline ? (
            <span className="integrations-cap">{`Unknown while the kernel is unreachable · last verified ${verified}`}</span>
          ) : revoked ? (
            <>
              <span className="integrations-dot" data-state="danger" aria-hidden="true" />
              rejected
              <span className="integrations-cap">{`GitHub refused the App's key ${whenText(row.updated_at, now)}`}</span>
            </>
          ) : (
            <>
              <span className="integrations-dot" data-state={row.status === "connected" ? "ok" : row.status === "expiring" || row.status === "needs_permissions" ? "waiting" : "danger"} aria-hidden="true" />
              {row.status === "needs_permissions" ? "needs new permissions" : row.status}
              <span className="integrations-cap">{`verified ${verified}`}</span>
            </>
          )}
        </dd>
        <dt>Account</dt>
        <dd>
          <span className="integrations-mono" data-testid={IDS.account}>
            {row.account_login ?? "unknown"}
          </span>
        </dd>
        <dt>App</dt>
        <dd>
          <span className="integrations-mono" data-testid={IDS.appName}>
            {slug}
          </span>
          {api === undefined || appPageUrl(row.app_slug) === undefined ? null : (
            <>
              <ExternalLink api={api} url={appPageUrl(row.app_slug) as string} testId={IDS.appRename}>
                Rename on GitHub
              </ExternalLink>
              <span className="integrations-cap">The name shows on the App&apos;s PR comments and checks. Studio picks up a rename on the next Refresh.</span>
            </>
          )}
        </dd>
        <dt>Installation</dt>
        <dd>
          <span className="integrations-mono" data-testid={IDS.appInstallation}>
            {installation}
          </span>
        </dd>
        <dt>Key</dt>
        <dd data-testid={IDS.appKey}>
          <span>Kept in the Keychain. The value is never shown.</span>
        </dd>
        <dt>Access token</dt>
        <dd data-testid={IDS.appAccess}>
          {revoked ? (
            <span>None: GitHub refused the App&apos;s key</span>
          ) : (
            <>
              {/* No date: the kernel mints a token when it needs one, so any date shown here would soon be past. */}
              <span>lasts about an hour</span>
              <span className="integrations-badge" data-tone="neutral">
                renews automatically
              </span>
            </>
          )}
        </dd>
      </dl>

      <section className="integrations-sec" aria-labelledby={`${ids}-perm`}>
        <div className="integrations-sech">
          <h3 className="integrations-label" id={`${ids}-perm`}>
            Permissions
          </h3>
          <span className="integrations-cap">{stale ? read : `checked by GitHub ${verified}`}</span>
        </div>
        <p data-testid={IDS.appChecked}>{stale ? "As GitHub last reported them for this App." : "As GitHub reports them for this App."}</p>
        {lines.length === 0 ? (
          <p className="integrations-cap">No permissions reported.</p>
        ) : (
          <ul className="integrations-perm" data-testid={IDS.permissions}>
            {lines.map((p) => (
              <li key={p.label}>
                <CheckGlyph />
                <b>{p.label}</b>
                <span className="integrations-level">{p.level}</span>
              </li>
            ))}
          </ul>
        )}
        {stale || !holdsMoreThanNeeded(row.permissions) ? null : (
          <>
            <p className="integrations-cap" data-testid={IDS.appExtra}>
              This App holds more than Studio needs. {`Studio needs only ${APP_PERMISSIONS_TEXT}.`} You can cut it down to that on GitHub, under Permissions &amp; events; Studio never changes the App.
            </p>
            {api === undefined || appPageUrl(row.app_slug) === undefined ? null : (
              <ExternalLink api={api} url={appPageUrl(row.app_slug) as string} testId={IDS.appExtraLink} onOpen={onInstallOpened}>
                Open the App on GitHub
              </ExternalLink>
            )}
          </>
        )}
        <p className="integrations-cap" data-testid={IDS.appSessionScope}>
          A session never gets all of these: its one-hour token is cut down to <b>Pull requests, Contents, Issues and Checks</b>. Merging stays with Loomwright&apos;s gate.
        </p>
      </section>

      <section className="integrations-sec" aria-labelledby={`${ids}-repos`}>
        <div className="integrations-sech">
          <h3 className="integrations-label" id={`${ids}-repos`} data-testid={IDS.reposHeading}>
            {`Repos chosen at install · ${repos.repos.length}`}
          </h3>
          <span className="integrations-cap">{stale ? `last read ${whenText(repos.verifiedAt, now)}` : `read from GitHub ${whenText(repos.verifiedAt, now)}`}</span>
          <span className="integrations-spacer" />
          <Button size="row" variant="secondary" loading={refreshing} onClick={onRefresh} data-testid={IDS.refresh} {...dis}>
            Refresh
          </Button>
        </div>
        {repos.repos.length === 0 ? (
          <p className="integrations-cap">No repos were chosen at install.</p>
        ) : (
          <ul className="integrations-box" data-testid={IDS.repos}>
            {repos.repos.map((name) => (
              <li key={name}>
                <RepoGlyph />
                <span className="integrations-mono">{name}</span>
              </li>
            ))}
          </ul>
        )}
        {api === undefined || revoked || (manageUrl === undefined && otherUrl === undefined) ? null : (
          <div className="integrations-links" data-layout="row">
            {manageUrl === undefined ? null : (
              <ExternalLink api={api} url={manageUrl} testId={IDS.appManage} onOpen={onInstallOpened}>
                Open the App&apos;s installation
              </ExternalLink>
            )}
            {otherUrl === undefined ? null : (
              <ExternalLink api={api} url={otherUrl} testId={IDS.appInstallOther} onOpen={onInstallOpened}>
                Install on another account
              </ExternalLink>
            )}
          </div>
        )}
        <p className="integrations-cap">
          Exactly the repos you chose when you installed the App. A poll trigger can name only these. Change them on GitHub: Studio reads them again when you come back to this window, or press Refresh.
        </p>
      </section>

      <GrantSection roster={roster} rosterError={rosterError} />
    </div>
  );
}
