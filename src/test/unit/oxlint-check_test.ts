/// <reference types="node" />
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {afterAll, beforeAll, expect, test} from 'vite-plus/test';
import {
  type Checker,
  createChecker,
} from '../../../packages/oxlint-plugin-lit/src/check.js';

const app = [
  "import {LitElement, html, css} from 'lit';",
  'export class App extends LitElement {',
  '  static styles = css`:host { colo: red; }`;',
  '  render() {',
  '    return html`<x-button @pick=${(e: CustomEvent<{thing: string}>) => e}></x-button>`;',
  '  }',
  '}',
  '',
].join('\n');

const files: Record<string, string> = {
  'package.json': '{"name": "app"}',
  'src/x-button.ts': `
    import {LitElement} from 'lit';
    import {customElement} from 'lit/decorators.js';
    @customElement('x-button')
    export class XButton extends LitElement {
      pick() {
        this.dispatchEvent(new CustomEvent('pick', {detail: {at: 1}}));
      }
    }
  `,
  'src/app.ts': app,
};

let root: string;
let checker: Checker;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'oxlint-check-')));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), {recursive: true});
    await writeFile(join(root, path), content);
  }
  checker = createChecker();
});

afterAll(async () => {
  await checker.close();
  await rm(root, {recursive: true, force: true});
});

test('reports a file’s problems by rule, at offsets into the given text', async () => {
  const problems = await checker.check(join(root, 'src/app.ts'), app, [
    'missing-import',
  ]);
  const handler = app.indexOf('(e: CustomEvent');
  const colo = app.indexOf('colo');
  expect(problems).toEqual([
    {
      rule: 'event-type',
      start: handler,
      end: handler + '(e: CustomEvent<{thing: string}>) => e'.length,
      message: expect.stringContaining('`detail.thing` is missing'),
    },
    {
      rule: 'css',
      start: colo,
      end: colo + 'colo'.length,
      message: "Unknown property: 'colo'",
    },
  ]);
});

test('runs the costly missing-import check only when it is on', async () => {
  const problems = await checker.check(join(root, 'src/app.ts'), app);
  expect(problems.map((problem) => problem.rule)).toContain('missing-import');
});

test('reports nothing outside a workspace', async () => {
  expect(await checker.check('/nowhere/app.ts', app)).toEqual([]);
});

test('a css template of declarations alone reports only its own mistakes', async () => {
  const file = join(root, 'src/mixins.ts');
  const code = [
    "import {css} from 'lit';",
    'export const fullbleed = () => css`',
    '  position: absolute;',
    '  inset: 0;',
    '`;',
    'export const typo = () => css`',
    '  top: 0;',
    '  colr: red;',
    '`;',
    '',
  ].join('\n');
  await writeFile(file, code);
  const problems = await checker.check(file, code);
  expect(problems.map(({rule, message}) => ({rule, message}))).toEqual([
    {rule: 'css', message: expect.stringContaining('colr')},
  ]);
});
