// The AI providers page's words, pure (D143 ruling 1, D201, the approved mockup `docs/design/mockups/ai-providers.html`).
// Four answers about a tool stay apart: not installed, not signed in, signed in, and not known. "Signed in" never says a
// Loomwright run can use it: only Loomwright knows that. Every string from the kernel is made inert (`safe`) before it is
// shown (invariant 3). Which AI takes which step is Loomwright's answer, read per project (`routing-status`), never a rule
// of Studio's (invariant 1).
import type { AiRoutingView, DetectResponse, RoutingStatus, SavedWorkspace, SignInRow, SignInsResponse } from "../../api/contract";
import { countText } from "../../components/format";
import { routingSummary } from "../loomwright/ai-routing-model";
import { API_KEY_PROVIDER, CLI_LOGIN_PROVIDER, type SettingsView, providerName, safe } from "./model";

export const GROK_INSTALL = "curl -fsSL https://x.ai/cli/install.sh | bash";
export const GROK_LOGIN = "grok login";
/** What one routed Grok step uses before it reads anything (measured 2026-12-18: 14,523, D148), rounded. */
export const GROK_STEP_TOKENS = "about 14,500 tokens";

// ---- How Claude is paid for ---------------------------------------------------------------------------------

export interface PayWords {
  readonly name: string;
  readonly cost: string;
}

/** The account a provider id means, and what using it costs, in words. */
export function payWords(id: string): PayWords {
  if (id === API_KEY_PROVIDER) return { name: providerName(id), cost: "Your Anthropic account is billed for what is used" };
  if (id === "subscription-token") return { name: providerName(id), cost: "Counts against a Claude subscription" };
  if (id === CLI_LOGIN_PROVIDER) return { name: providerName(id), cost: "Counts against that login's Claude subscription" };
  return { name: providerName(id), cost: "Studio doesn't know what this one costs" };
}

export const sessionsPay = (view: SettingsView): string => view.providers.find((p) => p.inUse)?.id ?? view.provider.id;

/** What Loomwright runs bill to: its own choice, or Studio's when none is set. `null` from a kernel that doesn't say. */
export function runsPay(view: SettingsView): { readonly id: string; readonly same: boolean } | null {
  const runs = view.runsProvider;
  if (runs === undefined || runs === null) return null;
  const sessions = sessionsPay(view);
  return runs.inUse === null ? { id: sessions, same: true } : { id: runs.inUse, same: runs.inUse === sessions };
}

// ---- One tool ------------------------------------------------------------------------------------------------

/** `unread`: this Mac could not be read, which is never "not installed". */
export type ToolState = "absent" | "signed_out" | "signed_in" | "unknown" | "unread";

export function toolState(row: SignInRow | undefined): ToolState {
  if (row === undefined || row.found === null) return "unread";
  if (row.found !== true) return "absent";
  return row.login === "logged_in" ? "signed_in" : row.login === "not_logged_in" ? "signed_out" : "unknown";
}

export const toolRow = (answer: SignInsResponse | undefined, id: string): SignInRow | undefined => answer?.tools.find((t) => t.id === id);

/** True when the look could not read this Mac at all: every tool reads `found: null`. */
export const nothingRead = (answer: SignInsResponse): boolean => answer.tools.every((t) => t.found !== true && t.found !== false);

export function grokPaidBy(state: ToolState, via: SignInRow["via"]): string {
  if (state === "signed_in") {
    if (via === "account") return "Your Grok account, the one signed in on grok.com. Studio can't see which plan.";
    if (via === "api_key") return "Your xAI API key. xAI bills its account for what is used.";
    return "Its own Grok sign-in. Studio can't see which account.";
  }
  if (state === "unknown") return "Its own account, never your Claude one. Which one isn't known this time.";
  return "Your own Grok account, once you sign in. Claude's payment doesn't cover it.";
}

/** A tool's models in one line: the default first, a long list as a count. */
export function modelsLine(models: SignInRow["models"]): string {
  if (models === null) return "Not read this time";
  if (models.length === 0) return "It lists none";
  if (models.length > 8) return `${countText(models.length)} choices`;
  return [...models].sort((a, b) => Number(b.default) - Number(a.default)).map((m) => `${safe(m.label)}${m.default ? " (its default)" : ""}`).join(", ");
}

