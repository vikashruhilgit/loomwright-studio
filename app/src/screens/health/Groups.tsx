// "What is using this Mac" (D227, part 3): one line for each group of processes, with who started it, its CPU and its
// memory together, opening to its facts and its processes. A group has no Kill button; a leftover inside one keeps the
// Kill… it had, which only asks for an approval card.
//
// The list has its own read, `GET /health/groups`, taken only while this page is open and its window is on screen. Names
// and session titles were written by other programs: each is a React text child, and no command line is shown.
import { useEffect, useId, useRef, useState } from "react";
import type { HealthGroupsResponse, HealthProcess, HealthReading, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Icon } from "../../components/icons";
import { formatHomePath } from "../../shell/home-path";
import { useKept } from "../../shell/navigation";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import { About } from "./About";
import { KillControl } from "./HealthActions";
import { Stuck } from "./Stuck";
import { oldAge } from "./gauge-model";
import { GROUPS_POLL_MS, GROUPS_REFRESHING_MS, MEMBERS_SHOWN, countText, formatCpu, groupFacts, groupTitle, groupsAbout, inLinux, linesOf, membersOf, processKey, programOf, starterText } from "./groups-model";
import type { Line } from "./groups-model";
import { HEALTH_TEST_IDS as IDS, formatAge, formatMb } from "./model";
import { ReadFailure, untold } from "../../components/Failure/ReadFailure";
import { type ReadStep, asSentence } from "../../components/Failure/failure-model";
import { WORDS } from "../../platform/words";

interface RowProps {
  readonly api: StudioBridge;
  readonly home: string | undefined;
  readonly onAsked: () => void;
}

function Toggle({ open, controls, name, count, onToggle }: { readonly open: boolean; readonly controls: string; readonly name: string; readonly count: string | null; readonly onToggle: () => void }) {
  return (
    <button type="button" className="health-proc-toggle" aria-expanded={open} aria-controls={controls} title={name} onClick={onToggle} data-testid={IDS.groupToggle}>
      <Icon name="back" className="health-glyph health-proc-chevron" />
      <span className="health-proc-name">
        {name}
        {count === null ? null : <span className="health-proc-count">{` ${count}`}</span>}
      </span>
    </button>
  );
}

