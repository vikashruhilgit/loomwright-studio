// The `waitFor` pin: a test never acts on the page inside a Testing Library `waitFor` callback.
//
// `waitFor` calls its callback again on every DOM change. An action in there that changes the DOM calls the callback
// again in the same turn, for ever: no timer runs, so neither `waitFor`'s timeout nor vitest's can end the test
// (2026-12-26: `settings/polish.test.tsx` used a full core for 42 minutes). The fix is to act before the wait, or
// `actUntil` (`src/test-support/act-until.ts`) when the action must be repeated.
//
// `vi.waitFor` is not checked: it polls on a timer only, so the test's own timeout still fires.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const ACTIONS = new Set(["act", "actUntil", "click", "emit", "fireEvent", "render", "rerender", "unmount", "userEvent"]);

interface Node {
  readonly type: string;
  readonly start: number;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";

function visit(node: Node, enter: (node: Node) => void): void {
  enter(node);
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) if (isNode(child)) visit(child, enter);
  }
}

const isFunction = (node: unknown): node is Node => isNode(node) && /^(ArrowFunctionExpression|FunctionExpression|FunctionDeclaration)$/.test(node.type);
const nameOf = (node: unknown): string | undefined => (isNode(node) && node.type === "Identifier" ? (node["name"] as string) : undefined);

/** The names a call goes by: `emit` for `emit()`, `fireEvent` and `click` for `fireEvent.click()`, `emit` for `kernel.fake.emit()`. */
function calledNames(callee: unknown): string[] {
  const own = nameOf(callee);
  if (own !== undefined) return [own];
  if (!isNode(callee) || callee.type !== "MemberExpression") return [];
  return [nameOf(callee["object"]), nameOf(callee["property"])].filter((name) => name !== undefined);
}

/** `line: action` for each `waitFor` callback in `code` that acts, itself or through a function of the same file. */
export function actingWaits(code: string, file = "x.test.tsx"): string[] {
  const { program, errors } = parseSync(file, code);
  if (errors.length > 0) throw new Error(`${file} does not parse: ${errors[0]?.message}`);
  const functions = new Map<string, Node>();
  const waits: Node[] = [];
  visit(program as unknown as Node, (node) => {
    if (node.type === "FunctionDeclaration") functions.set(nameOf(node["id"]) ?? "", node);
    if (node.type === "VariableDeclarator" && isFunction(node["init"])) functions.set(nameOf(node["id"]) ?? "", node["init"]);
    if (node.type === "CallExpression" && nameOf(node["callee"]) === "waitFor") waits.push(node);
  });
  const actionIn = (body: Node, seen: Set<Node>): string | undefined => {
    if (seen.has(body)) return undefined;
    seen.add(body);
    let found: string | undefined;
    visit(body, (node) => {
      if (found !== undefined || node.type !== "CallExpression") return;
      const names = calledNames(node["callee"]);
      found = names.find((name) => ACTIONS.has(name));
      const local = functions.get(nameOf(node["callee"]) ?? "");
      if (found === undefined && local !== undefined) found = actionIn(local, seen);
    });
    return found;
  };
  return waits.flatMap((wait) => {
    const callback = (wait["arguments"] as unknown[])[0];
    const body = isFunction(callback) ? callback : functions.get(nameOf(callback) ?? "");
    const action = body === undefined ? undefined : actionIn(body, new Set());
    return action === undefined ? [] : [`${code.slice(0, wait.start).split("\n").length}: ${action}`];
  });
}

describe("a waitFor callback", () => {
  it("never acts on the page, in any test under src/", () => {
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((path) => /\.tsx?$/.test(path));
    const offenders = files.sort().flatMap((path) => {
      const code = readFileSync(join(SRC, path), "utf8");
      return code.includes("waitFor(") ? actingWaits(code, path).map((at) => `${path}:${at}`) : [];
    });
    expect(offenders, "act before the wait, or use actUntil (src/test-support/act-until.ts)").toEqual([]);
  });

  it.each([
    ["a click", "await waitFor(() => { fireEvent.click(row(5)); expect(1).toBe(1); });", ["1: fireEvent"]],
    ["an emit inside act", "await waitFor(() => { act(() => kernel.fake.emit({})); }, { timeout: 5000 });", ["1: act"]],
    ["a bare emit on a member", "await waitFor(() => { kernel.fake.emit({}); });", ["1: emit"]],
    ["a rerender", "\nawait waitFor(async () => { view.rerender(x); });", ["2: rerender"]],
    ["a helper of the same file", "const press = () => { button().click(); };\nawait waitFor(() => { press(); });", ["2: click"]],
    ["a named callback", "function check() { fireEvent.blur(x); }\nawait waitFor(check);", ["2: fireEvent"]],
    ["a check that only reads", "await waitFor(() => expect(screen.getByRole('button').textContent).toBe('x'));", []],
    ["an action before the wait", "fireEvent.click(x); await waitFor(() => expect(1).toBe(1));", []],
    ["vi.waitFor, which polls on a timer", "await vi.waitFor(() => { fireEvent.click(x); });", []],
  ])("%s", (_name, code, expected) => {
    expect(actingWaits(code)).toEqual(expected);
  });
});
