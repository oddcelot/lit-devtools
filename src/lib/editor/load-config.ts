/**
 * Loads a package's language server settings, in the order the user expects
 * to win: `litPlugin({languageServer})` in its Vite config, else
 * `languageServer` in its `lit-devtools.config.ts`, else defaults. The two
 * are never merged key by key; a config file that the Vite config overrides
 * is reported, so nobody wonders why their edits there do nothing.
 *
 * Vite is loaded only when the package has a Vite config. A mistake in the
 * settings is reported as a problem against its file, never thrown.
 */

import {existsSync, readFileSync} from 'node:fs';
import {basename, join, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {findViteConfig} from '../component-docs/vite-config.js';
import type {LitPluginOptions} from '../options.js';
import {
  DEFAULT_SEVERITIES,
  DIAGNOSTIC_RULES,
  type DiagnosticRule,
  type DiagnosticsOverride,
  type LanguageServerConfig,
  SEVERITIES,
  type Severity,
} from './config.js';

const CONFIG_FILES = [
  'lit-devtools.config.ts',
  'lit-devtools.config.mts',
  'lit-devtools.config.js',
  'lit-devtools.config.mjs',
  'lit-devtools.config.json',
];

const LIST_KEYS = [
  'scan',
  'manifests',
  'ignoreTags',
  'ignoreAttributes',
  'entries',
  'templateTags',
  'cssTemplateTags',
] as const;

export interface ConfigProblem {
  file: string;
  message: string;
}

export interface ResolvedLanguageServerConfig {
  scan: string[];
  manifests: string[];
  ignoreTags: string[];
  ignoreAttributes: string[];
  diagnostics: Record<DiagnosticRule, Severity>;
  /** Severities for some files; `configForFile` applies them. */
  overrides: DiagnosticsOverride[];
  entries: string[];
  templateTags: string[];
  cssTemplateTags: string[];
  checkOnSave: boolean;
  /** Where the settings came from. */
  source: 'vite' | 'file' | 'default';
  file?: string;
  /** The package's Vite config, whose resolution then wins too. */
  viteConfigFile?: string;
  /** Every file whose change should reload these settings. */
  watched: string[];
  problems: ConfigProblem[];
}

export interface LoadConfigDeps {
  /** Reads `litPlugin()`'s options from a Vite config; loads Vite. */
  readViteOptions?: (
    root: string,
    configFile: string
  ) => Promise<LitPluginOptions | undefined>;
}

const defaultReadViteOptions = async (
  root: string,
  configFile: string
): Promise<LitPluginOptions | undefined> =>
  (await import('../component-docs/vite-resolver.js')).readLitPluginOptions(
    root,
    configFile
  );

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A `lit-devtools.config.*` file's default export. */
const importConfigFile = async (file: string): Promise<unknown> => {
  if (file.endsWith('.json')) return JSON.parse(readFileSync(file, 'utf8'));
  // A query per load, so an edited file is imported again, not from cache.
  const url = `${pathToFileURL(file).href}?t=${Date.now()}`;
  return ((await import(url)) as {default?: unknown}).default;
};

/** The settings' mistakes, against `file`. */
const validate = (raw: unknown, file: string): ConfigProblem[] => {
  if (raw === undefined) return [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return [{file, message: '`languageServer` should be an object.'}];
  }
  const known = new Set<string>([
    ...LIST_KEYS,
    'diagnostics',
    'overrides',
    'checkOnSave',
  ]);
  const problems: ConfigProblem[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (!known.has(key)) {
      problems.push({file, message: `Unknown setting \`${key}\`.`});
    } else if (key === 'diagnostics') {
      problems.push(...validateDiagnostics(value, file));
    } else if (key === 'overrides') {
      problems.push(...validateOverrides(value, file));
    } else if (key === 'checkOnSave') {
      if (typeof value !== 'boolean') {
        problems.push({
          file,
          message: '`checkOnSave` should be true or false.',
        });
      }
    } else if (
      !Array.isArray(value) ||
      value.some((item) => typeof item !== 'string')
    ) {
      problems.push({file, message: `\`${key}\` should be a list of strings.`});
    }
  }
  return problems;
};

const validateDiagnostics = (value: unknown, file: string): ConfigProblem[] => {
  if (typeof value !== 'object' || value === null) {
    return [{file, message: '`diagnostics` should be an object.'}];
  }
  const rules = new Set<string>(DIAGNOSTIC_RULES);
  const severities = new Set<string>(SEVERITIES);
  return Object.entries(value).flatMap(([rule, severity]) => {
    if (!rules.has(rule)) {
      return [{file, message: `Unknown diagnostic \`${rule}\`.`}];
    }
    if (typeof severity !== 'string' || !severities.has(severity)) {
      const allowed = SEVERITIES.join(', ');
      return [{file, message: `\`${rule}\` should be one of ${allowed}.`}];
    }
    return [];
  });
};

const isOverride = (
  value: unknown
): value is {files: unknown; diagnostics: unknown} =>
  typeof value === 'object' &&
  value !== null &&
  'files' in value &&
  'diagnostics' in value;

const validateOverrides = (value: unknown, file: string): ConfigProblem[] => {
  if (!Array.isArray(value)) {
    return [{file, message: '`overrides` should be a list.'}];
  }
  return value.flatMap((override, i): ConfigProblem[] => {
    if (!isOverride(override)) {
      const message = `\`overrides[${i}]\` should be an object with \`files\` and \`diagnostics\`.`;
      return [{file, message}];
    }
    if (!isStringList(override.files)) {
      const message = `\`overrides[${i}].files\` should be a list of strings.`;
      return [{file, message}];
    }
    return validateDiagnostics(override.diagnostics, file);
  });
};

type ListKey = (typeof LIST_KEYS)[number];

const LIST_DEFAULTS: Record<Exclude<ListKey, 'scan'>, string[]> = {
  manifests: [],
  ignoreTags: [],
  ignoreAttributes: [],
  entries: [],
  templateTags: ['html', 'svg'],
  cssTemplateTags: ['css'],
};

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** The valid severities in `raw`. */
const validSeverities = (
  raw: unknown
): Partial<Record<DiagnosticRule, Severity>> =>
  Object.fromEntries(
    Object.entries(typeof raw === 'object' && raw !== null ? raw : {}).filter(
      ([rule, severity]) =>
        rule in DEFAULT_SEVERITIES && SEVERITIES.includes(severity)
    )
  );

/** The valid overrides, each with only its valid severities. */
const validOverrides = (raw: unknown): DiagnosticsOverride[] =>
  (Array.isArray(raw) ? raw : []).flatMap((override: unknown) =>
    isOverride(override) && isStringList(override.files)
      ? [
          {
            files: override.files,
            diagnostics: validSeverities(override.diagnostics),
          },
        ]
      : []
  );

const GLOB_TOKEN_RE = /\*\*\/|\*\*|\*|\?|\{([^}]*)\}|[.+^$()|[\]\\]/g;

