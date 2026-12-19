/**
 * Runs the binding type check (`type-check.ts`) over a package: writes the
 * shadow copies of its scripts under `node_modules/.cache/lit-check`, runs
 * the package's own `tsc` on them with a tsconfig extending the package's,
 * and maps what it reports back to the sources.
 *
 * The generated tsconfig lists the package's folder and the cache in
 * `rootDirs`, so a copy's relative imports resolve to the real modules next
 * to the source. Errors `tsc` reports in a source itself are left out of a
 * copy's, so only what the wrapping found is reported.
 */

import {spawn} from 'node:child_process';
import {realpathSync, statSync} from 'node:fs';
import {mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import process from 'node:process';
import {eventTypeOf} from './features.js';
import {DOM_EVENT_TYPES} from './dom-events.js';
import {kindOfFile} from './navigation.js';
import {suppressionsOf} from './suppressions.js';
import {packageOf} from './workspace-packages.js';
import {projectFor} from './tsconfig-project.js';
import {
  PRELUDE,
  type Shadow,
  type TscDiagnostic,
  bindingMessage,
  isInserted,
  parseTscOutput,
  shadowSource,
  toSource,
  wrapAt,
} from './type-check.js';
import type {Severity} from './config.js';
import type {Workspace} from './workspace.js';

export interface BindingTypeProblem {
  file: string;
  /** The binding's expression, as offsets into the source. */
  start: number;
  end: number;
  /** 1-based. */
  line: number;
  column: number;
  message: string;
  /** The `binding-type` severity for its file, overrides applied. */
  severity: Exclude<Severity, 'off'>;
}

export interface BindingTypeCheck {
  problems: BindingTypeProblem[];
  /** How many scripts had a binding to check. */
  checked: number;
  /** What `tsc` said that isn't about a file, such as a broken tsconfig. */
  notes: string[];
  /**
   * Custom elements bound to that `HTMLElementTagNameMap` doesn't have, so
   * their properties weren't checked.
   */
  unmapped: string[];
}

const CACHE = path.join('node_modules', '.cache');

export interface CheckOptions {
  /**
   * The tsconfig. By default `tsconfig.json` in the package, or, when that
   * only lists references, the referenced config that includes the scripts.
   */
  project?: string;
  /** Check these scripts only; every one of the package's by default. */
  only?: readonly string[];
  /** The folder under `node_modules/.cache` the copies go in. */
  cache?: string;
}

const SCRIPT_RE = /\.[cm]?[jt]sx?$/;

const offsetAt = (text: string, line: number, column: number): number => {
  let offset = 0;
  for (let i = 1; i < line; i++) offset = text.indexOf('\n', offset) + 1;
  return offset + column - 1;
};

const positionAt = (text: string, offset: number) => {
  const before = text.slice(0, offset).split('\n');
  return {line: before.length, column: before.at(-1)!.length + 1};
};

/** The `tsc` the package installs; TypeScript 5 and 7 both start from `bin/tsc`. */
const tscOf = (root: string): string => {
  const require = createRequire(path.join(root, 'package.json'));
  const manifest = require.resolve('typescript/package.json');
  const {bin} = require(manifest) as {bin: {tsc: string}};
  return path.resolve(path.dirname(manifest), bin.tsc);
};

const runTsc = (root: string, project: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [tscOf(root), '-p', project, '--pretty', 'false'],
      // tsc names files relative to the working directory it reads from
      // PWD, which a spawn otherwise leaves at the parent's.
      {cwd: root, env: {...process.env, PWD: root}}
    );
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk));
    child.on('error', reject);
    child.on('close', () => resolve(output));
  });

interface Copy {
  source: string;
  severity: Exclude<Severity, 'off'>;
  code: string;
  shadow: Shadow;
  /** Whether a `lit-ignore` comment silences a problem at an offset. */
  suppressed: (problem: {rule: 'binding-type'; start: number}) => boolean;
}

/** The package's scripts the workspace reads components and markup from. */
/**
 * The package's scripts: every one under its read folders, whether it
 * defines a component or only renders templates, and the components the
 * workspace read elsewhere in the package.
 */