function Facts({ facts }: { readonly facts: readonly (readonly [string, string])[] }) {
  return (
    <dl className="health-facts health-facts-compact" data-testid={IDS.groupFacts}>
      {facts.map(([label, text]) => (
        <div key={label} className="health-fact">
          <dt>{label}</dt>
          <dd className="health-text">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

function Leftover({ api, p, onAsked }: { readonly api: StudioBridge; readonly p: HealthProcess; readonly onAsked: () => void }) {
  return (
    <span className="health-leftover" data-testid={IDS.leftover} data-pid={p.pid}>
      <span className="health-detail">{p.kill.why}</span>
      <KillControl api={api} p={p} onAsked={onAsked} />
    </span>
  );
}

function GroupRow({ api, line, at, home, onAsked }: RowProps & { readonly line: Line; readonly at: string }) {
  const { group } = line;
  const [open, setOpen] = useKept(`health:group:${group.key}`, false);
  const [all, setAll] = useKept(`health:group-all:${group.key}`, false);
  const detailsId = useId();
  const { name, count } = groupTitle(group);
  const by = starterText(group, home);
  const members = membersOf(line);
  const shown = all ? members : members.filter((m, i) => i < MEMBERS_SHOWN || m.leftover !== undefined);
  const unlisted = group.count - members.length;
  return (
    <>
      <tr className="health-row" data-testid={IDS.group} data-kind={group.kind} data-starter={group.started_by.kind} data-leftover={line.leftovers.length > 0 ? "yes" : "no"} data-open={open ? "yes" : "no"}>
        <td className="health-proc">
          <Toggle open={open} controls={detailsId} name={name} count={count} onToggle={() => setOpen((o) => !o)} />
          {line.leftovers.length > 0 ? <Badge tone="neutral">leftover</Badge> : null}
          <span className="health-detail health-group-under">{by}</span>
        </td>
        <td className="health-group-by" title={by}>
          {by}
        </td>
        <td className="health-num">{formatCpu(group.cpu_pct)}</td>
        <td className="health-num">{formatMb(group.memory_mb)}</td>
        <td className="health-num health-age">{formatAge(group.age_s)}</td>
      </tr>
      <tr className="health-row-details" id={detailsId} hidden={!open}>
        <td colSpan={5}>
          <Facts facts={groupFacts(group, line.leftovers.length > 0, home)} />
          <ul className="health-members" aria-label="Its processes">
            {shown.map(({ member, leftover }) => (
              <li key={processKey(member)} data-testid={IDS.groupMember} data-pid={member.pid}>
                <span className="health-member-name" title={member.name}>
                  {member.name}
                </span>
                <span className="health-num health-mono">{member.pid}</span>
                <span className="health-num">{formatCpu(member.cpu_pct)}</span>
                <span className="health-num">{formatMb(member.memory_mb)}</span>
                <span className="health-num">{formatAge((Date.parse(at) - Date.parse(member.started_at)) / 1000)}</span>
                {leftover === undefined ? null : <Leftover api={api} p={leftover} onAsked={onAsked} />}
              </li>
            ))}
          </ul>
          {shown.length === members.length ? null : (
            <button type="button" className="health-more" onClick={() => setAll(true)} data-testid={IDS.groupMore}>
              {`Show ${members.length - shown.length} more`}
            </button>
          )}
          {shown.length === members.length && unlisted > 0 ? <p className="health-detail health-more-note">{`And ${countText(unlisted)} using less CPU, not listed one by one.`}</p> : null}
        </td>
      </tr>
    </>
  );
}

/** A leftover that no listed process matches: its own line, from the machine's reading. */
function LooseRow({ api, p, home, onAsked }: RowProps & { readonly p: HealthProcess }) {
  const [open, setOpen] = useKept(`health:leftover:${processKey(p)}`, false);
  const detailsId = useId();
  const by = "Not known";
  return (
    <>
      <tr className="health-row" data-testid={IDS.group} data-kind="leftover" data-starter="unknown" data-leftover="yes" data-open={open ? "yes" : "no"}>
        <td className="health-proc">
          <Toggle open={open} controls={detailsId} name={programOf(p.command)} count={null} onToggle={() => setOpen((o) => !o)} />
          <Badge tone="neutral">leftover</Badge>
          <span className="health-detail health-group-under">{by}</span>
        </td>
        <td className="health-group-by">{by}</td>
        <td className="health-num">{formatCpu(p.cpu_pct)}</td>
        <td className="health-num">{formatMb(p.rss_mb)}</td>
        <td className="health-num health-age">{formatAge(p.age_s)}</td>
      </tr>
      <tr className="health-row-details" id={detailsId} hidden={!open}>
        <td colSpan={5}>
          <Facts
            facts={[
              ["Process ID", String(p.pid)],
              ["Folder", p.cwd === null ? "Not known" : formatHomePath(p.cwd, home)],
            ]}
          />
          <Leftover api={api} p={p} onAsked={onAsked} />
        </td>
      </tr>
    </>
  );
}

/** On Windows the list is Studio's Linux only, so it never says it is the whole PC's. */
const headingText = (): string => (inLinux() ? "What is running in Studio's Linux" : `What is using this ${WORDS.computer}`);
const READ: ReadStep = { action: "Read the processes", request: "GET /health/groups", refused: (_code, status) => (status === 404 ? "This kernel can't group the processes yet. Update Studio's kernel to see them." : undefined) };

const refreshing = (body: HealthGroupsResponse): boolean => body.freshness?.refreshing === true;

const OldList = ({ old }: { readonly old: string }) => (
  <p className="health-detail" data-testid={IDS.processesProblem}>
    <strong className="health-old">{`Read ${old} ago.`}</strong> Studio has no newer list yet. It will try again.
  </p>
);

/** The read of the list, and the reading's processes as the whole page shows them. */
export function useGroups(api: StudioBridge, reading: HealthReading, refreshed: number) {
  const { read, reload, lastOkAt } = usePolledRead("health-groups", () => send<HealthGroupsResponse>(api, { method: "GET", path: "/health/groups" }), refreshing, GROUPS_REFRESHING_MS, GROUPS_POLL_MS);
  // Refresh reads the list too.
  const asked = useRef(refreshed);
  useEffect(() => {
    if (asked.current === refreshed) return;
    asked.current = refreshed;
    reload();
  }, [refreshed, reload]);
  // One page never says "no button" and shows or names one for the same process: what the closer look refuses is refused here too.
  const refused = new Map((read.lastOk?.groups.stuck?.processes ?? []).flatMap((p) => (p.kill?.offered === false ? [[processKey(p), p.kill] as const] : [])));
  const processes: readonly HealthProcess[] = reading.processes.map((p) => ({ ...p, kill: refused.get(processKey(p)) ?? p.kill }));
  return { read, lastOkAt, processes };
}

export function Groups({ api, reading, home, onAsked, list }: RowProps & { readonly reading: HealthReading; readonly list: ReturnType<typeof useGroups> }) {
  const { read, lastOkAt, processes } = list;
  const { latest, lastOk } = read;
  const heading = headingText();
  const failed = latest !== undefined && latest.kind !== "ok";
  const groups = lastOk?.groups;
  const none = groups === undefined || groups.groups.length === 0;
  const old = none ? null : oldAge(lastOk?.freshness, failed, failed && lastOkAt !== undefined ? (Date.now() - lastOkAt) / 1000 : 0);
  const { lines, loose, rest } = linesOf(groups, processes);
  // A kernel that is down is the window's own message, so the page's words have no icon then.
  const told = untold(latest);
  const unsupported = latest?.kind === "refused" && latest.status === 404;
  return (
    <section className="health-section" aria-label={heading} data-testid={IDS.processes}>
      <div className="health-section-head">
        <h2 className="health-heading">{heading}</h2>
        <About label="About this list" testId={IDS.processesAbout}>
          {groupsAbout(groups?.stuck?.after_min)}
        </About>
      </div>
      {none && latest === undefined ? <p className="health-detail">Reading the processes…</p> : null}
      {none && latest !== undefined && told === undefined ? (
        <p className="health-problem health-problem-inline" role="status" data-testid={IDS.processesProblem}>
          The process list could not be read. Studio will try again in a few seconds.
        </p>
      ) : null}
      {none && told !== undefined ? (
        <ReadFailure latest={told} step={READ}>
          {(why) => (
            <p className="health-problem health-problem-inline" role="status" data-testid={IDS.processesProblem}>
              {unsupported ? asSentence(why) : `The process list couldn't be read: ${why}. Studio will try again in a few seconds.`}
            </p>
          )}
        </ReadFailure>
      ) : null}
      {old === null ? null : told !== undefined ? (
        <ReadFailure latest={told} step={READ}>{() => <OldList old={old} />}</ReadFailure>
      ) : (
        <OldList old={old} />
      )}
      {reading.processes_note === null ? null : <p className="health-detail">{`Leftovers could not be looked for: ${reading.processes_note}`}</p>}
      {none ? null : <Stuck api={api} reading={groups.stuck} home={home} onAsked={onAsked} />}
      {lines.length + loose.length === 0 ? null : (
        <table className="health-table health-groups">
          <thead>
            <tr>
              <th scope="col">What</th>
              <th scope="col" className="health-group-by">
                Started by
              </th>
              <th scope="col" className="health-th-num">
                CPU
              </th>
              <th scope="col" className="health-th-num">
                Memory
              </th>
              <th scope="col" className="health-th-num health-age">
                Age
              </th>
            </tr>
          </thead>
          <tbody>
            {loose.map((p) => (
              <LooseRow key={processKey(p)} api={api} p={p} home={home} onAsked={onAsked} />
            ))}
            {lines.map((line) => (
              <GroupRow key={line.group.key} api={api} line={line} at={groups?.at ?? reading.at} home={home} onAsked={onAsked} />
            ))}
            {rest.count === 0 ? null : (
              <tr className="health-group-rest" data-testid={IDS.groupRest}>
                <td className="health-proc">
                  Everything else <span className="health-proc-count">{countText(rest.count)}</span>
                </td>
                <td className="health-group-by" />
                <td className="health-num">{formatCpu(rest.cpu_pct)}</td>
                <td className="health-num">{formatMb(rest.memory_mb)}</td>
                <td className="health-age" />
              </tr>
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}
