import { defineConfig } from 'tsup'

// `next` and `@ssojet/server-js` stay external: next is a peer dependency and
// server-js is a regular dependency that already ships ESM and CJS.
export default defineConfig({
  entry: { index: 'src/index.ts', proxy: 'src/proxy.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  target: 'es2022',
  platform: 'neutral',
  external: ['next', /^next\//, '@ssojet/server-js'],
  splitting: true,
})
