/**
 * The language server's view of a workspace: the docs of every package's
 * components, read from source and kept current from the editor's buffers,
 * with each package's dependency manifests behind them.
 *
 * Components come from scripts, and from the scripts of HTML and Astro pages,
 * which often define the element they render.
 *
 * Sources come first, so a component is documented as it is written now, not
 * as a manifest last described it. Every package's sources share one index,
 * so a component inherits from a base class in another workspace package.
 */

import {readFile, readdir} from 'node:fs/promises';
import {relative} from 'node:path';
import type {ComponentDocs} from '../../types/component-docs.js';
import {
  type ImportResolver,
  indexModule,
} from '../component-docs/index-module.js';
import {
  type ComponentDocsIndex,
  createComponentDocsIndex,
  nodeDocsFs,
} from '../component-docs/load.js';
import {realDir} from '../component-docs/manifest-file.js';
import {createNodeResolver} from '../component-docs/node-resolver.js';
import {
  type ConfigProblem,
  type ResolvedLanguageServerConfig,
  configForFile,
  loadLanguageServerConfig,
} from './load-config.js';
import {createPackageAncestors} from '../component-docs/package-ancestors.js';
import {normalizePath} from '../component-docs/paths.js';
import {indexDirs, isScannedScript} from '../component-docs/scan.js';
import {dependencyTags} from './dependency-tags.js';
import {
  type SourceDocsIndex,
  createSourceDocsIndex,
} from '../component-docs/source-index.js';
import {isScriptPage, scriptView} from './page-scripts.js';
import {
  type WorkspacePackage,
  findWorkspace,
  packageOf,
} from './workspace-packages.js';
import {
  joinIndexes,
  localManifests,
  remoteManifests,
} from './package-manifests.js';

export interface WorkspaceOptions {
  /** Loads a package's settings; `loadLanguageServerConfig` by default. */
  loadConfig?: (dir: string) => Promise<ResolvedLanguageServerConfig>;
  /**
   * Whether a package with a Vite config resolves imports through a Vite
   * server, so its aliases apply. On by default.
   */
  viteResolution?: boolean;
}

export interface Workspace {
  root: string;
  packages: readonly WorkspacePackage[];
  /** How many files the first read took in. */
  files: number;
  /** The docs of `tagName` as `file` sees them: sources, then its package's manifests. */
  get(file: string, tagName: string): Promise<ComponentDocs | null>;
  /** The tags of every component read from source. */
  sourceTags(): string[];
  /**
   * The class that declares `tagName` in source, then the classes and mixins
   * it inherits from in source, nearest first; empty for a component known
   * only from a manifest.
   */
  declarationsOf(tagName: string): {file: string; name: string}[];
  /**
   * The files whose markup can use a component: every script read from
   * source, the HTML files at each package's root, and the HTML, Astro and
   * MDX files in its read folders.
   */
  markupFiles(): Promise<string[]>;
  /** The tags `file` can use: from source, then its package's manifests. */
  tags(file: string): Promise<string[]>;
  /**
   * Where `specifier` imported from `importer` leads, through its package's
   * resolver (and Vite's aliases): a file, or `{external}` for a package.
   */
  resolveImport(
    specifier: string,
    importer: string
  ): Promise<{file: string} | {external: string} | undefined>;
  /**
   * Reads `file` again from `code`, an editor buffer or the file on disk.
   * Ignored unless the file is a script in a package's read folders, or a
   * page whose scripts the workspace reads, as `markupFiles` lists them.
   */
  update(file: string, code: string): Promise<void>;
  /** Forgets a deleted file. */
  remove(file: string): void;
  /** The package that holds `file`, however the editor reached it. */
  packageOf(file: string): WorkspacePackage | undefined;
  /** The settings for `file`: its package's, with the overrides that match it. */
  configOf(file: string): ResolvedLanguageServerConfig | undefined;
  /** Every package's settings problems. */
  problems(): ConfigProblem[];
  /** The config files whose change means the workspace should be read again. */
  watched(): string[];
  /** Stops the Vite servers some packages resolve with. */
  close(): Promise<void>;
}

/** One package, read with its own settings and resolver. */
interface PackageState {
  pkg: WorkspacePackage;
  config: ResolvedLanguageServerConfig;
  resolver: ImportResolver;
  close?: () => Promise<void>;
  /** Its read folders, real and with a trailing `/`. */
  folders: string[];
}

/**
 * A package's settings and resolver: through its Vite config when it has one
 * (unless `viteResolution` is off), so its aliases apply, else Node's. A Vite
 * server that fails to start is a settings problem; Node's resolution stands
 * in.
 */
