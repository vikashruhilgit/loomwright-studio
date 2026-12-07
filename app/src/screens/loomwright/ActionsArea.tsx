// The Loomwright screen's Actions area (lc-3, AC4–AC8): one card per entry of the workspace read's `actions`, in
// contract order, and nothing else. Studio keeps no list of its own, so an action only the contract names is a card
// too, in the mode the kernel answers (Manual when none is stored). A deep link (`actionLink`) marks its action's card,
// focuses it and fills its args; a link to an action this Loomwright does not list says so in one line.
import { ActionCard } from "./ActionCard";
import { NoMatch, Note } from "./parts";
import { matchesSearch, routeArgs, searchTerms } from "./model";
import type { TabProps } from "./ProjectTabs";

export function ActionsArea({ api, workspace, data, action, args, pollMs, reload, query = "" }: TabProps) {
  const all = data.actions;
  if (all.length === 0) return <Note testId="loomwright-actions-none">No Loomwright contract resolves for this workspace, so it has no actions.</Note>;
  const known = action === null || all.some((a) => a.name === action);
  // lc-8: a search keeps the action cards whose name, description, effect or change matches it (a deep-linked card stays).
  const terms = searchTerms(query);
  const actions = all.filter((a) => a.name === action || matchesSearch(terms, a.name, a.description, a.effect, a.kind, a.changes, a.refuses));
  return (
    <div className="loomwright-area" data-testid="loomwright-actions">
      {known ? null : <Note testId="loomwright-actions-unknown">{`This Loomwright lists no action named ${JSON.stringify(action)}.`}</Note>}
      {terms.length > 0 && actions.length === 0 ? <NoMatch query={query} /> : null}
      <div className="loomwright-actions-list">
        {actions.map((entry) => {
          const selected = entry.name === action;
          return <ActionCard key={entry.name} api={api} workspace={workspace} entry={entry} selected={selected} initial={selected ? routeArgs(args) : undefined} pollMs={pollMs} onChanged={reload} />;
        })}
      </div>
    </div>
  );
}
