// Who can use GitHub (D205, `docs/design/mockups/integrations-redesign.html`): one line per agent, Wright first, with None,
// Read or Write. A choice posts through `changeGithubGrant`, the same call as Team's row, and is saved straight away. The
// level is the roster's `connector_grants.github`; a settings file that can't be read is unknown, never None.
//
// Agent names are the kernel's text: React text children, never markup.
import { useId } from "react";
import type { RosterEntry, StudioBridge } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import { type GithubLevel, GITHUB_LEVELS, LEVEL_WORDS, changeGithubGrant } from "../team/Connectors";
import { INTEGRATIONS_TEST_IDS as IDS } from "./model";
import { type Saves, useSaves } from "./saves";

export type Levels = Saves<GithubLevel, GithubLevel>;

/** The level the roster reports; `undefined` (unknown, never none) when the settings file does not read, or an older kernel sent no grants. */
export function levelHeldBy(agent: RosterEntry): GithubLevel | undefined {
  const grants = agent.connector_grants;
  if (grants === undefined || grants === null) return undefined;
  return grants.github ?? "none";
}

export function useLevels(api: StudioBridge): Levels {
  return useSaves<GithubLevel, GithubLevel>(levelHeldBy, (agent, level) => changeGithubGrant(api, agent, level));
}

/** What a saved level means, for the toast. */
export function levelSavedWords(name: string, level: GithubLevel): string {
  if (level === "none") return `${name} can no longer use GitHub.`;
  return level === "write" ? `${name} can read and write on GitHub the next time it starts work.` : `${name} can read GitHub the next time it starts work.`;
}

export interface GithubLevelsProps {
  readonly crew: readonly RosterEntry[];
  readonly levels: Levels;
  /** The connection needs the owner, or the kernel is unreachable: the levels are shown and can't be changed. */
  readonly locked: boolean;
  /** Connected with a token, which can only read. */
  readonly readOnly: boolean;
}

export function GithubLevels({ crew, levels, locked, readOnly }: GithubLevelsProps) {
  const id = useId();
  return (
    <section className="integrations-sec integrations-plain" aria-labelledby={id}>
      <h3 id={id}>Who can use it</h3>
      <ul className="integrations-levels" data-testid={IDS.levels} data-locked={locked}>
        {crew.map((agent) => {
          const level = levels.valueOf(agent);
          return (
            <li key={agent.id} data-testid={IDS.levelRow} data-agent-id={agent.id} data-level={level ?? "unknown"}>
              <Avatar agent={{ id: agent.id, name: agent.display_name, shape: agent.avatar.shape, hue: agent.avatar.hue }} state="idle" size={32} />
              <span className="integrations-level-who">
                <b>{agent.display_name}</b>
                {agent.status === "active" ? null : <span className="integrations-cap">off</span>}
                {level === undefined ? <span className="integrations-cap">Couldn&apos;t read their level</span> : null}
              </span>
              <span className="integrations-seg" role="radiogroup" aria-label={`GitHub level for ${agent.display_name}`}>
                {GITHUB_LEVELS.map((option) => (
                  <label key={option}>
                    <input type="radio" name={`${id}-${agent.id}`} checked={level === option} disabled={locked || level === undefined} onChange={() => levels.change(agent, option, option)} data-testid={IDS.levelChoice} data-level={option} />
                    <span>{LEVEL_WORDS[option]}</span>
                  </label>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
      <dl className="integrations-kv" data-testid={IDS.levelKey}>
        <dt>Read</dt>
        <dd>See pull requests, their comments and the files they change.</dd>
        <dt>Write</dt>
        <dd>
          Read, plus push code and comment. Only inside a playbook you have set to Live, and it asks you first.
          {readOnly ? " You connected with a token that can only read, so Write gives no more than Read until you switch to a GitHub App (under Details)." : ""}
        </dd>
      </dl>
    </section>
  );
}
