// The tick boxes of a Slack, ClickUp or Jira pane (D205, `docs/design/mockups/integrations-redesign.html`): one row per
// thing the service can be used for (the kernel's capabilities, never a grouping made here), one column per agent, Wright
// first. When the columns do not fit the pane the same boxes are listed by person, so nothing scrolls sideways.
//
// A tick posts through `changeMcpGrant`, the same call as Team's row. What an agent holds is the roster's
// `connector_grants`; between the kernel's yes and the roster's next answer, `useTicks` keeps the set it saved, so a
// second tick builds on the first and never undoes it. One agent's saves go one at a time, in the order ticked.
// `connector_grants` missing or null is unknown: its boxes are locked and say so, never shown as empty.
//
// Agent names, labels and tool names are the kernel's or the server's text: React text children, never markup.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { McpCapability, McpConnectionKind, RosterEntry, StudioBridge } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import { type CapabilityState, capabilityState, changeMcpGrant, nextCapabilityTools } from "../team/Connectors";
import { INTEGRATIONS_TEST_IDS as IDS, MCP_VENDORS, mcpHeldBy } from "./model";
import { ChevronGlyph } from "./parts";

export interface TickFailure {
  readonly agent: RosterEntry;
  readonly capability: McpCapability;
  readonly on: boolean;
  readonly message: string;
}

export interface TickSaved {
  readonly key: number;
  /** When the kernel said yes. */
  readonly at: string;
  readonly agent: RosterEntry;
  readonly capability: McpCapability;
  readonly on: boolean;
}

export interface Ticks {
  /** What `agent` holds of the kind, with the ticks just saved; `undefined` is unknown. */
  readonly heldBy: (agent: RosterEntry) => readonly string[] | undefined;
  readonly toggle: (agent: RosterEntry, capability: McpCapability, on: boolean) => void;
  readonly failure: TickFailure | undefined;
  readonly saved: TickSaved | undefined;
}

/** The kernel's own sentence, without the error code `outcomeOf` puts before it; a code alone is said in words. */
function plainReason(text: string): string {
  const words = text.replace(/^[a-z]+(?:_[a-z]+)+(?:: |$)/, "");
  return words === "" ? "Studio could not save it." : `${words.charAt(0).toUpperCase()}${words.slice(1)}${/[.!?]$/.test(words) ? "" : "."}`;
}

/** How long a saved set stands over the roster's: the feed's `agent_settings_set` has the roster read again well within it. */
export const SAVED_HOLD_MS = 5_000;

export function useTicks(api: StudioBridge, kind: McpConnectionKind): Ticks {
  /** What each agent's boxes show while its saves run and until the roster has caught up. */
  const [shown, setShown] = useState<ReadonlyMap<string, readonly string[]>>(() => new Map());
  const [failure, setFailure] = useState<TickFailure | undefined>(undefined);
  const [saved, setSaved] = useState<TickSaved | undefined>(undefined);
  const wanted = useRef(new Map<string, readonly string[]>());
  /** The last set the kernel said yes to, while it stands over the roster's: what a refused tick goes back to. */
  const confirmed = useRef(new Map<string, readonly string[]>());
  const chains = useRef(new Map<string, Promise<void>>());
  const timers = useRef(new Map<string, number>());
  const count = useRef(0);
  const gone = useRef(false);

  const want = useCallback((id: string, tools: readonly string[] | undefined) => {
    window.clearTimeout(timers.current.get(id));
    if (tools === undefined) {
      wanted.current.delete(id);
      confirmed.current.delete(id);
    }
    else wanted.current.set(id, tools);
    if (!gone.current) setShown(new Map(wanted.current));
  }, []);

  useEffect(() => {
    gone.current = false;
    const running = timers.current;
    return () => {
      gone.current = true;
      for (const timer of running.values()) window.clearTimeout(timer);
    };
  }, []);

  const heldBy = (agent: RosterEntry) => shown.get(agent.id) ?? mcpHeldBy(agent, kind);

  const toggle = (agent: RosterEntry, capability: McpCapability, on: boolean) => {
    const base = wanted.current.get(agent.id) ?? mcpHeldBy(agent, kind);
    if (base === undefined) return;
    const next = nextCapabilityTools(base, capability, on);
    want(agent.id, next);
    setFailure(undefined);
    const before = chains.current.get(agent.id) ?? Promise.resolve();
    const run = before.then(async () => {
      const outcome = await changeMcpGrant(api, agent, kind, next, { label: capability.label, on });
      if (gone.current) return;
      const newest = wanted.current.get(agent.id) === next;
      if (!outcome.ok) {
        // Back to what the kernel last took. A later tick already on its way carries this change with it and says its own outcome.
        if (newest) {
          want(agent.id, confirmed.current.get(agent.id));
          setFailure({ agent, capability, on, message: plainReason(outcome.text) });
        }
      } else {
        confirmed.current.set(agent.id, next);
        count.current += 1;
        setSaved({ key: count.current, at: new Date().toISOString(), agent, capability, on });
      }
      if (newest && confirmed.current.has(agent.id)) timers.current.set(agent.id, window.setTimeout(() => want(agent.id, undefined), SAVED_HOLD_MS));
    });
    chains.current.set(agent.id, run);
  };

  return { heldBy, toggle, failure, saved };
}

interface BoxProps {
  readonly agent: RosterEntry;
  readonly capability: McpCapability;
  readonly state: CapabilityState | undefined;
  readonly locked: boolean;
  readonly onToggle: (on: boolean) => void;
}

