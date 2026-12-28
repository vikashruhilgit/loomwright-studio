// Repos, and who approves a merge: GitHub's repos and each one's merge rule, one line per repo (D205,
// `docs/design/mockups/integrations-redesign.html`), in GitHub's pane. Change opens the rule where it is: what Studio suggests
// from what GitHub enforces, the three rules, and what GitHub asks for on that repo. The kernel provides the mechanism and the
// owner sets the policy (invariant 1): nothing is applied until a press, and every write is one
// `POST /repos/policy/:owner/:repo` (or `…/detect` for Read again) through `./actions.ts`.
//
//   Use this      sends `{kind: proposal.kind}`, plus `required: proposal.required_reviews` for `reviews`
//   the rules     by itself / in Approvals / N reviews on GitHub (an N input): "Save" sends the picked one
//   unenforceable GitHub cannot protect the branch (`proposal.choices`, a private repo on Free): exactly three ways on,
//                 none picked for the owner. Make public / Upgrade are two links (no POST); Safe mode sends nothing and
//                 leaves the repo with no rule, so its PRs wait; Trust asks first (the confirm names what it waives:
//                 the gate's branch-protection condition only, never the high-risk park), then the owner picks a rule and
//                 "Save" sends `{kind: <rule>, trust_unprotected: true}`
//
// Studio never changes branch protection. A link opens only through `openExternalUrl`, with a `false` answer shown as a
// failure line. Every string from the kernel or GitHub (repo, logins, check names) is untrusted: a React text child.
import { ReadSentence } from "../../components/Failure/ReadFailure";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Connector, RepoPolicy, RepoPolicyChoice, RepoPolicyKind, StudioBridge, UnreachedRepo } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { TextField } from "../../components/Input/Input";
import { REFETCH_THROTTLE_MS } from "../../store/store";
import { detectRepoPolicy, openExternalUrl, readRepoPolicies, setRepoPolicy } from "./actions";
import { type ReachStep, permissionWords, reachStepOf } from "./app-setup";
import { useEscape } from "./McpConnect";
import {
  BILLING_PLANS_URL,
  INTEGRATIONS_TEST_IDS as IDS,
  POLICY_PRESETS,
  CANT_CHECK,
  CHECKING,
  type PolicyRead,
  acceptBody,
  detectionOf,
  policyWords,
  presetBody,
  protectionOf,
  repoSettingsUrl,
  reviewsValid,
  whenText,
} from "./model";
import { ChevronGlyph, ExternalGlyph, ExternalLink, WarnGlyph } from "./parts";
import { SavedToast } from "./saves";
import "./integrations.css";
import { useDraft, useKept } from "../../shell/navigation";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

// ---- Data ----------------------------------------------------------------------------------------

/**
 * `GET /repos/policy`: read when GitHub's pane is first shown with a connection (`enabled`), not before; after that, again when a `connector_status` event arrives, and (`reload`) after each re-read of
 * the GitHub connector's reach. The kernel answers from the reach it stored, which only `GET /connectors/github/repos?
 * refresh=1` changes and which writes no event, so the screen that ran that refresh reloads this list itself: that is
 * how a repo the owner just installed the App on appears here. The last good list stays while a later read fails, with
 * the failure beside it. A write replaces its repo in the list with the kernel's answer (`replace`), never a local edit.
 */
