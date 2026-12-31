// The tick boxes of a Gmail, Google Calendar, Slack, ClickUp or Jira pane (D205, `docs/design/mockups/integrations-redesign.html`): one row per
// thing the service can be used for (the kernel's capabilities, never a grouping made here), one column per agent, Wright
// first. When the columns do not fit the pane the same boxes are listed by person, so nothing scrolls sideways.
//
// A tick posts through `changeMcpGrant`, the same call as Team's row. What an agent holds is the roster's
// `connector_grants`, with the ticks just saved over it (`./saves.tsx`).
// `connector_grants` missing or null is unknown: its boxes are locked and say so, never shown as empty.
//
// Agent names, labels and tool names are the kernel's or the server's text: React text children, never markup.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConnectionKind, McpAskable, McpCapability, McpConnection, RosterEntry, StudioBridge } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import { type CapabilityState, capabilityState, changeMcpGrant, nextCapabilityTools } from "../team/Connectors";
import { INTEGRATIONS_TEST_IDS as IDS, MCP_VENDORS, mcpHeldBy } from "./model";
import { grantKindOf } from "../team/model";
import { ChevronGlyph } from "./parts";
import { type Saves, useSaves } from "./saves";

/** One tick or untick of a group. */
export interface TickChange {
  readonly capability: McpCapability;
  readonly on: boolean;
}

export interface Ticks extends Pick<Saves<readonly string[], TickChange>, "failure" | "saved"> {
  /** What `agent` holds of the kind, with the ticks just saved; `undefined` is unknown. */
  readonly heldBy: (agent: RosterEntry) => readonly string[] | undefined;
  readonly toggle: (agent: RosterEntry, capability: McpCapability, on: boolean) => void;
}

/** The ticks of one connection: of `account`'s mailbox for email (D226, D320), else of the whole kind. */
export function useTicks(api: StudioBridge, kind: ConnectionKind, account?: McpConnection): Ticks {
  const mailbox = grantKindOf(kind) === "gmail" ? (account?.account_address ?? undefined) : undefined;
  const { valueOf, latest, change, failure, saved } = useSaves<readonly string[], TickChange>(
    (agent) => mcpHeldBy(agent, kind, account),
    (agent, tools, { capability, on }) => changeMcpGrant(api, agent, kind, tools, { label: capability.label, on }, mailbox),
  );
  const toggle = (agent: RosterEntry, capability: McpCapability, on: boolean) => {
    const base = latest(agent);
    if (base !== undefined) change(agent, nextCapabilityTools(base, capability, on), { capability, on });
  };
  return { heldBy: valueOf, toggle, failure, saved };
}

interface BoxProps {
  readonly agent: RosterEntry;
  readonly capability: McpCapability;
  readonly state: CapabilityState | undefined;
  readonly locked: boolean;
  /** The account these are for, said when there are several. */
  readonly where?: string | undefined;
  readonly onToggle: (on: boolean) => void;
}

/** One box. A partly given one shows a dash: the browser's first click ticks it, which gives the rest. */
function Box({ agent, capability, state, locked, where, onToggle }: BoxProps) {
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
      aria-label={`${agent.display_name}: ${capability.label}${where === undefined ? "" : ` in ${where}`}`}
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
  readonly kind: ConnectionKind;
  readonly crew: readonly RosterEntry[];
  readonly capabilities: readonly McpCapability[];
  readonly ticks: Ticks;
  /** The account the ticks are for, said when there are several. */
  readonly where?: string | undefined;
  /** The connection needs the owner, or the kernel is unreachable: the ticks are shown and can't be changed. */
  readonly locked: boolean;
  /**
   * Things the service has not been asked to allow yet (D220): drawn unticked, and a click asks through `onAsk`
   * instead of saving. One it must be asked `again` (D251) shows its kept ticks, which can still be taken away.
   */
  readonly askable?: readonly McpAskable[];
  readonly onAsk?: (agent: RosterEntry, id: string) => void;
}

const columnWidth = (people: number): number => (people > 4 ? 92 : 108);
const LABEL_WIDTH = 230;

/** Whether one column per person fits `width`. */
export function columnsFit(width: number, people: number): boolean {
  return width >= people * columnWidth(people) + LABEL_WIDTH;
}

const isOff = (agent: RosterEntry): boolean => agent.status !== "active";

const NONE: NonNullable<TickBoxesProps["askable"]> = [];

export function TickBoxes({ kind, crew, capabilities: given, ticks, where, locked, askable = NONE, onAsk }: TickBoxesProps) {
  const { name, vendor, under: words } = MCP_VENDORS[kind];
  const capabilities = [...given, ...askable.map(({ id, label, again = [] }): McpCapability => ({ id, label, changes: true, tools: again }))];
  const asks = (capability: McpCapability) => askable.some((a) => a.id === capability.id);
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
    return held === undefined ? undefined : capability.tools.length === 0 ? { status: "none", held: 0, of: 0, words: "" } : capabilityState(capability, held);
  };
  const under = (capability: McpCapability) => `${ownWords(capability)}${!asks(capability) ? "" : capability.tools.length > 0 ? ". Waits for one more sign-in" : `. ${vendor} hasn't been asked to allow this yet`}`;
  const ownWords = (capability: McpCapability) => words?.[capability.id] ?? (capability.changes ? "Asks you before anything is sent or changed" : `Sees what your ${name} account can see`);
  const box = (agent: RosterEntry, capability: McpCapability) => <Box agent={agent} capability={capability} state={stateOf(agent, capability)} locked={locked} where={where} onToggle={(on) => (asks(capability) && on ? onAsk?.(agent, capability.id) : ticks.toggle(agent, capability, on))} />;
  const note = (agent: RosterEntry, capability: McpCapability) => {
    const text = boxNote(stateOf(agent, capability));
    return text === undefined ? null : <span className="integrations-tick-note">{text}</span>;
  };
  const face = (agent: RosterEntry) => <Avatar agent={{ id: agent.id, name: agent.display_name, shape: agent.avatar.shape, hue: agent.avatar.hue }} state="idle" size={32} />;

  return (
    <div ref={wrap} className="integrations-ticks" data-testid={IDS.mcpTicks} data-layout={fits ? "table" : "people"} data-locked={locked}>
      {fits ? (
        <table className="integrations-tick-table">
          <caption className="integrations-sr-only">{`What Wright and each crew member may do in ${where ?? name}`}</caption>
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
            const count = held === undefined ? undefined : capabilities.filter((c) => stateOf(agent, c)?.status !== "none").length;
            return (
              <details key={agent.id} open={people < 5 && index === 0 ? true : undefined} data-testid={IDS.mcpPerson} data-agent-id={agent.id}>
                <summary>
                  {face(agent)}
                  <span>
                    <span className="integrations-tick-name">{`${agent.display_name}${isOff(agent) ? " (off)" : ""}`}</span>
                    <span className="integrations-cap">{count === undefined ? "Couldn't read their ticks" : count === 0 ? "Nothing ticked" : `${count} of ${capabilities.length} ticked`}</span>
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