const scriptsOf = async (
  workspace: Workspace,
  root: string
): Promise<string[]> => {
  const scan = workspace.configOf(path.join(root, 'package.json'))?.scan ?? [
    'src',
  ];
  const listed = await Promise.all(
    scan.map(async (folder) => {
      const dir = path.resolve(root, folder);
      const names = await readdir(dir, {recursive: true}).catch(() => []);
      return names.map((name) => path.join(dir, String(name)));
    })
  );
  const read = await workspace.markupFiles();
  return [
    ...new Set(
      [...listed.flat(), ...read].filter(
        (file) =>
          !path.relative(root, file).startsWith('..') &&
          // A nested package's scripts are its own to check.
          (packageOf(workspace.packages, file)?.dir ?? root) === root &&
          SCRIPT_RE.test(file) &&
          !/\.d\.[cm]?ts$/.test(file) &&
          !file.includes(`${path.sep}node_modules${path.sep}`) &&
          // An editor's unsaved new file is read, but tsc can't open it; a
          // folder can have a script's name, as Vitest's screenshots do.
          statSync(file, {throwIfNoEntry: false})?.isFile()
      )
    ),
  ];
};

/**
 * A docs type that names an event, `CustomEvent<{id: string}>` or
 * `MouseEvent`; anything else a manifest writes there, such as the shape of
 * the detail alone, can't type a listener.
 */
const asEventType = (type: string | undefined): string | undefined =>
  type && /^[A-Z]\w*Event\b/.test(type.trim()) ? type : undefined;

/** The shadow copies of the scripts that have bindings. */
const shadowCopies = async (
  workspace: Workspace,
  scripts: string[]
): Promise<Copy[]> => {
  const copies: Copy[] = [];
  for (const source of scripts) {
    const severity =
      workspace.configOf(source)?.diagnostics['binding-type'] ?? 'error';
    if (severity === 'off') continue;
    const code = await readFile(source, 'utf8');
    const kind = kindOfFile(source);
    const templateTags = workspace.configOf(source)?.templateTags;
    const shadow = await shadowSource(
      {file: source, code, kind, templateTags},
      {
        // The component's own event first, so its `change` isn't the DOM's,
        // even when its docs give it no type; the DOM's own events are left
        // to HTMLElementEventMap.
        eventType: async (tag, name) => {
          const own = (await workspace.get(source, tag))?.events.find(
            (entry) => entry.name === name
          );
          if (own) return asEventType(own.type) ?? 'any';
          return name in DOM_EVENT_TYPES
            ? undefined
            : asEventType(await eventTypeOf(workspace, source, tag, name));
        },
        propertyOf: async (tag, name) =>
          (await workspace.get(source, tag))?.attributes.find(
            (entry) => entry.name === name
          )?.counterpart,
      }
    );
    const suppressed = suppressionsOf(code, kind, templateTags);
    if (shadow) copies.push({source, severity, code, shadow, suppressed});
  }
  return copies;
};

/** The file asking `tsc` which used tags `HTMLElementTagNameMap` has. */
const TAGS_FILE = 'lit-check-tags.ts';

/** The custom elements the copies bind to, in `TAGS_FILE`'s line order. */
const usedTags = (copies: Copy[]): string[] =>
  [
    ...new Set(
      copies.flatMap(({shadow}) =>
        shadow.wraps.map((wrap) => wrap.tag.toLowerCase())
      )
    ),
  ]
    .filter((tag) => tag.includes('-'))
    .sort();

/**
 * One line a tag, after `export {};`: an error on line 2 + n is tag n.
 * Exported, so `noUnusedLocals` has nothing to say about them.
 */
const tagsFileText = (tags: string[]): string =>
  [
    'export {};',
    ...tags.map(
      (tag, i) =>
        `export const _${i}: keyof HTMLElementTagNameMap = ${JSON.stringify(tag)};`
    ),
    '',
  ].join('\n');

