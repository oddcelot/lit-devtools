/// <reference types="node" />
import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {afterAll, beforeAll, describe, expect, test} from 'vite-plus/test';
import {
  bindingMessage,
  parseTscOutput,
  shadowSource,
  toSource,
  wrapAt,
} from '../../lib/editor/type-check.js';
import {checkBindingTypes} from '../../lib/editor/type-check-run.js';
import {createWorkspace} from '../../lib/editor/workspace.js';

const shadowOf = (code: string, eventType?: string) =>
  shadowSource(
    {file: '/app/src/app.ts', code, kind: 'script'},
    {eventType: async () => eventType}
  );

describe('shadowSource', () => {
  test('wraps each kind of binding in place, and maps offsets back', async () => {
    const code =
      'html`<x-a .size=${s} title=${t} ?hidden=${h} @go=${g} class="a ${c}">`;';
    const shadow = (await shadowOf(code, 'CustomEvent<number>'))!;
    expect(shadow.text).toBe(
      "html`<x-a .size=${__litProp<'x-a', 'size'>((s))} title=${__litAttr((t))} ?hidden=${__litBool((h))} @go=${__litEvent<'go', CustomEvent<number>>((g))} class=\"a ${c}\">`;"
    );
    const at = shadow.text.indexOf('((h))') + 2;
    expect(code[toSource(shadow.insertions, at)]).toBe('h');
    expect(wrapAt(shadow.wraps, code.indexOf('h}'))?.name).toBe('hidden');
  });

  test('a nested template is wrapped inside the outer binding, innermost wins', async () => {
    const code = 'html`<x-a .render=${() => html`<x-b .n=${n}>`}>`;';
    const shadow = (await shadowOf(code))!;
    expect(shadow.text).toContain("__litProp<'x-b', 'n'>((n))");
    expect(wrapAt(shadow.wraps, code.indexOf('n}'))?.name).toBe('n');
  });

  test('calls to directives are left alone, but live and ifDefined pass their value on', async () => {
    const code = `
      import {live} from 'lit/directives/live.js';
      import {ifDefined as defined} from 'lit/directives/if-defined.js';
      import {classMap} from 'lit/directives/class-map.js';
      const mine = directive(Mine);
      html\`<input .value=\${live(v)} .x=\${mine(1)} .y=\${format(v)}
        class=\${classMap(c)} title=\${defined(t)} .z=\${defined(t)}>\`;
    `;
    const shadow = (await shadowOf(code))!;
    expect(shadow.wraps.map((wrap) => wrap.name)).toEqual([
      'value',
      'y',
      'title',
    ]);
    expect(shadow.text).toContain(
      ".value=${live(__litProp<'input', 'value'>((v)))}"
    );
    expect(shadow.text).toContain('title=${defined(__litAttrMaybe((t)))}');
  });

  test('each branch of a conditional is checked on its own, a directive left alone', async () => {
    const code = `
      import {live} from 'lit/directives/live.js';
      import {styleMap} from 'lit/directives/style-map.js';
      html\`<input style=\${g ? styleMap(s) : nothing}
        .value=\${a ? live(v) : (b ? w : x)} title=\${t ? 'on' : n}>\`;
    `;
    const shadow = (await shadowOf(code))!;
    expect(shadow.text).toContain(
      'style=${g ? styleMap(s) : __litAttr((nothing))}'
    );
    expect(shadow.text).toContain(
      ".value=${a ? live(__litProp<'input', 'value'>((v))) : (b ? __litProp<'input', 'value'>((w)) : __litProp<'input', 'value'>((x)))}"
    );
    expect(shadow.text).toContain(
      "title=${t ? __litAttr(('on')) : __litAttr((n))}"
    );
    expect(wrapAt(shadow.wraps, code.indexOf('w :'))?.name).toBe('value');
  });

  test('an ARIA attribute that takes "true" and "false" takes a boolean', async () => {
    const code = `
      import {ifDefined} from 'lit/directives/if-defined.js';
      html\`<div aria-checked=\${c} aria-busy=\${ifDefined(b)}
        aria-label=\${l} data-on=\${d}></div>\`;
    `;
    const shadow = (await shadowOf(code))!;
    expect(shadow.text).toContain('aria-checked=${__litAria((c))}');
    expect(shadow.text).toContain(
      'aria-busy=${ifDefined(__litAriaMaybe((b)))}'
    );
    expect(shadow.text).toContain('aria-label=${__litAttr((l))}');
    expect(shadow.text).toContain('data-on=${__litAttr((d))}');
  });

  test('nothing to check, no copy', async () => {
    expect(await shadowOf('html`<p>${text}</p>`;')).toBeUndefined();
  });
});

