/**
 * The binding checks TypeScript makes, without asking it anything but a
 * `tsc` run. Each script gets a shadow copy in which every single-hole
 * binding's expression is wrapped in a call that says what the binding
 * takes, in place, so it keeps its scope:
 *
 * ```ts
 * html`<x-button .size=${this.size}>`
 * html`<x-button .size=${__litProp<'x-button', 'size'>((this.size))}>`
 * ```
 *
 * `PRELUDE` declares the calls: a property takes the element's property type
 * from `HTMLElementTagNameMap`, an attribute text, `?` a boolean, and `@` a
 * listener for the event. Copies are only inserted into, so an error's
 * offset in the copy maps back to the source (`toSource`).
 *
 * A generic element is in `HTMLElementTagNameMap` with `unknown` for its
 * type parameters, so `unknown` in a property type, its array's items or a
 * callback's parameters reads as `any`, and an array may be readonly: Lit
 * sets it, it never writes to it.
 *
 * Lit's `DirectiveResult` loses its members when Lit's types are built, so
 * it would accept anything; a call to a directive (`classMap(…)`) is left
 * unwrapped instead. `live(x)` and an attribute's `ifDefined(x)` pass `x`
 * on, so `x` is wrapped. Each branch of `a ? b : c` is wrapped on its own,
 * so `g ? styleMap(s) : nothing` checks `nothing` only.
 */

import {type Node, child, nodes} from '../component-docs/ast.js';
import {parseModule} from '../component-docs/parse.js';
import {
  type BindingsRequest,
  type TemplateBinding,
  templateBindings,
} from './bindings.js';
import {type Directive, calleeOf, directivesIn} from './directives.js';
import type {Binding} from './markup.js';

/** Declarations every shadow copy is checked with. */
export const PRELUDE = `\
// Lit's \`nothing\` and \`noChange\` are unique symbols, but a \`nothing\` put in
// an object literal, \`{down: nothing}\`, widens to \`symbol\`: any symbol passes.
type __LitSpecial = symbol;
declare const __litNoType: unique symbol;
type __LitNoType = typeof __litNoType;
type __LitElementOf<K> = K extends keyof HTMLElementTagNameMap
  ? HTMLElementTagNameMap[K]
  : K extends keyof SVGElementTagNameMap
    ? SVGElementTagNameMap[K]
    : unknown;
// Left as they are: built-ins whose members never hold a type parameter.
type __LitOpaque =
  | Node
  | Event
  | Date
  | RegExp
  | Error
  | Promise<unknown>
  | Map<unknown, unknown>
  | Set<unknown>
  | ArrayBuffer
  | ArrayBufferView;
type __LitLoose<T> = 0 extends 1 & T
  ? T
  : unknown extends T
    ? any
    : T extends (...args: infer A) => infer R
      ? (...args: {[I in keyof A]: unknown extends A[I] ? any : A[I]}) => R
      : T extends readonly (infer U)[]
        ? readonly __LitLoose<U>[]
        : T;
type __LitPrimitive = string | number | bigint | boolean | symbol | null | undefined;
type __LitDepth = [never, 0, 1, 2, 3];
// \`unknown\` reads as \`any\` down to depth \`D\`: in members, array items and
// callback parameters. A callback becomes a method's type, whose parameters
// TypeScript compares both ways. Mapping a type loses its name, so a value
// TypeScript would compare by type arguments is compared member by member:
// this is only tried before the shallow check, never instead of it. Below
// depth \`D\` anything passes: a type can hold itself, as a column's renderer
// params hold the column, and there it would meet \`unknown\` again.
type __LitDeep<T, D extends number = 4> = 0 extends 1 & T
  ? T
  : unknown extends T
    ? any
    : [D] extends [never]
      ? any
      : T extends __LitPrimitive | __LitOpaque
        ? T
        : T extends (...args: infer A) => infer R
          ? {
              m(...args: {[I in keyof A]: __LitDeep<A[I], __LitDepth[D]>}): R;
            }['m']
          : T extends readonly (infer U)[]
            ? readonly __LitDeep<U, __LitDepth[D]>[]
            : {[P in keyof T]: __LitDeep<T[P], __LitDepth[D]>};
type __LitPropOf<K, P> = P extends keyof __LitElementOf<K> ? __LitLoose<__LitElementOf<K>[P]> : any;
type __LitDeepPropOf<K, P> = P extends keyof __LitElementOf<K> ? __LitDeep<__LitElementOf<K>[P]> : any;
// \`any\` passes \`extends __LitNoType\` too, so it is tested first: a component's
// own event that its docs give no type for is any, not the DOM's event.
type __LitEventOf<N, F> = 0 extends 1 & F
  ? any
  : [F] extends [__LitNoType]
    ? N extends keyof HTMLElementEventMap
      ? HTMLElementEventMap[N]
      : any
    : F;
// The deep check first; the shallow one last, so a value neither takes is
// reported against the property's own type.
declare function __litProp<K extends string, P extends string>(value: __LitDeepPropOf<K, P> | __LitSpecial): void;
declare function __litProp<K extends string, P extends string>(value: __LitPropOf<K, P> | __LitSpecial): void;
declare function __litAttr(value: string | number | bigint | __LitSpecial): void;
type __LitTextOf<T> = [T & {}] extends [string]
  ? string extends T & {}
    ? string | number | bigint
    : T & {}
  : string | number | bigint;
declare function __litAttrOf<K extends string, P extends string>(value: __LitTextOf<__LitPropOf<K, P>> | __LitSpecial): void;
declare function __litAttrMaybe(value: string | number | bigint | null | undefined | __LitSpecial): void;
declare function __litAttrMaybeOf<K extends string, P extends string>(value: __LitTextOf<__LitPropOf<K, P>> | null | undefined | __LitSpecial): void;
declare function __litAria(value: string | number | bigint | boolean | __LitSpecial): void;
declare function __litAriaMaybe(value: string | number | bigint | boolean | null | undefined | __LitSpecial): void;
declare function __litBool(value: boolean | null | undefined | __LitSpecial): void;
declare function __litEvent<N extends string, F = __LitNoType>(
  value:
    | ((event: __LitEventOf<N, F>) => unknown)
    | {handleEvent(event: __LitEventOf<N, F>): unknown}
    | null
    | undefined
    | __LitSpecial
): void;
`;