const preparePackage = async (
  pkg: WorkspacePackage,
  options: WorkspaceOptions
): Promise<PackageState> => {
  const config = await (options.loadConfig ?? loadLanguageServerConfig)(
    pkg.dir
  );
  const folders = config.scan.map((dir) => `${realDir(`${pkg.dir}/${dir}`)}/`);
  const viteFile = config.viteConfigFile;
  if (viteFile && options.viteResolution !== false) {
    try {
      const {createViteResolver} =
        await import('../component-docs/vite-resolver.js');
      const vite = await createViteResolver(pkg.dir, viteFile);
      if (vite) return {pkg, config, folders, ...vite};
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      config.problems.push({
        file: viteFile,
        message: `Couldn't resolve through it, so Node's resolution is used: ${message}`,
      });
    }
  }
  return {pkg, config, folders, resolver: createNodeResolver()};
};

/**
 * Reads the workspace `from` (a file or folder) belongs to. Undefined outside
 * any package.
 */
export const createWorkspace = async (
  from: string,
  options: WorkspaceOptions = {}
): Promise<Workspace | undefined> => {
  const layout = await findWorkspace(from);
  if (!layout) return undefined;
  const fs = await nodeDocsFs();
  const root = realDir(layout.root);
  // Where a component was read, as its hover names it: relative to the
  // workspace root, the folder the editor opened, so a monorepo shows
  // `packages/ui/src/x-button.ts`. A file outside it keeps its full path.
  const sources = createSourceDocsIndex(
    (id) =>
      id.startsWith(`${root}/`) ? normalizePath(relative(root, id)) : id,
    createPackageAncestors(fs)
  );
  const states: PackageState[] = [];
  let files = 0;
  for (const pkg of layout.packages) {
    const state = await preparePackage(
      {...pkg, dir: realDir(pkg.dir)},
      options
    );
    states.push(state);
    files += await indexDirs(
      state.resolver,
      sources,
      state.pkg.dir,
      state.config.scan
    );
    files += await indexPages(state, sources);
  }
  return createWorkspaceView({
    root,
    states,
    files,
    sources,
    manifests: (pkg) => {
      const state = states.find((s) => s.pkg.dir === pkg.dir);
      const {manifests = [], problems = [], file} = state?.config ?? {};
      return joinIndexes(
        createComponentDocsIndex({
          root: () => pkg.dir,
          fs: () => fs,
          extra: () => localManifests(pkg.dir, manifests),
        }),
        remoteManifests(manifests, problems, file ?? pkg.dir)
      );
    },
  });
};

const PAGE_RE = /\.(?:html|astro|mdx)$/;

/**
 * The pages a package's components can be used in: HTML files in its own
 * folder, such as its `index.html`, and HTML, Astro and MDX files in its read
 * folders.
 */
const pagesIn = async (state: PackageState): Promise<string[]> => {
  const list = (dir: string, recursive: boolean) =>
    readdir(dir, {recursive}).catch(() => [] as string[]);
  const top = (await list(state.pkg.dir, false))
    .filter((name) => name.endsWith('.html'))
    .map((name) => `${state.pkg.dir}/${name}`);
  const nested = await Promise.all(
    state.folders.map(async (folder) =>
      (await list(folder, true))
        .filter((name) => PAGE_RE.test(name) && !name.includes('node_modules'))
        .map((name) => normalizePath(`${folder}${name}`))
    )
  );
  return [...new Set([...top, ...nested.flat()])];
};

/**
 * Reads the components a package's HTML and Astro pages define in their own
 * scripts. Returns how many pages it read.
 */
const indexPages = async (
  state: PackageState,
  sources: SourceDocsIndex
): Promise<number> => {
  let files = 0;
  for (const page of await pagesIn(state)) {
    if (!isScriptPage(page)) continue;
    const code = await readFile(page, 'utf8').catch(() => undefined);
    if (code === undefined) continue;
    files++;
    await indexModule(state.resolver, sources, scriptView(code, page), page);
  }
  return files;
};

/**
 * Whether a package reads `id`: a script in a read folder, or a page whose
 * scripts can define components there or, for HTML, at the package's root,
 * as `pagesIn` lists them.
 */
const reads = (state: PackageState, id: string, inFolders: boolean) => {
  if (id.includes('/node_modules/')) return false;
  if (isScannedScript(id)) return inFolders;
  if (!isScriptPage(id)) return false;
  const atRoot = id.slice(0, id.lastIndexOf('/')) === state.pkg.dir;
  return inFolders || (atRoot && id.endsWith('.html'));
};