test('parseTscOutput reads a diagnostic and its elaboration', () => {
  expect(
    parseTscOutput(
      "src/a.ts(3,7): error TS2345: Argument of type 'x' is not assignable to parameter of type 'y'.\n  Type 'x' is not 'y'.\nerror TS5083: Cannot read file.\n"
    )
  ).toEqual([
    {
      file: 'src/a.ts',
      line: 3,
      column: 7,
      code: 2345,
      message: [
        "Argument of type 'x' is not assignable to parameter of type 'y'.",
        "Type 'x' is not 'y'.",
      ],
    },
  ]);
});

test('bindingMessage says it in the binding’s terms', () => {
  const wrap = {
    binding: '.' as const,
    name: 'size',
    tag: 'x-a',
    start: 0,
    end: 1,
  };
  expect(
    bindingMessage(wrap, {
      file: '',
      line: 1,
      column: 1,
      code: 2345,
      message: [
        'Argument of type \'string\' is not assignable to parameter of type \'"a" | "b" | __LitSpecial\'.',
      ],
    })
  ).toBe('`.size` takes `"a" | "b"`, but this is `string`.');
  // A property's call has two overloads: the last one's error is reported.
  expect(
    bindingMessage(wrap, {
      file: '',
      line: 1,
      column: 1,
      code: 2769,
      message: [
        'No overload matches this call.',
        'The last overload gave the following error.',
        'Argument of type \'string\' is not assignable to parameter of type \'symbol | "a" | "b"\'.',
      ],
    })
  ).toBe('`.size` takes `"a" | "b"`, but this is `string`.');
});

