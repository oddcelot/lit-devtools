/**
 * Globs over `/`-separated relative paths: `**` any folders, `*` and `?`
 * within one name, `{a,b}` either. No dependency has them, and Node's
 * `path.matchesGlob` needs Node 22.
 */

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

const compiled = new Map<string, RegExp>();

/** Whether a glob matches a `/`-separated relative path. */
export const matchesGlob = (glob: string, file: string): boolean => {
  let re = compiled.get(glob);
  if (!re) {
    re = new RegExp(`^${globSource(glob)}$`);
    compiled.set(glob, re);
  }
  return re.test(file);
};