const createWorkspaceView = (parts: {
  root: string;
  states: PackageState[];
  files: number;
  sources: SourceDocsIndex;
  manifests: (pkg: WorkspacePackage) => ComponentDocsIndex;
}): Workspace => {
  const {sources, states} = parts;
  const packages = states.map((state) => state.pkg);
  // A file as the workspace knows it: its folder with symlinks resolved, as
  // the packages' folders are, so a project opened through a link (macOS's
  // /tmp is one) still finds its package. The file itself may not exist yet.
  const realDirs = new Map<string, string>();
  const real = (file: string): string => {
    const id = normalizePath(file);
    const slash = id.lastIndexOf('/');
    const dir = id.slice(0, slash);
    let resolved = realDirs.get(dir);
    if (resolved === undefined) {
      resolved = realDir(dir);
      realDirs.set(dir, resolved);
    }
    return `${resolved}${id.slice(slash)}`;
  };
  // Read once per package: the dependencies' entry modules don't change
  // while the workspace is open.
  const dependencyTagsByPackage = new Map<string, string[]>();
  const dependencyTagsOf = (pkg: WorkspacePackage): string[] => {
    let tags = dependencyTagsByPackage.get(pkg.dir);
    if (!tags) {
      tags = dependencyTags(pkg.dir);
      dependencyTagsByPackage.set(pkg.dir, tags);
    }
    return tags;
  };
  const manifestsByPackage = new Map<string, ComponentDocsIndex>();
  const manifestsOf = (pkg: WorkspacePackage): ComponentDocsIndex => {
    let index = manifestsByPackage.get(pkg.dir);
    if (!index) {
      index = parts.manifests(pkg);
      manifestsByPackage.set(pkg.dir, index);
    }
    return index;
  };
  const stateOf = (id: string): PackageState | undefined => {
    const pkg = packageOf(packages, id);
    return states.find((state) => state.pkg === pkg);
  };
  /** The id and package of a file a package reads, else undefined. */
  const read = (file: string) => {
    const id = real(file);
    const state = stateOf(id);
    const inFolders = states.some((s) =>
      s.folders.some((folder) => id.startsWith(folder))
    );
    return state && reads(state, id, inFolders) ? {id, state} : undefined;
  };
  const sourceTags = (): string[] =>
    sources
      .modules()
      .flatMap(({module}) => module.classes.flatMap((cls) => cls.tagName ?? []))
      .sort();
  const declarationsOf = (tagName: string) => {
    for (const indexed of sources.modules()) {
      const cls = indexed.module.classes.find((c) => c.tagName === tagName);
      if (!cls) continue;
      const ancestors = indexed
        .ancestorsOf(cls)
        .filter((ancestor) => ancestor.fromPackage === undefined)
        .map((ancestor) => ({file: ancestor.id, name: ancestor.name}));
      return [{file: indexed.id, name: cls.name}, ...ancestors];
    }
    return [];
  };
  return {
    root: parts.root,
    packages,
    files: parts.files,
    async get(file, tagName) {
      const fromSource = sources.get(tagName);
      if (fromSource) return fromSource;
      const pkg = packageOf(packages, real(file));
      return pkg ? manifestsOf(pkg).get(tagName) : null;
    },
    sourceTags,
    declarationsOf,
    async markupFiles() {
      const pages = await Promise.all(states.map(pagesIn));
      return [
        ...new Set([...sources.modules().map(({id}) => id), ...pages.flat()]),
      ];
    },
    async tags(file) {
      const pkg = packageOf(packages, real(file));
      const fromManifests = pkg ? await manifestsOf(pkg).tags() : [];
      const fromEntries = pkg ? dependencyTagsOf(pkg) : [];
      return [...new Set([...sourceTags(), ...fromManifests, ...fromEntries])];
    },
    async update(file, code) {
      const target = read(file);
      if (target) {
        const module = scriptView(code, target.id);
        await indexModule(target.state.resolver, sources, module, target.id);
      }
    },
    remove(file) {
      const target = read(file);
      if (target) sources.delete(target.id);
    },
    async resolveImport(specifier, importer) {
      const state = stateOf(real(importer));
      const resolved = await state?.resolver
        .resolve(specifier, real(importer))
        .catch(() => null);
      if (!resolved) return undefined;
      return resolved.external || resolved.id.includes('/node_modules/')
        ? {external: specifier}
        : {file: resolved.id};
    },
    packageOf: (file) => packageOf(packages, real(file)),
    configOf(file) {
      const id = real(file);
      const state = stateOf(id);
      return state && configForFile(state.config, relative(state.pkg.dir, id));
    },
    problems: () => states.flatMap((state) => state.config.problems),
    watched: () => [
      ...new Set(states.flatMap((state) => state.config.watched)),
    ],
    async close() {
      await Promise.all(
        states.flatMap((state) => (state.close ? [state.close()] : []))
      );
    },
  };
};