describe('checkBindingTypes, with the repo’s TypeScript', () => {
  let root: string;
  const repo = decodeURIComponent(
    new URL('../../..', import.meta.url).pathname
  );

  const files: Record<string, string> = {
    'package.json': '{"name": "app", "private": true, "type": "module"}',
    'lit-devtools.config.json': JSON.stringify({
      languageServer: {
        overrides: [
          {files: ['**/*.stories.ts'], diagnostics: {'binding-type': 'off'}},
          {files: ['src/render.ts'], diagnostics: {'binding-type': 'warning'}},
        ],
      },
    }),
    // Its binding problem is off by the overrides.
    'src/x.stories.ts': `
      import {html} from 'lit';
      import './x-button.js';
      export const story = (n: number) => html\`<x-button .size=\${n}></x-button>\`;
    `,
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'es2022',
        module: 'esnext',
        moduleResolution: 'bundler',
        lib: ['es2022', 'DOM'],
        experimentalDecorators: true,
        useDefineForClassFields: false,
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        noUnusedLocals: true,
      },
      include: ['src'],
    }),
    'src/x-button.ts': `
      import {LitElement} from 'lit';
      import {customElement, property} from 'lit/decorators.js';
      /** @fires input - Its own, untyped, so not the DOM's Event. */
      @customElement('x-button')
      export class XButton extends LitElement {
        @property() size: 'small' | 'large' = 'small';
        // Its own \`change\`, a CustomEvent, not the DOM's Event; and one
        // whose detail the docs can only call unknown.
        pick(at: number, thing: Thing) {
          this.dispatchEvent(new CustomEvent('change', {detail: {at}}));
          this.dispatchEvent(new CustomEvent('took', {detail: {thing}}));
        }
      }
      declare global {
        interface HTMLElementTagNameMap { 'x-button': XButton }
      }
    `,
    // A property typed with a generic left at its default, `unknown`.
    'src/x-menu.ts': `
      import {LitElement} from 'lit';
      import {customElement, property} from 'lit/decorators.js';
      export interface Column<T = unknown> {
        field: string;
        render?: (params: {data: T; index: number}) => string;
        rows?: {data: T}[];
        anchor?: HTMLElement;
      }
      @customElement('x-menu')
      export class XMenu extends LitElement {
        @property({attribute: false}) column: Column | null = null;
      }
      declare global {
        interface HTMLElementTagNameMap { 'x-menu': XMenu }
      }
    `,
    'src/table.ts': `
      import {html} from 'lit';
      import './x-menu.js';
      import type {Column} from './x-menu.js';
      export const header = <T>(column: Column<T>) =>
        html\`<x-menu .column=\${column}></x-menu>\`;
      export const wrong = (field: number) =>
        html\`<x-menu .column=\${{field}}></x-menu>\`;
    `,
    // Values that fit but for `undefined` or `""`, against a long union.
    'src/x-icon.ts': `
      import {LitElement, html} from 'lit';
      import {customElement, property} from 'lit/decorators.js';
      export type IconName = ${Array.from({length: 40}, (_, i) => `'icon.n${i}'`).join(' | ')};
      @customElement('x-icon')
      export class XIcon extends LitElement {
        @property() name: IconName = 'icon.n0';
        @property({attribute: false}) size: number = 1;
      }
      declare global {
        interface HTMLElementTagNameMap { 'x-icon': XIcon }
      }
      export const icons = (maybe?: IconName, empty?: boolean, n?: number) => html\`
        <x-icon name=\${maybe}></x-icon>
        <x-icon name=\${empty ? '' : 'icon.n1'}></x-icon>
        <x-icon .size=\${n}></x-icon>\`;
    `,
    // No component here, only a template, and two silenced bindings.
    'src/render.ts': `
      import {html} from 'lit';
      import './x-button.js';
      export const render = (n: number) => html\`
        <x-button .size=\${n}></x-button>
        <!-- lit-ignore binding-type -->
        <x-button .size=\${n}></x-button>\`;
      // lit-ignore-next-line
      export const again = (n: number) => html\`<x-button .size=\${n}></x-button>\`;
    `,
    'src/app.ts': `
      import {LitElement, html, nothing} from 'lit';
      import './x-button.js';
      export class XApp extends LitElement {
        name = 'x';
        render() {
          const hooks = {down: nothing};
          return html\`<x-button .size=\${this.name} size=\${this.name} title=\${this.missing}
            @click=\${(e: MouseEvent) => e} @mousedown=\${hooks.down}
            @change=\${(e: CustomEvent<{at: number}>) => e}
            @took=\${(e: CustomEvent<{thing: string}>) => e}
            @input=\${(e: CustomEvent<string>) => e}
            aria-pressed=\${this.name === 'on'} data-on=\${this.name === 'on'}></x-button>
            <x-plain .anything=\${1}></x-plain>\`;
        }
      }
    `,
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lit-type-check-'));
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), {recursive: true});
      await writeFile(join(root, name), text);
    }
    // Vitest's browser mode names a test's screenshot folder after the test file.
    await mkdir(join(root, 'src/__screenshots__/app.test.ts'), {
      recursive: true,
    });
    await mkdir(join(root, 'node_modules'));
    for (const dep of ['lit', 'typescript']) {
      await symlink(
        join(repo, 'node_modules', dep),
        join(root, 'node_modules', dep)
      );
    }
  });

  afterAll(() => rm(root, {recursive: true, force: true}));

  test('reports what the wrapping finds, not what tsc reports in the source', async () => {
    const workspace = (await createWorkspace(root))!;
    try {
      const result = await checkBindingTypes(workspace, root);
      expect(result.notes).toEqual([]);
      expect(result.unmapped).toEqual(['x-plain']);
      expect(
        result.problems.map(({file, line, message, severity}) => ({
          file: file.slice(file.lastIndexOf('/src/') + 1),
          line,
          message,
          severity,
        }))
      ).toEqual([
        {
          file: 'src/app.ts',
          line: 8,
          message: '`.size` takes `"large" | "small"`, but this is `string`.',
          severity: 'error',
        },
        {
          file: 'src/app.ts',
          line: 8,
          message: '`size` takes `"large" | "small"`, but this is `string`.',
          severity: 'error',
        },
        {
          file: 'src/app.ts',
          line: 13,
          message: '`data-on` takes text, but this is `boolean`.',
          severity: 'error',
        },
        {
          file: 'src/render.ts',
          line: 5,
          message: '`.size` takes `"large" | "small"`, but this is `number`.',
          severity: 'warning',
        },
        {
          file: 'src/table.ts',
          line: 8,
          message:
            "`column`: Type 'number' is not assignable to type 'string'.",
          severity: 'error',
        },
        {
          file: 'src/x-icon.ts',
          line: 14,
          message:
            '`name` takes `"icon.n0" | "icon.n1" | "icon.n10" | …`, but this may be `undefined`.',
          severity: 'error',
        },
        {
          file: 'src/x-icon.ts',
          line: 15,
          message:
            '`name` takes `"icon.n0" | "icon.n1" | "icon.n10" | …`, but this is `""`.',
          severity: 'error',
        },
        {
          file: 'src/x-icon.ts',
          line: 16,
          message: '`.size` takes `number`, but this may be `undefined`.',
          severity: 'error',
        },
      ]);
    } finally {
      await workspace.close();
    }
  }, 60_000);
});