const writeCopies = async (
  cache: string,
  root: string,
  project: string,
  scripts: string[],
  copies: Copy[]
): Promise<string> => {
  await rm(cache, {recursive: true, force: true});
  // `files` here drops the project's `include`, so the scripts are listed
  // too: their own errors are told apart from the copies', and every
  // `HTMLElementTagNameMap` entry is read.
  const files = [
    'lit-check.d.ts',
    TAGS_FILE,
    ...scripts.map((script) => path.relative(cache, script)),
  ];
  for (const {source, shadow} of copies) {
    const relative = path.relative(root, source);
    await mkdir(path.dirname(path.join(cache, relative)), {recursive: true});
    await writeFile(path.join(cache, relative), shadow.text);
    files.push(relative);
  }
  await writeFile(path.join(cache, 'lit-check.d.ts'), PRELUDE);
  await writeFile(path.join(cache, TAGS_FILE), tagsFileText(usedTags(copies)));
  const tsconfig = {
    extends: path.relative(cache, project),
    compilerOptions: {
      rootDirs: [path.relative(cache, root), '.'],
      // The copies sit in the package's node_modules, outside a `rootDir`
      // such as `src`; the package's folder holds both.
      rootDir: path.relative(cache, root),
      noEmit: true,
      incremental: false,
      composite: false,
    },
    files,
  };
  const config = path.join(cache, 'tsconfig.json');
  await writeFile(config, JSON.stringify(tsconfig, null, 2));
  return config;
};

const keyOf = (file: string, offset: number, code: number) =>
  `${file}:${offset}:${code}`;

/** The binding problems in what `tsc` reported, at their place in the sources. */
const problemsIn = (
  cache: string,
  root: string,
  copies: Copy[],
  diagnostics: TscDiagnostic[]
): BindingTypeProblem[] => {
  const bySource = new Map(copies.map((copy) => [copy.source, copy]));
  const byCopy = new Map(
    copies.map((copy) => [
      path.join(cache, path.relative(root, copy.source)),
      copy,
    ])
  );
  const inSources = new Set<string>();
  for (const d of diagnostics) {
    const copy = bySource.get(path.resolve(root, d.file));
    if (!copy) continue;
    const offset = offsetAt(copy.code, d.line, d.column);
    inSources.add(keyOf(copy.source, offset, d.code));
  }
  const problems: BindingTypeProblem[] = [];
  for (const d of diagnostics) {
    const copy = byCopy.get(path.resolve(root, d.file));
    if (!copy) continue;
    const {shadow, source, code, severity} = copy;
    const inCopy = offsetAt(shadow.text, d.line, d.column);
    // An error in the inserted call, such as a name the docs' event type
    // uses that the file doesn't import, is the wrapping's, not the code's.
    if (isInserted(shadow.insertions, inCopy)) continue;
    const offset = toSource(shadow.insertions, inCopy);
    const wrap = wrapAt(shadow.wraps, offset);
    if (!wrap || inSources.has(keyOf(source, offset, d.code))) continue;
    if (copy.suppressed({rule: 'binding-type', start: wrap.start})) continue;
    problems.push({
      file: source,
      start: wrap.start,
      end: wrap.end,
      ...positionAt(code, offset),
      message: bindingMessage(wrap, d),
      severity,
    });
  }
  return problems;
};

/**
 * Checks the bindings of the package at `root` with its own TypeScript.
 * `project` is its tsconfig, `tsconfig.json` by default.
 */
export const checkBindingTypes = async (
  workspace: Workspace,
  dir: string,
  options: CheckOptions = {}
): Promise<BindingTypeCheck> => {
  // The workspace names files by their real path (`/private/tmp` on macOS).
  const root = realpathSync(dir);
  const cache = path.join(root, CACHE, options.cache ?? 'lit-check');
  const scripts = await scriptsOf(workspace, root);
  const project = options.project ?? projectFor(root, scripts);
  const only = options.only?.map((file) => realpathSync(file));
  const copies = await shadowCopies(
    workspace,
    only ? scripts.filter((script) => only.includes(script)) : scripts
  );
  if (copies.length === 0) {
    return {problems: [], checked: 0, notes: [], unmapped: []};
  }
  const config = await writeCopies(cache, root, project, scripts, copies);
  const output = await runTsc(root, config);
  const notes = output
    .split(/\r?\n/)
    .filter((line) => /^error TS\d+:/.test(line));
  const diagnostics = parseTscOutput(output);
  const tags = usedTags(copies);
  const tagsFile = path.join(cache, TAGS_FILE);
  return {
    problems: problemsIn(cache, root, copies, diagnostics),
    checked: copies.length,
    notes,
    unmapped: diagnostics
      .filter((d) => path.resolve(root, d.file) === tagsFile)
      .map((d) => tags[d.line - 2]),
  };
};