/** One box. A partly given one shows a dash: the browser's first click ticks it, which gives the rest. */
function Box({ agent, capability, state, locked, onToggle }: BoxProps) {
  const box = useRef<HTMLInputElement>(null);
  const partly = state?.status === "partly";
  useEffect(() => {
    if (box.current !== null) box.current.indeterminate = partly;
  }, [partly]);
  return (
    <input
      ref={box}
      type="checkbox"
      checked={state?.status === "granted"}
      disabled={locked || state === undefined}
      aria-label={`${agent.display_name}: ${capability.label}`}
      onChange={(event) => onToggle(event.target.checked)}
      data-testid={IDS.mcpTick}
      data-agent-id={agent.id}
      data-capability={capability.id}
      data-state={state?.status ?? "unknown"}
    />
  );
}

/** "2 of 10" beside a partly given box, "unknown" where the agent's settings could not be read. */
function boxNote(state: CapabilityState | undefined): string | undefined {
  if (state === undefined) return "unknown";
  return state.status === "partly" ? `${state.held} of ${state.of}` : undefined;
}

export interface TickBoxesProps {
  readonly kind: McpConnectionKind;
  readonly crew: readonly RosterEntry[];
  readonly capabilities: readonly McpCapability[];
  readonly ticks: Ticks;
  /** The connection needs the owner, or the kernel is unreachable: the ticks are shown and can't be changed. */
  readonly locked: boolean;
}

const columnWidth = (people: number): number => (people > 4 ? 92 : 108);
const LABEL_WIDTH = 230;

/** Whether one column per person fits `width`. */
export function columnsFit(width: number, people: number): boolean {
  return width >= people * columnWidth(people) + LABEL_WIDTH;
}

const isOff = (agent: RosterEntry): boolean => agent.status !== "active";

export function TickBoxes({ kind, crew, capabilities, ticks, locked }: TickBoxesProps) {
  const { name } = MCP_VENDORS[kind];
  const wrap = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(true);
  const people = crew.length;
  useLayoutEffect(() => {
    const el = wrap.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const measure = () => setFits(columnsFit(el.clientWidth, people));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [people]);

  const stateOf = (agent: RosterEntry, capability: McpCapability): CapabilityState | undefined => {
    const held = ticks.heldBy(agent);
    return held === undefined ? undefined : capabilityState(capability, held);
  };
  const under = (capability: McpCapability) => (capability.changes ? "Asks you before anything is sent or changed" : `Sees what your ${name} account can see`);
  const box = (agent: RosterEntry, capability: McpCapability) => <Box agent={agent} capability={capability} state={stateOf(agent, capability)} locked={locked} onToggle={(on) => ticks.toggle(agent, capability, on)} />;
  const note = (agent: RosterEntry, capability: McpCapability) => {
    const text = boxNote(stateOf(agent, capability));
    return text === undefined ? null : <span className="integrations-tick-note">{text}</span>;
  };
  const face = (agent: RosterEntry) => <Avatar agent={{ id: agent.id, name: agent.display_name, shape: agent.avatar.shape, hue: agent.avatar.hue }} state="idle" size={32} />;

  return (
    <div ref={wrap} className="integrations-ticks" data-testid={IDS.mcpTicks} data-layout={fits ? "table" : "people"} data-locked={locked}>
      {fits ? (
        <table className="integrations-tick-table">
          <caption className="integrations-sr-only">{`What Wright and each crew member may do in ${name}`}</caption>
          <thead>
            <tr>
              <th scope="col">What they may do</th>
              {crew.map((agent) => (
                <th scope="col" key={agent.id} style={{ width: columnWidth(people) }}>
                  <span className="integrations-tick-who">
                    {face(agent)}
                    <span>
                      {agent.display_name}
                      {isOff(agent) ? <span className="integrations-tick-note"> off</span> : null}
                    </span>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {capabilities.map((capability) => (
              <tr key={capability.id}>
                <th scope="row">
                  <span className="integrations-tick-name">{capability.label}</span>
                  <span className="integrations-cap">{under(capability)}</span>
                </th>
                {crew.map((agent) => (
                  <td key={agent.id}>
                    <label className="integrations-tick">
                      {box(agent, capability)}
                      {note(agent, capability)}
                    </label>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="integrations-people">
          {crew.map((agent, index) => {
            const held = ticks.heldBy(agent);
            const given = held === undefined ? undefined : capabilities.filter((c) => capabilityState(c, held).status !== "none").length;
            return (
              <details key={agent.id} open={people < 5 && index === 0 ? true : undefined} data-testid={IDS.mcpPerson} data-agent-id={agent.id}>
                <summary>
                  {face(agent)}
                  <span>
                    <span className="integrations-tick-name">{`${agent.display_name}${isOff(agent) ? " (off)" : ""}`}</span>
                    <span className="integrations-cap">{given === undefined ? "Couldn't read their ticks" : given === 0 ? "Nothing ticked" : `${given} of ${capabilities.length} ticked`}</span>
                  </span>
                  <ChevronGlyph />
                </summary>
                <div>
                  {capabilities.map((capability) => (
                    <label key={capability.id} className="integrations-person-tick">
                      {box(agent, capability)}
                      <span>
                        <span className="integrations-tick-name">{capability.label}</span>
                        <span className="integrations-cap">{under(capability)}</span> {note(agent, capability)}
                      </span>
                    </label>
                  ))}
                </div>
              </details>
            );
          })}
        </div>
      )}
    </div>
  );
}