/** A binding whose expression the shadow copy wraps. */
export interface Wrap {
  binding: Binding;
  name: string;
  tag: string;
  /** The expression in the source. */
  start: number;
  end: number;
}

/** Text the shadow copy inserts before the source's offset `at`. */
interface Insertion {
  at: number;
  text: string;
}

export interface Shadow {
  text: string;
  wraps: Wrap[];
  insertions: Insertion[];
}

const literal = (text: string): string => `'${text.replace(/['\\]/g, '\\$&')}'`;

/**
 * What a binding's call needs from the docs: a custom event's type, and the
 * property a component's attribute sets.
 */
export interface BindingLookup {
  eventType(tag: string, name: string): Promise<string | undefined>;
  propertyOf?(tag: string, attribute: string): Promise<string | undefined>;
}

const typeArgumentFor = (
  {element, attribute}: TemplateBinding,
  lookup: BindingLookup
): Promise<string | undefined> | undefined => {
  if (attribute.binding === '@')
    return lookup.eventType(element.tag, attribute.name);
  if (attribute.binding === '' && element.tag.includes('-'))
    return lookup.propertyOf?.(element.tag, attribute.name);
  return undefined;
};

/**
 * The ARIA attributes whose values include `true` and `false` (WAI-ARIA
 * 1.2). Lit writes a boolean as that text, so they take a boolean too.
 */
const ARIA_TRUE_FALSE = new Set(
  [
    'atomic',
    'busy',
    'checked',
    'current',
    'disabled',
    'expanded',
    'hidden',
    'invalid',
    'modal',
    'multiline',
    'multiselectable',
    'pressed',
    'readonly',
    'required',
    'selected',
  ].map((name) => `aria-${name}`)
);

/**
 * The call a binding's expression goes into. `known` is a custom event's
 * type for `@`, and for a plain attribute the property it sets, whose type
 * then narrows the text it takes: `'small' | 'large'`, not any string.
 */
const callFor = (
  {element, attribute}: TemplateBinding,
  known: string | undefined,
  maybe?: true
): string => {
  const tag = literal(element.tag.toLowerCase());
  const name = literal(attribute.name);
  switch (attribute.binding) {
    case '.':
      return `__litProp<${tag}, ${name}>`;
    case '?':
      return '__litBool';
    case '@':
      // The docs say `unknown` for what they couldn't infer: any, here.
      return known
        ? `__litEvent<${name}, ${known.replace(/\bunknown\b/g, 'any')}>`
        : `__litEvent<${name}>`;
    default: {
      if (known)
        return `${maybe ? '__litAttrMaybe' : '__litAttr'}Of<${tag}, ${literal(known)}>`;
      if (ARIA_TRUE_FALSE.has(attribute.name))
        return maybe ? '__litAriaMaybe' : '__litAria';
      return maybe ? '__litAttrMaybe' : '__litAttr';
    }
  }
};

interface Range {
  start: number;
  end: number;
}

/**
 * The expression at `start`–`end` of `code`, parentheses taken off. Its
 * nodes' offsets are one past the source's: `parsed + offset - 1`.
 */
