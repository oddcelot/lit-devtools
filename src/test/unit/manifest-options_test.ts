import {expect, test} from 'vite-plus/test';
import {
  DEFAULT_MANIFEST_EXCLUDE,
  resolveManifest,
} from '../../lib/manifest-options.js';

test('off unless asked for', () => {
  expect(resolveManifest(undefined)).toBe(false);
  expect(resolveManifest(false)).toBe(false);
});

test('true turns on the build asset and the dev endpoint', () => {
  expect(resolveManifest(true)).toEqual({
    build: 'custom-elements.json',
    dev: '/custom-elements.json',
    write: false,
    scan: ['src'],
    exclude: DEFAULT_MANIFEST_EXCLUDE,
  });
});

test('scan names the folders read up front, or none', () => {
  expect(resolveManifest({scan: ['lib', 'src']})).toMatchObject({
    scan: ['lib', 'src'],
  });
  expect(resolveManifest({scan: false})).toMatchObject({scan: []});
});

test('each output can be named or switched off', () => {
  expect(
    resolveManifest({build: false, dev: 'api/elements.json', write: true})
  ).toEqual({
    build: false,
    dev: '/api/elements.json',
    write: 'custom-elements.json',
    scan: ['src'],
    exclude: DEFAULT_MANIFEST_EXCLUDE,
  });
  expect(resolveManifest({dev: false, write: 'docs/x.json'})).toEqual({
    build: 'custom-elements.json',
    dev: false,
    write: 'docs/x.json',
    scan: ['src'],
    exclude: DEFAULT_MANIFEST_EXCLUDE,
  });
});

test('an empty name falls back to the default one', () => {
  expect(resolveManifest({build: ' ', write: ''})).toMatchObject({
    build: 'custom-elements.json',
    write: 'custom-elements.json',
  });
});

test('exclude takes globs, and tests are left out by default', () => {
  expect(DEFAULT_MANIFEST_EXCLUDE).toEqual([
    '**/*.test.*',
    '**/*.spec.*',
    '**/__tests__/**',
  ]);
  expect(resolveManifest({exclude: ['**/*.stories.ts']})).toMatchObject({
    exclude: ['**/*.stories.ts'],
  });
});