const globSource = (glob: string): string =>
  glob.replace(GLOB_TOKEN_RE, (token, alternatives?: string) => {
    if (alternatives !== undefined) {
      return `(?:${alternatives.split(',').map(globSource).join('|')})`;
    }
    switch (token) {
      case '**/':
        return '(?:.*/)?';
      case '**':
        return '.*';
      case '*':
        return '[^/]*';
      case '?':
        return '[^/]';
      default:
        return `\\${token}`;
    }
  });

const globs = new Map<string, RegExp>();

/** Whether a glob matches a `/`-separated path relative to the package. */
const matchesGlob = (glob: string, file: string): boolean => {
  let re = globs.get(glob);
  if (!re) {
    re = new RegExp(`^${globSource(glob)}$`);
    globs.set(glob, re);
  }
  return re.test(file);
};

/**
 * The settings for one file of the package, at `file` relative to it:
 * `diagnostics` with each override that matches it laid over, in order.
 */
export const configForFile = (
  config: ResolvedLanguageServerConfig,
  file: string
): ResolvedLanguageServerConfig => {
  const path = file.split(sep).join('/');
  const matching = config.overrides.filter((override) =>
    override.files.some((glob) => matchesGlob(glob, path))
  );
  if (matching.length === 0) return config;
  return {
    ...config,
    diagnostics: Object.assign(
      {...config.diagnostics},
      ...matching.map((override) => override.diagnostics)
    ),
  };
};