const expressionAt = (code: string, {start, end}: Range): Node | undefined => {
  let program: Node;
  try {
    program = parseModule(`(${code.slice(start, end)});`, 'binding.ts');
  } catch {
    return undefined;
  }
  let expression = child(nodes(program.body)[0], 'expression');
  while (expression?.type === 'ParenthesizedExpression') {
    expression = child(expression, 'expression');
  }
  return expression;
};

/** A node of `expressionAt`'s, as offsets into `code`. */
const rangeOf = (node: Node, {start}: Range): Range => ({
  start: start + node.start - 1,
  end: start + node.end - 1,
});

/** The first argument of the call an expression is, as offsets into `code`. */
const firstArgument = (code: string, range: Range): Range | undefined => {
  const argument = nodes(expressionAt(code, range)?.arguments)[0];
  return argument && argument.type !== 'SpreadElement'
    ? rangeOf(argument, range)
    : undefined;
};

/**
 * Where the value can come from: each branch of `a ? b : c`, nested ones
 * too, else the whole expression.
 */
const branchesOf = (code: string, range: Range): Range[] => {
  if (!code.slice(range.start, range.end).includes('?')) return [range];
  const expression = expressionAt(code, range);
  if (expression?.type !== 'ConditionalExpression') return [range];
  return ['consequent', 'alternate'].flatMap((key) => {
    const branch = child(expression, key);
    return branch ? branchesOf(code, rangeOf(branch, range)) : [];
  });
};

/**
 * What of a binding's expression is checked, branch by branch. A call to a
 * directive isn't, except `live(x)`, which hands `x` on as it is, and
 * `ifDefined(x)` on an attribute, which hands it on or leaves the attribute
 * out: `x` then may also be `undefined` (`maybe`).
 */
const checkedRanges = (
  code: string,
  {attribute, start, end}: TemplateBinding,
  directives: Map<string, Directive>
): (Range & {maybe?: true})[] =>
  branchesOf(code, {start, end}).flatMap((branch) => {
    const callee = calleeOf(code.slice(branch.start, branch.end));
    const directive =
      callee === undefined ? undefined : directives.get(callee)?.name;
    if (directive === undefined) return [branch];
    if (directive === 'live') return firstArgument(code, branch) ?? [];
    if (directive === 'ifDefined' && attribute.binding === '') {
      const argument = firstArgument(code, branch);
      return argument ? [{...argument, maybe: true as const}] : [];
    }
    return [];
  });

/** The shadow copy of a script, or undefined when it has no binding to wrap. */
export const shadowSource = async (
  request: BindingsRequest & {file: string},
  lookup: BindingLookup
): Promise<Shadow | undefined> => {
  const {code, file} = request;
  const bindings = templateBindings(request);
  if (bindings.length === 0) return undefined;
  const directives = directivesIn(code, file);
  const wraps: Wrap[] = [];
  const insertions: Insertion[] = [];
  for (const binding of bindings) {
    const targets = checkedRanges(code, binding, directives);
    if (targets.length === 0) continue;
    const type = await typeArgumentFor(binding, lookup);
    for (const target of targets) {
      const call = callFor(binding, type, target.maybe);
      insertions.push(
        {at: target.start, text: `${call}((`},
        {at: target.end, text: '))'}
      );
      wraps.push({
        binding: binding.attribute.binding,
        name: binding.attribute.name,
        tag: binding.element.tag,
        start: target.start,
        end: target.end,
      });
    }
  }
  if (wraps.length === 0) return undefined;
  // Stable, so a suffix and a prefix at one offset keep the order they were
  // pushed in; an inner binding's suffix never shares an outer's offset.
  insertions.sort((a, b) => a.at - b.at);
  let text = '';
  let from = 0;
  for (const {at, text: inserted} of insertions) {
    text += code.slice(from, at) + inserted;
    from = at;
  }
  text += code.slice(from);
  return {text, wraps, insertions};
};

/** The source offset of an offset into the shadow copy; inserted text maps to where it was inserted. */
export const toSource = (insertions: Insertion[], offset: number): number => {
  let shift = 0;
  for (const {at, text} of insertions) {
    const inCopy = at + shift;
    if (offset < inCopy) break;
    if (offset < inCopy + text.length) return at;
    shift += text.length;
  }
  return offset - shift;
};

/** Whether an offset into the copy falls in text the copy inserted. */
export const isInserted = (
  insertions: Insertion[],
  offset: number
): boolean => {
  let shift = 0;
  for (const {at, text} of insertions) {
    const inCopy = at + shift;
    if (offset < inCopy) return false;
    if (offset < inCopy + text.length) return true;
    shift += text.length;
  }
  return false;
};