export function useRepoPolicies(
  api: StudioBridge,
  eventId: number,
  enabled: boolean,
): { readonly read: PolicyRead; readonly replace: (policy: RepoPolicy) => void; readonly reload: () => void } {
  const [read, setRead] = useState<PolicyRead>({ phase: "idle", repos: [], error: undefined });
  const generation = useRef(0);
  const latestEvent = useRef(eventId);
  latestEvent.current = eventId;
  // The event the read in hand already follows: an event that was in the feed before the pane opened is not a reason to read twice.
  const handled = useRef(eventId);
  const enabledNow = useRef(enabled);
  enabledNow.current = enabled;

  const reload = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    void readRepoPolicies(api).then((reply) => {
      if (generation.current !== mine) return;
      if (reply.kind === "ok" && Array.isArray(reply.body.repos)) {
        // D176: `unreached` is read defensively (absent from a kernel before it, and only well-formed entries kept).
        setRead({ phase: "ready", repos: reply.body.repos, unreached: unreachedOf(reply.body.unreached), error: undefined });
      } else {
        setRead((prev) => ({ phase: "error", repos: prev.repos, unreached: prev.unreached, error: reply }));
      }
    });
  }, [api]);

  useEffect(() => {
    if (!enabled) return;
    handled.current = latestEvent.current;
    setRead((prev) => (prev.phase === "idle" ? { ...prev, phase: "loading" } : prev));
    reload();
    return () => {
      // The answer in flight is dropped once the screen unmounts.
      generation.current += 1;
    };
  }, [enabled, reload]);

  useEffect(() => {
    if (!enabled || eventId === 0 || eventId === handled.current) return;
    const timer = window.setTimeout(() => {
      handled.current = eventId;
      reload();
    }, REFETCH_THROTTLE_MS);
    return () => window.clearTimeout(timer);
  }, [eventId, enabled, reload]);

  const replace = useCallback((policy: RepoPolicy) => {
    if (typeof policy.repo !== "string") return;
    // An older read still in flight would put the stale policy back: it is dropped.
    generation.current += 1;
    setRead((prev) => {
      const known = prev.repos.some((repo) => repo.repo === policy.repo);
      return { ...prev, repos: known ? prev.repos.map((repo) => (repo.repo === policy.repo ? policy : repo)) : [...prev.repos, policy] };
    });
  }, []);

  // A reach refresh while the pane was never opened reads nothing: the first open reads the fresh list anyway.
  const reloadIfOpen = useCallback(() => {
    if (enabledNow.current) reload();
  }, [reload]);

  return { read, replace, reload: reloadIfOpen };
}

/** The kernel's `unreached`, entry by entry: a repo string and a boolean-or-null `same_account`; anything else dropped. */
export function unreachedOf(value: unknown): readonly UnreachedRepo[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is UnreachedRepo =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as UnreachedRepo).repo === "string" &&
      /^[^/\s]+\/[^/\s]+$/.test((entry as UnreachedRepo).repo) &&
      ((entry as UnreachedRepo).same_account === true || (entry as UnreachedRepo).same_account === false || (entry as UnreachedRepo).same_account === null),
  );
}

// ---- Repos the App can't reach (D176) -------------------------------------------------------------

