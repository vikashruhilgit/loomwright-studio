// Marks and small pieces the Integrations screen's panes share: the glyphs, a service's tile, what to know before
// connecting, and the links to GitHub.
import type { ReactNode } from "react";
import type { StudioBridge } from "../../api/contract";
import { openLink } from "../../shell/open-link";
import { GITHUB_APPS_TEXT, appPageUrl } from "./app-setup";
import { INTEGRATIONS_TEST_IDS } from "./model";
import "./integrations.css";

export function GitHubMark() {
  return (
    <svg className="integrations-mark" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </svg>
  );
}

function Glyph({ children }: { readonly children: ReactNode }) {
  return (
    <svg className="integrations-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const WarnGlyph = () => (
  <Glyph>
    <path d="M12 8v5M12 16h.01M4.9 19h14.2a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0L3.2 16a2 2 0 0 0 1.7 3Z" />
  </Glyph>
);
export const CheckGlyph = () => (
  <Glyph>
    <path d="m5 12 5 5L20 7" />
  </Glyph>
);

export const ChevronGlyph = () => (
  <Glyph>
    <path d="m9 6 6 6-6 6" />
  </Glyph>
);
export const BackGlyph = () => (
  <Glyph>
    <path d="m15 18-6-6 6-6" />
  </Glyph>
);
export const PlusGlyph = () => (
  <Glyph>
    <path d="M12 5v14M5 12h14" />
  </Glyph>
);
export const EyeGlyph = () => (
  <Glyph>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
    <circle cx="12" cy="12" r="3" />
  </Glyph>
);
export const LockGlyph = () => (
  <Glyph>
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </Glyph>
);
export const BoxGlyph = () => (
  <Glyph>
    <rect x="4" y="4" width="16" height="16" rx="3" />
  </Glyph>
);
export const ClockGlyph = () => (
  <Glyph>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Glyph>
);

/** The panes a service has a mark for. The marks beside GitHub's are Studio's own line drawings, not the services' logos. */
/** The panes of the list. `gmail` is the one Email row, whatever services its accounts are at (D320). */
export type ServiceId = "github" | "gmail" | "google_calendar" | "slack" | "clickup" | "jira" | "telegram";

const MARKS: Readonly<Record<Exclude<ServiceId, "github"> | "email", ReactNode>> = {
  email: <path d="M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM3 8l9 6 9-6" />,
  gmail: <path d="M3 19V6l9 7 9-7v13M3 19h4V9.5M21 19h-4V9.5" />,
  google_calendar: <path d="M5.5 5h13a2 2 0 0 1 2 2v11.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM3.5 10h17M8 3v4M16 3v4" />,
  slack: <path d="M9 3 7 21M17 3l-2 18M4 9h17M3 15h17" />,
  clickup: <path d="m5 11 7-6 7 6M5 16c4 5 10 5 14 0" />,
  jira: <path d="M12 3l9 9-9 9-9-9zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z" />,
  telegram: <path d="M21 4 3 11l6 3 2 6 3-4 5 3zM9 14 21 4" />,
};

/** A service's mark on its tile: the list rows, the pane heads and the first-time page. */
export function ServiceTile({ service, size }: { readonly service: ServiceId | "email" | "yahoo"; readonly size?: "big" }) {
  return (
    <span className="integrations-tile" data-size={size} aria-hidden="true">
      {service === "github" ? <GitHubMark /> : <Glyph>{MARKS[service === "yahoo" ? "email" : service]}</Glyph>}
    </span>
  );
}

/** One line of what to know before connecting. */
export function ConnectFact({ glyph, children }: { readonly glyph: ReactNode; readonly children: ReactNode }) {
  return (
    <li>
      {glyph}
      <span>{children}</span>
    </li>
  );
}

/** Who keeps the limits of a Yahoo account (D320): told before it is connected, and beside its ticks. */
export function YahooLimits() {
  return (
    <div className="integrations-limits" data-testid={INTEGRATIONS_TEST_IDS.yahooLimits}>
      <h3>
        <LockGlyph />
        Studio keeps the limits here, not Yahoo
      </h3>
      <p>Yahoo lets any app with this password read, delete and send. Studio only does what you tick, has no way to delete your email, and asks you before every send.</p>
    </div>
  );
}

/** What the owner should know before connecting: how they sign in, that nobody gets anything, that writes ask first. */
export function ConnectFacts({ signIn, children }: { readonly signIn: string; readonly children?: ReactNode }) {
  return (
    <ul className="integrations-facts">
      <li>
        <LockGlyph />
        <span>{signIn}</span>
      </li>
      <li>
        <BoxGlyph />
        <span>Nobody can use it until you say who. Everyone starts with nothing.</span>
      </li>
      <li>
        <ClockGlyph />
        <span>Anything that gets sent or changed asks you first.</span>
      </li>
      {children}
    </ul>
  );
}

export const KeyGlyph = () => (
  <Glyph>
    <path d="M12 15a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM11 12l8-8M16 7l3 3" />
  </Glyph>
);

export const ExternalGlyph = () => (
  <Glyph>
    <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </Glyph>
);

/**
 * A link to a GitHub page. The window can't open it (the main process denies every
 * window open and navigation), so the click is handed to the open-external channel
 * and the browser never navigates; the channel re-checks the address against its allowlist.
 */
export function ExternalLink({
  api,
  url,
  testId,
  onOpen,
  children,
}: {
  readonly api: StudioBridge;
  readonly url: string;
  readonly testId?: string;
  /** Called on the click, before the channel answers: an install link tells the screen to read GitHub again when the owner is back. */
  readonly onOpen?: () => void;
  readonly children: ReactNode;
}) {
  return (
    <a
      className="integrations-link"
      href={url}
      data-testid={testId}
      onClick={(event) => {
        event.preventDefault();
        onOpen?.();
        void openLink(api, url);
      }}
    >
      <ExternalGlyph />
      {children}
    </a>
  );
}

/**
 * "Open your GitHub Apps": the App's own page when its slug is known (the one App page the channel allows), else
 * the address as text to copy, because the bare GitHub Apps page is not on the allowlist.
 */
export function AppsPageLink({ api, slug, testId }: { readonly api: StudioBridge; readonly slug: string | undefined; readonly testId?: string }) {
  const url = appPageUrl(slug);
  if (url !== undefined) {
    return (
      <ExternalLink api={api} url={url} testId={testId}>
        Open your GitHub Apps
      </ExternalLink>
    );
  }
  return (
    <p className="integrations-cap" data-testid={testId}>
      Your GitHub Apps are at <span className="integrations-mono">{GITHUB_APPS_TEXT}</span>
    </p>
  );
}