/** The innermost wrapped binding holding a source offset. */
export const wrapAt = (wraps: Wrap[], offset: number): Wrap | undefined =>
  wraps
    .filter((wrap) => wrap.start <= offset && offset <= wrap.end)
    .sort((a, b) => a.end - a.start - (b.end - b.start))[0];

/** One diagnostic of `tsc --pretty false`. */
export interface TscDiagnostic {
  file: string;
  line: number;
  column: number;
  code: number;
  /** The first line of the message, then its elaboration. */
  message: string[];
}

const DIAGNOSTIC_RE = /^(.+)\((\d+),(\d+)\): error TS(\d+): (.*)$/;

/** The diagnostics in `tsc --pretty false` output, file-less ones left out. */
export const parseTscOutput = (output: string): TscDiagnostic[] => {
  const diagnostics: TscDiagnostic[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = DIAGNOSTIC_RE.exec(line);
    if (match) {
      diagnostics.push({
        file: match[1],
        line: Number(match[2]),
        column: Number(match[3]),
        code: Number(match[4]),
        message: [match[5]],
      });
    } else if (/^\s+\S/.test(line) && diagnostics.length > 0) {
      diagnostics.at(-1)!.message.push(line.trim());
    }
  }
  return diagnostics;
};

const ARGUMENT_RE =
  /^Argument of type '(.*)' is not assignable to parameter of type '(.*)'\.$/;

const OVERLOAD_RE =
  /^(?:No overload matches this call|The last overload gave the following error)\.$/;

const takes = (wrap: Wrap, expected: string): string => {
  switch (wrap.binding) {
    case '.':
      return `\`.${wrap.name}\` takes \`${expected}\``;
    case '?':
      return `\`?${wrap.name}\` takes a boolean`;
    case '@':
      return `\`@${wrap.name}\` takes an event listener`;
    default:
      return expected === 'string | number | bigint'
        ? `\`${wrap.name}\` takes text`
        : `\`${wrap.name}\` takes \`${expected}\``;
  }
};

/** A type without the `nothing` and `noChange` every binding takes. */
const withoutSpecial = (type: string): string =>
  type.replace(
    / \| (?:__LitSpecial|symbol)\b|\b(?:__LitSpecial|symbol) \| /g,
    ''
  );

/** What a diagnostic in a wrapped binding says, in the binding's terms. */
export const bindingMessage = (
  wrap: Wrap,
  diagnostic: TscDiagnostic
): string => {
  if (diagnostic.code === 2769) {
    // A property's call has a deep overload first: the last one's error is
    // the one the property's own type gives.
    const message = diagnostic.message.filter(
      (line) => !OVERLOAD_RE.test(line)
    );
    const code = ARGUMENT_RE.test(message[0] ?? '') ? 2345 : 2322;
    return bindingMessage(wrap, {...diagnostic, code, message});
  }
  const [first, ...rest] = diagnostic.message;
  const argument = diagnostic.code === 2345 && ARGUMENT_RE.exec(first);
  if (!argument) return `\`${wrap.name}\`: ${diagnostic.message.join(' ')}`;
  const expected = brief(withoutSpecial(argument[2]));
  return `${takes(wrap, expected)}, ${butThis(wrap, argument[1], rest.at(-1))}`;
};

/** The members of a union, split where `|` isn't inside brackets or quotes. */
const unionMembers = (type: string): string[] => {
  const members: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < type.length; i++) {
    const c = type[i];
    if (quote) {
      if (c === quote && type[i - 1] !== '\\') quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if ('([{<'.includes(c)) depth++;
    else if (')]}>'.includes(c)) depth--;
    else if (c === '|' && depth === 0) {
      members.push(type.slice(start, i).trim());
      start = i + 1;
    }
  }
  return [...members, type.slice(start).trim()];
};

/** A long union cut to its first three members: `"a" | "b" | "c" | …`. */
const brief = (type: string): string => {
  if (type.length <= 80) return type;
  const members = unionMembers(type);
  return members.length > 3 ? `${members.slice(0, 3).join(' | ')} | …` : type;
};

/** The one value tsc found the binding can't take, when it is an empty one. */
const EMPTY_VALUE_RE = /^Type '(undefined|null|"")' is not assignable to type /;

/**
 * The second half of a message: what the value is, or, when tsc names an
 * empty value as the one that doesn't fit, that it may be that value.
 */
const butThis = (wrap: Wrap, actual: string, detail?: string): string => {
  if (wrap.binding === '@') {
    return `but this is \`${actual}\`.${detail ? ` ${withoutSpecial(detail)}` : ''}`;
  }
  const empty = detail && EMPTY_VALUE_RE.exec(detail)?.[1];
  return empty && empty !== actual
    ? `but this may be \`${empty}\`.`
    : `but this is \`${brief(actual)}\`.`;
};