/** Steps done on the way to using Grok: 0 install, 1 sign in, 2 choose a step. */
export const grokStepsDone = (state: ToolState): 0 | 1 | 2 => (state === "signed_in" ? 2 : state === "absent" ? 0 : 1);

// ---- The AIs `/detect` lists beside those three ---------------------------------------------------------------

export interface OtherAi {
  readonly id: string;
  readonly name: string;
  readonly version: string | null;
  readonly text: string;
}

const HAS_ROW = new Set(["claude", "grok", "cursor-agent"]);

/** Codex, Gemini, Copilot and Ollama, split by whether this Mac has them. `null` when this Mac could not be read. */
export function otherAis(detect: DetectResponse | undefined): { readonly here: readonly OtherAi[]; readonly absent: readonly OtherAi[] } | null {
  if (detect === undefined || !detect.shell_ok) return null;
  const rows = detect.ai.filter((a) => !HAS_ROW.has(a.id));
  const line = (a: (typeof rows)[number]): OtherAi => ({
    id: a.id,
    name: safe(a.name),
    version: a.found && a.version !== null ? safe(a.version) : null,
    text:
      a.kind === "listed"
        ? "Runs models on your own Mac. Studio only lists it, because Loomwright can't use it."
        : a.found
          ? "Studio can't check its sign-in, and nobody has tested whether that sign-in reaches a Loomwright run."
          : "No need to install it yet: nobody has tested whether its sign-in reaches a Loomwright run.",
  });
  return { here: rows.filter((a) => a.found).map(line), absent: rows.filter((a) => !a.found).map(line) };
}

// ---- Projects -------------------------------------------------------------------------------------------------

export interface ProjectRouting {
  readonly id: number;
  readonly name: string;
  readonly view: AiRoutingView | undefined;
}

const lastPart = (path: string): string => path.split("/").filter((p) => p !== "").at(-1) ?? path;

/** Each project's short name; two with the same repo are told apart by their folder. */
export function projectNames(rows: readonly SavedWorkspace[]): ReadonlyMap<number, string> {
  const short = (w: SavedWorkspace): string => lastPart(w.repo ?? w.path);
  const seen = new Map<string, number>();
  for (const w of rows) seen.set(short(w), (seen.get(short(w)) ?? 0) + 1);
  return new Map(rows.map((w) => [w.id, safe((seen.get(short(w)) ?? 0) > 1 ? `${short(w)} (${lastPart(w.path)})` : short(w))]));
}

export const statusOf = (p: ProjectRouting): RoutingStatus | undefined => (p.view?.state === "available" ? p.view.status : undefined);

/** What a provider may do in a project, by Loomwright's grants. */
export function mayWords(status: RoutingStatus, provider: string, name: string): string {
  if (Object.values(status.write_grants).some((list) => list.includes(provider))) return `${name} may read and edit code here`;
  if (status.grants.includes(provider)) return `${name} may read here`;
  return `${name} isn't allowed here yet. You allow it there first.`;
}

export const projectLine = (status: RoutingStatus): string => `${routingSummary(status)}.`;

export interface Use {
  readonly steps: number;
  readonly projects: readonly string[];
}

/** The steps `provider` takes now, over every project that could be read. */
export function stepsTaken(provider: string, projects: readonly ProjectRouting[]): Use {
  let steps = 0;
  const names: string[] = [];
  for (const p of projects) {
    const n = statusOf(p)?.seats.filter((s) => s.provider === provider).length ?? 0;
    if (n > 0) names.push(p.name);
    steps += n;
  }
  return { steps, projects: names };
}

export function stepsLine(use: Use): string {
  if (use.steps === 0) return "Can take single steps of a Loomwright run.";
  const where = use.projects.length === 1 ? `in ${use.projects[0]}` : `in ${use.projects.length} projects`;
  return `Takes ${use.steps} step${use.steps === 1 ? "" : "s"} of a Loomwright run, ${where}.`;
}

/** "Looked today at 21:45", or with the day when it was not today. */
export function lookedText(checkedAt: string | undefined, now: Date): string {
  const at = checkedAt === undefined ? undefined : new Date(checkedAt);
  if (at === undefined || !Number.isFinite(at.getTime())) return "";
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return at.toDateString() === now.toDateString() ? `Looked today at ${time}` : `Looked on ${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} at ${time}`;
}