/** One unreached repo's next step, in plain words. Every link is the owner's to open; Studio installs and changes nothing. */
function ReachItem({ api, step, access, onOpen }: { readonly api: StudioBridge; readonly step: ReachStep; readonly access: readonly string[]; readonly onOpen: (() => void) | undefined }) {
  return (
    <li className="integrations-reach-item" data-testid={IDS.reachItem} data-repo={step.repo} data-kind={step.kind}>
      <p>
        <b>{step.repo}</b>
      </p>
      {step.kind === "same_account" ? (
        <>
          <p className="integrations-cap">Your account already has the App installed. Open the installation on GitHub, add this repo under Repository access, and save.</p>
          {step.url === undefined ? null : (
            <div className="integrations-links">
              <ExternalLink api={api} url={step.url} testId={IDS.reachConfigure} onOpen={onOpen}>
                Open the App's installation
              </ExternalLink>
            </div>
          )}
        </>
      ) : step.kind === "other_account" && step.appPublic === true ? (
        <>
          <p className="integrations-cap" data-testid={IDS.reachPublic}>
            {`${step.owner} is another account. The App is public, so ${step.owner} can install it. Whether they do is their call.`}
          </p>
          <ol className="integrations-steps">
            <li>{`Open the App's install page and pick ${step.owner}, then ${step.repo.slice(step.owner.length + 1)} under "Only select repositories". An owner of ${step.owner} can install it there themselves (send them the link); if you aren't one, GitHub sends them your request.`}</li>
            <li>Once it is installed, come back to Studio. It reads GitHub again and reaches this repo with the same App.</li>
          </ol>
          {access.length === 0 ? null : (
            <p className="integrations-cap" data-testid={IDS.reachAccess}>
              {`They will be asked to let the App ${access.length === 1 ? "hold" : `hold these ${access.length} permissions`} on the repos they pick: ${access.join(", ")}.`}
            </p>
          )}
          {step.installUrl === undefined ? null : (
            <div className="integrations-links">
              <ExternalLink api={api} url={step.installUrl} testId={IDS.reachInstall} onOpen={onOpen}>
                Open the install page
              </ExternalLink>
            </div>
          )}
        </>
      ) : step.kind === "other_account" ? (
        <>
          <p className="integrations-cap">
            {`${step.owner} is another account. ${step.appPublic === false ? "The App is private" : "Studio created this App private"}, and GitHub lets a private App be installed only on the account that owns it${step.appOwner === null ? "" : ` (${step.appOwner})`}. Whether to make it public, and whether ${step.owner} installs it, is your call and theirs.`}
          </p>
          <ol className="integrations-steps">
            <li>Make the App public: on its Advanced page, choose Make public. Anyone can then install it, but only you can change it.</li>
            <li>{`Open the App's install page and pick ${step.owner}. An owner of ${step.owner} approves the install; if you aren't one, GitHub sends them the request.`}</li>
            <li>Once it is installed, come back to Studio. It reads GitHub again and reaches this repo with the same App.</li>
          </ol>
          {access.length === 0 ? null : (
            <p className="integrations-cap" data-testid={IDS.reachAccess}>
              {`They will be asked to let the App ${access.length === 1 ? "hold" : `hold these ${access.length} permissions`} on the repos they pick: ${access.join(", ")}.`}
            </p>
          )}
          <div className="integrations-links">
            {step.advancedUrl === undefined ? null : (
              <ExternalLink api={api} url={step.advancedUrl} testId={IDS.reachAdvanced} onOpen={onOpen}>
                Open the App's Advanced page
              </ExternalLink>
            )}
            {step.installUrl === undefined ? null : (
              <ExternalLink api={api} url={step.installUrl} testId={IDS.reachInstall} onOpen={onOpen}>
                Open the install page
              </ExternalLink>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="integrations-cap">Studio can't tell which account the App is installed on. Open the App's install page and add this repo there.</p>
          {step.installUrl === undefined ? null : (
            <div className="integrations-links">
              <ExternalLink api={api} url={step.installUrl} testId={IDS.reachInstall} onOpen={onOpen}>
                Open the install page
              </ExternalLink>
            </div>
          )}
        </>
      )}
    </li>
  );
}

/** The saved workspaces' repos the App can't reach, each with its next step; nothing when every one is reached. */
export function UnreachedRepos({
  api,
  unreached,
  github,
  onOpen,
}: {
  readonly api: StudioBridge;
  readonly unreached: readonly UnreachedRepo[];
  readonly github: Connector | undefined;
  /** A link to GitHub was opened: the screen reads the App's reach again once the owner is back in the window. */
  readonly onOpen?: () => void;
}) {
  if (unreached.length === 0) return null;
  const access = permissionWords(github?.permissions);
  return (
    <section className="integrations-reach" aria-label="Repos the GitHub App can't reach" data-testid={IDS.reach}>
      <h3>{`${unreached.length === 1 ? "A saved workspace's repo" : `${unreached.length} saved workspaces' repos`} the App can't reach`}</h3>
      <p className="integrations-cap">
        Studio can't read these repos, so it can't show what GitHub asks for in them. Studio never installs the App or changes it: each step below is yours, on GitHub. When it's done, come back to this window and Studio reads GitHub again.
      </p>
      <ul className="integrations-reach-list">
        {unreached.map((entry) => (
          <ReachItem key={entry.repo} api={api} step={reachStepOf(entry, github)} access={access} onOpen={onOpen} />
        ))}
      </ul>
    </section>
  );
}

// ---- One repo's rule ---------------------------------------------------------------------------------

const CHOICE_ORDER: readonly RepoPolicyChoice[] = ["make_public_or_upgrade", "trust_unprotected", "safe_mode"];

interface RuleEditorProps {
  readonly api: StudioBridge;
  readonly policy: RepoPolicy;
  readonly offline: boolean;
  readonly now: Date;
  /** The kernel answered with the repo's policy; `saved` when it was a rule, which also closes the editor. */
  readonly onUpdated: (policy: RepoPolicy, saved: boolean) => void;
}

function RuleEditor({ api, policy, offline, now, onUpdated }: RuleEditorProps) {
  const [pick, setPick] = useDraft<RepoPolicyKind | undefined>(`repo-policy:${policy.repo}:pick`, undefined);
  const [typed, setTyped] = useDraft<string | undefined>(`repo-policy:${policy.repo}:reviews`, undefined);
  const [busy, setBusy] = useState<"set" | "accept" | "detect" | undefined>(undefined);
  const [confirmingTrust, setConfirmingTrust] = useState(false);
  const [trusting, setTrusting] = useState(false);
  const [safe, setSafe] = useState(false);
  const [notice, setNotice] = useState<Failure | undefined>(undefined);
  const [linkFailure, setLinkFailure] = useState<string | undefined>(undefined);
  const sending = useRef(false);
  useEscape(confirmingTrust, () => setConfirmingTrust(false));

  const isSet = policy.kind !== null;
  const picked = pick ?? policy.kind ?? undefined;
  const reviews = typed ?? (policy.required_reviews === null ? "" : String(policy.required_reviews));
  const protection = protectionOf(policy.detected);
  const proposal = policy.proposal;
  // Where GitHub cannot enforce protection the kernel sends `choices` and no kind: exactly those are offered, until the owner trusts it.
  const choices = proposal?.choices === undefined ? [] : CHOICE_ORDER.filter((choice) => proposal.choices?.includes(choice) === true);
  const undecided = choices.length > 0 && !policy.trust_unprotected && !trusting;
  const noReviews = choices.length > 0 || protection === "protection_unavailable";
  const detection = detectionOf(policy.detected, now);
  const proposed = !isSet && choices.length === 0 && proposal !== null && proposal.kind !== null;
  const nHint = reviews.trim() === "" ? "Enter how many people." : reviewsValid(reviews) ? undefined : "Use a whole number from 1 up.";
  const body = picked === undefined ? undefined : presetBody(picked, reviews, trusting);
  const changed = trusting || body?.kind !== policy.kind || (body?.kind === "reviews" && body.required !== policy.required_reviews);
  const dis = offline ? { disabled: true, title: "Needs the kernel" } : {};

  /** One write, one at a time: the answer replaces the repo's policy, a refusal says why and changes nothing. */
  const write = async (what: "set" | "accept" | "detect", run: () => ReturnType<typeof setRepoPolicy>) => {
    if (sending.current || offline) return;
    sending.current = true;
    setBusy(what);
    setNotice(undefined);
    const reply = await run();
    sending.current = false;
    setBusy(undefined);
    if (reply.kind !== "ok") {
      setNotice(replyFailed(reply, { action: what === "detect" ? "Read a repo's protection again" : "Save who approves a merge", request: what === "detect" ? "POST /repos/policy/:owner/:repo/detect" : "POST /repos/policy/:owner/:repo", undone: what === "detect" ? "nothing was read" : "nothing was changed", check: "Look at the repo's rule here before you press it again." }));
      return;
    }
    if (what !== "detect") {
      setPick(undefined);
      setTyped(undefined);
    }
    onUpdated(reply.body, what !== "detect");
  };

  const accept = () => {
    const sent = proposal === null ? undefined : acceptBody(proposal);
    if (sent !== undefined) void write("accept", () => setRepoPolicy(api, policy.repo, sent));
  };
  const save = () => {
    if (body !== undefined) void write("set", () => setRepoPolicy(api, policy.repo, body));
  };
  const redetect = () => void write("detect", () => detectRepoPolicy(api, policy.repo));

  /** A GitHub page, through the open-external channel: a `false` answer is a failure line, never a silent no-op. */
  const openPage = async (url: string | undefined, what: string) => {
    if (url === undefined) {
      setLinkFailure(`Studio can't make a safe link for this repo's name, so ${what} was not opened.`);
      return;
    }
    const opened = await openExternalUrl(api, url);
    setLinkFailure(opened ? undefined : `Studio couldn't open ${what} in your browser.`);
  };
  const settingsUrl = repoSettingsUrl(policy.repo);
  const pageLink = (url: string | undefined, what: string, words: string, testId: string) => (
    <a
      className="integrations-link"
      href={url ?? "#"}
      data-testid={testId}
      onClick={(event) => {
        event.preventDefault();
        void openPage(url, what);
      }}
    >
      <ExternalGlyph />
      {words}
    </a>
  );

  return (
    <div className="integrations-rule" data-testid={IDS.policyEditor}>
      {isSet && policy.set_at !== null ? (
        <p className="integrations-cap">{`Set ${policy.set_by === "owner" ? "by you " : ""}${whenText(policy.set_at, now)}.${policy.trust_unprotected ? " You trusted this repo without GitHub's protection." : ""}`}</p>
      ) : null}

      {proposed && proposal !== null && proposal.kind !== null ? (
        <div className="integrations-inband" data-tone="neutral" data-testid={IDS.policyProposal} data-kind={proposal.kind}>
          <span>
            <b>{`Studio suggests: ${policyWords(proposal.kind, proposal.required_reviews)}.`}</b> It comes from what GitHub already asks for on this repo. Nothing changes until you choose.
          </span>
          <Button size="row" variant="primary" loading={busy === "accept"} onClick={accept} data-testid={IDS.policyAccept} {...dis}>
            Use this
          </Button>
        </div>
      ) : null}

      {undecided && !safe ? (
        <section className="integrations-sec" data-testid={IDS.policyChoices}>
          <p>
            <b>GitHub can&apos;t protect this repo</b>, because it is private on GitHub&apos;s free plan. Loomwright only merges where GitHub checks the rules, so choose how to go on. Nothing is picked for you.
          </p>
          <ul className="integrations-box" aria-label="Ways to go on">
            {choices.map((choice) =>
              choice === "make_public_or_upgrade" ? (
                <li key={choice} data-choice={choice}>
                  <span>
                    <b>Make it public, or upgrade</b>
                    <span className="integrations-cap integrations-block">You change it on GitHub, then press Read again below.</span>
                  </span>
                  <span className="integrations-spacer" />
                  <span className="integrations-links">
                    {pageLink(settingsUrl, "the repo's settings", "Make public on GitHub", IDS.policyMakePublic)}
                    {pageLink(BILLING_PLANS_URL, "GitHub's plans page", "Upgrade on GitHub", IDS.policyUpgrade)}
                  </span>
                </li>
              ) : choice === "trust_unprotected" ? (
                <li key={choice} data-choice={choice}>
                  <span>
                    <b>Trust it without protection</b>
                    <span className="integrations-cap integrations-block">Loomwright may merge here although GitHub checks nothing. For this repo only.</span>
                  </span>
                  <span className="integrations-spacer" />
                  <Button size="row" variant="secondary" onClick={() => setConfirmingTrust(true)} data-testid={IDS.policyTrust} {...dis}>
                    Trust it…
                  </Button>
                </li>
              ) : (
                <li key={choice} data-choice={choice}>
                  <span>
                    <b>Safe mode</b>
                    <span className="integrations-cap integrations-block">Studio opens and fixes pull requests here and never merges them. You decide each one on GitHub.</span>
                  </span>
                  <span className="integrations-spacer" />
                  <Button size="row" variant="secondary" onClick={() => setSafe(true)} data-testid={IDS.policySafe} {...dis}>
                    Use safe mode
                  </Button>
                </li>
              ),
            )}
          </ul>
          {linkFailure === undefined ? null : (
            <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.policyLinkError}>
              {linkFailure}
            </p>
          )}
        </section>
      ) : null}

      {safe ? (
        <section className="integrations-sec" data-testid={IDS.policySafeView}>
          <p>
            <b>Safe mode.</b> {isSet ? "Studio saved nothing: the rule above stays, and GitHub's missing protection keeps anything from merging here." : "Studio saved nothing: with no rule set, pull requests here wait and nothing merges, until you choose another way."}
          </p>
          <div>
            <Button size="row" variant="secondary" onClick={() => setSafe(false)} data-testid={IDS.policySafeAgain}>
              Choose again
            </Button>
          </div>
        </section>
      ) : null}

      {trusting ? (
        <div className="integrations-inband" data-tone="attention" data-testid={IDS.policyTrusting}>
          <span>You chose to trust this repo without protection. Nothing is saved yet: pick a rule and press Save.</span>
          <Button size="row" variant="secondary" onClick={() => setTrusting(false)}>
            Don&apos;t trust it
          </Button>
        </div>
      ) : null}

      {undecided || safe ? null : (
        <>
          <fieldset className="integrations-presets">
            <legend className="integrations-sr-only">{`Who approves a merge in ${policy.repo}`}</legend>
            {POLICY_PRESETS.map((preset) => (
              <div key={preset.kind} className="integrations-preset" data-on={picked === preset.kind ? "true" : undefined}>
                <label>
                  <input type="radio" name={`policy-${policy.repo}`} value={preset.kind} checked={picked === preset.kind} disabled={offline || (preset.kind === "reviews" && noReviews)} onChange={() => setPick(preset.kind)} data-testid={IDS.policyPreset} data-kind={preset.kind} />
                  <span>
                    <b>{preset.label}</b>
                    <span className="integrations-cap integrations-block">
                      {preset.blurb}
                      {preset.kind === "reviews" && noReviews ? " GitHub can't ask for reviews on this repo, so this one is off." : ""}
                    </span>
                  </span>
                </label>
                {preset.kind === "reviews" && picked === "reviews" ? (
                  <TextField
                    label="How many people must approve"
                    inputMode="numeric"
                    value={reviews}
                    error={reviews.trim() === "" ? undefined : nHint}
                    hint={nHint}
                    disabled={offline}
                    onChange={(event) => setTyped(event.target.value)}
                    data-testid={IDS.policyReviews}
                  />
                ) : null}
              </div>
            ))}
          </fieldset>
          <p className="integrations-cap">A pull request Loomwright marks as high-risk always waits for you. A playbook can be stricter than this, never looser.</p>
          <div className="integrations-actions">
            <Button variant="primary" size="row" loading={busy === "set"} disabled={offline || body === undefined || !changed} title={offline ? "Needs the kernel" : undefined} onClick={save} data-testid={IDS.policySet}>
              Save
            </Button>
          </div>
        </>
      )}

      {notice === undefined ? null : (
        <FailureLine report={notice.report}>
          <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.policyNotice}>
            {notice.text}
          </p>
        </FailureLine>
      )}

      <details className="integrations-more-fold" data-testid={IDS.policyDetected}>
        <summary>
          <ChevronGlyph />
          What GitHub asks for on this repo
        </summary>
        <div className="integrations-names">
          {detection === undefined ? (
            <p>Nothing has been read from GitHub for this repo yet.</p>
          ) : (
            <dl className="integrations-kv">
              {detection.lines.map((line) => (
                <div className="integrations-kv-row" key={line.label}>
                  <dt>{line.label}</dt>
                  <dd className={line.mono ? "integrations-mono" : undefined}>{line.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {protection === "unprotected" ? <p>To protect it, ask for checks or at least 1 review in the repo&apos;s branch settings on GitHub. Studio never changes them.</p> : null}
          <div className="integrations-sech">
            <Button size="row" variant="secondary" loading={busy === "detect"} onClick={redetect} data-testid={IDS.policyRedetect} {...dis}>
              Read again
            </Button>
            {detection === undefined ? null : <span className="integrations-cap">{detection.read}</span>}
          </div>
        </div>
      </details>

      {confirmingTrust ? (
        <Dialog
          kind="confirm"
          wide
          title={`Trust ${policy.repo} without protection?`}
          description="GitHub can't protect this repo, so it checks nothing before a merge. Going on without that is your call, for this repo only."
          action={{
            label: "Trust it",
            onAction: () => {
              setConfirmingTrust(false);
              setTrusting(true);
            },
          }}
          cancelLabel="Cancel"
          onCancel={() => setConfirmingTrust(false)}
        >
          <ul className="integrations-steps" aria-label="What this changes and what it does not" data-testid={IDS.policyTrustConfirm}>
            <li>
              <b>Skips one check only:</b> that GitHub protects the branch with a required review or required checks.
            </li>
            <li>
              <b>High-risk pull requests still wait for you.</b> Every other check still applies.
            </li>
            <li>
              <b>It is recorded,</b> with the time, once you save a rule.
            </li>
          </ul>
        </Dialog>
      ) : null}
    </div>
  );
}

interface RepoRowProps extends Omit<RuleEditorProps, "policy" | "onUpdated"> {
  readonly repo: string;
  /** Absent until the rules are read, or when they can't be. */
  readonly policy: RepoPolicy | undefined;
  readonly reading: boolean;
  /** GitHub no longer lets Studio reach it; its rule is still kept. */
  readonly unreached: boolean;
  readonly onUpdated: (policy: RepoPolicy, saved: boolean) => void;
}

function RepoRow({ api, repo, policy, reading, unreached, offline, now, onUpdated }: RepoRowProps) {
  const [open, setOpen] = useKept(`repo-policy:${repo}:open`, false);
  const toggle = useRef<HTMLButtonElement>(null);
  const set = policy !== undefined && policy.kind !== null;
  const protection = protectionOf(policy?.detected ?? null);
  // A rule alone merges nothing where GitHub protects nothing: the line must not promise it.
  const held = set && !policy.trust_unprotected && (protection === "unprotected" || protection === "protection_unavailable");
  return (
    <li data-testid={IDS.policyCard} data-repo={repo} data-state={policy === undefined ? "unknown" : set ? "set" : "none"}>
      <div className="integrations-repo">
        <b className="integrations-repo-name">{repo}</b>
        {policy === undefined ? (
          <span className="integrations-cap">{reading ? CHECKING : CANT_CHECK}</span>
        ) : policy.kind === null ? (
          <span className="integrations-repo-unset" data-testid={IDS.policyNone}>
            <WarnGlyph />
            Not set
          </span>
        ) : (
          <span className="integrations-cap" data-testid={IDS.policyCurrent}>
            {policyWords(policy.kind, policy.required_reviews)}
          </span>
        )}
        {policy === undefined ? null : (
          <Button
            ref={toggle}
            size="row"
            variant={set || open ? "ghost" : "secondary"}
            aria-expanded={open}
            aria-label={`${open ? "Close" : set ? "Change" : "Choose"} who approves a merge in ${repo}`}
            onClick={() => setOpen(!open)}
            data-testid={IDS.policyChange}
          >
            {open ? "Close" : set ? "Change" : "Choose"}
          </Button>
        )}
      </div>
      {policy !== undefined && !set ? <p className="integrations-cap">Pull requests here wait until you pick one.</p> : null}
      {held ? (
        <p className="integrations-cap" data-testid={IDS.policyHeld}>
          Nothing merges here yet, because GitHub isn&apos;t protecting this repo.
        </p>
      ) : null}
      {unreached ? <p className="integrations-cap">Studio can&apos;t reach this repo any more. The rule is kept in case you add it back.</p> : null}
      {policy !== undefined && open ? (
        <RuleEditor
          api={api}
          policy={policy}
          offline={offline}
          now={now}
          onUpdated={(next, saved) => {
            onUpdated(next, saved);
            if (!saved) return;
            setOpen(false);
            // Save goes away with the editor: the keyboard stays on this repo.
            toggle.current?.focus();
          }}
        />
      ) : null}
    </li>
  );
}

// ---- The section ---------------------------------------------------------------------------------

export interface RepoRulesProps {
  readonly api: StudioBridge;
  /** The repos GitHub lets Studio reach: the connector's reach. */
  readonly repos: readonly string[];
  readonly read: PolicyRead;
  readonly offline: boolean;
  readonly now: Date;
  readonly onUpdated: (policy: RepoPolicy) => void;
}

/** Every reached repo with its rule, then any other repo a rule is kept for. The rules failing to read never hides the repos. */
export function RepoRules({ api, repos, read, offline, now, onUpdated }: RepoRulesProps) {
  const [saved, setSaved] = useState<{ readonly key: number; readonly at: string; readonly repo: string } | undefined>(undefined);
  const reached = new Set(repos.map((repo) => repo.toLowerCase()));
  const others = read.repos.filter((policy) => !reached.has(policy.repo.toLowerCase())).map((policy) => policy.repo);
  const reading = read.phase === "idle" || read.phase === "loading";
  return (
    <>
      {read.phase === "error" && read.error !== undefined ? (
        <ReadSentence latest={read.error} step={{ action: "Read who approves a merge", request: "GET /repos/policy" }} down="The kernel isn't answering.">
          {(why) => (
            <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.policyError}>
              {`Couldn't read who approves a merge. ${why}`}
            </p>
          )}
        </ReadSentence>
      ) : null}
      {repos.length + others.length === 0 ? null : (
        <ul className="integrations-repos" data-testid={IDS.repos}>
          {[...repos, ...others].map((repo) => (
            <RepoRow
              key={repo}
              api={api}
              repo={repo}
              policy={read.repos.find((policy) => policy.repo.toLowerCase() === repo.toLowerCase())}
              reading={reading}
              unreached={others.includes(repo) && read.phase === "ready"}
              offline={offline}
              now={now}
              onUpdated={(policy, done) => {
                onUpdated(policy);
                if (done) setSaved((last) => ({ key: (last?.key ?? 0) + 1, at: new Date().toISOString(), repo: policy.repo }));
              }}
            />
          ))}
        </ul>
      )}
      <SavedToast saved={saved} words={saved === undefined ? "" : `The rule for ${saved.repo} is saved.`} />
    </>
  );
}
