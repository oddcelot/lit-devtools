/**
 * The small ESTree toolkit the source-docs extractor reads `parseModule` output
 * with: typed child access, string and identifier reads, decorators, and the
 * doc comment that belongs to a declaration.
 */

import {type JsDoc, jsDocAfter, jsDocBefore} from './jsdoc.js';

export type Node = Record<string, unknown> & {
  type: string;
  start: number;
  end: number;
};

const isNode = (value: unknown): value is Node =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as Node).type === 'string';

export const nodes = (value: unknown): Node[] =>
  Array.isArray(value) ? value.filter(isNode) : [];

export const child = (
  node: Node | undefined,
  key: string
): Node | undefined => {
  const value = node?.[key];
  return isNode(value) ? value : undefined;
};

export const nameOf = (node: Node | undefined): string | undefined => {
  if (node?.type === 'Identifier') return node.name as string;
  if (node?.type === 'Literal' && typeof node.value === 'string')
    return node.value;
  return undefined;
};

export const stringLiteral = (node: Node | undefined): string | undefined =>
  node?.type === 'Literal' && typeof node.value === 'string'
    ? node.value
    : undefined;

const WRAPPERS = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'TSNonNullExpression',
]);

/** The expression inside parentheses and type assertions: `x` of `(x as T)!`. */
export const unwrapped = (node: Node | undefined): Node | undefined => {
  let inner = node;
  while (inner && WRAPPERS.has(inner.type)) inner = child(inner, 'expression');
  return inner;
};

/**
 * Every node below `node`, depth first. A stack, not recursion: a nested
 * `yield*` passes each node up through every ancestor's generator, which
 * made walking a deep template cost its size times its depth.
 */
export function* walk(node: unknown): Generator<Node> {
  const stack: unknown[] = [node];
  while (stack.length > 0) {
    const item = stack.pop();
    if (isNode(item)) yield item;
    const next = belowIn(item);
    for (let i = next.length - 1; i >= 0; i--) stack.push(next[i]);
  }
}

/** What may hold nodes below `item`, in order: an array's items, a node's object fields. */
const belowIn = (item: unknown): unknown[] => {
  if (Array.isArray(item)) return item;
  if (!isNode(item)) return [];
  const below: unknown[] = [];
  for (const key in item) {
    const value = item[key];
    if (key !== 'parent' && typeof value === 'object' && value !== null) {
      below.push(value);
    }
  }
  return below;
};

const everyNode = new WeakMap<Node, Node[]>();

/**
 * Every node of a tree, depth first, collected once per tree: the editor's
 * checks each go through a whole file's nodes, and share the parse.
 */
export const nodesOf = (root: Node): Node[] => {
  let all = everyNode.get(root);
  if (!all) {
    all = [...walk(root)];
    everyNode.set(root, all);
  }
  return all;
};

export const put = <T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined
) => {
  if (value !== undefined) target[key] = value;
};

/** The callee name of a decorator: `customElement` for `@customElement('x')`. */
export const decoratorCall = (
  decorator: Node
): {name: string | undefined; args: Node[]} => {
  const expression = child(decorator, 'expression');
  if (expression?.type === 'CallExpression') {
    return {
      name: nameOf(child(expression, 'callee')),
      args: nodes(expression.arguments),
    };
  }
  return {name: nameOf(expression), args: []};
};

export const findDecorator = (node: Node, name: string) =>
  nodes(node.decorators)
    .map(decoratorCall)
    .find((call) => call.name === name);

/** Where a declaration's leading doc comment would end: before decorators and `export`. */
const leadingStart = (node: Node, wrapper?: Node): number =>
  Math.min(
    node.start,
    wrapper?.start ?? node.start,
    ...nodes(node.decorators).map((d) => d.start)
  );

/** The doc comment above a declaration, also tolerated between its decorators and it. */
export const docOf = (
  code: string,
  node: Node,
  wrapper?: Node
): JsDoc | undefined => {
  const above = jsDocBefore(code, leadingStart(node, wrapper));
  if (above !== undefined) return above;
  const decorators = nodes(node.decorators);
  const last = decorators[decorators.length - 1];
  return last === undefined ? undefined : jsDocAfter(code, last.end);
};

const STRING = /^(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`[^]*`)$/;
const NUMBER =
  /^-?(?:0[box][\da-f_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:e[+-]?\d+)?)$/i;
const BIGINT = /^-?(?:0[box][\da-f_]+|\d[\d_]*)n$/i;

/**
 * The primitive type of a literal's source text: `'a'` is a `string`, `-1.5`
 * a `number`, `10n` a `bigint`, `true` a `boolean`. Anything else, an
 * expression like `'a'.length` or `1 + x` included, is undefined.
 */
export const literalType = (text: string | undefined): string | undefined => {
  if (text === undefined) return undefined;
  const value = text.trim();
  if (STRING.test(value)) return 'string';
  if (NUMBER.test(value)) return 'number';
  if (BIGINT.test(value)) return 'bigint';
  if (value === 'true' || value === 'false') return 'boolean';
  return undefined;
};
