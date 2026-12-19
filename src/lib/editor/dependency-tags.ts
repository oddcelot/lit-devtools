/**
 * The elements a package's dependencies register without a Custom Elements
 * Manifest to say so, such as `<lit-virtualizer>` from
 * `@lit-labs/virtualizer`: the `customElements.define('x-y', …)` calls in
 * each such dependency's entry module. Only the tags are known; a dependency
 * with a manifest is read from that instead.
 */

import {existsSync, readFileSync, statSync} from 'node:fs';
import {dirname, join} from 'node:path';

const DEPENDENCY_FIELDS = [
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
  'devDependencies',
];

/** Entry modules larger than this are bundles, not worth reading here. */
const MAX_ENTRY_BYTES = 1_000_000;

const DEFINE_RE = /customElements\.define\(\s*['"]([a-z][\w.-]*-[\w.-]*)['"]/g;

const readJson = (path: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

const CONDITIONS = ['import', 'module', 'browser', 'default'];

/** The file an `exports` target names for an import, through conditions. */
const targetOf = (target: unknown): string | undefined => {
  if (typeof target === 'string') return target;
  if (typeof target !== 'object' || target === null) return undefined;
  const conditions = target as Record<string, unknown>;
  for (const condition of CONDITIONS) {
    const found = targetOf(conditions[condition]);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** The module `import 'name'` loads: `exports['.']`, else `module` or `main`. */
const entryOf = (json: Record<string, unknown>): string => {
  const {exports} = json;
  const root =
    typeof exports === 'object' && exports !== null && '.' in exports
      ? (exports as Record<string, unknown>)['.']
      : exports;
  const fields = [targetOf(root), json.module, json.main];
  const found = fields.find((field) => typeof field === 'string');
  return typeof found === 'string' ? found : 'index.js';
};

/** The nearest `node_modules/<name>` up from `dir`, as Node finds it. */
const dependencyDir = (dir: string, name: string): string | undefined => {
  for (let at = dir; ; at = dirname(at)) {
    const candidate = join(at, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (dirname(at) === at) return undefined;
  }
};

const hasManifest = (dir: string, json: Record<string, unknown>): boolean =>
  json.customElements !== undefined ||
  existsSync(join(dir, 'custom-elements.json'));

/** The tags one dependency's entry module registers, if it has no manifest. */
const entryTags = (dir: string): string[] => {
  const json = readJson(join(dir, 'package.json'));
  if (json === undefined || hasManifest(dir, json)) return [];
  const entry = join(dir, entryOf(json));
  try {
    if (statSync(entry).size > MAX_ENTRY_BYTES) return [];
    const code = readFileSync(entry, 'utf8');
    return [...code.matchAll(DEFINE_RE)].map((match) => match[1]);
  } catch {
    return [];
  }
};

/** The tags the dependencies of the package at `packageDir` register. */
export const dependencyTags = (packageDir: string): string[] => {
  const json = readJson(join(packageDir, 'package.json'));
  if (json === undefined) return [];
  const names = new Set(
    DEPENDENCY_FIELDS.flatMap((field) => {
      const deps = json[field];
      return typeof deps === 'object' && deps !== null ? Object.keys(deps) : [];
    })
  );
  return [...names].flatMap((name) => {
    const dir = dependencyDir(packageDir, name);
    return dir === undefined ? [] : entryTags(dir);
  });
};