/** The settings with every key filled, keeping only what validated. */
const resolve = (
  raw: LanguageServerConfig | undefined,
  manifestScan: string[] | undefined
): Pick<
  ResolvedLanguageServerConfig,
  ListKey | 'diagnostics' | 'overrides' | 'checkOnSave'
> => {
  const lists = Object.fromEntries(
    Object.entries(LIST_DEFAULTS).map(([key, fallback]) => {
      const value = raw?.[key as ListKey];
      return [key, isStringList(value) ? value : fallback];
    })
  ) as Record<Exclude<ListKey, 'scan'>, string[]>;
  const scan = isStringList(raw?.scan) ? raw.scan : manifestScan;
  return {
    ...lists,
    scan: scan ?? ['src'],
    diagnostics: {...DEFAULT_SEVERITIES, ...validSeverities(raw?.diagnostics)},
    overrides: validOverrides(raw?.overrides),
    checkOnSave: typeof raw?.checkOnSave === 'boolean' ? raw.checkOnSave : true,
  };
};

/** The `manifest` option's `scan`, when it names folders. */
const manifestScanOf = (
  options: LitPluginOptions | undefined
): string[] | undefined => {
  const manifest = options?.manifest;
  return typeof manifest === 'object' && Array.isArray(manifest.scan)
    ? manifest.scan
    : undefined;
};

interface Source {
  raw?: LanguageServerConfig;
  source: ResolvedLanguageServerConfig['source'];
  file?: string;
  problems: ConfigProblem[];
}

const fromConfigFile = async (file: string | undefined): Promise<Source> => {
  if (file === undefined) return {source: 'default', problems: []};
  try {
    const config = await importConfigFile(file);
    const raw = (config as {languageServer?: LanguageServerConfig} | undefined)
      ?.languageServer;
    return {raw, source: 'file', file, problems: validate(raw, file)};
  } catch (error) {
    const hint = file.endsWith('ts')
      ? ' Loading a .ts config needs Node 22.18 or later; a .js or .json one works on any.'
      : '';
    return {
      source: 'default',
      problems: [{file, message: `Couldn't load: ${message(error)}.${hint}`}],
    };
  }
};

/** The settings of the package in `dir`. */
export const loadLanguageServerConfig = async (
  dir: string,
  deps: LoadConfigDeps = {}
): Promise<ResolvedLanguageServerConfig> => {
  const viteConfigFile = findViteConfig(dir);
  const configFile = CONFIG_FILES.map((name) => join(dir, name)).find((file) =>
    existsSync(file)
  );
  const problems: ConfigProblem[] = [];
  let viteOptions: LitPluginOptions | undefined;
  if (viteConfigFile) {
    try {
      viteOptions = await (deps.readViteOptions ?? defaultReadViteOptions)(
        dir,
        viteConfigFile
      );
    } catch (error) {
      problems.push({
        file: viteConfigFile,
        message: `Couldn't load: ${message(error)}`,
      });
    }
  }
  const fromVite = viteOptions?.languageServer;
  let chosen: Source;
  if (viteConfigFile && fromVite !== undefined) {
    chosen = {
      raw: fromVite,
      source: 'vite',
      file: viteConfigFile,
      problems: validate(fromVite, viteConfigFile),
    };
    if (configFile) {
      problems.push({
        file: configFile,
        message: `Ignored: ${basename(viteConfigFile)} sets \`languageServer\`, which takes precedence.`,
      });
    }
  } else {
    chosen = await fromConfigFile(configFile);
  }
  return {
    ...resolve(chosen.raw, manifestScanOf(viteOptions)),
    source: chosen.source,
    ...(chosen.file ? {file: chosen.file} : {}),
    ...(viteConfigFile ? {viteConfigFile} : {}),
    watched: [viteConfigFile, configFile].filter(
      (file): file is string => file !== undefined
    ),
    problems: [...problems, ...chosen.problems],
  };
};
