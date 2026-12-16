import {defineConfig} from 'vite-plus';

export default defineConfig({
  pack: {
    // One file per module: the plugin hands Vite its runtime modules
    // (client, server, static, node) by path, so they have to stay files.
    entry: ['src/*.ts'],
    unbundle: true,
    format: ['esm'],
    platform: 'node',
    dts: true,
    // The declarations come from `src` only. tsconfig.json also takes in the
    // demo and the tests for the type check, and the pack has no use for them.
    tsconfig: 'tsconfig.build.json',
  },
});
