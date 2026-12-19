/// <reference types="node" />
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {afterAll, beforeAll, describe, expect, test} from 'vite-plus/test';
import {
  manifestText,
  writeManifestFile,
} from '../../lib/component-docs/manifest-file.js';
import {scanSources} from '../../lib/component-docs/scan.js';
import {DEFAULT_MANIFEST_EXCLUDE} from '../../lib/manifest-options.js';

const component = (tag: string) => `
  import {LitElement} from 'lit';
  import {customElement} from 'lit/decorators.js';
  @customElement('${tag}')
  export class C extends LitElement {}
`;

let root: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'lit-manifest-file-')));
  const files: Record<string, string> = {
    'package.json': '{"name": "app"}',
    'src/x-card.ts': component('x-card'),
    'src/x-card.test.ts': component('x-probe'),
    'src/__tests__/fixture.ts': component('x-fixture'),
    'src/x-card.stories.ts': component('x-story'),
  };
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), {recursive: true});
    await writeFile(join(root, file), text);
  }
});

afterAll(() => rm(root, {recursive: true, force: true}));

const tagsIn = (text: string): string[] =>
  (
    JSON.parse(text) as {
      modules: {declarations?: {tagName?: string}[]}[];
    }
  ).modules
    .flatMap((module) => module.declarations ?? [])
    .flatMap((declaration) => declaration.tagName ?? [])
    .sort();

describe('manifestText', () => {
  test('leaves out the modules the exclude globs match', async () => {
    const {index} = await scanSources({root, dirs: ['src'], configFile: false});
    expect(tagsIn(manifestText(index, root))).toEqual([
      'x-card',
      'x-fixture',
      'x-probe',
      'x-story',
    ]);
    expect(
      tagsIn(manifestText(index, root, undefined, DEFAULT_MANIFEST_EXCLUDE))
    ).toEqual(['x-card', 'x-story']);
    expect(
      tagsIn(
        manifestText(index, root, undefined, [
          ...DEFAULT_MANIFEST_EXCLUDE,
          '**/*.stories.ts',
        ])
      )
    ).toEqual(['x-card']);
  });
});

describe('writeManifestFile', () => {
  test('points package.json at a file inside the package only', async () => {
    const log: string[] = [];
    const outside = await realpath(
      await mkdtemp(join(tmpdir(), 'lit-manifest-out-'))
    );
    await writeManifestFile(root, join(outside, 'm.json'), '{}\n', (m) =>
      log.push(m)
    );
    expect(
      JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    ).toEqual({name: 'app'});
    await writeManifestFile(root, 'custom-elements.json', '{}\n', (m) =>
      log.push(m)
    );
    expect(
      JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    ).toMatchObject({customElements: 'custom-elements.json'});
    expect(log).toEqual([
      'set "customElements": "custom-elements.json" in package.json',
    ]);
    await rm(outside, {recursive: true, force: true});
  });
});
