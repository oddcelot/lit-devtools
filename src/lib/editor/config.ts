/**
 * What the Lit language server can be told: where to read components, which
 * extra manifests to load, what to leave alone, and how loud each diagnostic
 * is. Set as `litPlugin({languageServer})` in a Vite config, or as
 * `languageServer` in a `lit-devtools.config.ts`; the Vite config wins.
 */

export const DIAGNOSTIC_RULES = [
  'unknown-element',
  'unknown-attribute',
  'unknown-binding',
  'invalid-value',
  'unknown-slot',
  'missing-import',
  'event-type',
  'binding-type',
  'missing-element-type',
  'unclosed-tag',
  'binding-syntax',
  'directive-binding',
  'invalid-name',
  'property-type',
  'property-visibility',
  'shadowed-member',
  'css',
] as const;

export type DiagnosticRule = (typeof DIAGNOSTIC_RULES)[number];

export const SEVERITIES = ['error', 'warning', 'info', 'hint', 'off'] as const;

export type Severity = (typeof SEVERITIES)[number];

/** Severities for the files the globs match. */
export interface DiagnosticsOverride {
  files: string[];
  diagnostics: Partial<Record<DiagnosticRule, Severity>>;
}

export interface LanguageServerConfig {
  /**
   * Folders to read components from, relative to the package. Defaults to
   * the `manifest` option's `scan`, else `src`.
   */
  scan?: string[];
  /** More manifests to read: paths relative to the package, or URLs. */
  manifests?: string[];
  /** Tags no diagnostic reports, with `*` wildcards: `['legacy-*']`. */
  ignoreTags?: string[];
  /**
   * Attributes and properties accepted on any element, with `*` wildcards. `data-*`,
   * `aria-*` and the global HTML attributes always are.
   */
  ignoreAttributes?: string[];
  /** Each rule's severity, or `off`. */
  diagnostics?: Partial<Record<DiagnosticRule, Severity>>;
  /**
   * Severities for some files only, over `diagnostics`: `[{files:
   * ['**\/*.stories.ts'], diagnostics: {'binding-type': 'off'}}]`. `files`
   * are globs relative to the package, with `**`, `*`, `?` and `{a,b}`. A
   * later override wins where two match a file.
   */
  overrides?: DiagnosticsOverride[];
  /**
   * The modules pages start from, for `missing-import`: relative to the
   * package. A Vite config's inputs are used when there is one.
   */
  entries?: string[];
  /** Tags of the templates to read; `html` and `svg` by default. */
  templateTags?: string[];
  /** Tags of the CSS templates to read; `css` by default. */
  cssTemplateTags?: string[];
  /**
   * Type-check a script's bindings with the project's TypeScript when it's
   * saved, as `lit-devtools check` does. On by default.
   */
  checkOnSave?: boolean;
}

/** What a `lit-devtools.config.ts` exports by default. */
export interface LitDevtoolsConfig {
  languageServer?: LanguageServerConfig;
}

export const DEFAULT_SEVERITIES: Readonly<Record<DiagnosticRule, Severity>> = {
  'unknown-element': 'warning',
  'unknown-attribute': 'warning',
  'unknown-binding': 'warning',
  'invalid-value': 'warning',
  'unknown-slot': 'warning',
  'missing-import': 'off',
  'event-type': 'error',
  'binding-type': 'error',
  'missing-element-type': 'warning',
  'unclosed-tag': 'warning',
  'binding-syntax': 'error',
  'directive-binding': 'error',
  'invalid-name': 'error',
  'property-type': 'warning',
  'property-visibility': 'off',
  'shadowed-member': 'error',
  css: 'warning',
};
